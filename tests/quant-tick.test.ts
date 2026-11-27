import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTickFeatures } from '../src/lib/quant/tick-features.ts';
import { tickerPeriodForPhase } from '../src/lib/utils/timezone.ts';

test('tick features sort ascending and compute directional imbalance', () => {
  const now = 2_000_000;
  const out = normalizeTickFeatures({
    ticker_list: [
      { price: 101, time: now - 100, volume: 4, ticker_direction: 'SELL', ticker_type: 'AUTO_MATCH', period_type: 'BEFORE' },
      { price: 100, time: now - 1_000, volume: 3, ticker_direction: 'BUY', ticker_type: 'LATE', period_type: 'BEFORE' },
      { price: 100.5, time: now - 500, volume: 10, ticker_direction: 'NEUTRAL', ticker_type: 'NON_AUTO_MATCH', period_type: 'BEFORE' },
    ],
  }, now);
  assert.equal(out.available, true);
  assert.equal(out.fresh, true);
  assert.equal(out.count, 3);
  assert.equal(out.firstAt, new Date(now - 1_000).toISOString());
  assert.equal(out.lastAt, new Date(now - 100).toISOString());
  assert.equal(out.ageMs, 100);
  assert.equal(out.spanMs, 900);
  assert.equal(out.buyVolume, 3);
  assert.equal(out.sellVolume, 4);
  assert.equal(out.neutralVolume, 10);
  assert.equal(out.directionalImbalance, -1 / 7);
  assert.equal(out.lateTickRatio, 1 / 3);
  assert.equal(out.lastPrice, 101);
  assert.equal(out.priceChangePct, 1);
  assert.equal(out.tradesPerSecond, 2 / 0.9);
  assert.equal(out.period, 'BEFORE');
});

test('ticker period selection prevents pre-market reads from defaulting to the prior NORMAL session', () => {
  assert.equal(tickerPeriodForPhase('PREMARKET'), 'BEFORE');
  assert.equal(tickerPeriodForPhase('OPEN'), 'NORMAL');
  assert.equal(tickerPeriodForPhase('FORCE_CLOSE_WINDOW'), 'NORMAL');
  assert.equal(tickerPeriodForPhase('AFTERHOURS'), 'AFTER');
  assert.equal(tickerPeriodForPhase('CLOSED'), 'OVERNIGHT');
});

test('tick features fail closed on empty or malformed records', () => {
  const out = normalizeTickFeatures({ ticker_list: [
    { price: 0, time: 1, volume: 1 },
    { price: 100, time: Number.NaN, volume: 1 },
    null,
  ] }, 10_000);
  assert.equal(out.available, false);
  assert.equal(out.fresh, false);
  assert.equal(out.count, 0);
  assert.match(out.error || '', /No valid tick/);
  assert.equal(out.period, null);
});

test('old tick tape is marked stale rather than treated as live', () => {
  const out = normalizeTickFeatures({ ticker_list: [
    { price: 100, time: 1_000, volume: 1, ticker_direction: 'BUY' },
  ] }, 200_000);
  assert.equal(out.available, true);
  assert.equal(out.fresh, false);
  assert.equal(out.ageMs, 199_000);
});
