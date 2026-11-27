import { TRADING_POLICY } from './position-plan.ts';

export type EpisodeSide = 'LONG' | 'SHORT';
export type EpisodeStatus = 'OPEN' | 'FLAT' | 'COOLDOWN';

export interface EpisodeIdentity {
  account: string;
  symbol: string;
  side: EpisodeSide;
  dayET: string;
  thesisKey?: string;
  primaryStop?: string;
  instrumentType?: 'STOCK' | 'OPTION';
}

export interface EpisodeState {
  key: string;
  account: string;
  symbol: string;
  thesisKey: string;
  dayET: string;
  side: EpisodeSide;
  status: EpisodeStatus;
  currentQty: number;
  currentNotional: number;
  cumulativeEntryQty: number;
  cumulativeEntryNotional: number;
  realizedPnl: number;
  realizedLoss: number;
  unrealizedPnl: number;
  stopCount: number;
  stopEventIds: string[];
  entryCount: number;
  exitCount: number;
  openedAt: number;
  lastEntryAt: number | null;
  lastExitAt: number | null;
  lastStopAt: number | null;
  cooldownUntil: number | null;
  lastUpdateAt: number;
}

export interface EpisodeChangeContext {
  multiplier: number;
  previousEntryPrice: number;
  nextEntryPrice: number;
  currentPrice: number;
  stopLossPct?: number;
  riskLevel?: string;
  forceStop?: boolean;
  reason?: string;
  stopEventId?: string;
  now: number;
}

export interface EpisodeRiskInput {
  nav: number;
  proposedNotional?: number;
  additionalEntryNotional?: number;
  now?: number;
}

export interface EpisodeRiskAssessment {
  allowed: boolean;
  verdict: 'ALLOW' | 'VETO';
  reasons: string[];
  episodeKey: string | null;
  thesisKey: string | null;
  side: EpisodeSide | null;
  status: EpisodeStatus | null;
  currentQty: number;
  currentNotional: number;
  cumulativeEntryQty: number;
  cumulativeEntryNotional: number;
  realizedPnl: number;
  realizedLoss: number;
  stopCount: number;
  cooldownUntil: number | null;
  cooldownRemainingMs: number;
  projectedPositionNotional: number;
  projectedCumulativeEntryNotional: number;
  positionBudgetUsd: number;
  cumulativeEntryBudgetUsd: number;
  episodeLossBudgetUsd: number;
}

const EPSILON = 1e-9;
const STOP_REASON = /(^|[\s:_-])(stop|stoploss|sl|time[-_ ]?stop|thesis[-_ ]?stop|止损|止蝕|强平)([\s:_-]|$)/i;

export function normalizeThesisKey(identity: EpisodeIdentity): string {
  const supplied = identity.thesisKey?.trim();
  if (supplied) return supplied.slice(0, 120);
  const lane = identity.instrumentType === 'OPTION' || /\d{6}[CP]\d+/i.test(identity.symbol)
    ? 'OPTION_THESIS'
    : 'ETF_SCALP';
  return `${identity.side}:${identity.primaryStop || lane}`;
}

export function makeEpisodeKey(identity: EpisodeIdentity): string {
  const thesisKey = normalizeThesisKey(identity);
  return [identity.account, identity.symbol, identity.dayET, thesisKey]
    .map((part) => encodeURIComponent(String(part)))
    .join('|');
}

export function createEpisode(identity: EpisodeIdentity, now: number): EpisodeState {
  return {
    key: makeEpisodeKey(identity),
    account: identity.account,
    symbol: identity.symbol,
    thesisKey: normalizeThesisKey(identity),
    dayET: identity.dayET,
    side: identity.side,
    status: 'FLAT',
    currentQty: 0,
    currentNotional: 0,
    cumulativeEntryQty: 0,
    cumulativeEntryNotional: 0,
    realizedPnl: 0,
    realizedLoss: 0,
    unrealizedPnl: 0,
    stopCount: 0,
    stopEventIds: [],
    entryCount: 0,
    exitCount: 0,
    openedAt: now,
    lastEntryAt: null,
    lastExitAt: null,
    lastStopAt: null,
    cooldownUntil: null,
    lastUpdateAt: now,
  };
}

