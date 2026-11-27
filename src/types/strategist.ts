export type Recommendation = 'BUY' | 'HOLD' | 'SELL';

export interface QuickAnalysis {
  symbol: string;
  recommendation: Recommendation;
  confidence: number;
  reasoning: string;
  price: number;
  technicals: { rsi: number; macd: string; trend: string };
  riskChecks: { passed: boolean; violations: string[] };
  estimatedTime: number;
}