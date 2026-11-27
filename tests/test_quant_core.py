import math
import random
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import quant_core as qc


class PositionPlanTests(unittest.TestCase):
    def base(self, qty=200, **overrides):
        ctx = {
            'symbol': 'TQQQ', 'quantity': qty, 'entry_price': 100,
            'current_price': 100, 'nav': 200000, 'cash': 200000,
            'instrument_type': 'STOCK',
        }
        ctx.update(overrides)
        return qc.build_position_plan(ctx)

    def test_20k_scale_preserves_600_dollar_target(self):
        p = self.base(200)
        self.assertEqual(p['positionValue'], 20000)
        self.assertEqual(p['scaleFactor'], 2)
        self.assertEqual(p['takeProfitPct'], 3)
        self.assertEqual(p['stopLossPct'], 3)
        self.assertEqual(p['takeProfitDollar'], 600)
        self.assertEqual(p['runnerActivationPct'], 4)
        self.assertEqual(p['runnerTrailPct'], 4)
        self.assertEqual(p['timeStopMinutes'], 11)

    def test_short_direction(self):
        p = self.base(-400)
        self.assertEqual(p['side'], 'SHORT')
        self.assertAlmostEqual(p['takeProfit'], 98.5)
        self.assertAlmostEqual(p['stopLoss'], 101.5)

    def test_option_multiplier_and_partial(self):
        p = self.base(2, symbol='QQQ261127C00600000', entry_price=2,
                      current_price=2.2, instrument_type='OPTION')
        self.assertEqual(p['multiplier'], 100)
        self.assertAlmostEqual(p['positionValue'], 440)
        self.assertEqual(p['scaleFactor'], 3)
        self.assertEqual(p['partialTpQuantity'], 1)
        self.assertAlmostEqual(p['takeProfit'], 2.6)
        self.assertAlmostEqual(p['stopLoss'], 1.4)

    def test_invalid_inputs_fail_closed(self):
        for ctx in ({'quantity': 0}, {'nav': 0}, {'entry_price': float('nan')}):
            with self.assertRaises(ValueError):
                self.base(**ctx)


class AnalyzeTests(unittest.TestCase):
    def test_account_context_and_shared_policy_are_attached(self):
        closes = [100 + math.sin(i / 7) * 0.4 + i * 0.002 for i in range(120)]
        out = qc.analyze(
            closes, minutes_since_open=120,
            account_ctx={'nav': 187462.536, 'cash': 100000, 'total_exposure': 20000,
                         'observed_at': '2026-11-25T14:00:00Z'},
            position_ctx={'symbol': 'TQQQ', 'quantity': 200, 'entry_price': 100,
                          'current_price': 100, 'nav': 187462.536, 'cash': 100000,
                          'instrument_type': 'STOCK'},
        )
        self.assertNotIn('error', out)
        self.assertEqual(out['policy_version'], qc.POLICY['version'])
        self.assertEqual(out['account_context']['nav'], 187462.536)
        self.assertEqual(out['position_plan']['scaleFactor'], 2)
        self.assertEqual(out['risk_gates']['daily_target_pct'], 15)
        self.assertEqual(out['risk_gates']['cooldown_after_2_stops_min'], 10)
        self.assertEqual(out['risk_gates']['episode_cumulative_entry_pct_nav'], 80)
        self.assertEqual(out['risk_gates']['episode_loss_pct_nav'], 10)
        self.assertEqual(out['risk_gates']['official_daily_fill_order_cap'], 200)
        self.assertEqual(out['risk_gates']['official_max_open_positions'], 100)
        self.assertEqual(out['risk_gates']['official_single_stock_exposure_pct'], 40)
        self.assertNotIn('official_option_contract_cap', out['risk_gates'])

    def test_bar_interval_scales_volatility_and_half_life(self):
        closes = [100 + math.sin(i / 7) * 0.4 + i * 0.002 for i in range(120)]
        minute = qc.analyze(closes, minutes_since_open=120)
        second = qc.analyze(closes, minutes_since_open=120, bar_seconds=1)
        self.assertEqual(second['bar_seconds'], 1)
        self.assertEqual(second['vr5_horizon_seconds'], 5)
        self.assertAlmostEqual(
            second['sigma_1min_pct'],
            minute['sigma_1min_pct'] * math.sqrt(60),
            places=3,
        )
        if minute['ou_half_life_min'] is not None:
            self.assertAlmostEqual(second['ou_half_life_min'], minute['ou_half_life_min'] / 60, places=3)

    def test_invalid_bar_interval_fails_closed(self):
        with self.assertRaises(ValueError):
            qc.analyze([100.0] * 60, bar_seconds=0)

    def test_auto_direction_flips_plan_for_sell_signal(self):
        # Seeded downward drift reliably produces SELL after the opening-noise window.
        rng = random.Random(2)
        closes = []
        price = 100.0
        for _ in range(120):
            price *= math.exp(-0.002 + rng.gauss(0, 0.001))
            closes.append(price)
        out = qc.analyze(
            closes, minutes_since_open=180,
            position_ctx={'symbol': 'SQQQ', 'quantity': 100, 'auto_direction': True,
                          'entry_price': 95, 'current_price': 95, 'nav': 200000,
                          'cash': 200000, 'instrument_type': 'STOCK'},
        )
        self.assertEqual(out['signal'], 'SELL')
        self.assertEqual(out['position_plan']['side'], 'SHORT')
        self.assertLess(out['position_plan']['takeProfit'], 95)
        self.assertGreater(out['position_plan']['stopLoss'], 95)


if __name__ == '__main__':
    unittest.main()