function statusFor(episode: EpisodeState, now: number): EpisodeStatus {
  if (episode.currentQty !== 0) return 'OPEN';
  if (episode.stopCount >= 2 && episode.cooldownUntil && now < episode.cooldownUntil) return 'COOLDOWN';
  return 'FLAT';
}

/**
 * Applies a broker position snapshot to a stable thesis episode. Inventory can
 * return to zero without deleting the episode, its aggregates, or its cooldown.
 */
export function applyEpisodePositionChange(
  episode: EpisodeState,
  previousQty: number,
  nextQty: number,
  ctx: EpisodeChangeContext,
): EpisodeState {
  const now = ctx.now;
  const previousSide = Math.sign(previousQty);
  const nextSide = Math.sign(nextQty);
  const direction = episode.side === 'SHORT' ? -1 : 1;
  const addedQty = previousSide === nextSide ? Math.max(0, Math.abs(nextQty) - Math.abs(previousQty)) : Math.abs(nextQty);
  const closedQty = previousSide !== 0 && nextSide === 0
    ? Math.abs(previousQty)
    : previousSide === nextSide
      ? Math.max(0, Math.abs(previousQty) - Math.abs(nextQty))
      : Math.min(Math.abs(previousQty), Math.abs(nextQty));

  const updated: EpisodeState = { ...episode, lastUpdateAt: now };
  if (addedQty > EPSILON) {
    // Broker snapshots often report the new average cost. Recover the incremental
    // fill price so repeated additions do not compound the average into notional.
    const previousAbs = Math.abs(previousQty);
    const nextAbs = Math.abs(nextQty);
    const derivedFillPrice = previousSide === nextSide && previousAbs > EPSILON
      && ctx.nextEntryPrice > 0 && ctx.previousEntryPrice > 0
      ? (nextAbs * ctx.nextEntryPrice - previousAbs * ctx.previousEntryPrice) / addedQty
      : ctx.nextEntryPrice;
    const fillPrice = derivedFillPrice > 0 ? derivedFillPrice : ctx.nextEntryPrice;
    updated.cumulativeEntryQty += addedQty;
    updated.cumulativeEntryNotional += addedQty * fillPrice * ctx.multiplier;
    updated.entryCount += 1;
    updated.lastEntryAt = now;
    if (episode.currentQty === 0) updated.openedAt = now;
  }
  if (closedQty > EPSILON) {
    const exitPrice = ctx.currentPrice > 0 ? ctx.currentPrice : ctx.previousEntryPrice;
    const pnl = closedQty * (exitPrice - ctx.previousEntryPrice) * ctx.multiplier * direction;
    const returnPct = ctx.previousEntryPrice > 0
      ? (exitPrice - ctx.previousEntryPrice) / ctx.previousEntryPrice * 100 * direction
      : 0;
    updated.realizedPnl += pnl;
    updated.realizedLoss += Math.max(0, -pnl);
    updated.exitCount += 1;
    updated.lastExitAt = now;

    const threshold = ctx.stopLossPct && ctx.stopLossPct > 0 ? ctx.stopLossPct : undefined;
    const isStop = Boolean(
      ctx.forceStop
      || STOP_REASON.test(ctx.reason || '')
      || ctx.riskLevel === 'ALERT'
      || (threshold !== undefined && returnPct <= -threshold + 0.05),
    );
    if (isStop) {
      const eventIds = updated.stopEventIds || [];
      const duplicate = Boolean(ctx.stopEventId && eventIds.includes(ctx.stopEventId));
      if (!duplicate) {
        updated.stopCount += 1;
        updated.lastStopAt = now;
        if (ctx.stopEventId) updated.stopEventIds = [...eventIds, ctx.stopEventId].slice(-100);
        if (updated.stopCount >= 2) {
          updated.cooldownUntil = now + TRADING_POLICY.risk.cooldown_after_2_stops_min * 60_000;
        }
      }
    }
  }

  updated.currentQty = nextQty;
  updated.currentNotional = Math.abs(nextQty) * (ctx.currentPrice > 0 ? ctx.currentPrice : ctx.nextEntryPrice) * ctx.multiplier;
  updated.unrealizedPnl = Math.abs(nextQty) * (ctx.currentPrice - ctx.nextEntryPrice) * ctx.multiplier * direction;
  updated.status = statusFor(updated, now);
  return updated;
}

