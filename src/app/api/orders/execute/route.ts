import { NextRequest, NextResponse } from 'next/server';
import { orderExecutor } from '@/lib/moomoo/direct-order';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const schema = z.object({ pendingId: z.string().uuid() });

export async function POST(req: NextRequest) {
  try {
    const { pendingId } = schema.parse(await req.json());
    return NextResponse.json(await orderExecutor.executeOrder(pendingId));
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error.message }, { status: 400 });
  }
}