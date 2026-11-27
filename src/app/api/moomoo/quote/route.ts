import { NextRequest, NextResponse } from 'next/server';
import { getMoomooClient } from '@/lib/moomoo/client';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const symbols = new URL(req.url).searchParams.get('symbols');
    if (!symbols) return NextResponse.json({ error: 'symbols required' }, { status: 400 });
    return NextResponse.json({ quotes: await getMoomooClient().getQuote(symbols.split(',')) });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}