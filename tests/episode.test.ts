import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyEpisodePositionChange,
  assessEpisodeRisk,
  createEpisode,
  isEpisodeEntry,
  makeEpisodeKey,
  type EpisodeIdentity,
} from '../src/lib/risk/episode.ts';

const identity: EpisodeIdentity = {
  account: '5857187',
  symbol: 'QQQ261125C00600000',
  side: 'LONG',
  dayET: '2026-11-25',
  thesisKey: 'QQQ_POST_OPEN_LONG',
  primaryStop: 'UNDERLYING_THESIS_LEVEL',
  instrumentType: 'OPTION',
};
const t0 = Date.parse('2026-11-25T15:00:00Z');

function change(now: number, overrides: Record<string, any> = {}) {
  return {
    multiplier: 100,
    previousEntryPrice: 2,
    nextEntryPrice: 2,
    currentPrice: 2,
    stopLossPct: 10,
    now,
    ...overrides,
  };
}

test('episode aggregates additions, partial closes and two-stop cooldown', () => {
  let episode = createEpisode(identity, t0);
  episode = applyEpisodePositionChange(episode, 0, 10, change(t0));
  assert.equal(episode.cumulativeEntryQty, 10);
  assert.equal(episode.cumulativeEntryNotional, 2000);

  episode = applyEpisodePositionChange(episode, 10, 15, change(t0 + 1000, { currentPrice: 2.2 }));
  assert.equal(episode.cumulativeEntryQty, 15);
  assert.equal(episode.cumulativeEntryNotional, 3000);
  assert.equal(episode.currentNotional, 3300);
  assert.equal(episode.entryCount, 2);

  episode = applyEpisodePositionChange(episode, 15, 5, change(t0 + 2000, { currentPrice: 1.8 }));
  assert.ok(Math.abs(episode.realizedPnl + 200) < 1e-9);
  assert.equal(episode.stopCount, 1);
  assert.equal(episode.currentQty, 5);

  episode = applyEpisodePositionChange(episode, 5, 0, change(t0 + 3000, { currentPrice: 1.8, forceStop: true }));
  assert.ok(Math.abs(episode.realizedPnl + 300) < 1e-9);
  assert.equal(episode.stopCount, 2);
  assert.equal(episode.status, 'COOLDOWN');
  assert.equal(episode.cooldownUntil, t0 + 3000 + 10 * 60_000);

  const during = assessEpisodeRisk(episode, { nav: 200000, proposedNotional: 8000, additionalEntryNotional: 8000, now: t0 + 3000 + 599_999 });
  assert.equal(during.allowed, false);
  assert.match(during.reasons[0], /cooldown/i);

  const after = assessEpisodeRisk(episode, { nav: 200000, proposedNotional: 8000, additionalEntryNotional: 8000, now: t0 + 3000 + 600_000 });
  assert.equal(after.cooldownRemainingMs, 0);
  assert.equal(after.allowed, true);
  assert.equal(after.cumulativeEntryQty, 15);
  assert.ok(Math.abs(after.realizedLoss - 300) < 1e-9);
});

