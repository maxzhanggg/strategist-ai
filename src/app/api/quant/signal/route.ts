import { NextRequest, NextResponse } from 'next/server';
import { getQuantSignals } from '@/lib/quant/local-engine';
import { normalizeQuantSymbols, type QuantSymbol } from '@/lib/quant/symbols';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  let symbols: QuantSymbol[];
  try {
    symbols = normalizeQuantSymbols(req.nextUrl.searchParams.get('symbol'));
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  try {
    const force = req.nextUrl.searchParams.get('force') === '1';
    return NextResponse.json(await getQuantSignals({ force, symbols }));
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
