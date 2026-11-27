/**
 * Direct order executor — TWO-STEP manual confirmation gate.
 * previewOrder() creates a single-use, account/position-bound risk plan.
 * executeOrder() revalidates that plan, then submits only after user confirmation.
 * Competition account 5857187 only. No automatic order path exists here.
 */
import fs from 'fs';
import path from 'path';
import { getMoomooClient, ACCOUNT_ID, normalizeSymbol as normalizeBrokerSymbol } from './client';
import { createPending, consumePending, registerPositionIntent, store } from '../store';
import { buildPositionPlan, isOptionSymbol, TRADING_POLICY } from '../risk/position-plan';
import { assessEpisodeRisk, isEpisodeEntry, makeEpisodeKey, type EpisodeIdentity } from '../risk/episode';
import { getDailyFillStatus, markDailyOrderSubmitted, reserveDailyFillSlot, withDailyFillLock } from '../risk/daily-fill-limit';
import { getTimeToClose } from '../utils/timezone';

const LOG_PATH = path.join(process.cwd(), 'data', 'decisions.jsonl');
const PLAN_MAX_AGE_MS = 30000;

function logDecision(entry: Record<string, any>) {
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.appendFileSync(LOG_PATH, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  } catch (e) {
    console.error('decision log failed', e);
  }
}

function num(value: any): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

/** Runtime state and episodes use the broker symbol without its US. market prefix. */
function normalizeSymbol(symbol: string): string {
  return normalizeBrokerSymbol(symbol).replace(/^US\./, '');
}

export interface OrderParams {
  symbol: string;
  action: 'BUY' | 'SELL';
  quantity: number;
  orderType: 'MARKET' | 'LIMIT';
  price?: number;
  reason?: string;
  extended?: boolean;
  thesisKey?: string;
  underlyingThesisStop?: number;
}

interface PlanContext {
  plan: any;
  projectedQuantity: number;
  observedQuantity: number;
  observedNav: number;
  estimatedValue: number;
  warnings: string[];
}

function makePlanContext(params: OrderParams, symbol: string, refPrice: number, positions: any[], funds: any): PlanContext {
  const isOption = isOptionSymbol(symbol);
  const mult = isOption ? TRADING_POLICY.option.multiplier : 1;
  const estimatedValue = refPrice * params.quantity * mult;
  const existing = positions.find((p: any) => String(p.symbol).replace(/^US\./, '') === symbol.replace(/^US\./, ''));
  const observedQuantity = num(existing?.qty);
  const existingEntry = num(existing?.cost_price || existing?.buy_avg_price);
  const orderDirection = params.action === 'BUY' ? 1 : -1;
  const projectedQuantity = observedQuantity + orderDirection * params.quantity;
  const nav = num(funds.total_asset);
  const cash = num(funds.balance);
  if (!(nav > 0)) throw new Error('Account NAV is unavailable; order risk plan rejected');

  let planQuantity = projectedQuantity;
  let planEntry = refPrice;
  if (projectedQuantity === 0 && observedQuantity !== 0) {
    planQuantity = observedQuantity;
    planEntry = existingEntry > 0 ? existingEntry : refPrice;
  } else if (observedQuantity !== 0 && Math.sign(observedQuantity) === Math.sign(projectedQuantity)) {
    if (Math.abs(projectedQuantity) > Math.abs(observedQuantity) && existingEntry > 0) {
      planEntry = (Math.abs(observedQuantity) * existingEntry + params.quantity * refPrice) / Math.abs(projectedQuantity);
    } else {
      planEntry = existingEntry > 0 ? existingEntry : refPrice;
    }
  }

  const existingNotional = Math.abs(observedQuantity) * refPrice * mult;
  const totalExposure = Math.max(existingNotional, num(funds.market_val));
  const plan = buildPositionPlan({
    symbol,
    quantity: planQuantity,
    entryPrice: planEntry,
    currentPrice: refPrice,
    nav,
    cash,
    instrumentType: isOption ? 'OPTION' : 'STOCK',
    existingNotional,
    totalExposure,
    underlyingThesisStop: params.underlyingThesisStop,
  });
  const warnings: string[] = [];
  if (params.action === 'BUY' && estimatedValue > cash) warnings.push(`Insufficient cash: need $${estimatedValue.toFixed(0)}, available $${cash.toFixed(0)}`);
  const projectedPct = plan.projectedPositionValue / nav * 100;
  if (projectedPct > TRADING_POLICY.sizing.max_position_pct) warnings.push(`Post-fill single-position exposure ${projectedPct.toFixed(1)}% exceeds the ${TRADING_POLICY.sizing.max_position_pct}% limit`);
  if (!isOption && plan.projectedPositionValue > TRADING_POLICY.sizing.internal_stock_etf_notional_cap_usd) {
    warnings.push(`Post-fill stock/ETF notional $${plan.projectedPositionValue.toFixed(0)} exceeds the internal $${TRADING_POLICY.sizing.internal_stock_etf_notional_cap_usd} risk cap`);
  }
  if (isOption) warnings.push(`1 option contract = 100 shares · partial TP +${plan.takeProfitPct}% / disaster SL -${plan.stopLossPct}% / primary stop = underlying thesis level`);
  if (plan.scaleClamped) warnings.push(`Position-size scaling hit a boundary (×${plan.scaleFactor}); actual dollar target differs from the base $${plan.baseTakeProfitDollar}`);
  return { plan, projectedQuantity, observedQuantity, observedNav: nav, estimatedValue, warnings };
}

