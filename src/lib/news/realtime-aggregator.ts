/**
 * Realtime news aggregator — moomoo CLI news search across watchlist.
 * 30s cache, dedupe, heuristic impact/sentiment tagging.
 */
import { getMoomooClient } from '../moomoo/client.ts';
import { store } from '../store.ts';

const HIGH_KEYWORDS = ['earnings', '财报', 'ipo', '上市', 'fed', 'powell', 'cpi', 'rate cut', '降息', '加息', 'guidance', '指引', 'merger', '收购', 'bankruptcy', '破产', 'investigation', '调查', 'upgrade', 'downgrade', '评级', 'halt', '停牌'];
const BULL_KEYWORDS = ['beat', '超预期', 'surge', '大涨', 'rally', 'upgrade', '上调', 'buy', '买入', 'record', '新高', 'growth', '增长', 'profit', '盈利', 'approval', '批准', 'launch', '发布'];
const BEAR_KEYWORDS = ['miss', '不及预期', 'plunge', '大跌', 'drop', '下跌', 'downgrade', '下调', 'sell', '卖出', 'loss', '亏损', 'lawsuit', '诉讼', 'cut', '削减', 'layoff', '裁员', 'warning', '警告', 'recall', '召回'];

function tag(title: string, summary = '') {
  const text = (title + ' ' + summary).toLowerCase();
  const impact = HIGH_KEYWORDS.some(k => text.includes(k)) ? 'HIGH' : 'MEDIUM';
  const bull = BULL_KEYWORDS.filter(k => text.includes(k)).length;
  const bear = BEAR_KEYWORDS.filter(k => text.includes(k)).length;
  const sentiment = bull > bear ? 'BULLISH' : bear > bull ? 'BEARISH' : 'NEUTRAL';
  return { impact, sentiment };
}

export interface NewsItem {
  id: string;
  title: string;
  summary: string;
  source: string;
  url?: string;
  publishedAt: string;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  sentiment: 'BULLISH' | 'NEUTRAL' | 'BEARISH';
  symbols: string[];
}

/** Merge cached and fresh feeds without mutating either input. */
export function mergeNewsItems(lists: NewsItem[][], limit = 50): NewsItem[] {
  const seen = new Set<string>();
  const merged: NewsItem[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const title = String(item.title || '');
      if (!title) continue;
      const key = title.slice(0, 60);
      if (seen.has(key)) {
        const existing = merged.find(m => m.title.slice(0, 60) === key);
        if (existing) existing.symbols = Array.from(new Set([...existing.symbols, ...(item.symbols || [])]));
        continue;
      }
      seen.add(key);
      merged.push({ ...item, title, symbols: [...(item.symbols || [])] });
    }
  }
  merged.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  return merged.slice(0, limit);
}

class RealtimeNewsAggregator {
  private moomoo = getMoomooClient();
  private watchlistInFlight: Promise<NewsItem[]> | null = null;

  async getRealtimeNews(symbol: string, size = 3): Promise<NewsItem[]> {
    try {
      const raw = await this.moomoo.searchNews(symbol, size);
      const candidates = Array.isArray(raw) ? raw : (raw?.items ?? raw?.news ?? []);
      const items = Array.isArray(candidates) ? candidates : [];
      return items.map((n: any, i: number) => {
        const title = String(n.title || n.news_title || n || '');
        const summary = n.abstract || n.summary || '';
        const t = tag(title, summary);
        const pubRaw = n.publish_time || n.time;
        const pub = pubRaw ? new Date(typeof pubRaw === 'number' ? pubRaw : Date.parse(pubRaw) || Date.now()).toISOString() : new Date().toISOString();
        return {
          id: `${symbol}-${n.news_id || i}-${pub.slice(0, 16)}`,
          title,
          summary: summary.slice(0, 200),
          source: n.source || 'moomoo',
          url: n.url || n.source_url,
          publishedAt: pub,
          impact: t.impact as any,
          sentiment: t.sentiment as any,
          symbols: [symbol],
        };
      });
    } catch (e) {
      console.warn(`news deferred for ${symbol}:`, e instanceof Error ? e.message : String(e));
      return [];
    }
  }

  async getWatchlistNews(): Promise<NewsItem[]> {
    if (this.watchlistInFlight) return this.watchlistInFlight;
    this.watchlistInFlight = this.refreshWatchlistNews();
    try {
      return await this.watchlistInFlight;
    } finally {
      this.watchlistInFlight = null;
    }
  }

  private async refreshWatchlistNews(): Promise<NewsItem[]> {
    const now = Date.now();
    if (now - store.lastNews.at < 30_000 && store.lastNews.items.length) {
      return store.lastNews.items;
    }
    const watchlist = (process.env.WATCHLIST || 'QQQ,SPY,BE,SNDK,MU,ASST,COIN,GS,AMD,RKLB')
      .split(',').map(s => s.trim()).filter(Boolean).slice(0, 10);
    const results: NewsItem[][] = [];
    // Sequential reads avoid a burst of CLI processes and broker rate limits.
    for (let i = 0; i < watchlist.length; i++) {
      results.push(await this.getRealtimeNews(watchlist[i], 2));
      if (i < watchlist.length - 1) await new Promise(resolve => setTimeout(resolve, 500));
    }

    // Keep the last good feed if a limited refresh returns partial/no results.
    const top = mergeNewsItems([store.lastNews.items, ...results]);
    store.lastNews = { at: now, items: top };
    return top;
  }
}

let agg: RealtimeNewsAggregator | null = null;
export function getNewsAggregator() {
  if (!agg) agg = new RealtimeNewsAggregator();
  return agg;
}
export const newsAggregator = {
  getRealtimeNews: (s: string, n?: number) => getNewsAggregator().getRealtimeNews(s, n),
  getWatchlistNews: () => getNewsAggregator().getWatchlistNews(),
};