import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeNewsItems, type NewsItem } from '../src/lib/news/realtime-aggregator.ts';

function item(title: string, symbols: string[], publishedAt = '2026-11-25T08:00:00Z'): NewsItem {
  return {
    id: title,
    title,
    summary: '',
    source: 'test',
    publishedAt,
    impact: 'MEDIUM',
    sentiment: 'NEUTRAL',
    symbols,
  };
}

test('cached and fresh news lists merge without treating a cached item as a list', () => {
  const cached = [item('QQQ update', ['QQQ'])];
  const fresh = [item('QQQ update', ['SPY']), item('SNDK upgrade', ['SNDK'], '2026-11-25T08:01:00Z')];
  const merged = mergeNewsItems([cached, fresh]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].title, 'SNDK upgrade');
  assert.deepEqual(merged[1].symbols, ['QQQ', 'SPY']);
  assert.deepEqual(cached[0].symbols, ['QQQ']);
});

test('empty or malformed refresh results preserve the last good feed', () => {
  const cached = [item('QQQ update', ['QQQ'])];
  assert.deepEqual(mergeNewsItems([cached, []]), cached);
  assert.deepEqual(mergeNewsItems([cached, undefined as any]), cached);
});
