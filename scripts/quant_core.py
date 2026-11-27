# -*- coding: utf-8 -*-
"""
quant_core.py — QQQ/SPY 超短线随机游走建模核心（单一策略配置）
Reusable: 云端 quant-agent skill 与本地 dashboard 引擎共用本模块。

模型:
  1. 方差比检验 VR(q) 判别 regime: VR<1 均值回归 / VR>1 趋势漂移 / ≈1 随机游走
  2. OU 拟合: dr = -kappa*(p - mu)dt + sigma dW → 半衰期 ln2/kappa
  3. z-score = (EMA_fast - EMA_slow) / sigma_per_bar；输出再归一化为 1 分钟波动率
  4. 期权 gamma 噪声过滤: 0DTE 平值权利金波动 vs 标的噪声 → 止损挂论点位
  5. 混合制退出: 期权+10%部分止盈+跟踪 / ETF剥头皮+奔跑者双车道

输入: 等间隔收盘价序列 (list[float], 时间升序, >=60根) + bar_seconds (默认60)
输出: dict — regime, z, vr, ou_half_life_min, sigma, signal, confidence, stops
无外部依赖, 纯标准库。TS 与 Python 共用 config/trading_policy.json。
"""
import json
import math
from pathlib import Path
from typing import List, Dict, Any

POLICY_PATH = Path(__file__).resolve().parents[1] / 'config' / 'trading_policy.json'
with POLICY_PATH.open('r', encoding='utf-8') as _f:
    POLICY = json.load(_f)


def ema(values: List[float], period: int) -> List[float]:
    k = 2.0 / (period + 1)
    out, prev = [], values[0]
    for i, v in enumerate(values):
        prev = v if i == 0 else v * k + prev * (1 - k)
        out.append(prev)
    return out


def log_returns(closes: List[float]) -> List[float]:
    return [math.log(closes[i] / closes[i - 1])
            for i in range(1, len(closes)) if closes[i - 1] > 0 and closes[i] > 0]


def variance_ratio(rets: List[float], q: int = 5) -> float:
    """VR(q) = Var(q期聚合收益) / (q * Var(1期收益)). <1均值回归, >1趋势."""
    n = len(rets)
    if n < q * 3:
        return 1.0
    mu = sum(rets) / n
    var1 = sum((r - mu) ** 2 for r in rets) / (n - 1)
    if var1 <= 0:
        return 1.0
    agg = [sum(rets[i:i + q]) for i in range(0, n - q + 1)]
    muq = sum(agg) / len(agg)
    varq = sum((a - muq) ** 2 for a in agg) / (len(agg) - 1)
    return varq / (q * var1)


def ou_half_life(closes: List[float]) -> float:
    """OU拟合: 对 (p_{t-1}-mu) 回归 Δp, kappa=-beta, 半衰期=ln2/kappa (K线根数).
    mu 用慢EMA近似. 返回K线根数, kappa<=0 时返回 inf；分钟换算由 analyze 按 bar_seconds 完成."""
    n = len(closes)
    if n < 30:
        return float('inf')
    mu_series = ema(closes, 20)
    xs, ys = [], []
    for i in range(1, n):
        xs.append(closes[i - 1] - mu_series[i - 1])
        ys.append(closes[i] - closes[i - 1])
    mx = sum(xs) / len(xs)
    my = sum(ys) / len(ys)
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx <= 0:
        return float('inf')
    beta = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    kappa = -beta
    if kappa <= 1e-9:
        return float('inf')
    return math.log(2) / kappa


def realized_sigma(rets: List[float], n: int = 30) -> float:
    """最近n根K线收益的标准差 (每根K线波动率)."""
    r = rets[-n:] if len(rets) >= n else rets
    if len(r) < 5:
        return 1e-6
    mu = sum(r) / len(r)
    return math.sqrt(sum((x - mu) ** 2 for x in r) / (len(r) - 1))


def classify_regime(vr5: float, half_life: float, ema_fast: float, ema_slow: float) -> str:
    if vr5 < 0.8 and half_life < 20:
        return 'MEAN_REVERSION'
    if vr5 > 1.2 and abs(ema_fast - ema_slow) / ema_slow > 0.0008:
        return 'DRIFT'
    return 'RANDOM_WALK'


def gamma_noise_filter(underlying_sigma_1min: float, underlying_price: float,
                       option_price: float, delta: float = 0.5,
                       stop_pct: float = 0.10) -> Dict[str, Any]:
    """0DTE平值期权: 标的1分钟噪声传导到权利金的幅度.
    若 stop_pct < 2*premium_sigma → 止损会被噪声主导, 应挂正股论点位."""
    if option_price <= 0:
        return {'noise_dominated': True, 'premium_sigma_pct': 999}
    premium_sigma = abs(delta) * underlying_sigma_1min * underlying_price / option_price
    return {
        'premium_sigma_pct': round(premium_sigma * 100, 2),
        'noise_dominated': stop_pct < 2 * premium_sigma,
        'recommendation': 'UNDERLYING_THESIS_STOP' if stop_pct < 2 * premium_sigma else 'PREMIUM_STOP_OK',
    }