export function isEpisodeEntry(existingQty: number, action: 'BUY' | 'SELL', quantity: number): boolean {
  const actionSide = action === 'BUY' ? 1 : -1;
  const projected = existingQty + actionSide * quantity;
  if (existingQty === 0) return true;
  if (Math.sign(existingQty) === actionSide) return Math.abs(projected) > Math.abs(existingQty) + EPSILON;
  return Math.sign(projected) === actionSide;
}

export function assessEpisodeRisk(episode: EpisodeState | null | undefined, input: EpisodeRiskInput): EpisodeRiskAssessment {
  const now = input.now ?? Date.now();
  const nav = Math.max(0, input.nav);
  const proposedNotional = Math.max(0, input.proposedNotional || 0);
  const additionalEntryNotional = Math.max(0, input.additionalEntryNotional ?? proposedNotional);
  const currentNotional = episode?.currentNotional || 0;
  const projectedPositionNotional = Math.max(currentNotional, proposedNotional);
  const projectedCumulativeEntryNotional = (episode?.cumulativeEntryNotional || 0) + additionalEntryNotional;
  const positionBudgetUsd = nav * TRADING_POLICY.sizing.max_position_pct / 100;
  const cumulativeEntryBudgetUsd = nav * TRADING_POLICY.risk.episode_cumulative_entry_pct_nav / 100;
  const episodeLossBudgetUsd = nav * TRADING_POLICY.risk.episode_loss_pct_nav / 100;
  const realizedLoss = Math.max(0, episode?.realizedLoss ?? Math.max(0, -(episode?.realizedPnl || 0)));
  const cooldownUntil = episode?.cooldownUntil || null;
  const cooldownRemainingMs = cooldownUntil ? Math.max(0, cooldownUntil - now) : 0;
  const reasons: string[] = [];

  if (episode?.stopCount && episode.stopCount >= 2 && cooldownRemainingMs > 0) {
    reasons.push(`Episode cooldown is active for ${Math.ceil(cooldownRemainingMs / 1000)}s after ${episode.stopCount} stops`);
  }
  if (nav <= 0) reasons.push('NAV is unavailable; episode risk cannot be approved');
  if (projectedPositionNotional > positionBudgetUsd + EPSILON) {
    reasons.push(`Projected episode position $${projectedPositionNotional.toFixed(0)} exceeds the $${positionBudgetUsd.toFixed(0)} (${TRADING_POLICY.sizing.max_position_pct}% NAV) budget`);
  }
  if (projectedCumulativeEntryNotional > cumulativeEntryBudgetUsd + EPSILON) {
    reasons.push(`Cumulative episode entries $${projectedCumulativeEntryNotional.toFixed(0)} exceed the $${cumulativeEntryBudgetUsd.toFixed(0)} (${TRADING_POLICY.risk.episode_cumulative_entry_pct_nav}% NAV) budget`);
  }
  if (realizedLoss >= episodeLossBudgetUsd - EPSILON && episodeLossBudgetUsd > 0) {
    reasons.push(`Episode realized loss $${realizedLoss.toFixed(0)} has reached the $${episodeLossBudgetUsd.toFixed(0)} (${TRADING_POLICY.risk.episode_loss_pct_nav}% NAV) budget`);
  }

  return {
    allowed: reasons.length === 0,
    verdict: reasons.length === 0 ? 'ALLOW' : 'VETO',
    reasons,
    episodeKey: episode?.key || null,
    thesisKey: episode?.thesisKey || null,
    side: episode?.side || null,
    status: episode?.status || null,
    currentQty: episode?.currentQty || 0,
    currentNotional,
    cumulativeEntryQty: episode?.cumulativeEntryQty || 0,
    cumulativeEntryNotional: episode?.cumulativeEntryNotional || 0,
    realizedPnl: episode?.realizedPnl || 0,
    realizedLoss,
    stopCount: episode?.stopCount || 0,
    cooldownUntil,
    cooldownRemainingMs,
    projectedPositionNotional,
    projectedCumulativeEntryNotional,
    positionBudgetUsd,
    cumulativeEntryBudgetUsd,
    episodeLossBudgetUsd,
  };
}
