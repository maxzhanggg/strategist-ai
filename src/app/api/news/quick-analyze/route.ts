import { NextRequest, NextResponse } from 'next/server';
import { getStrategistEngine } from '@/lib/strategist/engine';
import { store } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const { newsId, title, symbols } = await req.json();
    const item = store.lastNews.items.find((n: any) => n.id === newsId);
    const symbol = symbols?.[0] || item?.symbols?.[0];
    const headline = title || item?.title || '';
    if (!symbol) {
      return NextResponse.json({ summary: `"${headline}" — impact ${item?.impact || 'MEDIUM'}, direction ${item?.sentiment || 'NEUTRAL'}. Local rules engine.` });
    }
    const analysis = await getStrategistEngine().quickAnalyze(symbol);
    const summary = `"${headline}"\n${symbol} now: ${analysis.recommendation} (confidence ${analysis.confidence}%)\n${analysis.reasoning}\nImpact: ${item?.impact || 'MEDIUM'} · advice only`;
    return NextResponse.json({ summary, analysis });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}