/**
 * Server-side runtime store (globalThis singleton, survives HMR).
 * Position lifecycle, daily peak and thesis episodes are persisted so a restart
 * does not reset holding time, MFE/MAE, partial-TP state, aggregate episode
 * risk, stop counts or cooldowns.
 */
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { TRADING_POLICY, isOptionSymbol } from './risk/position-plan.ts';
import {
  applyEpisodePositionChange,
  assessEpisodeRisk,
  createEpisode,
  makeEpisodeKey,
  normalizeThesisKey,
  type EpisodeChangeContext,
  type EpisodeIdentity,
  type EpisodeRiskAssessment,
  type EpisodeState,
} from './risk/episode.ts';

const STATE_PATH = path.join(process.cwd(), 'data', 'runtime_state.json');

export interface TrackedPosition {
  symbol: string;
  qty: number;
  entryPrice: number;
  firstSeen: number;
  mfePct: number;
  maePct: number;
  mfeTime: number | null;
  maeTime: number | null;
  lastPrice: number;
  runnerActive: boolean;
  runnerPeakPct: number;
  partialTpDone: boolean;
  partialTpDue: boolean;
  episodeKey: string;
  thesisKey: string;
  side: 'LONG' | 'SHORT';
  instrumentType: 'STOCK' | 'OPTION';
  multiplier: number;
  stopLossPct: number | null;
  thesisStop: number | null;
  riskLevel: 'NORMAL' | 'ALERT';
}

export interface PositionIntent {
  symbol: string;
  side: 'LONG' | 'SHORT';
  thesisKey?: string;
  primaryStop?: string;
  instrumentType: 'STOCK' | 'OPTION';
  reason?: string;
  eventId?: string;
  forceStop?: boolean;
  isExit?: boolean;
  createdAt: number;
}

export interface PendingOrder {
  id: string;
  params: {
    symbol: string;
    action: 'BUY' | 'SELL';
    quantity: number;
    orderType: 'MARKET' | 'LIMIT';
    price?: number;
    reason?: string;
    extended?: boolean;
    thesisKey?: string;
  };
  createdAt: number;
  estimatedValue: number;
  warnings: string[];
  plan?: any;
  planFingerprint?: string;
  planAt?: number;
  observedNav?: number;
  observedQuantity?: number;
  projectedQuantity?: number;
  thesisKey?: string;
  episodeKey?: string;
  episodeRisk?: EpisodeRiskAssessment;
}

/**
 * Conservative local reservation for the official daily filled-order cap.
 * A reservation remains until broker history proves the order filled or was
 * cancelled without a fill. This covers history lag and uncertain submissions.
 */
export interface DailyOrderReservation {
  id: string;
  orderId?: string;
  reservedAt: number;
  state: 'RESERVED' | 'SUBMITTED' | 'FILLED' | 'RELEASED';
  symbol?: string;
  side?: 'BUY' | 'SELL';
}

export interface TrackPositionMeta {
  now?: number;
  dayET?: string;
  thesisKey?: string;
  primaryStop?: string;
  instrumentType?: 'STOCK' | 'OPTION';
  stopLossPct?: number;
  thesisStop?: number;
  riskLevel?: 'NORMAL' | 'ALERT';
  forceStop?: boolean;
  reason?: string;
}

interface Store {
  peakValue: number;
  peakDate: string;
  positions: Map<string, TrackedPosition>;
  episodes: Map<string, EpisodeState>;
  positionIntents: Map<string, PositionIntent>;
  pending: Map<string, PendingOrder>;
  dailyOrderReservations: Record<string, DailyOrderReservation[]>;
  lastNews: { at: number; items: any[] };
  quantCache: { at: number; data: any };
}

const g = globalThis as any;
if (!g.__tdStore) {
  g.__tdStore = {
    peakValue: 0,
    peakDate: '',
    positions: new Map(),
    episodes: new Map(),
    positionIntents: new Map(),
    pending: new Map(),
    dailyOrderReservations: {},
    lastNews: { at: 0, items: [] },
    quantCache: { at: 0, data: null },
  } as Store;
}
export const store: Store = g.__tdStore;
store.episodes ||= new Map();
store.positionIntents ||= new Map();
store.dailyOrderReservations ||= {};

