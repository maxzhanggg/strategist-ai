/**
 * Click-triggered QQQ/SPY quant engine. scripts/quant_core.py is shared with
 * the cloud skill. Post-open output is options-focused; pre-market ETF/stock
 * macro decisions stay in Advisor chat. No order path exists in this module.
 */
import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import { getMoomooClient, isBrokerRateLimit } from '../moomoo/client';
import { minutesSinceOpen, getTimeToClose, tickerPeriodForPhase, epochTimestampMs } from '../utils/timezone';
import { store } from '../store';
import { readQuoteRealtime, normalizeQuotes } from '../realtime';
import { buildPortfolio } from '../portfolio';
import { buildPositionPlan, TRADING_POLICY } from '../risk/position-plan';
import { assessEpisodeRisk, makeEpisodeKey, type EpisodeIdentity } from '../risk/episode';
import { normalizeTickFeatures, type TickFeatures } from './tick-features';
import { QUANT_SYMBOLS, type QuantSymbol } from './symbols';

const execFileAsync = promisify(execFile);
const SCRIPT = path.join(process.cwd(), 'scripts', 'quant_core.py');
const QUOTE_TTL = 1000;
const KLINE_TTL = 20000;
const TICK_TTL = 1000;
const RECOMPUTE_TTL = 900;

interface KlineSeries {
  closes: number[];
  barSeconds: 1;
  resolution: '1s';
  lastBarAt: number;
  ageMs: number;
}
interface KlineCache { at: number; series: KlineSeries }
const klineCache: Record<string, KlineCache> = {};
const tickCache: Record<string, { at: number; features: TickFeatures }> = {};
const quoteCache: Record<string, { at: number; map: Map<string, any>; via: string }> = {};
const quantInFlight = new Map<string, Promise<any>>();

