import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateDailyFillLimit,
  withDailyFillLock,
  type BrokerOrderRecord,
} from '../src/lib/risk/daily-fill-limit.ts';
import type { DailyOrderReservation } from '../src/lib/store.ts';
import { getEtDayBounds } from '../src/lib/utils/timezone.ts';

const DAY = '2026-11-25';

function filled(id: string, cumQty = '1', status: number = 4): BrokerOrderRecord {
  return { order_id: id, cum_qty: cumQty, status, create_time: '1795600000000000' };
}

function reservation(id: string, overrides: Partial<DailyOrderReservation> = {}): DailyOrderReservation {
  return { id, reservedAt: Date.parse('2026-11-25T15:00:00Z'), state: 'RESERVED', ...overrides };
}

test('daily fill cap counts distinct filled order IDs and ignores unfilled cancellations', () => {
  const orders = [
    ...Array.from({ length: 199 }, (_, i) => filled(`F${i}`)),
    filled('PARTIAL', '3', 7),
    filled('CANCELLED', '0', 5),
    filled('F0'), // duplicate row must not count twice
  ];
  const out = evaluateDailyFillLimit(DAY, orders, [], 200);
  assert.equal(out.historyOrders, 201);
  assert.equal(out.brokerFilledOrders, 200);
  assert.equal(out.totalCommitted, 200);
  assert.equal(out.remaining, 0);
  assert.equal(out.allowed, false);
});

test('199 filled orders leave exactly one hard-cap slot', () => {
  const out = evaluateDailyFillLimit(DAY, Array.from({ length: 199 }, (_, i) => filled(`F${i}`)), [], 200);
  assert.equal(out.totalCommitted, 199);
  assert.equal(out.remaining, 1);
  assert.equal(out.allowed, true);
});

test('local reservation covers broker-history lag and reconciles to one fill', () => {
  const broker = Array.from({ length: 199 }, (_, i) => filled(`F${i}`));
  const pending = reservation('local-1', { orderId: 'NEW1', state: 'SUBMITTED' });
  const lagged = evaluateDailyFillLimit(DAY, broker, [pending], 200);
  assert.equal(lagged.totalCommitted, 200);
  assert.equal(lagged.reservedOrders, 1);
  assert.equal(lagged.allowed, false);

  const visible = evaluateDailyFillLimit(DAY, [...broker, filled('NEW1')], [pending], 200);
  assert.equal(visible.totalCommitted, 200);
  assert.equal(visible.reservedOrders, 0);
  assert.equal(visible.reservations[0].state, 'FILLED');
});

test('cancelled zero-fill local order releases its conservative reservation', () => {
  const broker = Array.from({ length: 199 }, (_, i) => filled(`F${i}`));
  const pending = reservation('local-1', { orderId: 'CANCEL1', state: 'SUBMITTED' });
  const out = evaluateDailyFillLimit(DAY, [...broker, filled('CANCEL1', '0', 5)], [pending], 200);
  assert.equal(out.totalCommitted, 199);
  assert.equal(out.reservedOrders, 0);
  assert.equal(out.reservations[0].state, 'RELEASED');
  assert.equal(out.allowed, true);
});

test('previously confirmed local fill still counts if history is temporarily incomplete', () => {
  const broker = Array.from({ length: 199 }, (_, i) => filled(`F${i}`));
  const confirmed = reservation('local-1', { orderId: 'NEW1', state: 'FILLED' });
  const out = evaluateDailyFillLimit(DAY, broker, [confirmed], 200);
  assert.equal(out.totalCommitted, 200);
  assert.equal(out.allowed, false);
});

test('daily fill lock serializes concurrent submissions', async () => {
  let active = 0;
  let maxActive = 0;
  await Promise.all(Array.from({ length: 5 }, () => withDailyFillLock(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
  })));
  assert.equal(maxActive, 1);
});

test('ET day bounds handle standard time and both DST transitions', () => {
  const standard = getEtDayBounds(new Date('2026-11-25T12:00:00Z'));
  assert.equal(standard.dayET, DAY);
  assert.equal(new Date(standard.startMs).toISOString(), '2026-11-25T05:00:00.000Z');
  assert.equal(new Date(standard.endMs).toISOString(), '2026-11-26T05:00:00.000Z');

  const spring = getEtDayBounds(new Date('2026-03-08T12:00:00Z'));
  assert.equal(spring.endMs - spring.startMs, 23 * 60 * 60_000);
  assert.equal(new Date(spring.startMs).toISOString(), '2026-03-08T05:00:00.000Z');
  assert.equal(new Date(spring.endMs).toISOString(), '2026-03-09T04:00:00.000Z');

  const fall = getEtDayBounds(new Date('2026-11-01T12:00:00Z'));
  assert.equal(fall.endMs - fall.startMs, 25 * 60 * 60_000);
  assert.equal(new Date(fall.startMs).toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(new Date(fall.endMs).toISOString(), '2026-11-02T05:00:00.000Z');
});
