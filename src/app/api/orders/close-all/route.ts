import { NextRequest, NextResponse } from 'next/server';
import { orderExecutor } from '@/lib/moomoo/direct-order';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    return NextResponse.json(await orderExecutor.closeAllPositions(body.reason || 'User close-all'));
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}