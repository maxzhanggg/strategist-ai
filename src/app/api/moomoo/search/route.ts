import { NextRequest, NextResponse } from 'next/server';
import { getMoomooClient, normalizeSymbol } from '@/lib/moomoo/client';
import { relatedETFs } from '@/lib/etf-map';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const q = new URL(req.url).searchParams.get('q')?.trim();
    if (!q) return NextResponse.json({ error: 'q required' }, { status: 400 });
    const moomoo = getMoomooClient();
    const symbol = normalizeSymbol(q);
    const bare = symbol.replace(/^US\./, '');
    const etfs = relatedETFs(bare);

    const allSymbols = [symbol, ...etfs.map(e => `US.${e.symbol}`)];
    let quotes: any[] = [];
    try { quotes = await moomoo.getQuote(allSymbols); } catch { /* partial ok */ }
    const quoteMap = new Map(quotes.map((x: any) => [x.code || x.symbol, x]));

    const main = quoteMap.get(symbol);
    if (!main) {
      const found = await moomoo.searchSymbol(q).catch(() => null);
      return NextResponse.json({ found: false, symbol: bare, searchResults: found, etfs: [] });
    }

    return NextResponse.json({
      found: true,
      symbol: bare,
      name: main.name || main.stock_name || bare,
      quote: main,
      etfs: etfs.map(e => ({ ...e, quote: quoteMap.get(`US.${e.symbol}`) || null })),
      hasOptions: true,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}