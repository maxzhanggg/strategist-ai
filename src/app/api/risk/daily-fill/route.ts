import { NextResponse } from 'next/server';
import { getDailyFillStatus } from '@/lib/risk/daily-fill-limit';
import { TRADING_POLICY } from '@/lib/risk/position-plan';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json(await getDailyFillStatus());
  } catch (error: any) {
    return NextResponse.json({
      allowed: false,
      cap: TRADING_POLICY.sizing.official_daily_fill_order_cap,
      error: error.message,
      failClosed: true,
    }, { status: 503 });
  }
}
