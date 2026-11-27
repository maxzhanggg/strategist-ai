/**
 * Single deterministic risk-plan calculator used by portfolio, quant signals
 * and manual order previews. Percentages are magnitudes; direction is applied
 * exactly once. No order placement or broker I/O belongs in this module.
 */
import policyJson from '../../../config/trading_policy.json' with { type: 'json' };

export const TRADING_POLICY = policyJson;
export type InstrumentType = 'STOCK' | 'OPTION';

export interface PositionPlanInput {
  symbol: string;
  /** Signed quantity: > 0 long, < 0 short. */
  quantity: number;
  entryPrice: number;
  currentPrice?: number;
  nav: number;
  cash?: number;
  instrumentType?: InstrumentType;
  existingNotional?: number;
  totalExposure?: number;
  underlyingThesisStop?: number;
  now?: number;
}

export interface PositionPlan {
  version: string;
  fingerprint: string;
  asOf: string;
  symbol: string;
  instrumentType: InstrumentType;
  side: 'LONG' | 'SHORT';
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  priceAvailable: boolean;
  multiplier: number;
  nav: number;
  positionValue: number;
  existingNotional: number;
  projectedPositionValue: number;
  projectedTotalExposure: number;
  referenceNotional: number;
  scaleFactor: number;
  scaleClamped: boolean;
  signedReturnPct: number;
  takeProfitPct: number;
  stopLossPct: number;
  takeProfit: number;
  stopLoss: number;
  thesisStop: number | null;
  primaryStop: string;
  takeProfitDollar: number;
  stopLossDollar: number;
  baseTakeProfitDollar: number;
  baseStopLossDollar: number;
  runnerActivationPct: number | null;
  runnerTrailPct: number | null;
  timeStopMinutes: number | null;
  partialTpPct: number | null;
  partialFraction: number | null;
  partialTpQuantity: number;
  suggestedOrderNotional: number | null;
  suggestedQuantity: number | null;
  riskGates: {
    maxPositionPct: number;
    maxTotalExposurePct: number;
    positionCapUsd: number;
    remainingPositionCapacityUsd: number;
    remainingExposureCapacityUsd: number;
  };
}

function requireFinite(name: string, value: number): number {
  if (!Number.isFinite(value)) throw new Error(`${name} must be a finite number`);
  return value;
}

function requirePositive(name: string, value: number): number {
  requireFinite(name, value);
  if (value <= 0) throw new Error(`${name} must be greater than zero`);
  return value;
}

