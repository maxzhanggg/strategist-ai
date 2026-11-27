import { getMoomooClient } from '../moomoo/client.ts';
import {
  listDailyOrderReservations,
  replaceDailyOrderReservations,
  reserveDailyOrder,
  updateDailyOrderReservation,
  type DailyOrderReservation,
} from '../store.ts';
import { getEtDayBounds } from '../utils/timezone.ts';
import { TRADING_POLICY } from './position-plan.ts';

export interface BrokerOrderRecord {
  order_id?: string | number;
  orderId?: string | number;
  id?: string | number;
  cum_qty?: string | number;
  filled_qty?: string | number;
  status?: string | number;
  create_time?: string | number;
  [key: string]: unknown;
}

export interface DailyFillEvaluation {
  dayET: string;
  cap: number;
  historyOrders: number;
  brokerFilledOrders: number;
  reservedOrders: number;
  totalCommitted: number;
  remaining: number;
  allowed: boolean;
  reservations: DailyOrderReservation[];
}

export interface DailyFillStatus extends DailyFillEvaluation {
  checkedAt: string;
  countRule: 'DISTINCT_ORDER_ID_WITH_CUMULATIVE_QTY_GT_ZERO';
  source: 'BROKER_HISTORY_PLUS_CONSERVATIVE_LOCAL_RESERVATIONS';
}

function orderId(order: BrokerOrderRecord, index: number): string {
  return String(order.order_id ?? order.orderId ?? order.id ?? `__missing_order_id_${index}`);
}

function filledQuantity(order: BrokerOrderRecord): number {
  const value = Number(order.cum_qty ?? order.filled_qty ?? 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * One order counts once when cumulative quantity is positive. Partial fills
 * count once; cancelled/rejected orders with zero quantity do not count.
 * Local reservations cover broker-history lag and uncertain submissions.
 */
export function evaluateDailyFillLimit(
  dayET: string,
  orders: BrokerOrderRecord[],
  reservations: DailyOrderReservation[],
  cap = TRADING_POLICY.sizing.official_daily_fill_order_cap,
): DailyFillEvaluation {
  const uniqueOrders = new Map<string, BrokerOrderRecord>();
  orders.forEach((order, index) => uniqueOrders.set(orderId(order, index), order));

  const brokerFilledIds = new Set<string>();
  for (const [id, order] of uniqueOrders) {
    if (filledQuantity(order) > 0) brokerFilledIds.add(id);
  }

  const committedIds = new Set(brokerFilledIds);
  const reconciled = reservations.map((reservation) => {
    if (reservation.state === 'RELEASED') return { ...reservation };

    const brokerOrder = reservation.orderId ? uniqueOrders.get(reservation.orderId) : undefined;
    if (reservation.orderId && brokerFilledIds.has(reservation.orderId)) {
      committedIds.add(reservation.orderId);
      return { ...reservation, state: 'FILLED' as const };
    }
    if (reservation.state === 'FILLED') {
      committedIds.add(reservation.orderId || reservation.id);
      return reservation;
    }
    if (brokerOrder && filledQuantity(brokerOrder) === 0 && Number(brokerOrder.status) === 5) {
      return { ...reservation, state: 'RELEASED' as const };
    }

    // Open zero-fill orders, missing history rows and uncertain submissions
    // conservatively reserve a slot until broker history resolves them.
    committedIds.add(reservation.orderId || reservation.id);
    return reservation;
  });

  const totalCommitted = committedIds.size;
  const reservedOrders = reconciled.filter((r) => r.state !== 'RELEASED' && r.state !== 'FILLED').length;
  return {
    dayET,
    cap,
    historyOrders: uniqueOrders.size,
    brokerFilledOrders: brokerFilledIds.size,
    reservedOrders,
    totalCommitted,
    remaining: Math.max(0, cap - totalCommitted),
    allowed: totalCommitted < cap,
    reservations: reconciled,
  };
}

let lockTail: Promise<void> = Promise.resolve();

/** Serialize all broker submissions so two clicks cannot consume the same final slot. */
export function withDailyFillLock<T>(task: () => Promise<T>): Promise<T> {
  const result = lockTail.then(task, task);
  lockTail = result.then(() => undefined, () => undefined);
  return result;
}

export async function getDailyFillStatus(now = Date.now()): Promise<DailyFillStatus> {
  const bounds = getEtDayBounds(new Date(now));
  let orders: BrokerOrderRecord[];
  try {
    orders = await getMoomooClient().getSimOrderHistory(bounds.startUs, bounds.endUs);
  } catch (error: any) {
    throw new Error(`Daily ${TRADING_POLICY.sizing.official_daily_fill_order_cap}-filled-order limit could not be verified; new orders are blocked. ${error?.message || 'Broker history unavailable'}`);
  }

  const evaluation = evaluateDailyFillLimit(
    bounds.dayET,
    orders,
    listDailyOrderReservations(bounds.dayET),
  );
  const previous = listDailyOrderReservations(bounds.dayET);
  if (JSON.stringify(previous) !== JSON.stringify(evaluation.reservations)) {
    replaceDailyOrderReservations(bounds.dayET, evaluation.reservations);
  }

  return {
    ...evaluation,
    checkedAt: new Date(now).toISOString(),
    countRule: 'DISTINCT_ORDER_ID_WITH_CUMULATIVE_QTY_GT_ZERO',
    source: 'BROKER_HISTORY_PLUS_CONSERVATIVE_LOCAL_RESERVATIONS',
  };
}

/** Must be called inside withDailyFillLock immediately before a broker write. */
export async function reserveDailyFillSlot(meta: { symbol?: string; side?: 'BUY' | 'SELL'; now?: number } = {}) {
  const now = meta.now ?? Date.now();
  const status = await getDailyFillStatus(now);
  if (!status.allowed) {
    throw new Error(`Daily filled-order limit reached (${status.totalCommitted}/${status.cap}). No further orders can be submitted on ${status.dayET} ET.`);
  }
  const reservation = reserveDailyOrder(status.dayET, { ...meta, now });
  return {
    status,
    reservation,
    remainingAfterReservation: Math.max(0, status.remaining - 1),
  };
}

export function markDailyOrderSubmitted(dayET: string, reservationId: string, orderId?: string) {
  return updateDailyOrderReservation(dayET, reservationId, {
    state: 'SUBMITTED',
    orderId: orderId || undefined,
  });
}