class OrderExecutor {
  private moomoo = getMoomooClient();

  private episodeContext(params: OrderParams, ctx: PlanContext) {
    const tracked = store.positions.get(params.symbol);
    const sameLiveThesis = Boolean(tracked && ctx.observedQuantity !== 0
      && (ctx.projectedQuantity === 0 || Math.sign(ctx.projectedQuantity) === Math.sign(tracked.qty)));
    const side: EpisodeIdentity['side'] = sameLiveThesis
      ? tracked!.side
      : ctx.projectedQuantity < 0 || (ctx.projectedQuantity === 0 && params.action === 'SELL') ? 'SHORT' : 'LONG';
    const identity: EpisodeIdentity = {
      account: ACCOUNT_ID,
      symbol: params.symbol,
      side,
      dayET: getTimeToClose().marketDateET,
      thesisKey: sameLiveThesis ? tracked!.thesisKey : params.thesisKey,
      primaryStop: ctx.plan.primaryStop,
      instrumentType: ctx.plan.instrumentType,
    };
    const episodeKey = sameLiveThesis ? tracked!.episodeKey : makeEpisodeKey(identity);
    const episode = store.episodes.get(episodeKey);
    const isEntry = isEpisodeEntry(ctx.observedQuantity, params.action, params.quantity);
    const episodeRisk = assessEpisodeRisk(episode, {
      nav: ctx.observedNav,
      proposedNotional: ctx.plan.projectedPositionValue,
      additionalEntryNotional: isEntry ? ctx.estimatedValue : 0,
    });
    return { identity, episodeKey, episode, isEntry, episodeRisk };
  }

