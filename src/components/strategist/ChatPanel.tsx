'use client';
import { useState, useRef, useEffect } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const HAN_TEXT = /[\u3400-\u9fff]/;

function englishError(value: unknown, fallback: string): string {
  const message = String(value ?? '').trim();
  return message && !HAN_TEXT.test(message) ? message : fallback;
}

function englishRiskCheck(value: unknown, analysis: any): string {
  const text = String(value ?? '').trim();
  if (!HAN_TEXT.test(text)) return text;
  if (text.includes('IVDDC')) return 'Within the first hour after open: IVDDC observation window by default.';
  if (text.includes('RSI')) {
    const rsi = Number(analysis?.technicals?.rsi ?? text.match(/\d+(?:\.\d+)?/)?.[0] ?? 0);
    if (rsi > 75) return `RSI ${rsi.toFixed(0)} is overbought.`;
    if (rsi < 25) return `RSI ${rsi.toFixed(0)} is oversold.`;
    return `RSI ${rsi.toFixed(0)} triggered a risk check.`;
  }
  return 'Risk check warning.';
}

function rulesNotice(mode: string): string {
  if (mode === 'rules_fallback') return '⚠️ Cloud advisor credits exhausted (QCA 402); using the local rules engine.';
  return 'Local rules engine · Configure QODER_PAT to enable the cloud multi-agent advisor · Advice only';
}

function unavailableNotice(mode: string): string {
  if (mode === 'credit_exhausted') {
    return '⚠️ Cloud advisor credits exhausted (QCA 402). Renew the Qoder plan or purchase resources to restore cloud analysis. Local quant signals and risk controls remain available.';
  }
  return 'Cloud advisor is not enabled. Configure QODER_PAT and restart to enable it. Ticker quick analysis is currently available.';
}

export function ChatPanel() {
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [deepMode, setDeepMode] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, loading]);

  const ask = async (text?: string, deep?: boolean) => {
    const s = (text ?? input).trim();
    if (!s) return;
    const useDeep = deep ?? deepMode;
    setLoading(true);
    setMessages(prev => [...prev, { role: 'user', content: (useDeep ? '[Deep] ' : '') + s }]);
    setInput('');
    try {
      const res = await fetch('/api/strategist/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: s, deep: useDeep }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error);
      setMessages(prev => [...prev, { role: 'assistant', ...d }]);
    } catch (e: any) {
      setMessages(prev => [...prev, { role: 'assistant', mode: 'error', text: englishError(e.message, 'The advisor request failed.') }]);
    } finally { setLoading(false); }
  };

  return (
    <Card className="h-full min-h-0 flex flex-col overflow-hidden">
      <div className="p-4 border-b border-gray-800 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Strategist AI <span className="text-xs text-gray-500">Multi-agent · Advice only</span></h2>
        <label className="flex items-center gap-1.5 text-xs text-gray-400 cursor-pointer">
          <input type="checkbox" checked={deepMode} onChange={e => setDeepMode(e.target.checked)} className="accent-purple-500" />
          Deep mode
        </label>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {messages.length === 0 && (
          <div className="text-sm text-gray-500 space-y-2">
            <p>Ask directly (for example, &quot;Can I enter QQQ now?&quot; or &quot;How do I choose SPY options?&quot;). The cloud coordinator delegates to quant and risk-audit agents.</p>
            <p>Without a configured PAT, the local rules engine provides a quick answer.</p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {['QQQ', 'SPY', 'TQQQ', 'SQQQ', 'SOXL', 'SNDK', 'BE', 'ASST'].map(s => (
                <Button key={s} variant="outline" size="sm" onClick={() => ask(s)}>{s}</Button>
              ))}
            </div>
          </div>
        )}
        {messages.map((msg, idx) => (
          <div key={idx}>
            {msg.role === 'user' ? (
              <div className="bg-blue-500/20 p-2.5 rounded-lg text-sm">{msg.content}</div>
            ) : msg.mode === 'llm' ? (
              <div className="bg-gray-800 p-3 rounded-lg text-sm whitespace-pre-wrap leading-relaxed border-l-2 border-purple-500">
                {msg.text}
                <div className="text-[10px] text-gray-500 mt-2">Cloud multi-agent advisor · Session {msg.sessionId?.slice(0, 12)}… · Advice only</div>
              </div>
            ) : msg.mode === 'rules' || msg.mode === 'rules_fallback' ? (
              <div className="bg-gray-800 p-3 rounded-lg space-y-1.5 text-sm">
                <div className="flex items-center gap-2">
                  <span>{msg.analysis.recommendation === 'BUY' ? '🟢' : msg.analysis.recommendation === 'SELL' ? '🔴' : '🟡'}</span>
                  <span className="font-bold">{msg.analysis.recommendation}</span>
                  <span className="text-xs text-gray-400">Confidence {msg.analysis.confidence}% · {msg.analysis.estimatedTime}ms</span>
                </div>
                <p className="text-xs leading-relaxed">{msg.analysis.reasoning}</p>
                {msg.analysis.riskChecks?.violations?.map((v: string, i: number) => (
                  <p key={i} className="text-xs text-yellow-400">⚠️ {englishRiskCheck(v, msg.analysis)}</p>
                ))}
                <div className="text-[10px] text-gray-500">{rulesNotice(msg.mode)}</div>
              </div>
            ) : (msg.mode === 'unavailable' || msg.mode === 'credit_exhausted') ? (
              <div className="bg-yellow-500/10 border border-yellow-600/40 p-3 rounded-lg text-xs text-yellow-200 whitespace-pre-wrap">{unavailableNotice(msg.mode)}</div>
            ) : (
              <div className="bg-red-500/20 p-2.5 rounded-lg text-xs text-red-300">Failed: {englishError(msg.text || msg.error, 'The advisor request failed.')}</div>
            )}
          </div>
        ))}
        {loading && <div className="text-center text-gray-400 text-sm py-2">
          <div className="inline-block animate-spin rounded-full h-6 w-6 border-b-2 border-gray-400"></div>
          <p className="mt-1">{deepMode ? 'Running deep analysis (1–3 minutes)…' : 'Advisor is thinking (multi-agent delegation may take 30–90 seconds)…'}</p>
        </div>}
        <div ref={bottomRef} />
      </div>

      <div className="p-3 border-t border-gray-800 flex gap-2">
        <Input value={input} onChange={e => setInput(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && ask()}
          placeholder="Ask the advisor: Can I enter QQQ? / How do I choose SPY options? ..." disabled={loading} />
        <Button onClick={() => ask()} disabled={loading}>Ask</Button>
      </div>
    </Card>
  );
}