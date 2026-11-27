import { NextResponse } from 'next/server';
import { buildPortfolio } from '@/lib/portfolio';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json(await buildPortfolio());
  } catch (error: any) {
    return NextResponse.json({ error: error.message, positions: [], portfolioRisk: null }, { status: 500 });
  }
}