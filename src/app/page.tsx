'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { PositionCard } from '@/components/dashboard/PositionCard';
import { RiskBar } from '@/components/dashboard/RiskBar';
import { ClockTimer } from '@/components/dashboard/ClockTimer';
import { ChatPanel } from '@/components/strategist/ChatPanel';
import { NewsFeed } from '@/components/news/NewsFeed';
import { SearchTradePanel } from '@/components/trade/SearchTradePanel';
import { QuantPanel } from '@/components/quant/QuantPanel';
import { DailyTargetBanner } from '@/components/dashboard/DailyTargetBanner';
import { DailyFillLimit } from '@/components/dashboard/DailyFillLimit';
import { EmergencyClose } from '@/components/dashboard/EmergencyClose';

const HAN_TEXT = /[\u3400-\u9fff]/;

function englishError(value: unknown, fallback: string): string {
  const message = String(value ?? '').trim();
  return message && !HAN_TEXT.test(message) ? message : fallback;
}

export default function DashboardPage() {
  const [positions, setPositions] = useState<any[]>([]);
  const [riskMetrics, setRiskMetrics] = useState<any>(null);
  const [account, setAccount] = useState<any>(null);
  const [error, setError] = useState('');
  const [lastUpdate, setLastUpdate] = useState('');
  const [source, setSource] = useState('');
  const [dataStatus, setDataStatus] = useState('LOADING');
  const [dailyTarget, setDailyTarget] = useState<any>(null);
  const inFlight = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch('/api/moomoo/positions', { signal: controller.signal, cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Account refresh failed (HTTP ${res.status})`);
      if (data.error && !data.positions?.length) throw new Error(data.error);
      setError(data.error || '');
      setDataStatus(data.dataStatus || (data.dataFresh === false ? 'DELAYED' : 'LIVE'));
      setPositions(data.positions || []);
      setRiskMetrics(data.portfolioRisk);
      setAccount(data.account);
      setSource(data.source || '');
      setDailyTarget(data.dailyTarget || null);
      const observedAt = data.dataFresh === false ? data.accountUpdated : data.serverTime;
      setLastUpdate(new Date(observedAt || Date.now()).toLocaleTimeString('en-US', { hour12: false }));
    } catch (e: any) {
      if (e.name !== 'AbortError') {
        setError(englishError(e.message, 'Account refresh failed. Retrying…'));
        setDataStatus('UNAVAILABLE');
      }
    } finally {
      clearTimeout(timeout);
      inFlight.current = false;
      abortRef.current = null;
    }
  }, []);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 1000);
    return () => {
      clearInterval(interval);
      abortRef.current?.abort();
    };
  }, [refresh]);

  const maxSingleStockExposurePct = account?.netAsset
    ? Math.max(0, ...positions
      .filter((pos) => pos.positionType === 'STOCK' || pos.riskPlan?.instrumentType === 'STOCK')
      .map((pos) => Math.abs(Number(pos.positionValue) || 0) / Number(account.netAsset) * 100))
    : null;

  return (
    <div className="h-screen min-h-[680px] min-w-[960px] overflow-hidden bg-gray-950 text-gray-100 flex flex-col">
      <header className="shrink-0 border-b border-gray-800 px-4 py-2 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-lg font-bold leading-tight">Strategist AI Dashboard <span className="text-[11px] font-normal text-gray-500">IVDDC v2 · Multi-agent · Manual execution</span></h1>
          <p className="text-[11px] text-gray-400">Account 5857187 · Moomoo x Qoder AI Paper Trading Agent Challenge · You always control execution</p>
        </div>
        <div className="flex items-center gap-4 shrink-0">
          <EmergencyClose positions={positions} onDone={refresh} />
          <div className="text-right text-[11px] text-gray-400 max-w-[430px]">
            {account && <div>Net assets <b className="text-green-400 text-sm">${account.netAsset?.toLocaleString('en-US', { maximumFractionDigits: 0 })}</b></div>}
            <div className="truncate">Updated {lastUpdate} {source === 'opend_push' ? <span className="text-green-400">· OpenD push</span> : <span className="text-gray-500">· CLI polling</span>} {dataStatus === 'DELAYED' && <span className="text-yellow-400">· Delayed snapshot</span>} {dataStatus === 'UNAVAILABLE' && <span className="text-red-400">· Unavailable</span>} {error && <span className="text-red-400">· {error}</span>}</div>
          </div>
        </div>
      </header>

      <div className="shrink-0">
        <DailyTargetBanner target={dailyTarget} />
      </div>

      <main className="flex-1 min-h-0 grid grid-cols-12 gap-3 p-3">
        <aside className="col-span-3 min-h-0 min-w-0 flex flex-col gap-2">
          <div className="shrink-0 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Position monitor <span className="text-[10px] font-normal text-gray-500">1s refresh · MFE/MAE · Dynamic alerts</span></h2>
            <span className="text-[10px] text-gray-500">{positions.length} open</span>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-3">
            {positions.length === 0 && <p className="text-xs text-gray-500">No open positions</p>}
            {positions.map(pos => (
              <PositionCard key={pos.id} position={pos} onOrderDone={refresh} />
            ))}
            <RiskBar metrics={riskMetrics} account={account} fresh={dataStatus === 'LIVE'} />
            <DailyFillLimit openPositions={positions.length} maxSingleStockExposurePct={maxSingleStockExposurePct} />
          </div>
          <div className="shrink-0">
            <ClockTimer />
          </div>
        </aside>

        <section className="col-span-6 min-h-0 min-w-0 flex flex-col gap-3">
          <div className="min-h-0 flex-[1.15] flex flex-col">
            <QuantPanel />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <SearchTradePanel />
          </div>
        </section>

        <aside className="col-span-3 min-h-0 min-w-0 grid grid-rows-2 gap-3">
          <ChatPanel />
          <NewsFeed />
        </aside>
      </main>
    </div>
  );
}
