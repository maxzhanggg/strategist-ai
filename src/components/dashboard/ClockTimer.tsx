'use client';
import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

const HAN_TEXT = /[\u3400-\u9fff]/;

function englishError(value: unknown, fallback: string): string {
  const message = String(value ?? '').trim();
  return message && !HAN_TEXT.test(message) ? message : fallback;
}

export function ClockTimer() {
  const [data, setData] = useState<any>(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState('');

  useEffect(() => {
    const fetchTime = () => fetch('/api/market/time-to-close').then(r => r.json()).then(setData).catch(() => {});
    fetchTime();
    const interval = setInterval(fetchTime, 1000);
    return () => clearInterval(interval);
  }, []);

  if (!data?.timeToClose) return null;
  const t = data.timeToClose;
  const isUrgent = data.shouldForceClose;
  const phaseLabel: Record<string, string> = {
    PREMARKET: 'Pre-market', OPEN: 'Market open', FORCE_CLOSE_WINDOW: '⚠️ Forced-close window', AFTERHOURS: 'After-hours', CLOSED: 'Closed',
  };

  const handleForceClose = async () => {
    if (!confirming) { setConfirming(true); return; }
    const res = await fetch('/api/orders/close-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: '15:50 ET end-of-day forced close (user confirmed)' }),
    });
    const r = await res.json();
    const errors = (r.errors || []).map((error: unknown) => englishError(error, 'A close request failed.'));
    setResult(r.success ? `✅ Closed ${r.orders.length} orders` : `Partially failed: ${errors.join('; ')}`);
    setConfirming(false);
  };

  return (
    <Card className={`p-4 ${isUrgent ? 'border-2 border-red-500 animate-pulse' : ''}`}>
      <div className="text-center">
        <div className="text-xs text-gray-400 mb-1">
          Time to close (4:00 PM ET) · {phaseLabel[data.phase] || data.phase} · HK time {data.displayHK}
        </div>
        <div className={`text-3xl font-mono font-bold ${isUrgent ? 'text-red-400' : 'text-gray-100'}`}>
          {String(t.hours).padStart(2, '0')}:{String(t.minutes).padStart(2, '0')}:{String(t.seconds).padStart(2, '0')}
        </div>
        <div className="text-xs text-gray-500 mt-1">
          3:50 PM ET forced-close line = 4:50 AM HK time next day (standard time)
          {data.minutesSinceOpen != null && data.minutesSinceOpen >= 0 && data.minutesSinceOpen < 60 && <span className="text-yellow-400"> · IVDDC observation window</span>}
        </div>

        {isUrgent && (
          <Button className="w-full mt-3" variant="destructive" size="lg" onClick={handleForceClose}>
            {confirming ? '⚠️ Click again to confirm closing all positions (cannot be undone)' : '🚨 3:50 PM forced close - Close all positions'}
          </Button>
        )}
        {result && <p className="text-xs mt-2 text-gray-300">{result}</p>}
      </div>
    </Card>
  );
}