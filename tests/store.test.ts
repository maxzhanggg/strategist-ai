import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const originalCwd = process.cwd();

test('partial fills preserve lifecycle and persist runtime state', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-store-'));
  process.chdir(tmp);
  try {
    const { trackPosition, persistStore, dropPosition, updatePeak, reserveDailyOrder } = await import('../src/lib/store.ts');
    const first = trackPosition('QQQ261127C00600000', 10, 2, 2.2);
    const firstSeen = first.firstSeen;
    first.partialTpDue = true;
    const partial = trackPosition('QQQ261127C00600000', 5, 2, 2.4);
    assert.equal(partial.firstSeen, firstSeen);
    assert.equal(partial.partialTpDone, true);
    assert.equal(partial.partialTpDue, false);
    assert.ok(Math.abs(partial.mfePct - 20) < 1e-9);
    updatePeak(200000, '2026-11-25');
    updatePeak(190000, '2026-11-25');
    const fillReservation = reserveDailyOrder('2026-11-25', { symbol: 'QQQ', side: 'BUY', now: Date.parse('2026-11-25T15:00:00Z') });
    persistStore();
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'runtime_state.json'), 'utf8'));
    assert.equal(saved.peakValue, 200000);
    assert.equal(saved.positions[0].qty, 5);
    assert.equal(saved.positions[0].partialTpDone, true);
    assert.equal(saved.dailyOrderReservations['2026-11-25'][0].id, fillReservation.id);
    dropPosition('QQQ261127C00600000');
    persistStore();
    const cleared = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'runtime_state.json'), 'utf8'));
    assert.deepEqual(cleared.positions, []);
  } finally {
    process.chdir(originalCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
