import test from 'node:test';
import assert from 'node:assert/strict';
import {
  epochTimestampMs,
  getTimeToClose,
  isMarketOpen,
  isTradingDay,
  minutesSinceOpen,
  shouldTriggerForceClose,
} from '../src/lib/utils/timezone.ts';

test('Thanksgiving is CLOSED and does not produce a pre-market minute offset', () => {
  const now = new Date('2026-11-26T10:24:21.328Z'); // 05:24 ET
  const clock = getTimeToClose(now);
  assert.equal(clock.marketDateET, '2026-11-26');
  assert.equal(clock.phase, 'CLOSED');
  assert.equal(clock.totalSeconds, 0);
  assert.equal(isTradingDay(now), false);
  assert.equal(isMarketOpen(now), false);
  assert.equal(minutesSinceOpen(now), null);
});

test('a normal trading-day premarket keeps the real negative minute offset', () => {
  const now = new Date('2026-11-25T10:24:21.328Z'); // 05:24 ET
  assert.equal(getTimeToClose(now).phase, 'PREMARKET');
  assert.equal(minutesSinceOpen(now), -246);
});

test('early-close sessions move the forced-close window and cash close', () => {
  const review = new Date('2026-11-27T17:55:00Z'); // 12:55 ET
  const afterClose = new Date('2026-11-27T18:05:00Z'); // 13:05 ET
  assert.equal(getTimeToClose(review).phase, 'FORCE_CLOSE_WINDOW');
  assert.equal(shouldTriggerForceClose(review), true);
  assert.equal(getTimeToClose(afterClose).phase, 'AFTERHOURS');
});

test('epoch timestamp normalization handles seconds, milliseconds, microseconds and nanoseconds', () => {
  const expected = Date.parse('2026-11-23T21:00:00.000Z');
  assert.equal(epochTimestampMs(1795467600), expected);
  assert.equal(epochTimestampMs(1795467600000), expected);
  assert.equal(epochTimestampMs(1795467600000000), expected);
  assert.equal(epochTimestampMs(1795467600000000000), expected);
  assert.equal(new Date(epochTimestampMs(1795467600000)).toISOString(), '2026-11-23T21:00:00.000Z');
});

test('invalid epoch timestamps fail closed instead of rendering implausible years', () => {
  assert.equal(epochTimestampMs(''), 0);
  assert.equal(epochTimestampMs('not-a-date'), 0);
  assert.equal(epochTimestampMs(-1), 0);
});