test('incremental fill notional, cumulative loss and short P&L use direction once', () => {
  const longIdentity = { ...identity, side: 'LONG' as const };
  let episode = applyEpisodePositionChange(createEpisode(longIdentity, t0), 0, 10, change(t0));
  // New broker average is 2.20 after adding five contracts at 2.60.
  episode = applyEpisodePositionChange(episode, 10, 15, change(t0 + 1000, { previousEntryPrice: 2, nextEntryPrice: 2.2, currentPrice: 2.2 }));
  assert.equal(episode.cumulativeEntryNotional, 3300);
  episode = applyEpisodePositionChange(episode, 15, 0, change(t0 + 2000, { previousEntryPrice: 2.2, currentPrice: 2.0, forceStop: true }));
  assert.ok(Math.abs(episode.realizedLoss - 300) < 1e-9);
  episode = applyEpisodePositionChange(episode, 0, 10, change(t0 + 3000, { nextEntryPrice: 2.0 }));
  episode = applyEpisodePositionChange(episode, 10, 0, change(t0 + 4000, { previousEntryPrice: 2.0, currentPrice: 2.5 }));
  assert.ok(Math.abs(episode.realizedPnl - 200) < 1e-9);
  assert.ok(Math.abs(episode.realizedLoss - 300) < 1e-9);
  const afterProfit = assessEpisodeRisk(episode, { nav: 2000, proposedNotional: 100, additionalEntryNotional: 100, now: t0 + 4000 });
  assert.equal(afterProfit.allowed, false);
  assert.ok(afterProfit.reasons.some((reason) => /realized loss/i.test(reason)));

  const shortIdentity = { ...identity, side: 'SHORT' as const };
  const shortOpen = applyEpisodePositionChange(createEpisode(shortIdentity, t0), 0, -10, change(t0));
  assert.ok(Math.abs(shortOpen.unrealizedPnl) < 1e-9);
  const shortUp = applyEpisodePositionChange(shortOpen, -10, -10, change(t0 + 1000, { previousEntryPrice: 2, nextEntryPrice: 2, currentPrice: 2.2 }));
  assert.ok(Math.abs(shortUp.unrealizedPnl + 200) < 1e-9);
  const shortDown = applyEpisodePositionChange(shortOpen, -10, -10, change(t0 + 1000, { previousEntryPrice: 2, nextEntryPrice: 2, currentPrice: 1.8 }));
  assert.ok(Math.abs(shortDown.unrealizedPnl - 200) < 1e-9);
});

test('one stop order split across partial fills is counted once', () => {
  let episode = applyEpisodePositionChange(createEpisode(identity, t0), 0, 10, change(t0));
  episode = applyEpisodePositionChange(episode, 10, 8, change(t0 + 1000, { currentPrice: 1.8, stopEventId: 'stop-order-1' }));
  assert.equal(episode.stopCount, 1);
  episode = applyEpisodePositionChange(episode, 8, 6, change(t0 + 2000, { currentPrice: 1.8, stopEventId: 'stop-order-1' }));
  assert.equal(episode.stopCount, 1);
  episode = applyEpisodePositionChange(episode, 6, 0, change(t0 + 3000, { currentPrice: 1.8, stopEventId: 'stop-order-2' }));
  assert.equal(episode.stopCount, 2);
  assert.deepEqual(episode.stopEventIds, ['stop-order-1', 'stop-order-2']);
});

test('duplicate flat snapshots are idempotent and different theses are isolated', () => {
  const episode = createEpisode(identity, t0);
  const once = applyEpisodePositionChange(episode, 0, 0, change(t0, { forceStop: true }));
  const twice = applyEpisodePositionChange(once, 0, 0, change(t0 + 1000, { forceStop: true }));
  assert.equal(twice.stopCount, 0);
  assert.equal(twice.exitCount, 0);
  assert.equal(twice.entryCount, 0);

  const other = createEpisode({ ...identity, thesisKey: 'QQQ_NEW_THESIS' }, t0);
  assert.notEqual(makeEpisodeKey(identity), makeEpisodeKey({ ...identity, thesisKey: 'QQQ_NEW_THESIS' }));
  assert.equal(other.stopCount, 0);
  assert.equal(other.cumulativeEntryNotional, 0);
});

test('entry detection distinguishes adds, reductions, exits and flips', () => {
  assert.equal(isEpisodeEntry(0, 'BUY', 1), true);
  assert.equal(isEpisodeEntry(10, 'BUY', 2), true);
  assert.equal(isEpisodeEntry(10, 'SELL', 2), false);
  assert.equal(isEpisodeEntry(10, 'SELL', 10), false);
  assert.equal(isEpisodeEntry(10, 'SELL', 12), true);
  assert.equal(isEpisodeEntry(-10, 'BUY', 12), true);
});

