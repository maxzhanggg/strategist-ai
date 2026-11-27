import { NextRequest, NextResponse } from 'next/server';
import { getStrategistEngine } from '@/lib/strategist/engine';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const { symbol } = await req.json();
    if (!symbol) return NextResponse.json({ error: 'symbol required' }, { status: 400 });
    return NextResponse.json(await getStrategistEngine().quickAnalyze(symbol));
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}