  async previewOrder(params: OrderParams) {
    const symbol = normalizeSymbol(params.symbol);
    if (params.quantity <= 0 || !Number.isFinite(params.quantity)) throw new Error('Quantity must be a positive number');
    if (isOptionSymbol(symbol) && !Number.isInteger(params.quantity)) throw new Error('Option quantity must be a whole number of contracts');
    if (params.orderType === 'LIMIT' && (params.price === undefined || params.price <= 0)) throw new Error('A limit order requires a positive price');

    const dailyFillLimit = await getDailyFillStatus();
    if (!dailyFillLimit.allowed) {
      logDecision({ event: 'ORDER_REJECTED_DAILY_FILL_LIMIT', account: ACCOUNT_ID, symbol, dailyFillLimit });
      throw new Error(`Daily filled-order limit reached (${dailyFillLimit.totalCommitted}/${dailyFillLimit.cap}). No further orders can be submitted on ${dailyFillLimit.dayET} ET.`);
    }

    const quotes = await this.moomoo.getQuote(symbol);
    const q = quotes[0];
    const lastPrice = num(q?.last_price ?? q?.price ?? q?.cur_price);
    if (params.orderType === 'MARKET' && !(lastPrice > 0)) throw new Error('Real-time quote unavailable; market-order preview rejected');
    const refPrice = params.orderType === 'LIMIT' ? params.price! : lastPrice;
    const [funds, positions] = await Promise.all([this.moomoo.getSimFunds(), this.moomoo.getSimPositions()]);
    const ctx = makePlanContext(params, symbol, refPrice, positions, funds);
    const episodeCtx = this.episodeContext({ ...params, symbol }, ctx);
    if (episodeCtx.isEntry && !episodeCtx.episodeRisk.allowed) {
      logDecision({ event: 'ORDER_REJECTED_EPISODE_RISK', account: ACCOUNT_ID, symbol, episodeKey: episodeCtx.episodeKey, reasons: episodeCtx.episodeRisk.reasons });
      throw new Error(episodeCtx.episodeRisk.reasons.join('; '));
    }
    if (!episodeCtx.isEntry && episodeCtx.episodeRisk.cooldownRemainingMs > 0) {
      ctx.warnings.push(`Exit allowed; same-thesis entries remain in cooldown for ${Math.ceil(episodeCtx.episodeRisk.cooldownRemainingMs / 1000)}s`);
    }
    if (dailyFillLimit.remaining <= 10) {
      ctx.warnings.push(`Only ${dailyFillLimit.remaining} of ${dailyFillLimit.cap} daily filled-order slots remain (${dailyFillLimit.totalCommitted} committed)`);
    }
    const pending = createPending({ ...params, symbol }, ctx.estimatedValue, ctx.warnings, {
      plan: ctx.plan,
      planFingerprint: ctx.plan.fingerprint,
      planAt: Date.now(),
      observedNav: ctx.observedNav,
      observedQuantity: ctx.observedQuantity,
      projectedQuantity: ctx.projectedQuantity,
      thesisKey: episodeCtx.identity.thesisKey,
      episodeKey: episodeCtx.episodeKey,
      episodeRisk: episodeCtx.episodeRisk,
    });
    logDecision({
      event: 'ORDER_PREVIEW', pendingId: pending.id, account: ACCOUNT_ID,
      ...params, symbol, estimatedValue: ctx.estimatedValue,
      projectedQuantity: ctx.projectedQuantity, observedNav: ctx.observedNav,
      episodeKey: episodeCtx.episodeKey, episodeRisk: episodeCtx.episodeRisk,
      dailyFillLimit,
      planFingerprint: ctx.plan.fingerprint, scaleFactor: ctx.plan.scaleFactor,
      takeProfitPct: ctx.plan.takeProfitPct, stopLossPct: ctx.plan.stopLossPct,
      takeProfit: ctx.plan.takeProfit, stopLoss: ctx.plan.stopLoss, warnings: ctx.warnings,
    });

    return {
      pendingId: pending.id,
      account: ACCOUNT_ID,
      accountTitle: 'Moomoo x Qoder AI Paper Trading Agent Challenge',
      symbol,
      action: params.action,
      quantity: params.quantity,
      projectedQuantity: ctx.projectedQuantity,
      observedQuantity: ctx.observedQuantity,
      orderType: params.orderType,
      price: params.orderType === 'LIMIT' ? params.price : null,
      lastPrice,
      estimatedValue: ctx.estimatedValue,
      multiplier: ctx.plan.multiplier,
      riskPlan: ctx.plan,
      episode: episodeCtx.episode,
      episodeRisk: episodeCtx.episodeRisk,
      episodeKey: episodeCtx.episodeKey,
      dailyFillLimit,
      planFingerprint: ctx.plan.fingerprint,
      planExpiresInSec: PLAN_MAX_AGE_MS / 1000,
      warnings: ctx.warnings,
      expiresInSec: 300,
      note: 'Preview only; nothing was submitted. Account, position and price are rechecked on confirmation. moomoo receives an order only after you click Confirm.',
    };
  }

