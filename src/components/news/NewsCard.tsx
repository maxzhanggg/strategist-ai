'use client';
import { useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

interface NewsCardProps {
  news: any;
}

const HAN_TEXT = /[\u3400-\u9fff]/;

function englishError(value: unknown, fallback: string): string {
  const message = String(value ?? '').trim();
  return message && !HAN_TEXT.test(message) ? message : fallback;
}

function timeAgo(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const mins = Math.floor((Date.now() - t) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return `${Math.floor(hrs / 24)} d ago`;
}

export function NewsCard({ news }: NewsCardProps) {
  const [analysis, setAnalysis] = useState('');
  const [loading, setLoading] = useState(false);

  const impactColor = {
    HIGH: 'bg-red-500/20 text-red-300',
    MEDIUM: 'bg-yellow-500/20 text-yellow-300',
    LOW: 'bg-gray-500/20 text-gray-300',
  }[news.impact as string] || 'bg-gray-500/20 text-gray-300';

  const sentimentEmoji = { BULLISH: '📈', NEUTRAL: '➡️', BEARISH: '📉' }[news.sentiment as string] || '➡️';

  const quickAnalyze = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/news/quick-analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newsId: news.id, title: news.title, symbols: news.symbols }),
      });
      const a = await res.json();
      if (a.summary) {
        setAnalysis(a.summary);
      } else {
        setAnalysis(englishError(a.error, 'No analysis result available.'));
      }
    } catch (e: any) { setAnalysis('Analysis failed: ' + englishError(e.message, 'Please try again.')); }
    finally { setLoading(false); }
  };

  return (
    <Card className={`p-3 ${news.impact === 'HIGH' ? 'border-2 border-red-500' : ''}`}>
      <div className="flex items-start justify-between gap-2 mb-1.5">
        <h3 className="text-xs font-semibold leading-snug flex-1">
          {news.url ? <a href={news.url} target="_blank" rel="noreferrer" className="hover:text-blue-300">{news.title}</a> : news.title}
        </h3>
        <span>{sentimentEmoji}</span>
      </div>
      <div className="flex items-center gap-1.5 text-[10px] text-gray-500 mb-1.5">
        <span>{news.source}</span><span>·</span><span>{timeAgo(news.publishedAt)}</span>
      </div>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1 flex-wrap">
          <span className={`text-[10px] px-1.5 py-0.5 rounded ${impactColor}`}>{news.impact}</span>
          {news.symbols.slice(0, 3).map((s: string) => (
            <span key={s} className="text-[10px] bg-blue-500/20 text-blue-300 px-1.5 py-0.5 rounded">{s}</span>
          ))}
        </div>
        <Button variant="ghost" size="sm" className="h-6 text-[10px]" onClick={quickAnalyze} disabled={loading}>
          {loading ? '...' : 'Quick take'}
        </Button>
      </div>
      {analysis && <div className="mt-2 text-[11px] bg-gray-800 rounded p-2 whitespace-pre-wrap text-gray-300">{analysis}</div>}
    </Card>
  );
}