async function runCore(closes: number[], ctx: Record<string, any>): Promise<any> {
  const { stdout } = await execFileAsync('python', ['-X', 'utf8', SCRIPT, JSON.stringify(closes), JSON.stringify(ctx)], {
    timeout: 15000,
    windowsHide: true,
    encoding: 'utf-8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(stdout.trim());
}

/** Real-time price: fresh OpenD push, otherwise one CLI quote for the selected symbol. */
async function getLivePrices(sym: string, force = false): Promise<{ map: Map<string, any>; via: string }> {
  const rt = readQuoteRealtime();
  if (rt) return { map: normalizeQuotes(rt.quotes), via: 'opend_push' };
  const now = Date.now();
  const cached = quoteCache[sym];
  if (!force && cached && now - cached.at < QUOTE_TTL) return { map: cached.map, via: cached.via };
  const quotes = await getMoomooClient().getQuote([`US.${sym}`]);
  const map = normalizeQuotes(Object.fromEntries(quotes.map((q: any) => [q.code || q.symbol, q])));
  quoteCache[sym] = { at: now, map, via: 'cli' };
  return { map, via: 'cli' };
}

function parseKlineSeries(raw: any): KlineSeries {
  const resolution = '1s';
  const bars = raw?.kline_list || raw?.data?.kline_list || [];
  const rows = (Array.isArray(bars) ? bars : [])
    .map((b: any) => ({
      close: parseFloat(b.close_price ?? b.close),
      at: epochTimestampMs(b.time_key ?? b.timestamp ?? b.time),
    }))
    .filter((b: any) => Number.isFinite(b.close) && b.close > 0 && b.at > 0)
    .sort((a: any, b: any) => a.at - b.at);
  if (rows.length < 60) throw new Error(`Insufficient valid ${resolution} bars: ${rows.length}/60`);
  const lastBarAt = rows[rows.length - 1].at;
  const ageMs = Math.max(0, Date.now() - lastBarAt);
  const maxAgeMs = 120_000;
  if (ageMs > maxAgeMs) {
    throw new Error(`${resolution} bars are stale (${Math.round(ageMs / 1000)}s old); no signal generated`);
  }
  return {
    closes: rows.map((r: any) => r.close),
    barSeconds: 1,
    resolution,
    lastBarAt,
    ageMs,
  };
}

/** Click analysis requires fresh 1-second bars. A 1-minute fallback is intentionally not allowed. */
async function getKlineSeries(sym: string, force = false): Promise<KlineSeries> {
  const now = Date.now();
  const cached = klineCache[sym];
  if (!force && cached && now - cached.at < KLINE_TTL) return cached.series;
  try {
    const raw = await getMoomooClient().getKline(sym, 101, 370);
    const series = parseKlineSeries(raw);
    klineCache[sym] = { at: now, series };
    return series;
  } catch (error: any) {
    if (isBrokerRateLimit(error)) throw error;
    throw new Error(`Fresh 1-second ${sym} bars unavailable: ${error?.message || 'request failed'}; analysis stopped without a 1-minute fallback`);
  }
}

async function getTickFeatures(sym: string, force = false): Promise<TickFeatures> {
  const now = Date.now();
  const cached = tickCache[sym];
  if (!force && cached && now - cached.at < TICK_TTL) return cached.features;
  try {
    const raw = await getMoomooClient().getTicker(sym, 100, tickerPeriodForPhase(getTimeToClose().phase));
    const features = normalizeTickFeatures(raw, now);
    tickCache[sym] = { at: now, features };
    return features;
  } catch (error: any) {
    return { ...normalizeTickFeatures(null, now), error: error?.message || 'Tick data unavailable' };
  }
}

function positive(value: any): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Select the nearest tradable standard 0DTE contract in the signal direction. */
async function selectOptionCandidate(underlying: string, underlyingPrice: number, signal: 'BUY' | 'SELL', dayET: string) {
  const moomoo = getMoomooClient();
  const raw = await moomoo.getOptionChain(underlying, dayET, dayET);
  const chain: any[] = raw?.option_chain || (Array.isArray(raw) ? raw : []);
  const wantedType = signal === 'BUY' ? 'CALL' : 'PUT';
  const candidates = chain
    .filter((c: any) => (c.strike_time || c.expiry_date) === dayET)
    .filter((c: any) => String(c.option_type).toUpperCase() === wantedType)
    .filter((c: any) => !c.option_standard_type || c.option_standard_type === 'STANDARD')
    .filter((c: any) => positive(c.strike_price) > 0 && typeof c.code === 'string')
    .sort((a: any, b: any) => Math.abs(positive(a.strike_price) - underlyingPrice) - Math.abs(positive(b.strike_price) - underlyingPrice))
    .slice(0, 12);
  if (!candidates.length) throw new Error(`No standard ${dayET} ${wantedType} contracts returned for ${underlying}`);

  const quotes = await moomoo.getQuote(candidates.map((c: any) => c.code));
  const quoteMap = new Map(quotes.map((q: any) => [String(q.code || q.symbol).replace(/^US\./, ''), q]));
  for (const candidate of candidates) {
    const code = String(candidate.code).replace(/^US\./, '');
    const q: any = quoteMap.get(code);
    const premium = positive(q?.last_price ?? q?.price ?? q?.cur_price ?? q?.option_ex_data?.premium);
    if (premium <= 0) continue;
    const lotSize = positive(candidate.lot_size) || TRADING_POLICY.option.multiplier;
    if (lotSize !== TRADING_POLICY.option.multiplier) throw new Error(`Option ${code} lot size ${lotSize} does not match the 100-share policy multiplier`);
    const quoteAt = epochTimestampMs(q?.data_time);
    const quoteAgeMs = quoteAt > 0 ? Math.max(0, Date.now() - quoteAt) : null;
    if (quoteAgeMs === null || quoteAgeMs > 30000) {
      throw new Error(`Option ${code} quote is ${quoteAgeMs === null ? 'missing a timestamp' : `stale (${Math.round(quoteAgeMs / 1000)}s)`}; no options plan generated`);
    }
    let tick: TickFeatures;
    try {
      tick = normalizeTickFeatures(await moomoo.getTicker(code, 50, tickerPeriodForPhase(getTimeToClose().phase)));
    } catch (error: any) {
      tick = { ...normalizeTickFeatures(null), error: error?.message || 'Option tick data unavailable' };
    }
    return {
      symbol: code,
      underlying,
      expiry: dayET,
      optionType: wantedType,
      strike: positive(candidate.strike_price),
      premium,
      lotSize,
      quoteAt: quoteAt > 0 ? new Date(quoteAt).toISOString() : null,
      quoteAgeMs,
      quoteSource: 'cli_quote',
      selectionRule: 'NEAREST_STANDARD_0DTE',
      tick,
    };
  }
  throw new Error(`No positive premium quote returned for nearby ${underlying} ${wantedType} contracts`);
}

async function proposedOptionPlan(underlying: string, underlyingPrice: number, signal: 'BUY' | 'SELL', portfolio: any, dayET: string) {
  if (portfolio?.dataFresh === false) {
    return { plan: null, option: null, episodeRisk: null, error: 'Account snapshot is delayed; no options plan generated from stale NAV or positions' };
  }
  const nav = Number(portfolio?.account?.netAsset) || 0;
  const cash = Number(portfolio?.account?.cash) || 0;
  if (!(underlyingPrice > 0) || !(nav > 0)) return { plan: null, option: null, episodeRisk: null, error: 'A positive underlying price and account NAV are required' };
  const totalExposure = (portfolio?.positions || []).reduce((sum: number, p: any) => sum + Math.abs(Number(p.positionValue) || 0), 0);
  const candidate = await selectOptionCandidate(underlying, underlyingPrice, signal, dayET);
  const side = signal === 'BUY' ? 'LONG' : 'SHORT';
  const existing = (portfolio?.positions || []).find((p: any) => String(p.symbol).replace(/^US\./, '') === candidate.symbol);
  const existingQty = Math.abs(Number(existing?.quantity) || 0);
  const unitNotional = candidate.premium * candidate.lotSize;
  const currentNotional = existingQty * unitNotional;
  const identity: EpisodeIdentity = {
    account: TRADING_POLICY.account_id,
    symbol: candidate.symbol,
    side,
    dayET,
    thesisKey: `POST_OPEN_${underlying}_${side}`,
    primaryStop: TRADING_POLICY.option.primary_stop,
    instrumentType: 'OPTION',
  };
  const tracked = store.positions.get(candidate.symbol);
  const episodeKey = tracked && tracked.side === side ? tracked.episodeKey : makeEpisodeKey(identity);
  const episode = store.episodes.get(episodeKey);
  const sizing = TRADING_POLICY.sizing;
  const desiredTotal = Math.min(
    nav * sizing.suggested_position_pct / 100,
    nav * sizing.max_position_pct / 100,
    Math.max(0, nav * sizing.max_total_exposure_pct / 100 - totalExposure + currentNotional),
    cash + currentNotional,
  );
  const targetQty = Math.max(existingQty, Math.floor(desiredTotal / unitNotional));
  if (targetQty <= 0) {
    const episodeRisk = assessEpisodeRisk(episode, { nav, proposedNotional: currentNotional, additionalEntryNotional: 0 });
    return { plan: null, option: candidate, episodeRisk, episodeKey, error: 'No option capacity remains under current cash/exposure limits' };
  }
  const signedQuantity = side === 'SHORT' ? -targetQty : targetQty;
  const plan = buildPositionPlan({
    symbol: candidate.symbol,
    quantity: signedQuantity,
    entryPrice: candidate.premium,
    currentPrice: candidate.premium,
    nav,
    cash,
    instrumentType: 'OPTION',
    existingNotional: currentNotional,
    totalExposure,
  });
  const additionalEntryNotional = Math.max(0, targetQty - existingQty) * unitNotional;
  const episodeRisk = assessEpisodeRisk(episode, {
    nav,
    proposedNotional: plan.positionValue,
    additionalEntryNotional,
  });
  return { plan, option: candidate, episodeRisk, episodeKey };
}

async function getQuantSignalsOnce(force = false, symbols: QuantSymbol[] = [...QUANT_SYMBOLS]): Promise<any> {
  const now = Date.now();
  const combinedDefault = symbols.length === QUANT_SYMBOLS.length && symbols.every((s) => QUANT_SYMBOLS.includes(s));
  if (!force && combinedDefault && store.quantCache.data && now - store.quantCache.at < RECOMPUTE_TTL) return store.quantCache.data;
  const clock = getTimeToClose();
  const minsOpen = minutesSinceOpen();
  const intradaySession = clock.phase === 'OPEN' || clock.phase === 'FORCE_CLOSE_WINDOW';
  const portfolio = await buildPortfolio().catch((e: any) => ({ error: e.message, account: null, positions: [] }));
  const accountCtx = portfolio.account ? {
    nav: portfolio.account.netAsset,
    cash: portfolio.account.cash,
    total_exposure: (portfolio.positions || []).reduce((sum: number, p: any) => sum + Math.abs(Number(p.positionValue) || 0), 0),
    observed_at: portfolio.accountUpdated,
  } : null;
  const results: any = {
    ts: new Date().toISOString(),
    minutesSinceOpen: minsOpen,
    phase: clock.phase,
    marketDateET: clock.marketDateET,
    workflow: 'POST_OPEN_QQQ_SPY_OPTIONS',
    priceSource: 'PER_SYMBOL_CLICK',
    requestedSymbols: symbols,
    accountSource: portfolio.source || 'unavailable',
    accountError: portfolio.error || null,
    dataFresh: Boolean(portfolio.account) && portfolio.dataFresh !== false,
    dataStatus: portfolio.dataStatus || (portfolio.account ? 'LIVE' : 'UNAVAILABLE'),
    retryAfterMs: portfolio.retryAfterMs || 0,
    cadence: 'CLICK_ONLY',
    account: portfolio.account ? {
      netAsset: portfolio.account.netAsset,
      cash: portfolio.account.cash,
      buyingPower: portfolio.account.buyingPower,
      dailyTarget: portfolio.dailyTarget,
    } : null,
    underlyings: {},
  };

  for (const sym of symbols) {
    try {
      if (!intradaySession) {
        const reason = clock.phase === 'PREMARKET'
          ? 'Pre-market: no intraday options signal. Use Advisor for macro decisions.'
          : clock.phase === 'AFTERHOURS'
            ? 'After-hours: the post-open options model is inactive until the next RTH session.'
            : 'Market closed: no intraday options signal.';
        results.underlyings[sym] = {
          regime: 'UNKNOWN',
          signal: 'WAIT',
          confidence: 0,
          reason,
          minutes_since_open: minsOpen,
          analyzed_price: null,
          analyzed_price_source: null,
          live_quote: null,
          quote_at: null,
          quote_age_ms: null,
          data_resolution: null,
          kline_last_bar_at: null,
          kline_age_ms: null,
          kline_fallback_reason: null,
          microstructure: normalizeTickFeatures(null, now),
          tick_confirmation: 'UNAVAILABLE',
          workflow: 'POST_OPEN_QQQ_SPY_OPTIONS',
          model_signal: 'WAIT',
          option_candidate: null,
          option_lane: null,
          proposed_plan: null,
          position_plan: null,
          suggested_quantity: 0,
          suggested_notional: 0,
          episode_risk: null,
          risk_verdict: 'WAIT',
        };
        continue;
      }
      const kline = await getKlineSeries(sym, force);
      const closes = kline.closes;
      const analyzedPrice = closes[closes.length - 1];
      const { map: priceMap, via: priceVia } = await getLivePrices(sym, force).catch(() => ({ map: new Map(), via: 'unavailable' }));
      const q = priceMap.get(sym) || {};
      const liveQuote = parseFloat(q.last_price ?? q.price ?? q.cur_price);
      const quoteAt = epochTimestampMs(q.data_time ?? q.timestamp ?? q.time);
      const quoteAgeMs = quoteAt > 0 ? Math.max(0, Date.now() - quoteAt) : null;
      const core = await runCore(closes, {
        minutes_since_open: minsOpen ?? -1,
        account_ctx: accountCtx,
        bar_seconds: kline.barSeconds,
      });
      core.minutes_since_open = minsOpen;
      core.last = analyzedPrice;
      core.analyzed_price = analyzedPrice;
      core.analyzed_price_source = 'LAST_FRESH_1S_BAR_CLOSE';
      core.live_quote = Number.isFinite(liveQuote) && liveQuote > 0 ? liveQuote : null;
      core.quote_source = priceVia;
      core.quote_at = quoteAt > 0 ? new Date(quoteAt).toISOString() : null;
      core.quote_age_ms = quoteAgeMs;
      core.data_resolution = kline.resolution;
      core.kline_last_bar_at = new Date(kline.lastBarAt).toISOString();
      core.kline_age_ms = kline.ageMs;
      core.kline_fallback_reason = null;
      core.microstructure = await getTickFeatures(sym, force);
      const imbalance = core.microstructure?.directionalImbalance;
      core.tick_confirmation = core.microstructure?.available && core.microstructure?.fresh && imbalance != null
        ? ((core.signal === 'BUY' && imbalance >= 0.2) || (core.signal === 'SELL' && imbalance <= -0.2) ? 'SUPPORTIVE'
          : (core.signal === 'BUY' && imbalance <= -0.2) || (core.signal === 'SELL' && imbalance >= 0.2) ? 'CONFLICT' : 'NEUTRAL')
        : 'UNAVAILABLE';
      core.change_rate = q.change_rate ?? null;
      core.workflow = 'POST_OPEN_QQQ_SPY_OPTIONS';
      core.model_signal = core.signal;
      core.option_candidate = null;
      core.option_lane = null;
      core.proposed_plan = null;
      core.position_plan = null;
      core.suggested_quantity = 0;
      core.suggested_notional = 0;
      core.episode_risk = null;
      core.risk_verdict = 'WAIT';

      if (core.signal === 'BUY' || core.signal === 'SELL') {
        try {
          const proposal = await proposedOptionPlan(sym, analyzedPrice, core.signal, portfolio, clock.marketDateET);
          core.option_candidate = proposal.option;
          core.episode_risk = proposal.episodeRisk;
          core.episode_key = proposal.episodeKey || null;
          if (proposal.error) throw new Error(proposal.error);
          core.proposed_plan = proposal.plan;
          core.position_plan = proposal.plan;
          core.suggested_quantity = proposal.plan?.suggestedQuantity ?? 0;
          core.suggested_notional = proposal.plan?.positionValue ?? 0;
          if (proposal.episodeRisk && !proposal.episodeRisk.allowed) {
            core.risk_verdict = 'VETO';
            core.risk_reasons = proposal.episodeRisk.reasons;
            core.signal = 'WAIT';
            core.reason = `${core.reason}; episode risk veto: ${proposal.episodeRisk.reasons.join('; ')}`;
          } else {
            core.risk_verdict = 'ALLOW';
            core.option_lane = {
              partial_tp_pct: proposal.plan?.takeProfitPct,
              partial_fraction: proposal.plan?.partialFraction,
              runner_trail_pct: proposal.plan?.runnerTrailPct,
              disaster_sl_pct: -(proposal.plan?.stopLossPct || 0),
              primary_stop: proposal.plan?.primaryStop,
              scale_factor: proposal.plan?.scaleFactor,
            };
          }
        } catch (e: any) {
          core.risk_verdict = 'UNAVAILABLE';
          core.risk_reasons = [e.message];
          core.signal = 'WAIT';
          core.reason = `${core.reason}; option selection unavailable: ${e.message}`;
        }
      }
      results.underlyings[sym] = core;
    } catch (e: any) {
      results.underlyings[sym] = { error: e.message };
    }
  }
  if (!force && combinedDefault) store.quantCache = { at: now, data: results };
  return results;
}

export async function getQuantSignals(options: { force?: boolean; symbols?: QuantSymbol[] } = {}): Promise<any> {
  const force = options.force === true;
  const symbols = options.symbols?.length ? [...new Set(options.symbols)] : [...QUANT_SYMBOLS];
  const key = `${force ? 'fresh' : 'cached'}:${symbols.slice().sort().join(',')}`;
  const existing = quantInFlight.get(key);
  if (existing) return existing;
  const pending = getQuantSignalsOnce(force, symbols);
  quantInFlight.set(key, pending);
  try {
    return await pending;
  } finally {
    quantInFlight.delete(key);
  }
}