def _positive(value: Any, name: str) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError(f'{name}必须是数字')
    if not math.isfinite(number) or number <= 0:
        raise ValueError(f'{name}必须大于0')
    return number


def dollar_scale(position_value: float) -> float:
    sizing = POLICY['sizing']
    value = _positive(position_value, '仓位金额')
    raw = sizing['position_ref_usd'] / value
    return min(sizing['scale_max'], max(sizing['scale_min'], raw))


def build_position_plan(ctx: Dict[str, Any]) -> Dict[str, Any]:
    """Python counterpart of src/lib/risk/position-plan.ts (same JSON policy)."""
    symbol = str(ctx.get('symbol', '')).strip().upper()
    quantity = float(ctx.get('quantity', 0))
    if not symbol or not math.isfinite(quantity) or quantity == 0:
        raise ValueError('symbol和非零quantity必填')
    entry = _positive(ctx.get('entry_price'), '成本价')
    current = _positive(ctx.get('current_price', entry), '现价')
    nav = _positive(ctx.get('nav'), '净资产')
    cash = float(ctx.get('cash', nav))
    if not math.isfinite(cash) or cash < 0:
        raise ValueError('现金必须是非负有限数字')
    instrument = str(ctx.get('instrument_type', 'OPTION' if ctx.get('is_option') else 'STOCK')).upper()
    is_stock = instrument == 'STOCK'
    multiplier = 1 if is_stock else POLICY['option']['multiplier']
    side = 'LONG' if quantity > 0 else 'SHORT'
    direction = 1 if quantity > 0 else -1
    value = abs(quantity) * current * multiplier
    existing = max(0.0, float(ctx.get('existing_notional', value)))
    exposure = max(existing, float(ctx.get('total_exposure', value)))
    sizing = POLICY['sizing']
    ref = sizing['position_ref_usd']
    raw_scale = ref / value
    scale = min(sizing['scale_max'], max(sizing['scale_min'], raw_scale))
    base_tp = POLICY['etf']['scalp_tp_pct'] if is_stock else POLICY['option']['partial_tp_pct']
    base_sl = POLICY['etf']['scalp_sl_pct'] if is_stock else POLICY['option']['disaster_sl_pct']
    tp_pct, sl_pct = base_tp * scale, base_sl * scale
    max_position = nav * sizing['max_position_pct'] / 100
    position_cap = min(max_position, sizing['internal_stock_etf_notional_cap_usd']) if is_stock else max_position
    remaining_position = max(0.0, position_cap - existing)
    remaining_exposure = max(0.0, nav * sizing['max_total_exposure_pct'] / 100 - exposure)
    desired = nav * sizing['suggested_position_pct'] / 100
    suggested_notional = max(0.0, min(desired, remaining_position, remaining_exposure, cash))
    unit = current * multiplier
    suggested_qty = math.floor(suggested_notional / unit) if suggested_notional > 0 else 0
    thesis = ctx.get('underlying_thesis_stop')
    return {
        'version': POLICY['version'], 'symbol': symbol, 'instrumentType': instrument,
        'side': side, 'quantity': quantity, 'entryPrice': entry, 'currentPrice': current,
        'multiplier': multiplier, 'nav': nav, 'positionValue': value,
        'referenceNotional': ref, 'scaleFactor': scale, 'scaleClamped': abs(scale - raw_scale) > 1e-12,
        'signedReturnPct': direction * (current - entry) / entry * 100,
        'takeProfitPct': tp_pct, 'stopLossPct': sl_pct,
        'takeProfit': entry * (1 + direction * tp_pct / 100),
        'stopLoss': entry * (1 - direction * sl_pct / 100),
        'thesisStop': float(thesis) if thesis is not None else None,
        'primaryStop': 'ETF_SCALP_AND_RUNNER' if is_stock else POLICY['option']['primary_stop'],
        'takeProfitDollar': value * tp_pct / 100, 'stopLossDollar': value * sl_pct / 100,
        'baseTakeProfitDollar': ref * base_tp / 100, 'baseStopLossDollar': ref * base_sl / 100,
        'runnerActivationPct': POLICY['etf']['runner_activation_pct'] * scale if is_stock else None,
        'runnerTrailPct': (POLICY['etf']['runner_trail_pct'] if is_stock else POLICY['option']['runner_trail_pct']) * scale,
        'timeStopMinutes': POLICY['etf']['time_stop_min'] if is_stock else None,
        'partialTpPct': None if is_stock else tp_pct,
        'partialFraction': None if is_stock else POLICY['option']['partial_fraction'],
        'partialTpQuantity': 0 if is_stock else math.floor(abs(quantity) * POLICY['option']['partial_fraction']),
        'suggestedOrderNotional': suggested_notional, 'suggestedQuantity': suggested_qty,
    }


