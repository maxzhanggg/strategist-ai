export type PositionType = 'STOCK' | 'OPTION' | 'OPTION_0DTE';
export type RiskLevel = 'HEALTHY' | 'WARNING' | 'ALERT';

export interface Position {
  id: string;
  symbol: string;
  quantity: number;
  entryPrice: number;
  entryTime: Date;
  currentPrice?: number;
  stopLoss: number;
  takeProfit: number;
  positionType: PositionType;
  thesis?: string;
  thesisInvalidPrice?: number;
  unrealizedPnL?: number;
  unrealizedPnLPercent?: number;
  mfe: number;
  mae: number;
  holdingMinutes?: number;
  riskLevel: RiskLevel;
  distanceToStopLoss?: number;
  distanceToTakeProfit?: number;
  runnerActive?: boolean;
  partialTpDue?: boolean;
  partialTpQuantity?: number;
  runnerExitDue?: boolean;
  scaleFactor?: number;
  scaleClamped?: boolean;
  positionValue?: number;
  tpPctAdj?: number;
  slPctAdj?: number;
  takeProfitDollar?: number;
  stopLossDollar?: number;
  runnerActivationPct?: number | null;
  runnerTrailPct?: number | null;
  priceAvailable?: boolean;
  quoteSource?: string;
  riskPlan?: any;
  episode?: any;
  episodeRisk?: any;
}

export interface RiskMetrics {
  totalExposure: number;
  maxDrawdown: number;
  positionCount: number;
  largestPosition: number;
  violations: RiskViolation[];
}

export interface RiskViolation {
  type: 'POSITION_SIZE' | 'TOTAL_EXPOSURE' | 'DRAWDOWN' | 'TIME_LIMIT';
  severity: 'WARNING' | 'ALERT';
  message: string;
  position?: Position;
}

export interface PrefilledOrder {
  symbol: string;
  action: 'BUY' | 'SELL';
  quantity: number;
  orderType: 'MARKET' | 'LIMIT';
  price?: number;
  reason: string;
  riskLevel?: RiskLevel;
}