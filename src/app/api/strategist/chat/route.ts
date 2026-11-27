import { NextRequest, NextResponse } from 'next/server';
import { askStrategist, llmEnabled } from '@/lib/strategist/qca-provider';
import { getStrategistEngine } from '@/lib/strategist/engine';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  let message = '';
  try {
    const { message: m, deep } = await req.json();
    message = m || '';
    if (!message.trim()) return NextResponse.json({ error: 'message required' }, { status: 400 });

    if (llmEnabled()) {
      const prefix = deep
        ? '【深度模式】完整四层分析：数据→分析→多空辩论→大师圆桌，输出BUY/HOLD/SELL+失效条件+仓位建议。标的：'
        : '【快答模式】简洁回答（3-6行）：方向+证据+失效条件+风控。问题：';
      const r = await askStrategist(prefix + message, deep ? 300000 : 150000);
      return NextResponse.json({ mode: 'llm', text: r.text, sessionId: r.sessionId });
    }

    const ticker = message.trim().toUpperCase().replace(/^US\./, '');
    if (/^[A-Z]{1,6}(\d{6}[CP]\d+)?$/.test(ticker)) {
      const a = await getStrategistEngine().quickAnalyze(ticker);
      return NextResponse.json({ mode: 'rules', analysis: a, note: 'Local rules engine (configure QODER_PAT to enable the cloud multi-Agent Advisor)' });
    }
    return NextResponse.json({ mode: 'unavailable', text: 'Cloud Advisor is not enabled. Configure QODER_PAT and restart; ticker quick answers remain available locally.' });
  } catch (error: any) {
    const msg = String(error?.message || '');
    if (msg.includes('402') || msg.includes('credit')) {
      // Cloud credits exhausted: local ticker analysis and all local risk controls remain available.
      const ticker = message.trim().toUpperCase().replace(/^US\./, '');
      if (/^[A-Z]{1,6}(\d{6}[CP]\d+)?$/.test(ticker)) {
        try {
          const a = await getStrategistEngine().quickAnalyze(ticker);
          return NextResponse.json({ mode: 'rules_fallback', analysis: a, text: 'Cloud Advisor credits are exhausted (QCA 402); switched to the local rules engine.' });
        } catch { /* fall through */ }
      }
      return NextResponse.json({
        mode: 'credit_exhausted',
        text: 'Cloud Advisor credits are exhausted (QCA 402). Renew the Qoder plan or add resources. Click-triggered quant signals and all local risk controls remain available; cloud service resumes after credits are restored.',
      });
    }
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}