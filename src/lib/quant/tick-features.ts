export interface TickFeatures {
  available: boolean;
  fresh: boolean;
  count: number;
  firstAt: string | null;
  lastAt: string | null;
  ageMs: number | null;
  spanMs: number;
  tradesPerSecond: number | null;
  lastPrice: number | null;
  priceChangePct: number | null;
  buyVolume: number;
  sellVolume: number;
  neutralVolume: number;
  directionalImbalance: number | null;
  lateTickRatio: number;
  period: string | null;
  error?: string;
}

/** Pure normalization for moomoo ticker_list; no broker or clock side effects. */
export function normalizeTickFeatures(raw: any, now = Date.now()): TickFeatures {
  const source = Array.isArray(raw) ? raw : raw?.ticker_list;
  const records = Array.isArray(source) ? source : [];
  const period = String(records.find((t: any) => t?.period_type)?.period_type || '').toUpperCase() || null;
  const ticks = records
    .map((t: any) => ({
      price: Number(t?.price),
      at: Number(t?.time),
      volume: Number(t?.volume),
      direction: String(t?.ticker_direction || '').toUpperCase(),
      type: String(t?.ticker_type || '').toUpperCase(),
    }))
    .filter((t: any) => Number.isFinite(t.price) && t.price > 0 && Number.isFinite(t.at) && t.at > 0 && Number.isFinite(t.volume) && t.volume >= 0)
    .sort((a: any, b: any) => a.at - b.at);

  if (!ticks.length) {
    return {
      available: false, fresh: false, count: 0, firstAt: null, lastAt: null,
      ageMs: null, spanMs: 0, tradesPerSecond: null, lastPrice: null,
      priceChangePct: null, buyVolume: 0, sellVolume: 0, neutralVolume: 0,
      directionalImbalance: null, lateTickRatio: 0, period, error: 'No valid tick records returned',
    };
  }

  const firstAt = ticks[0].at;
  const lastAt = ticks[ticks.length - 1].at;
  const ageMs = Math.max(0, now - lastAt);
  const spanMs = Math.max(0, lastAt - firstAt);
  const buyVolume = ticks.filter(t => t.direction === 'BUY').reduce((sum, t) => sum + t.volume, 0);
  const sellVolume = ticks.filter(t => t.direction === 'SELL').reduce((sum, t) => sum + t.volume, 0);
  const neutralVolume = ticks.filter(t => t.direction === 'NEUTRAL').reduce((sum, t) => sum + t.volume, 0);
  const directionalVolume = buyVolume + sellVolume;
  const firstPrice = ticks[0].price;
  const lastPrice = ticks[ticks.length - 1].price;

  return {
    available: true,
    fresh: ageMs <= 120_000,
    count: ticks.length,
    firstAt: new Date(firstAt).toISOString(),
    lastAt: new Date(lastAt).toISOString(),
    ageMs,
    spanMs,
    tradesPerSecond: spanMs > 0 ? (ticks.length - 1) / (spanMs / 1000) : null,
    lastPrice,
    priceChangePct: firstPrice > 0 ? (lastPrice - firstPrice) / firstPrice * 100 : null,
    buyVolume,
    sellVolume,
    neutralVolume,
    directionalImbalance: directionalVolume > 0 ? (buyVolume - sellVolume) / directionalVolume : null,
    lateTickRatio: ticks.filter(t => t.type === 'LATE').length / ticks.length,
    period,
  };
}
