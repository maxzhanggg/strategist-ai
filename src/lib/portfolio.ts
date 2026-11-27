/**
 * Portfolio builder — one-second account snapshot + independent quote freshness
 * + shared dynamic risk plans + persisted MFE/MAE/lifecycle tracking.
 */
import { getMoomooClient, brokerPublicError, brokerRetryAfterMs, isBrokerRateLimit } from './moomoo/client';
import { trackPosition, updatePeak, store, dropPosition, persistStore, getEpisode, setPositionRisk, listEpisodes } from './store';
import { createRiskEngine } from './risk/engine';
import { readAccountRealtime, readQuoteRealtime, normalizePositions, normalizeQuotes } from './realtime';
import { trackDailyTarget } from './daily-target';
import { buildPositionPlan, TRADING_POLICY } from './risk/position-plan';
import { assessEpisodeRisk } from './risk/episode';
import { Position, PositionType } from '@/types/trading';
import { getTimeToClose } from './utils/timezone';

function detectType(symbol: string): PositionType {
  const m = symbol.match(/(\d{2})(\d{2})(\d{2})[CP]\d+$/);
  if (!m) return 'STOCK';
  const expiry = `20${m[1]}-${m[2]}-${m[3]}`;
  return expiry === getTimeToClose().marketDateET ? 'OPTION_0DTE' : 'OPTION';
}