function marketDateET(timestamp: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(timestamp));
}

function defaultIdentity(symbol: string, qty: number, timestamp: number, thesisKey?: string, primaryStop?: string): EpisodeIdentity {
  const instrumentType = isOptionSymbol(symbol) ? 'OPTION' : 'STOCK';
  return {
    account: TRADING_POLICY.account_id,
    symbol,
    side: qty < 0 ? 'SHORT' : 'LONG',
    dayET: marketDateET(timestamp),
    thesisKey,
    primaryStop,
    instrumentType,
  };
}

function hydrateStore() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));
    if (Array.isArray(raw.positions)) {
      store.positions = new Map(raw.positions
        .filter((p: any) => p && typeof p.symbol === 'string' && Number.isFinite(p.qty) && p.qty !== 0)
        .map((p: any) => {
          const firstSeen = Number(p.firstSeen) || Date.now();
          const identity = defaultIdentity(p.symbol.replace(/^US\./, ''), p.qty, firstSeen, p.thesisKey, p.thesisStop);
          const symbol = identity.symbol;
          const instrumentType = p.instrumentType || identity.instrumentType;
          return [symbol, {
            ...p,
            symbol,
            firstSeen,
            mfePct: Number(p.mfePct) || 0,
            maePct: Number(p.maePct) || 0,
            mfeTime: Number(p.mfeTime) || null,
            maeTime: Number(p.maeTime) || null,
            lastPrice: Number(p.lastPrice) || 0,
            runnerActive: Boolean(p.runnerActive),
            runnerPeakPct: Number(p.runnerPeakPct) || 0,
            partialTpDone: Boolean(p.partialTpDone),
            partialTpDue: Boolean(p.partialTpDue),
            thesisKey: normalizeThesisKey(identity),
            episodeKey: p.episodeKey || makeEpisodeKey(identity),
            side: p.side || identity.side,
            instrumentType,
            multiplier: Number(p.multiplier) || (instrumentType === 'OPTION' ? TRADING_POLICY.option.multiplier : 1),
            stopLossPct: Number(p.stopLossPct) || null,
            thesisStop: Number(p.thesisStop) || null,
            riskLevel: p.riskLevel === 'ALERT' ? 'ALERT' : 'NORMAL',
          }];
        }));
    }
    if (Array.isArray(raw.episodes)) {
      store.episodes = new Map(raw.episodes
        .filter((e: any) => e && typeof e.key === 'string' && typeof e.symbol === 'string')
        .map((e: any) => [e.key, {
          ...e,
          currentQty: Number(e.currentQty) || 0,
          currentNotional: Number(e.currentNotional) || 0,
          cumulativeEntryQty: Number(e.cumulativeEntryQty) || 0,
          cumulativeEntryNotional: Number(e.cumulativeEntryNotional) || 0,
          realizedPnl: Number(e.realizedPnl) || 0,
          realizedLoss: Number.isFinite(Number(e.realizedLoss)) ? Number(e.realizedLoss) : Math.max(0, -(Number(e.realizedPnl) || 0)),
          unrealizedPnl: Number(e.unrealizedPnl) || 0,
          stopCount: Number(e.stopCount) || 0,
          stopEventIds: Array.isArray(e.stopEventIds) ? e.stopEventIds.filter((id: any) => typeof id === 'string').slice(-100) : [],
          entryCount: Number(e.entryCount) || 0,
          exitCount: Number(e.exitCount) || 0,
          cooldownUntil: Number(e.cooldownUntil) || null,
          lastEntryAt: Number(e.lastEntryAt) || null,
          lastExitAt: Number(e.lastExitAt) || null,
          lastStopAt: Number(e.lastStopAt) || null,
          lastUpdateAt: Number(e.lastUpdateAt) || Date.now(),
        }]));
    }
    if (Array.isArray(raw.positionIntents)) {
      store.positionIntents = new Map(raw.positionIntents
        .filter((i: any) => i && typeof i.symbol === 'string')
        .map((i: any) => [i.symbol, i]));
    }
    if (raw.dailyOrderReservations && typeof raw.dailyOrderReservations === 'object') {
      store.dailyOrderReservations = {};
      for (const [day, rows] of Object.entries(raw.dailyOrderReservations)) {
        if (!Array.isArray(rows)) continue;
        store.dailyOrderReservations[day] = rows
          .filter((r: any) => r && typeof r.id === 'string' && Number.isFinite(Number(r.reservedAt)))
          .map((r: any) => ({
            id: r.id,
            orderId: typeof r.orderId === 'string' && r.orderId ? r.orderId : undefined,
            reservedAt: Number(r.reservedAt),
            state: ['RESERVED', 'SUBMITTED', 'FILLED', 'RELEASED'].includes(r.state) ? r.state : 'RESERVED',
            symbol: typeof r.symbol === 'string' ? r.symbol : undefined,
            side: r.side === 'BUY' || r.side === 'SELL' ? r.side : undefined,
          }));
      }
    }
    if (Number.isFinite(raw.peakValue) && raw.peakValue > 0) store.peakValue = raw.peakValue;
    if (typeof raw.peakDate === 'string') store.peakDate = raw.peakDate;
  } catch { /* first run or corrupt state: start safely */ }
}
hydrateStore();

