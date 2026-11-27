import { NextRequest, NextResponse } from 'next/server';
import { getMoomooClient } from '@/lib/moomoo/client';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const sp = new URL(req.url).searchParams;
    const symbol = sp.get('symbol');
    if (!symbol) return NextResponse.json({ error: 'symbol required' }, { status: 400 });
    const moomoo = getMoomooClient();
    const raw = await moomoo.getOptionChain(symbol, sp.get('start') || undefined, sp.get('end') || undefined);
    const list: any[] = raw?.option_chain || (Array.isArray(raw) ? raw : []);

    let contracts: any[] = list.map((c: any) => ({
      symbol: c.code,
      code: c.code,
      name: c.name,
      strike_price: c.strike_price,
      expiry_date: c.strike_time || c.expiry_date,
      option_type: c.option_type,
      lot_size: c.lot_size || 100,
    }));

    const expiry = sp.get('expiry');
    if (expiry) {
      contracts = contracts.filter(c => c.expiry_date === expiry);
      for (let i = 0; i < contracts.length; i += 40) {
        const chunk = contracts.slice(i, i + 40);
        try {
          const quotes = await moomoo.getQuote(chunk.map(c => c.code));
          const qmap = new Map(quotes.map((q: any) => [q.code, q]));
          for (const c of chunk) {
            const q: any = qmap.get(c.code);
            if (q) {
              c.last_price = q.last_price;
              c.volume = q.volume;
              c.open_interest = q.option_ex_data?.open_interest;
              c.prev_close = q.prev_close_price;
            }
          }
        } catch { /* quotes optional */ }
      }
    }

    const expiries = Array.from(new Set(list.map((c: any) => c.strike_time || c.expiry_date))).sort();
    return NextResponse.json({ chain: contracts, expiries });
  } catch (error: any) {
    return NextResponse.json({ error: error.message, chain: [], expiries: [] }, { status: 500 });
  }
}