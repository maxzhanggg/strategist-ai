/**
 * Strategist rules engine — fallback when QODER_PAT absent.
 * z-signal + RSI + risk checks. Advisory only.
 */
import { getMoomooClient, normalizeSymbol } from '../moomoo/client';
import { minutesSinceOpen } from '../utils/timezone';
import { QuickAnalysis, Recommendation } from '@/types/strategist';

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0];
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[0] : values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function rsi(closes: number[], period = 14): number {
  if (closes.length < period + 1) return 50;
  let gain = 0, loss = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

function realizedVol(closes: number[], n = 20): number {
  const rets: number[] = [];
  for (let i = Math.max(1, closes.length - n); i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length || 1);
  return Math.sqrt(variance) * Math.sqrt(390);
}

export class StrategistEngine {
  private moomoo = getMoomooClient();

  async quickAnalyze(symbol: string): Promise<QuickAnalysis> {
    const t0 = Date.now();
    const sym = normalizeSymbol(symbol);
    const [quotes, klineRaw, newsRaw] = await Promise.all([
      this.moomoo.getQuote(sym),
      this.moomoo.getKline(sym, 1, 120).catch(() => null),
      this.moomoo.searchNews(sym.replace(/^US\./, ''), 3).catch(() => []),
    ]);
    const q = quotes[0] || {};
    const bars = klineRaw?.kline_list || [];
    const closes = bars.map((b: any) => parseFloat(b.close_price)).filter((x: number) => x > 0);
    const news = (Array.isArray(newsRaw) ? newsRaw : (newsRaw?.items || [])).slice(0, 3).map((n: any) => n.title || '');
    const price = parseFloat(q.last_price ?? closes[closes.length - 1] ?? 0);

    let rsiVal = 50, z = 0, trend = '数据不足', vol = 0;
    if (closes.length >= 30) {
      const f = ema(closes, 9), s = ema(closes, 21);
      const ef = f[f.length - 1], es = s[s.length - 1];
      vol = realizedVol(closes) || 1e-6;
      z = (ef - es) / es / vol * Math.sqrt(390);
      trend = ef > es * 1.001 ? '上升' : ef < es * 0.999 ? '下降' : '震荡';
      rsiVal = rsi(closes);
    }

    const minsOpen = minutesSinceOpen();
    const violations: string[] = [];
    if (minsOpen === null) violations.push('Market closed: no intraday setup');
    else if (minsOpen < 60 && minsOpen > -60) violations.push('开盘1小时内：IVDDC默认观望窗口');
    if (rsiVal > 75) violations.push(`RSI ${rsiVal.toFixed(0)} 超买`);
    if (rsiVal < 25) violations.push(`RSI ${rsiVal.toFixed(0)} 超卖`);

    let recommendation: Recommendation = 'HOLD';
    let confidence = 50;
    const reasons: string[] = [];
    if (z > 0.8 && trend === '上升' && rsiVal < 72) {
      recommendation = 'BUY'; confidence = Math.min(85, 55 + z * 8);
      reasons.push(`z=+${z.toFixed(2)}>0.8，EMA多头，漂移向上`);
    } else if (z < -0.8 && trend === '下降' && rsiVal > 28) {
      recommendation = 'SELL'; confidence = Math.min(85, 55 + Math.abs(z) * 8);
      reasons.push(`z=${z.toFixed(2)}<-0.8，漂移向下`);
    } else {
      reasons.push(`z=${z.toFixed(2)}未达±0.8，趋势${trend}，观望`);
    }
    if (violations.length) confidence = Math.max(30, confidence - 15);
    reasons.push(`RSI=${rsiVal.toFixed(1)}，年化波动${(vol * 100).toFixed(1)}%`);
    if (news.length) reasons.push(`头条: ${news[0]}`);
    reasons.push('规则引擎（PAT配置后走云端多agent军师）· 仅建议');

    return {
      symbol: sym.replace(/^US\./, ''),
      recommendation,
      confidence: Math.round(confidence),
      reasoning: reasons.join('；'),
      price,
      technicals: { rsi: Math.round(rsiVal), macd: z > 0 ? '多头' : '空头', trend },
      riskChecks: { passed: violations.length === 0, violations },
      estimatedTime: Date.now() - t0,
    };
  }
}

let engine: StrategistEngine | null = null;
export function getStrategistEngine() {
  if (!engine) engine = new StrategistEngine();
  return engine;
}