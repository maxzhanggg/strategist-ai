import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeQuantSymbols } from '../src/lib/quant/symbols.ts';

test('quant symbol selector keeps the combined default only for backward compatibility', () => {
  assert.deepEqual(normalizeQuantSymbols(null), ['QQQ', 'SPY']);
  assert.deepEqual(normalizeQuantSymbols(''), ['QQQ', 'SPY']);
});

test('quant symbol selector isolates QQQ and SPY requests', () => {
  assert.deepEqual(normalizeQuantSymbols('qqq'), ['QQQ']);
  assert.deepEqual(normalizeQuantSymbols(' spy '), ['SPY']);
});

test('quant symbol selector rejects unsupported symbols instead of guessing', () => {
  assert.throws(() => normalizeQuantSymbols('AAPL'), /symbol must be QQQ or SPY/);
  assert.throws(() => normalizeQuantSymbols('QQQ,SPY'), /symbol must be QQQ or SPY/);
});