  async executeOrder(pendingId: string) {
    const pending = consumePending(pendingId);
    if (!pending) throw new Error('Preview expired or was already used; please preview again');
    const p = pending.params;
    if (!pending.planAt || Date.now() - pending.planAt > PLAN_MAX_AGE_MS) {
      logDecision({ event: 'ORDER_REJECTED_STALE_PLAN', pendingId });
      throw new Error('Risk plan is older than 30 seconds; please preview and confirm again');
    }

    const [quotes, funds, positions] = await Promise.all([
      this.moomoo.getQuote(p.symbol),
      this.moomoo.getSimFunds(),
      this.moomoo.getSimPositions(),
    ]);
    const nowPrice = num(quotes[0]?.last_price ?? quotes[0]?.price ?? quotes[0]?.cur_price);
    const refPrice = p.orderType === 'MARKET' ? nowPrice : p.price!;
    if (!(refPrice > 0)) throw new Error('Quote unavailable at execution; please preview again');
    if (p.orderType === 'MARKET') {
      const oldRef = pending.plan?.currentPrice || 0;
      if (oldRef > 0 && Math.abs(nowPrice - oldRef) / oldRef > 0.02) {
        logDecision({ event: 'ORDER_REJECTED_DRIFT', pendingId, ref: oldRef, now: nowPrice });
        throw new Error(`Price drift ${(((nowPrice - oldRef) / oldRef) * 100).toFixed(1)}% exceeds 2%; please preview and confirm again`);
      }
    }

    const ctx = makePlanContext(p, p.symbol, refPrice, positions, funds);
    if (Math.abs(ctx.observedQuantity - (pending.observedQuantity || 0)) > 1e-9) {
      logDecision({ event: 'ORDER_REJECTED_POSITION_CHANGED', pendingId, before: pending.observedQuantity, now: ctx.observedQuantity });
      throw new Error('Position quantity changed after preview; please preview and confirm again');
    }
    if (pending.observedNav && Math.abs(ctx.observedNav - pending.observedNav) / pending.observedNav > 0.01) {
      logDecision({ event: 'ORDER_REJECTED_NAV_CHANGED', pendingId, before: pending.observedNav, now: ctx.observedNav });
      throw new Error('NAV changed by more than 1% after preview; please preview and confirm again');
    }
    if (Math.abs(ctx.plan.scaleFactor - pending.plan.scaleFactor) > 0.05
      || Math.abs(ctx.plan.takeProfitPct - pending.plan.takeProfitPct) > 0.1
      || Math.abs(ctx.plan.stopLossPct - pending.plan.stopLossPct) > 0.1) {
      logDecision({ event: 'ORDER_REJECTED_PLAN_CHANGED', pendingId, before: pending.planFingerprint, now: ctx.plan.fingerprint });
      throw new Error('Dynamic TP/SL plan changed materially at execution; please preview and confirm again');
    }

    const episodeCtx = this.episodeContext(p, ctx);
    if (episodeCtx.isEntry && !episodeCtx.episodeRisk.allowed) {
      logDecision({ event: 'ORDER_REJECTED_EPISODE_RISK', pendingId, episodeKey: episodeCtx.episodeKey, reasons: episodeCtx.episodeRisk.reasons });
      throw new Error(episodeCtx.episodeRisk.reasons.join('; '));
    }

    const result = await withDailyFillLock(async () => {
      const fillReservation = await reserveDailyFillSlot({ symbol: p.symbol, side: p.action });
      try {
        const submitted = await this.moomoo.simOrder({
          symbol: p.symbol,
          side: p.action === 'BUY' ? 'buy' : 'sell',
          qty: p.quantity,
          orderType: p.orderType === 'MARKET' ? 'market' : 'limit',
          price: p.price,
          session: p.extended ? 'extended' : undefined,
          text: p.reason ? p.reason.slice(0, 90) : 'dashboard manual',
        });
        markDailyOrderSubmitted(
          fillReservation.status.dayET,
          fillReservation.reservation.id,
          String(submitted?.order_id ?? submitted?.orderId ?? '') || undefined,
        );
        logDecision({
          event: 'ORDER_DAILY_FILL_SLOT_COMMITTED',
          pendingId,
          reservationId: fillReservation.reservation.id,
          orderId: submitted?.order_id ?? submitted?.orderId ?? null,
          dailyFillLimit: fillReservation.status,
          remainingAfterReservation: fillReservation.remainingAfterReservation,
        });
        return submitted;
      } catch (error: any) {
        // Keep the reservation: an uncertain broker timeout may still have sent
        // the order. Releasing it could allow the 201st fill.
        logDecision({
          event: 'ORDER_SUBMISSION_UNCERTAIN_RESERVATION_KEPT',
          pendingId,
          reservationId: fillReservation.reservation.id,
          dailyFillLimit: fillReservation.status,
          error: error?.message || 'Broker submission failed',
        });
        throw error;
      }
    });
    const projectedSide = ctx.projectedQuantity === 0
      ? (store.positions.get(p.symbol)?.side || (p.action === 'BUY' ? 'LONG' : 'SHORT'))
      : ctx.projectedQuantity > 0 ? 'LONG' : 'SHORT';
    registerPositionIntent({
      symbol: p.symbol,
      side: projectedSide,
      thesisKey: episodeCtx.identity.thesisKey,
      primaryStop: episodeCtx.identity.primaryStop,
      instrumentType: ctx.plan.instrumentType,
      reason: p.reason,
      eventId: pendingId,
      isExit: !episodeCtx.isEntry,
      forceStop: !episodeCtx.isEntry && /(^|[\s:_-])(stop|stoploss|sl|time[-_ ]?stop|thesis[-_ ]?stop|止损|止蝕|强平)([\s:_-]|$)/i.test(p.reason || ''),
    });

    logDecision({
      event: 'ORDER_EXECUTED', pendingId, account: ACCOUNT_ID, ...p,
      projectedQuantity: ctx.projectedQuantity, episodeKey: episodeCtx.episodeKey,
      episodeRisk: episodeCtx.episodeRisk,
      planFingerprint: ctx.plan.fingerprint,
      scaleFactor: ctx.plan.scaleFactor, takeProfitPct: ctx.plan.takeProfitPct,
      stopLossPct: ctx.plan.stopLossPct, result,
    });
    return { success: true, orderId: result.order_id || result.orderId || result, raw: result, riskPlan: ctx.plan, episodeKey: episodeCtx.episodeKey, episodeRisk: episodeCtx.episodeRisk };
  }

