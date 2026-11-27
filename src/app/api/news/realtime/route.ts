import { NextRequest, NextResponse } from 'next/server';
import { newsAggregator } from '@/lib/news/realtime-aggregator';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const symbolsParam = new URL(req.url).searchParams.get('symbols');
    if (symbolsParam) {
      const symbols = symbolsParam.split(',').map(s => s.trim()).filter(Boolean).slice(0, 10);
      const lists: any[][] = [];
      for (let i = 0; i < symbols.length; i++) {
        lists.push(await newsAggregator.getRealtimeNews(symbols[i], 3));
        if (i < symbols.length - 1) await new Promise(resolve => setTimeout(resolve, 500));
      }
      const merged = lists.flat().sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
      return NextResponse.json({ news: merged.slice(0, 50) });
    }
    return NextResponse.json({ news: await newsAggregator.getWatchlistNews() });
  } catch (error: any) {
    return NextResponse.json({ error: error.message, news: [] }, { status: 500 });
  }
}