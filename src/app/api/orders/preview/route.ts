import { NextRequest, NextResponse } from 'next/server';
import { orderExecutor, OrderParams } from '@/lib/moomoo/direct-order';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const schema = z.object({
  symbol: z.string().min(1),
  action: z.enum(['BUY', 'SELL']),
  quantity: z.number().positive(),
  orderType: z.enum(['MARKET', 'LIMIT']),
  price: z.number().positive().optional(),
  reason: z.string().optional(),
  extended: z.boolean().optional(),
  thesisKey: z.string().trim().min(1).max(120).optional(),
  underlyingThesisStop: z.number().positive().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const params = schema.parse(await req.json()) as OrderParams;
    return NextResponse.json(await orderExecutor.previewOrder(params));
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
}