def analyze(closes: List[float], minutes_since_open: float = 999,
            vix: float = 15.0, option_ctx: Dict[str, Any] = None,
            account_ctx: Dict[str, Any] = None,
            position_ctx: Dict[str, Any] = None,
            bar_seconds: int = 60) -> Dict[str, Any]:
    """主入口. account_ctx={nav,cash,total_exposure}; position_ctx为可选仓位/拟仓位.
    bar_seconds 必须与 closes 的实际频率一致；1秒与1分钟可共享同一模型，输出统一换算到分钟。"""
    try:
        bar_seconds = int(bar_seconds)
    except (TypeError, ValueError):
        raise ValueError('bar_seconds必须是正整数')
    if bar_seconds <= 0:
        raise ValueError('bar_seconds必须大于0')
    if len(closes) < 60:
        return {'error': f'数据不足: 需要>=60根K线 (bar_seconds={bar_seconds})', 'n': len(closes)}
    if any(not isinstance(x, (int, float)) or not math.isfinite(x) or x <= 0 for x in closes):
        return {'error': 'K线含非法价格', 'n': len(closes)}
    rets = log_returns(closes)
    f = ema(closes, 5)[-1]
    s = ema(closes, 20)[-1]
    sigma_bar = realized_sigma(rets)
    sigma_1min = sigma_bar * math.sqrt(60.0 / bar_seconds)
    vr5 = variance_ratio(rets, 5)
    vr10 = variance_ratio(rets, 10)
    hl_bars = ou_half_life(closes)
    hl_min = hl_bars * bar_seconds / 60.0
    regime = classify_regime(vr5, hl_min, f, s)
    z = (f - s) / s / sigma_bar if sigma_bar > 0 else 0.0

    signal, reason = 'WAIT', ''
    confidence = 0
    if minutes_since_open < 0:
        reason = '市场休市/盘前: 无盘中信号'
    elif minutes_since_open < 60:
        reason = '开盘1小时内: 噪声主导窗口 (IVDDC纪律)'
    elif vix > 25 and regime != 'MEAN_REVERSION':
        reason = f'VIX={vix}>25 Risk-Off, 趋势信号降级'
    elif regime == 'MEAN_REVERSION':
        if z < -2.0:
            signal, reason = 'BUY', f'OU均值回归: z={z:.2f}<-2, 半衰期{hl_min:.2f}min, VR5={vr5:.2f}'
            confidence = min(90, int((abs(z) - 2) * 20 + 55))
        elif z > 2.0:
            signal, reason = 'SELL', f'OU均值回归: z={z:.2f}>+2, 半衰期{hl_min:.2f}min'
            confidence = min(90, int((abs(z) - 2) * 20 + 55))
        else:
            reason = f'均值回归regime但|z|={abs(z):.2f}<2, 等待极值'
    elif regime == 'DRIFT':
        if z > 1.5 and f > s:
            signal, reason = 'BUY', f'漂移捕获: z={z:.2f}>1.5, VR5={vr5:.2f}>1.2 趋势确认'
            confidence = min(85, int((z - 1.5) * 15 + 55))
        elif z < -1.5 and f < s:
            signal, reason = 'SELL', f'下行漂移: z={z:.2f}<-1.5 (做空/离场信号)'
            confidence = min(85, int((abs(z) - 1.5) * 15 + 55))
        else:
            reason = f'漂移regime但z={z:.2f}未达±1.5'
    else:
        reason = f'随机游走: VR5={vr5:.2f}≈1, 无可捕获结构, 不交易'

    plan = None
    if position_ctx:
        plan_ctx = dict(position_ctx)
        if plan_ctx.get('auto_direction'):
            magnitude = abs(float(plan_ctx.get('quantity', 0)))
            plan_ctx['quantity'] = -magnitude if signal == 'SELL' else magnitude
        plan = build_position_plan(plan_ctx)
    # Lane values are derived from the exact same plan when a position is supplied.
    ref_value = plan['positionValue'] if plan else POLICY['sizing']['position_ref_usd']
    scale = plan['scaleFactor'] if plan else dollar_scale(ref_value)
    out = {
        'regime': regime, 'z_score': round(z, 3),
        'vr5': round(vr5, 3), 'vr10': round(vr10, 3),
        'vr5_horizon_seconds': 5 * bar_seconds, 'vr10_horizon_seconds': 10 * bar_seconds,
        'ou_half_life_min': round(hl_min, 3) if hl_min != float('inf') else None,
        'sigma_bar_pct': round(sigma_bar * 100, 6),
        'sigma_1min_pct': round(sigma_1min * 100, 4),
        'sigma_ann_pct': round(sigma_bar * math.sqrt((390 * 60 / bar_seconds) * 252) * 100, 2),
        'bar_seconds': bar_seconds, 'bar_count': len(closes),
        'nominal_sample_span_seconds': (len(closes) - 1) * bar_seconds,
        'ema5': round(f, 4), 'ema20': round(s, 4), 'last': closes[-1], 'signal': signal,
        'confidence': confidence, 'reason': reason,
        'minutes_since_open': minutes_since_open,
        'policy_version': POLICY['version'],
        'position_plan': plan,
    }

    if account_ctx:
        nav = float(account_ctx.get('nav', 0) or 0)
        cash = float(account_ctx.get('cash', 0) or 0)
        exposure = float(account_ctx.get('total_exposure', 0) or 0)
        out['account_context'] = {
            'nav': nav, 'cash': cash, 'total_exposure': exposure,
            'exposure_pct': exposure / nav * 100 if nav > 0 else None,
            'daily_target_pct': POLICY['risk']['daily_target_pct'],
            'observed_at': account_ctx.get('observed_at'),
        }

    if signal in ('BUY', 'SELL'):
        px = closes[-1]
        out['etf_lane'] = {
            'scalp_tp_pct': POLICY['etf']['scalp_tp_pct'] * scale,
            'scalp_sl_pct': -POLICY['etf']['scalp_sl_pct'] * scale,
            'time_stop_min': POLICY['etf']['time_stop_min'],
            'runner_activation_pct': POLICY['etf']['runner_activation_pct'] * scale,
            'runner_trail_pct': POLICY['etf']['runner_trail_pct'] * scale,
            'scale_factor': scale,
            'take_profit_dollar': ref_value * POLICY['etf']['scalp_tp_pct'] * scale / 100,
            'stop_loss_dollar': ref_value * POLICY['etf']['scalp_sl_pct'] * scale / 100,
        }
        out['option_lane'] = {
            'partial_tp_pct': POLICY['option']['partial_tp_pct'] * scale,
            'partial_fraction': POLICY['option']['partial_fraction'],
            'runner_trail_pct': POLICY['option']['runner_trail_pct'] * scale,
            'disaster_sl_pct': -POLICY['option']['disaster_sl_pct'] * scale,
            'primary_stop': POLICY['option']['primary_stop'],
            'scale_factor': scale,
        }
        if option_ctx:
            gn = gamma_noise_filter(sigma_1min, px, option_ctx.get('price', 0),
                                    option_ctx.get('delta', 0.5))
            out['gamma_filter'] = gn
            if option_ctx.get('iv_rank', 0) > 80:
                out['iv_warning'] = f"IV排名{option_ctx['iv_rank']}%>80: 买premium慎防IV崩塌"

    out['risk_gates'] = {
        'single_position_max_pct': POLICY['sizing']['max_position_pct'],
        'total_exposure_max_pct': POLICY['sizing']['max_total_exposure_pct'],
        'daily_target_pct': POLICY['risk']['daily_target_pct'],
        'drawdown_halt_pct': POLICY['risk']['drawdown_halt_pct'],
        'force_flat_et': POLICY['risk']['force_flat_et'],
        'cooldown_after_2_stops_min': POLICY['risk']['cooldown_after_2_stops_min'],
        'episode_cumulative_entry_pct_nav': POLICY['risk']['episode_cumulative_entry_pct_nav'],
        'episode_loss_pct_nav': POLICY['risk']['episode_loss_pct_nav'],
        'suggested_size_pct': POLICY['risk']['suggested_size_pct'],
        'official_daily_fill_order_cap': POLICY['sizing']['official_daily_fill_order_cap'],
        'official_max_open_positions': POLICY['sizing']['official_max_open_positions'],
        'official_single_stock_exposure_pct': POLICY['sizing']['official_single_stock_exposure_pct'],
        'official_min_stock_price_usd': POLICY['sizing']['official_min_stock_price_usd'],
        'official_min_market_cap_usd': POLICY['sizing']['official_min_market_cap_usd'],
        'official_trading_hours_et': POLICY['sizing']['official_trading_hours_et'],
    }
    return out


if __name__ == '__main__':
    import sys
    prices = json.loads(sys.argv[1])
    ctx = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    print(json.dumps(analyze(prices, **ctx), ensure_ascii=False))
