import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPositionPlan, isOptionSymbol } from '../src/lib/risk/position-plan.ts';

const base = { symbol: 'TQQQ', entryPrice: 100, currentPrice: 100, nav: 200_000, cash: 200_000 };

test('option symbols are detected with or without a market prefix', () => {
  assert.equal(isOptionSymbol('QQQ261127C00600000'), true);
  assert.equal(isOptionSymbol('US.QQQ261127C00600000'), true);
  assert.equal(isOptionSymbol('US.SPY261127P00700000'), true);
  assert.equal(isOptionSymbol('US.QQQ'), false);
});

test('$20k position doubles the percentage band while preserving the $600 target', () => {
  const p = buildPositionPlan({ ...base, quantity: 200 });
  assert.equal(p.positionValue, 20_000);
  assert.equal(p.scaleFactor, 2);
  assert.equal(p.takeProfitPct, 3);
  assert.equal(p.stopLossPct, 3);
  assert.equal(p.takeProfitDollar, 600);
  assert.equal(p.stopLossDollar, 600);
  assert.equal(p.runnerActivationPct, 4);
  assert.equal(p.runnerTrailPct, 4);
  assert.equal(p.timeStopMinutes, 11);
});

test('$40k reference position uses base percentages', () => {
  const p = buildPositionPlan({ ...base, quantity: 400 });
  assert.equal(p.scaleFactor, 1);
  assert.equal(p.takeProfitPct, 1.5);
  assert.equal(p.stopLossPct, 1.5);
});

test('$80k position clamps at 0.5 and keeps the same dollar target', () => {
  const p = buildPositionPlan({ ...base, quantity: 800 });
  assert.equal(p.scaleFactor, 0.5);
  assert.equal(p.scaleClamped, false);
  assert.equal(p.takeProfitPct, 0.75);
  assert.equal(p.takeProfitDollar, 600);
});

test('tiny positions clamp at 3 instead of producing unbounded percentages', () => {
  const p = buildPositionPlan({ ...base, quantity: 100 });
  assert.equal(p.scaleFactor, 3);
  assert.equal(p.takeProfitPct, 4.5);
  assert.equal(p.takeProfitDollar, 450);
});

test('short TP and SL prices are direction-aware', () => {
  const p = buildPositionPlan({ ...base, symbol: 'SQQQ', quantity: -400 });
  assert.equal(p.side, 'SHORT');
  assert.equal(p.takeProfit, 98.5);
  assert.equal(p.stopLoss, 101.5);
  assert.equal(p.signedReturnPct, 0);
});

test('option plans apply the 100x multiplier and partial-TP quantity', () => {
  const p = buildPositionPlan({
    symbol: 'QQQ261127C00600000', quantity: 2, entryPrice: 2,
    currentPrice: 2.2, nav: 200_000, cash: 200_000, instrumentType: 'OPTION',
  });
  assert.equal(p.multiplier, 100);
  assert.equal(p.positionValue, 440);
  assert.equal(p.scaleFactor, 3);
  assert.equal(p.partialTpPct, 30);
  assert.equal(p.partialTpQuantity, 1);
  assert.equal(p.takeProfit, 2.6);
  assert.equal(p.stopLoss, 1.4);
  assert.equal(p.primaryStop, 'UNDERLYING_THESIS_LEVEL');
});

test('sizing respects cash, NAV percentage, existing position and the internal ETF cap', () => {
  const p = buildPositionPlan({
    ...base, symbol: 'SOXL', quantity: 100, existingNotional: 39_000,
    totalExposure: 50_000, cash: 2_000,
  });
  assert.equal(p.suggestedOrderNotional, 1_000);
  assert.equal(p.suggestedQuantity, 10);
  assert.equal(p.riskGates.positionCapUsd, 40_000);
  assert.equal(p.riskGates.remainingPositionCapacityUsd, 1_000);
});

test('option sizing is not constrained by a nonexistent 1,000-contract daily cap', () => {
  const p = buildPositionPlan({
    symbol: 'QQQ261127C00600000', quantity: 8_000, entryPrice: 0.01,
    currentPrice: 0.01, nav: 200_000, cash: 200_000, instrumentType: 'OPTION',
  });
  assert.equal(p.suggestedQuantity, 8_000);
});

test('missing live price is explicit and never silently labeled as live', () => {
  const p = buildPositionPlan({ ...base, quantity: 400, currentPrice: undefined });
  assert.equal(p.priceAvailable, false);
  assert.equal(p.currentPrice, 100);
});

test('fingerprint is stable for identical market/account inputs', () => {
  const a = buildPositionPlan({ ...base, quantity: 400, now: 1_000 });
  const b = buildPositionPlan({ ...base, quantity: 400, now: 2_000 });
  assert.equal(a.fingerprint, b.fingerprint);
  assert.notEqual(a.asOf, b.asOf);
});

test('invalid prices, NAV and quantities fail closed', () => {
  assert.throws(() => buildPositionPlan({ ...base, quantity: 0 }), /quantity/i);
  assert.throws(() => buildPositionPlan({ ...base, quantity: 1, entryPrice: 0 }), /entry price/i);
  assert.throws(() => buildPositionPlan({ ...base, quantity: 1, currentPrice: Number.NaN }), /current price/i);
  assert.throws(() => buildPositionPlan({ ...base, quantity: 1, nav: 0 }), /NAV/i);
});