function round(value: number, digits = 8): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function stableFingerprint(value: unknown): string {
  const text = JSON.stringify(value);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fp_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function isOptionSymbol(symbol: string): boolean {
  return /\d{6}[CP]\d+$/i.test(symbol.trim().toUpperCase());
}

export function buildPositionPlan(input: PositionPlanInput): PositionPlan {
  const symbol = input.symbol.trim().toUpperCase();
  if (!symbol) throw new Error('Symbol is required');
  const quantity = requireFinite('Quantity', input.quantity);
  if (quantity === 0) throw new Error('Position quantity cannot be zero');
  const entryPrice = requirePositive('Entry price', input.entryPrice);
  const nav = requirePositive('NAV', input.nav);
  const cash = input.cash === undefined ? nav : requireFinite('Cash', input.cash);
  if (cash < 0) throw new Error('Cash cannot be negative');
  const currentPrice = input.currentPrice === undefined
    ? entryPrice
    : requirePositive('Current price', input.currentPrice);
  const priceAvailable = input.currentPrice !== undefined;
  const instrumentType = input.instrumentType || (isOptionSymbol(symbol) ? 'OPTION' : 'STOCK');
  const multiplier = instrumentType === 'OPTION' ? TRADING_POLICY.option.multiplier : 1;
  const side = quantity > 0 ? 'LONG' : 'SHORT';
  const direction = quantity > 0 ? 1 : -1;
  const absQuantity = Math.abs(quantity);
  const positionValue = absQuantity * currentPrice * multiplier;
  const existingNotional = Math.max(0, requireFinite('Existing notional', input.existingNotional || 0));
  const totalExposure = Math.max(existingNotional, requireFinite('Total exposure', input.totalExposure ?? positionValue));
  // quantity describes the resulting/current managed position, not an added slice.
  const projectedPositionValue = positionValue;
  const projectedTotalExposure = totalExposure - existingNotional + positionValue;

  const sizing = TRADING_POLICY.sizing;
  const referenceNotional = requirePositive('Reference notional', sizing.position_ref_usd);
  const rawScale = referenceNotional / positionValue;
  const scaleFactor = Math.min(sizing.scale_max, Math.max(sizing.scale_min, rawScale));
  const scaleClamped = Math.abs(scaleFactor - rawScale) > 1e-12;
  const signedReturnPct = direction * ((currentPrice - entryPrice) / entryPrice) * 100;

  const isStock = instrumentType === 'STOCK';
  const baseTpPct = isStock ? TRADING_POLICY.etf.scalp_tp_pct : TRADING_POLICY.option.partial_tp_pct;
  const baseSlPct = isStock ? TRADING_POLICY.etf.scalp_sl_pct : TRADING_POLICY.option.disaster_sl_pct;
  const takeProfitPct = baseTpPct * scaleFactor;
  const stopLossPct = baseSlPct * scaleFactor;
  const takeProfit = entryPrice * (1 + direction * takeProfitPct / 100);
  const stopLoss = entryPrice * (1 - direction * stopLossPct / 100);
  const baseTakeProfitDollar = referenceNotional * baseTpPct / 100;
  const baseStopLossDollar = referenceNotional * baseSlPct / 100;
  const takeProfitDollar = positionValue * takeProfitPct / 100;
  const stopLossDollar = positionValue * stopLossPct / 100;

  let thesisStop: number | null = null;
  if (input.underlyingThesisStop !== undefined) {
    thesisStop = requirePositive('Underlying thesis stop', input.underlyingThesisStop);
  }

  const maxPositionUsd = nav * sizing.max_position_pct / 100;
  const positionCapUsd = isStock
    ? Math.min(maxPositionUsd, sizing.internal_stock_etf_notional_cap_usd)
    : maxPositionUsd;
  const remainingPositionCapacityUsd = Math.max(0, positionCapUsd - existingNotional);
  const maxExposureUsd = nav * sizing.max_total_exposure_pct / 100;
  const remainingExposureCapacityUsd = Math.max(0, maxExposureUsd - totalExposure);
  const desiredNotional = nav * sizing.suggested_position_pct / 100;
  const suggestedOrderNotional = Math.max(0,
    Math.min(desiredNotional, remainingPositionCapacityUsd, remainingExposureCapacityUsd, cash),
  );
  const unitNotional = currentPrice * multiplier;
  const suggestedQuantity = suggestedOrderNotional > 0
    ? Math.floor(suggestedOrderNotional / unitNotional)
    : 0;

  const plan: PositionPlan = {
    version: TRADING_POLICY.version,
    fingerprint: '',
    asOf: new Date(input.now ?? Date.now()).toISOString(),
    symbol,
    instrumentType,
    side,
    quantity,
    entryPrice: round(entryPrice),
    currentPrice: round(currentPrice),
    priceAvailable,
    multiplier,
    nav: round(nav),
    positionValue: round(positionValue),
    existingNotional: round(existingNotional),
    projectedPositionValue: round(projectedPositionValue),
    projectedTotalExposure: round(projectedTotalExposure),
    referenceNotional,
    scaleFactor: round(scaleFactor, 6),
    scaleClamped,
    signedReturnPct: round(signedReturnPct, 6),
    takeProfitPct: round(takeProfitPct, 6),
    stopLossPct: round(stopLossPct, 6),
    takeProfit: round(takeProfit, 6),
    stopLoss: round(stopLoss, 6),
    thesisStop,
    primaryStop: isStock ? 'ETF_SCALP_AND_RUNNER' : TRADING_POLICY.option.primary_stop,
    takeProfitDollar: round(takeProfitDollar),
    stopLossDollar: round(stopLossDollar),
    baseTakeProfitDollar: round(baseTakeProfitDollar),
    baseStopLossDollar: round(baseStopLossDollar),
    runnerActivationPct: isStock ? round(TRADING_POLICY.etf.runner_activation_pct * scaleFactor, 6) : null,
    runnerTrailPct: isStock ? round(TRADING_POLICY.etf.runner_trail_pct * scaleFactor, 6) : round(TRADING_POLICY.option.runner_trail_pct * scaleFactor, 6),
    timeStopMinutes: isStock ? TRADING_POLICY.etf.time_stop_min : null,
    partialTpPct: isStock ? null : round(takeProfitPct, 6),
    partialFraction: isStock ? null : TRADING_POLICY.option.partial_fraction,
    partialTpQuantity: isStock ? 0 : Math.floor(absQuantity * TRADING_POLICY.option.partial_fraction),
    suggestedOrderNotional: round(suggestedOrderNotional),
    suggestedQuantity,
    riskGates: {
      maxPositionPct: sizing.max_position_pct,
      maxTotalExposurePct: sizing.max_total_exposure_pct,
      positionCapUsd: round(positionCapUsd),
      remainingPositionCapacityUsd: round(remainingPositionCapacityUsd),
      remainingExposureCapacityUsd: round(remainingExposureCapacityUsd),
    },
  };
  plan.fingerprint = stableFingerprint({
    version: plan.version,
    symbol: plan.symbol,
    instrumentType: plan.instrumentType,
    side: plan.side,
    quantity: plan.quantity,
    entryPrice: plan.entryPrice,
    currentPrice: plan.currentPrice,
    nav: plan.nav,
    positionValue: plan.positionValue,
    scaleFactor: plan.scaleFactor,
    takeProfitPct: plan.takeProfitPct,
    stopLossPct: plan.stopLossPct,
    runnerActivationPct: plan.runnerActivationPct,
    runnerTrailPct: plan.runnerTrailPct,
    partialTpPct: plan.partialTpPct,
    thesisStop: plan.thesisStop,
  });
  return plan;
}