  async closeAllPositions(reason = 'User close-all') {
    return withDailyFillLock(async () => {
      const positions = await this.moomoo.getSimPositions();
      const orders: any[] = [];
      const errors: string[] = [];
      for (const pos of positions) {
        const qty = Math.abs(parseFloat(pos.qty));
        if (qty <= 0) continue;
        try {
          const fillReservation = await reserveDailyFillSlot({
            symbol: String(pos.symbol).replace(/^US\./, ''),
            side: parseFloat(pos.qty) > 0 ? 'SELL' : 'BUY',
          });
          const result = await this.moomoo.simOrder({
            symbol: pos.symbol,
            side: parseFloat(pos.qty) > 0 ? 'sell' : 'buy',
            qty,
            orderType: 'market',
            text: reason.slice(0, 90),
          });
          markDailyOrderSubmitted(
            fillReservation.status.dayET,
            fillReservation.reservation.id,
            String(result?.order_id ?? result?.orderId ?? '') || undefined,
          );
          orders.push({ symbol: pos.symbol, qty, result });
          logDecision({
            event: 'CLOSE_ALL_EXECUTED', account: ACCOUNT_ID, symbol: pos.symbol, qty, reason, result,
            reservationId: fillReservation.reservation.id,
            dailyFillLimit: fillReservation.status,
            remainingAfterReservation: fillReservation.remainingAfterReservation,
          });
        } catch (e: any) {
          errors.push(`${pos.symbol}: ${e.message}`);
          logDecision({ event: 'CLOSE_ALL_FAILED', symbol: pos.symbol, error: e.message });
        }
      }
      return { success: errors.length === 0, orders, errors };
    });
  }
}

let executor: OrderExecutor | null = null;
export function getOrderExecutor(): OrderExecutor {
  if (!executor) executor = new OrderExecutor();
  return executor;
}
export const orderExecutor = {
  previewOrder: (p: OrderParams) => getOrderExecutor().previewOrder(p),
  executeOrder: (id: string) => getOrderExecutor().executeOrder(id),
  closeAllPositions: (reason?: string) => getOrderExecutor().closeAllPositions(reason),
};