function positive(value: any): number {
  const n = parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function buildPortfolioOnce() {
  const moomoo = getMoomooClient();
  const rtAccount = readAccountRealtime();
  const rtQuotes = readQuoteRealtime();
  let rawPositions: any[];
  let funds: any;
  let source: 'opend_push' | 'cli_poll';
  let accountUpdated: string | null;

  if (rtAccount) {
    rawPositions = normalizePositions(rtAccount.positions || []);
    funds = rtAccount.funds || {};
    source = 'opend_push';
    accountUpdated = rtAccount.account_updated || rtAccount.updated;
  } else {
    const [rawAll, f] = await Promise.all([moomoo.getSimPositions(), moomoo.getSimFunds()]);
    rawPositions = rawAll.filter((p: any) => parseFloat(p.qty) !== 0 && positive(p.cost_price || p.buy_avg_price) > 0);
    funds = f;
    source = 'cli_poll';
    accountUpdated = new Date().toISOString();
  }

  const symbols = rawPositions.map((p: any) => String(p.symbol).replace(/^US\./, ''));
  let quoteMap = rtQuotes ? normalizeQuotes(rtQuotes.quotes) : new Map<string, any>();
  let quoteSource = rtQuotes ? 'opend_push' : 'cli_poll';
  if (!rtQuotes && symbols.length) {
    try {
      const quotes = await moomoo.getQuote(symbols);
      quoteMap = normalizeQuotes(Object.fromEntries(quotes.map((q: any) => [q.code || q.symbol, q])));
      quoteSource = 'cli_poll';
    } catch {
      quoteSource = 'unavailable';
    }
  }

  const netAsset = positive(funds.total_asset);
  const cash = Math.max(0, Number.isFinite(parseFloat(funds.balance)) ? parseFloat(funds.balance) : 0);
  if (rawPositions.length && !(netAsset > 0)) throw new Error('Account NAV is unavailable; refusing to calculate risk from stale funds');
  const clock = getTimeToClose();
  updatePeak(netAsset, clock.marketDateET);

  const positions: Position[] = rawPositions.map((p: any) => {
    const symbol = String(p.symbol).replace(/^US\./, '');
    const qty = parseFloat(p.qty);
    const entryPrice = positive(p.cost_price || p.buy_avg_price);
    const q = quoteMap.get(symbol);
    const quotedPrice = positive(q?.last_price ?? q?.price ?? q?.cur_price);
    const positionPrice = positive(p.cur_price);
    const currentPrice = quotedPrice || positionPrice || entryPrice;
    const type = detectType(symbol);
    const plan = buildPositionPlan({
      symbol, quantity: qty, entryPrice, currentPrice,
      nav: netAsset || 1, cash,
      instrumentType: type === 'STOCK' ? 'STOCK' : 'OPTION',
      existingNotional: Math.abs(qty) * currentPrice * (type === 'STOCK' ? 1 : TRADING_POLICY.option.multiplier),
    });
    const tracked = trackPosition(symbol, qty, entryPrice, currentPrice, {
      dayET: clock.marketDateET,
      primaryStop: plan.primaryStop,
      instrumentType: plan.instrumentType,
      stopLossPct: plan.stopLossPct,
      thesisStop: plan.thesisStop ?? undefined,
    });

    if (type === 'STOCK' && tracked.mfePct >= (plan.runnerActivationPct || Infinity)) {
      tracked.runnerActive = true;
    }
    if (type !== 'STOCK') {
      tracked.partialTpDue = !tracked.partialTpDone && plan.signedReturnPct >= (plan.partialTpPct || Infinity);
    }
    const holdingMinutes = (Date.now() - tracked.firstSeen) / 60000;
    const direction = qty > 0 ? 1 : -1;
    const pnl = direction * (currentPrice - entryPrice) * Math.abs(qty) * plan.multiplier;
    const pnlPct = plan.signedReturnPct;
    const runnerExitDue = type === 'STOCK' && tracked.runnerActive
      && (tracked.runnerPeakPct - pnlPct) >= (plan.runnerTrailPct || Infinity);

    const pos: Position = {
      id: p.pstn_id || symbol,
      symbol,
      quantity: qty,
      entryPrice,
      entryTime: new Date(tracked.firstSeen),
      currentPrice,
      stopLoss: plan.stopLoss,
      takeProfit: plan.takeProfit,
      positionType: type,
      thesis: plan.primaryStop,
      thesisKey: tracked.thesisKey,
      thesisInvalidPrice: plan.thesisStop ?? undefined,
      mfe: tracked.mfePct,
      mae: tracked.maePct,
      holdingMinutes,
      unrealizedPnL: pnl,
      unrealizedPnLPercent: pnlPct,
      riskLevel: 'HEALTHY',
      distanceToStopLoss: direction * (currentPrice - plan.stopLoss) / entryPrice * 100,
      distanceToTakeProfit: direction * (plan.takeProfit - currentPrice) / entryPrice * 100,
      runnerActive: tracked.runnerActive,
      partialTpDue: type !== 'STOCK' && tracked.partialTpDue,
      partialTpQuantity: plan.partialTpQuantity,
      runnerExitDue,
      scaleFactor: plan.scaleFactor,
      scaleClamped: plan.scaleClamped,
      positionValue: plan.positionValue,
      tpPctAdj: plan.takeProfitPct,
      slPctAdj: plan.stopLossPct,
      takeProfitDollar: plan.takeProfitDollar,
      stopLossDollar: plan.stopLossDollar,
      runnerActivationPct: plan.runnerActivationPct,
      runnerTrailPct: plan.runnerTrailPct,
      priceAvailable: quotedPrice > 0 || positionPrice > 0,
      quoteSource,
      riskPlan: plan,
      episode: getEpisode(tracked.episodeKey),
      episodeRisk: assessEpisodeRisk(getEpisode(tracked.episodeKey), {
        nav: netAsset,
        proposedNotional: plan.positionValue,
        additionalEntryNotional: 0,
        now: Date.now(),
      }),
    } as any;
    return pos;
  });

  // Finalize absent inventory at the last observed mark. Only the live position
  // is removed; episode aggregates, losses, stop count and cooldown survive.
  for (const key of Array.from(store.positions.keys())) {
    if (symbols.includes(key)) continue;
    const tracked = store.positions.get(key)!;
    const timedOut = tracked.instrumentType === 'STOCK'
      && (Date.now() - tracked.firstSeen) / 60000 > TRADING_POLICY.etf.time_stop_min
      && !tracked.runnerActive;
    trackPosition(key, 0, tracked.entryPrice, tracked.lastPrice || tracked.entryPrice, {
      dayET: clock.marketDateET,
      forceStop: tracked.riskLevel === 'ALERT' || timedOut,
      reason: timedOut ? 'time-stop position closed' : 'broker position closed',
    });
    dropPosition(key);
  }
  persistStore();

  const engine = createRiskEngine();
  for (const pos of positions) {
    pos.riskLevel = engine.calculateRiskLevel(pos);
    const p: any = pos;
    if (p.partialTpDue || p.runnerExitDue) pos.riskLevel = pos.riskLevel === 'ALERT' ? 'ALERT' : 'WARNING';
    if ((pos.unrealizedPnLPercent || 0) <= -(p.slPctAdj || 1.5)) pos.riskLevel = 'ALERT';
    if (p.thesisInvalidPrice) {
      const breached = pos.quantity > 0
        ? pos.currentPrice! < p.thesisInvalidPrice
        : pos.currentPrice! > p.thesisInvalidPrice;
      if (breached) pos.riskLevel = 'ALERT';
    }
    if (!p.priceAvailable && pos.riskLevel === 'HEALTHY') pos.riskLevel = 'WARNING';
    setPositionRisk(pos.symbol, {
      riskLevel: pos.riskLevel === 'ALERT' ? 'ALERT' : 'NORMAL',
      stopLossPct: p.slPctAdj,
      thesisStop: p.thesisInvalidPrice,
    });
  }

  const portfolioRisk = engine.calculatePortfolioRisk(positions, netAsset, store.peakValue || netAsset);
  persistStore();
  for (const pos of positions) {
    if (pos.positionType === 'STOCK' && (pos.holdingMinutes || 0) > TRADING_POLICY.etf.time_stop_min && !(pos as any).runnerActive) {
      portfolioRisk.violations.push({
        type: 'TIME_LIMIT', severity: 'WARNING',
        message: `${pos.symbol} held ${(pos.holdingMinutes || 0).toFixed(0)} minutes > ${TRADING_POLICY.etf.time_stop_min}-minute time stop`,
        position: pos,
      });
      if (pos.riskLevel === 'HEALTHY') pos.riskLevel = 'WARNING';
    }
  }

  return {
    account: { id: TRADING_POLICY.account_id, netAsset, cash, buyingPower: positive(funds.max_power_long) },
    positions,
    portfolioRisk,
    peakValue: store.peakValue,
    peakDate: store.peakDate,
    dailyTarget: trackDailyTarget(netAsset),
    source,
    quoteSource,
    accountUpdated,
    episodes: listEpisodes().filter((episode) => episode.dayET === clock.marketDateET),
    serverTime: new Date().toISOString(),
    cadenceMs: 1000,
  };
}

let portfolioInFlight: Promise<any> | null = null;
let lastGoodPortfolio: any | null = null;
let portfolioRetryAt = 0;
let portfolioNextReadAt = 0;
let lastPortfolioError = 'Broker data is temporarily unavailable.';

function delayedPortfolio(error: unknown, now = Date.now()): any {
  const message = brokerPublicError(error, lastPortfolioError);
  return {
    ...lastGoodPortfolio,
    dataFresh: false,
    dataStatus: 'DELAYED',
    error: message,
    retryAfterMs: Math.max(0, portfolioRetryAt - now),
    serverTime: new Date(now).toISOString(),
  };
}

/**
 * Collapse overlapping browser/server refreshes into one broker snapshot.
 * A limited/failed read serves the last good snapshot explicitly as DELAYED;
 * risk-producing callers must reject dataFresh=false rather than treat it live.
 */
export async function buildPortfolio(): Promise<any> {
  if (portfolioInFlight) return portfolioInFlight;
  const now = Date.now();
  if (now < portfolioRetryAt) {
    if (lastGoodPortfolio) return delayedPortfolio(lastPortfolioError, now);
    throw new Error(lastPortfolioError);
  }
  if (now < portfolioNextReadAt && lastGoodPortfolio) {
    return { ...lastGoodPortfolio, dataFresh: true, dataStatus: 'LIVE', error: null, retryAfterMs: 0, servedFromCache: true };
  }

  portfolioInFlight = buildPortfolioOnce()
    .then((snapshot) => {
      lastGoodPortfolio = snapshot;
      portfolioRetryAt = 0;
      portfolioNextReadAt = Date.now() + 1000;
      lastPortfolioError = '';
      return { ...snapshot, dataFresh: true, dataStatus: 'LIVE', error: null, retryAfterMs: 0 };
    })
    .catch((error) => {
      const message = brokerPublicError(error);
      lastPortfolioError = message;
      // Rate limits use the broker's Retry-After value; other transient errors
      // get a short cooldown so the 1-second UI never becomes a retry storm.
      portfolioRetryAt = Date.now() + (isBrokerRateLimit(error) ? brokerRetryAfterMs(error) : 3000);
      if (lastGoodPortfolio) return delayedPortfolio(error);
      throw new Error(message);
    });
  try {
    return await portfolioInFlight;
  } finally {
    portfolioInFlight = null;
  }
}
