'use client';

import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';

interface FillStatus {
  dayET?: string;
  cap?: number;
  totalCommitted?: number;
  brokerFilledOrders?: number;
  reservedOrders?: number;
  remaining?: number;
  allowed?: boolean;
  checkedAt?: string;
  error?: string;
  failClosed?: boolean;
}

interface CompetitionLimitsProps {
  openPositions: number;
  maxSingleStockExposurePct: number | null;
}

/** Read-only visibility for the competition's verified official limits. */
export function DailyFillLimit({ openPositions, maxSingleStockExposurePct }: CompetitionLimitsProps) {
  const [status, setStatus] = useState<FillStatus | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const res = await fetch('/api/risk/daily-fill', { cache: 'no-store' });
        const data = await res.json();
        if (active) setStatus(data);
      } catch {
        if (active) setStatus({ allowed: false, failClosed: true, error: 'Daily fill guard unavailable' });
      }
    };
    refresh();
    const interval = setInterval(refresh, 30_000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const locked = status?.allowed === false;
  const warning = !locked && status?.remaining !== undefined && status.remaining <= 10;
  const positionWarning = openPositions >= 100;
  const exposureWarning = maxSingleStockExposurePct !== null && maxSingleStockExposurePct > 40;
  return (
    <Card className={`p-3 ${locked || positionWarning || exposureWarning ? 'border-red-500/60 bg-red-950/20' : warning ? 'border-yellow-500/50 bg-yellow-950/10' : ''}`}>
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-gray-200">Competition limits</div>
          <div className="text-[10px] text-gray-500">
            {status?.dayET ? `${status.dayET} ET · official rules verified 2026-11-27` : 'Official rules · verifying broker history'}
          </div>
        </div>
        <div className={`text-sm font-bold ${locked ? 'text-red-400' : warning ? 'text-yellow-400' : 'text-green-400'}`}>
          {status?.totalCommitted !== undefined && status?.cap !== undefined
            ? `${status.totalCommitted} / ${status.cap}`
            : '— / 200'}
        </div>
      </div>
      <div className="mt-1 text-[10px] text-gray-400">
        {locked
          ? (status?.error || 'Daily limit reached; all new order submissions are blocked.')
          : status?.remaining !== undefined
            ? `${status.remaining} filled-order slots remaining${status.reservedOrders ? ` · ${status.reservedOrders} pending reservation${status.reservedOrders === 1 ? '' : 's'}` : ''}`
            : 'Orders fail closed while the daily count cannot be verified.'}
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2 border-t border-gray-800 pt-2 text-[10px]">
        <div>
          <div className="text-gray-500">Open positions · monitored</div>
          <div className={positionWarning ? 'font-bold text-red-400' : 'font-semibold text-gray-200'}>{openPositions} / 100</div>
        </div>
        <div>
          <div className="text-gray-500">Largest stock · monitored</div>
          <div className={exposureWarning ? 'font-bold text-red-400' : 'font-semibold text-gray-200'}>
            {maxSingleStockExposurePct === null ? '—' : `${maxSingleStockExposurePct.toFixed(1)}%`} / 40%
          </div>
        </div>
      </div>
      <div className="mt-2 text-[9px] leading-relaxed text-gray-500">
        Official: 200 filled orders/day · 100 open positions · 40% single-stock exposure · 04:00–20:00 ET. No official 1,000-contract daily limit.
      </div>
    </Card>
  );
}