test('default option thesis survives repeated polls and symbol canonicalization', async () => {
  const originalCwd = process.cwd();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-episode-default-'));
  process.chdir(tmp);
  try {
    delete (globalThis as any).__tdStore;
    const modPath = '../src/lib/store.ts?episode-default=1';
    const mod = await import(modPath);
    const symbol = identity.symbol;
    const first = mod.trackPosition(symbol, 10, 2, 2, { now: t0, dayET: identity.dayET, stopLossPct: 10 });
    assert.equal(first.thesisKey, 'LONG:OPTION_THESIS');
    assert.equal(first.episodeKey, makeEpisodeKey({ ...identity, thesisKey: undefined, primaryStop: undefined }));
    const second = mod.trackPosition(symbol, 15, 2, 2, { now: t0 + 1000, dayET: identity.dayET, stopLossPct: 10 });
    assert.equal(second.episodeKey, first.episodeKey);
    assert.equal(mod.getEpisode(first.episodeKey)?.cumulativeEntryQty, 15);
    assert.equal(mod.listEpisodes().length, 1);

    // Legacy persisted state with a market prefix must not create a second identity.
    fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data', 'runtime_state.json'), JSON.stringify({
      positions: [{ ...first, symbol: `US.${symbol}`, qty: 15 }],
      episodes: [mod.getEpisode(first.episodeKey)],
      positionIntents: [],
    }));
    delete (globalThis as any).__tdStore;
    const hydratedPath = '../src/lib/store.ts?episode-default=2';
    const hydrated = await import(hydratedPath);
    assert.equal(hydrated.store.positions.get(symbol)?.episodeKey, first.episodeKey);
    assert.equal(hydrated.store.positions.has(`US.${symbol}`), false);
  } finally {
    process.chdir(originalCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('store persists flat episodes and hydrates cooldown after restart', async () => {
  const originalCwd = process.cwd();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-episode-'));
  process.chdir(tmp);
  try {
    delete (globalThis as any).__tdStore;
    const firstPath = '../src/lib/store.ts?episode-persistence=1';
    const first = await import(firstPath);
    const meta = { now: t0, dayET: identity.dayET, thesisKey: identity.thesisKey, primaryStop: identity.primaryStop, stopLossPct: 10 };
    first.trackPosition(identity.symbol, 10, 2, 2, meta);
    first.trackPosition(identity.symbol, 0, 2, 1.8, { ...meta, now: t0 + 1000, forceStop: true });
    first.dropPosition(identity.symbol);
    first.trackPosition(identity.symbol, 5, 2, 2, { ...meta, now: t0 + 2000 });
    first.trackPosition(identity.symbol, 0, 2, 1.8, { ...meta, now: t0 + 3000, forceStop: true });
    first.dropPosition(identity.symbol);
    first.persistStore();

    const key = makeEpisodeKey(identity);
    const before = first.getEpisode(key);
    assert.equal(before?.stopCount, 2);
    assert.equal(before?.currentQty, 0);
    assert.equal(before?.cumulativeEntryQty, 15);
    assert.ok(Math.abs((before?.realizedPnl || 0) + 300) < 1e-9);
    assert.equal(before?.cooldownUntil, t0 + 3000 + 600_000);

    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'runtime_state.json'), 'utf8'));
    assert.equal(saved.positions.length, 0);
    assert.equal(saved.episodes.length, 1);
    assert.equal(saved.episodes[0].stopCount, 2);

    delete (globalThis as any).__tdStore;
    const hydratedPath = '../src/lib/store.ts?episode-persistence=2';
    const hydrated = await import(hydratedPath);
    const after = hydrated.getEpisode(key);
    assert.equal(after?.stopCount, 2);
    assert.equal(after?.currentQty, 0);
    assert.equal(after?.cooldownUntil, t0 + 3000 + 600_000);
    assert.equal(hydrated.assessEpisodeByIdentity(identity, {
      nav: 200000,
      proposedNotional: 8000,
      additionalEntryNotional: 8000,
      now: t0 + 3000 + 1000,
    }).allowed, false);
  } finally {
    process.chdir(originalCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