export function persistStore() {
  try {
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    const payload = {
      savedAt: new Date().toISOString(),
      peakValue: store.peakValue,
      peakDate: store.peakDate,
      positions: Array.from(store.positions.values()),
      episodes: Array.from(store.episodes.values()),
      positionIntents: Array.from(store.positionIntents.values()),
      dailyOrderReservations: store.dailyOrderReservations,
    };
    const tmp = `${STATE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload));
    fs.renameSync(tmp, STATE_PATH);
  } catch (e) {
    console.error('runtime state persist failed', e);
  }
}

export function updatePeak(accountValue: number, dateET: string) {
  if (!(accountValue > 0) || !dateET) return;
  if (store.peakDate !== dateET) {
    store.peakDate = dateET;
    store.peakValue = accountValue;
    return;
  }
  if (accountValue > store.peakValue) store.peakValue = accountValue;
}

export function registerPositionIntent(intent: Omit<PositionIntent, 'createdAt'> & { createdAt?: number }) {
  const now = intent.createdAt || Date.now();
  store.positionIntents.set(intent.symbol, { ...intent, createdAt: now });
  persistStore();
}

function getPositionIntent(symbol: string, qty: number): PositionIntent | null {
  const intent = store.positionIntents.get(symbol);
  if (!intent) return null;
  const expectedSign = intent.side === 'SHORT' ? -1 : 1;
  if (qty !== 0 && Math.sign(qty) !== expectedSign) return null;
  if (Date.now() - intent.createdAt > 10 * 60_000) {
    store.positionIntents.delete(symbol);
    return null;
  }
  return intent;
}

function makeTrackedPosition(symbol: string, qty: number, entryPrice: number, currentPrice: number, meta: TrackPositionMeta, now: number): TrackedPosition {
  const intent = getPositionIntent(symbol, qty);
  const instrumentType = meta.instrumentType || intent?.instrumentType || (isOptionSymbol(symbol) ? 'OPTION' : 'STOCK');
  const side = qty < 0 ? 'SHORT' : 'LONG';
  const identity: EpisodeIdentity = {
    account: TRADING_POLICY.account_id,
    symbol,
    side,
    dayET: meta.dayET || marketDateET(now),
    thesisKey: meta.thesisKey || intent?.thesisKey,
    primaryStop: meta.primaryStop || intent?.primaryStop,
    instrumentType,
  };
  return {
    symbol, qty, entryPrice, firstSeen: now,
    mfePct: 0, maePct: 0, mfeTime: null, maeTime: null,
    lastPrice: currentPrice, runnerActive: false, runnerPeakPct: 0,
    partialTpDone: false, partialTpDue: false,
    episodeKey: makeEpisodeKey(identity),
    thesisKey: normalizeThesisKey(identity),
    side, instrumentType,
    multiplier: instrumentType === 'OPTION' ? TRADING_POLICY.option.multiplier : 1,
    stopLossPct: meta.stopLossPct ?? null,
    thesisStop: meta.thesisStop ?? null,
    riskLevel: meta.riskLevel || 'NORMAL',
  };
}

function changeContext(t: TrackedPosition, entryPrice: number, currentPrice: number, meta: TrackPositionMeta, now: number, intent: PositionIntent | null = null): EpisodeChangeContext {
  return {
    multiplier: t.multiplier,
    previousEntryPrice: t.entryPrice,
    nextEntryPrice: entryPrice,
    currentPrice,
    stopLossPct: meta.stopLossPct ?? t.stopLossPct ?? undefined,
    riskLevel: meta.riskLevel || t.riskLevel,
    forceStop: meta.forceStop ?? intent?.forceStop,
    reason: meta.reason || intent?.reason,
    stopEventId: intent?.isExit ? intent.eventId : undefined,
    now,
  };
}

export function trackPosition(symbol: string, qty: number, entryPrice: number, currentPrice: number, meta: TrackPositionMeta = {}): TrackedPosition {
  const now = meta.now ?? Date.now();
  let t = store.positions.get(symbol);
  let previousQty = t?.qty || 0;
  if (!t && qty !== 0) {
    t = makeTrackedPosition(symbol, qty, entryPrice, currentPrice, meta, now);
    previousQty = 0;
    store.positions.set(symbol, t);
  }
  if (!t) throw new Error('Cannot track a position that has not been observed');
  const intent = getPositionIntent(symbol, qty);

  const flipsDirection = qty !== 0 && Math.sign(t.qty) !== Math.sign(qty);
  if (flipsDirection) {
    // A direct broker flip first realizes the old inventory; its episode history remains.
    const oldEpisode = store.episodes.get(t.episodeKey) || createEpisode(defaultIdentity(symbol, t.qty, t.firstSeen, t.thesisKey), t.firstSeen);
    store.episodes.set(t.episodeKey, applyEpisodePositionChange(oldEpisode, t.qty, 0, changeContext(t, entryPrice, currentPrice, meta, now, intent)));
    t = makeTrackedPosition(symbol, qty, entryPrice, currentPrice, meta, now);
    previousQty = 0;
    store.positions.set(symbol, t);
  }

  if (qty === 0 && t.partialTpDue) {
    t.partialTpDone = true;
    t.partialTpDue = false;
  } else if (t.partialTpDue && Math.sign(qty) === Math.sign(t.qty) && Math.abs(qty) < Math.abs(t.qty)) {
    t.partialTpDone = true;
    t.partialTpDue = false;
  }

  const identity = defaultIdentity(symbol, qty || t.qty, now, t.thesisKey, meta.primaryStop);
  identity.dayET = store.episodes.get(t.episodeKey)?.dayET || marketDateET(t.firstSeen);
  identity.side = t.side;
  identity.instrumentType = t.instrumentType;
  const episode = store.episodes.get(t.episodeKey)
    || createEpisode({ ...identity, thesisKey: t.thesisKey }, now);
  const updatedEpisode = applyEpisodePositionChange(episode, previousQty, qty, changeContext(t, entryPrice, currentPrice, meta, now, intent));
  store.episodes.set(updatedEpisode.key, updatedEpisode);
  if (qty === 0 || flipsDirection) store.positionIntents.delete(symbol);

  t.qty = qty;
  t.entryPrice = entryPrice;
  t.lastPrice = currentPrice;
  t.stopLossPct = meta.stopLossPct ?? t.stopLossPct;
  t.thesisStop = meta.thesisStop ?? t.thesisStop;
  t.riskLevel = meta.riskLevel || t.riskLevel;
  const sign = qty >= 0 ? 1 : -1;
  const retPct = entryPrice > 0 ? sign * (currentPrice - entryPrice) / entryPrice * 100 : 0;
  if (qty !== 0) {
    if (retPct > t.mfePct) { t.mfePct = retPct; t.mfeTime = now; }
    if (retPct < t.maePct) { t.maePct = retPct; t.maeTime = now; }
    t.runnerPeakPct = Math.max(t.runnerPeakPct, retPct);
  }
  return t;
}

/** Removes live inventory only. Thesis aggregates and cooldown remain in store.episodes. */
export function dropPosition(symbol: string) {
  store.positions.delete(symbol);
}

export function setPositionRisk(symbol: string, risk: { riskLevel?: 'NORMAL' | 'ALERT'; stopLossPct?: number; thesisStop?: number }) {
  const t = store.positions.get(symbol);
  if (!t) return;
  if (risk.riskLevel) t.riskLevel = risk.riskLevel;
  if (risk.stopLossPct !== undefined) t.stopLossPct = risk.stopLossPct;
  if (risk.thesisStop !== undefined) t.thesisStop = risk.thesisStop;
}

export function getEpisode(key: string | null | undefined): EpisodeState | null {
  return key ? store.episodes.get(key) || null : null;
}

export function getPositionEpisode(symbol: string): EpisodeState | null {
  const tracked = store.positions.get(symbol);
  return tracked ? getEpisode(tracked.episodeKey) : null;
}

export function assessPositionEpisode(symbol: string, input: { nav: number; proposedNotional?: number; additionalEntryNotional?: number; now?: number }): EpisodeRiskAssessment {
  const tracked = store.positions.get(symbol);
  return assessEpisodeRisk(tracked ? getEpisode(tracked.episodeKey) : null, input);
}

export function assessEpisodeByIdentity(identity: EpisodeIdentity, input: { nav: number; proposedNotional?: number; additionalEntryNotional?: number; now?: number }): EpisodeRiskAssessment {
  return assessEpisodeRisk(getEpisode(makeEpisodeKey(identity)), input);
}

export function listEpisodes(): EpisodeState[] {
  return Array.from(store.episodes.values()).sort((a, b) => b.lastUpdateAt - a.lastUpdateAt);
}

export function createPending(
  params: PendingOrder['params'],
  estimatedValue: number,
  warnings: string[],
  metadata: Pick<PendingOrder, 'plan' | 'planFingerprint' | 'planAt' | 'observedNav' | 'observedQuantity' | 'projectedQuantity' | 'thesisKey' | 'episodeKey' | 'episodeRisk'> = {},
): PendingOrder {
  const p: PendingOrder = { id: randomUUID(), params, createdAt: Date.now(), estimatedValue, warnings, ...metadata };
  store.pending.set(p.id, p);
  for (const [id, old] of store.pending) {
    if (Date.now() - old.createdAt > 5 * 60 * 1000) store.pending.delete(id);
  }
  return p;
}

export function consumePending(id: string): PendingOrder | null {
  const p = store.pending.get(id);
  if (!p) return null;
  if (Date.now() - p.createdAt > 5 * 60 * 1000) {
    store.pending.delete(id);
    return null;
  }
  store.pending.delete(id);
  return p;
}

export function listDailyOrderReservations(dayET: string): DailyOrderReservation[] {
  return store.dailyOrderReservations[dayET] || [];
}

export function reserveDailyOrder(dayET: string, meta: { symbol?: string; side?: 'BUY' | 'SELL'; now?: number } = {}): DailyOrderReservation {
  const reservation: DailyOrderReservation = {
    id: randomUUID(),
    reservedAt: meta.now ?? Date.now(),
    state: 'RESERVED',
    symbol: meta.symbol,
    side: meta.side,
  };
  const rows = store.dailyOrderReservations[dayET] || [];
  rows.push(reservation);
  store.dailyOrderReservations[dayET] = rows;
  persistStore();
  return reservation;
}

export function updateDailyOrderReservation(
  dayET: string,
  id: string,
  patch: Partial<Pick<DailyOrderReservation, 'orderId' | 'state'>>,
): DailyOrderReservation | null {
  const rows = store.dailyOrderReservations[dayET] || [];
  const reservation = rows.find((r) => r.id === id);
  if (!reservation) return null;
  if (patch.orderId !== undefined) reservation.orderId = patch.orderId || undefined;
  if (patch.state !== undefined) reservation.state = patch.state;
  persistStore();
  return reservation;
}

export function replaceDailyOrderReservations(dayET: string, rows: DailyOrderReservation[]) {
  store.dailyOrderReservations[dayET] = rows;
  persistStore();
}
