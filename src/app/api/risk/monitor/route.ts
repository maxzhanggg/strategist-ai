import { NextResponse } from 'next/server';
import { buildPortfolio } from '@/lib/portfolio';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const data = await buildPortfolio();
    return NextResponse.json({ portfolioRisk: data.portfolioRisk, account: data.account, positions: data.positions, dataFresh: data.dataFresh, dataStatus: data.dataStatus, error: data.error, retryAfterMs: data.retryAfterMs });
  } catch (error: any) {
    return NextResponse.json({ error: error.message, portfolioRisk: null }, { status: 500 });
  }
}