'use client';
import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { NewsCard } from './NewsCard';

const HAN_TEXT = /[\u3400-\u9fff]/;

function englishError(value: unknown, fallback: string): string {
  const message = String(value ?? '').trim();
  return message && !HAN_TEXT.test(message) ? message : fallback;
}

export function NewsFeed() {
  const [news, setNews] = useState<any[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const fetchNews = () => fetch('/api/news/realtime')
      .then(r => r.json())
      .then(d => { setNews(d.news || []); setError(d.error ? englishError(d.error, 'Unable to load news.') : ''); })
      .catch(e => setError(englishError(e.message, 'Unable to load news.')));
    fetchNews();
    const interval = setInterval(fetchNews, 30000);
    return () => clearInterval(interval);
  }, []);

  return (
    <Card className="h-full min-h-0 flex flex-col overflow-hidden">
      <div className="p-4 border-b border-gray-800">
        <h2 className="text-lg font-semibold">Live news</h2>
        <p className="text-xs text-gray-500">Multi-symbol moomoo feed · 30s refresh · HIGH impact highlighted</p>
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {error && <p className="text-xs text-red-400">{error}</p>}
        {news.length === 0 && !error && <p className="text-xs text-gray-500">Loading…</p>}
        {news.map(item => <NewsCard key={item.id} news={item} />)}
      </div>
    </Card>
  );
}