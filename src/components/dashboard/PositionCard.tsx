'use client';
import { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { OrderTicket, TicketRequest } from '@/components/trade/OrderTicket';

interface PositionCardProps {
  position: any;
  onOrderDone?: () => void;
}

function beep() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.value = 880; gain.gain.value = 0.08;
    osc.start(); osc.stop(ctx.currentTime + 0.25);
  } catch { /* audio unavailable */ }
}

export function PositionCard({ position, onOrderDone }: PositionCardProps) {
  const [holdingSec, setHoldingSec] = useState(0);
  const [ticket, setTicket] = useState<TicketRequest | null>(null);
  const alertedRef = useRef(false);

  useEffect(() => {
    const tick = () => setHoldingSec(Math.max(0, Math.floor((Date.now() - new Date(position.entryTime).getTime()) / 1000)));
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [position.entryTime]);

  useEffect(() => {
    if (position.riskLevel === 'ALERT' && !alertedRef.current) {
      alertedRef.current = true;
      beep();
    }
    if (position.riskLevel !== 'ALERT') alertedRef.current = false;
  }, [position.riskLevel]);

  const cur = position.currentPrice ?? position.entryPrice;
  const pnl = position.unrealizedPnL ?? 0;
  const pnlPct = position.unrealizedPnLPercent ?? 0;
  const isOption = position.positionType !== 'STOCK';

  const borderColor = {
    HEALTHY: 'border-green-600',
    WARNING: 'border-yellow-500 animate-pulse',
    ALERT: 'border-red-500 animate-pulse-fast shadow-[0_0_18px_rgba(239,68,68,0.5)]',
  }[position.riskLevel as string] || 'border-green-600';

  const openClose = (reason: string, qty?: number) => {
    setTicket({
      symbol: position.symbol,
      action: position.quantity > 0 ? 'SELL' : 'BUY',
      quantity: qty ?? Math.abs(position.quantity),
      orderType: 'MARKET',
      reason,
      thesisKey: position.thesisKey,
      maxQty: Math.abs(position.quantity),
      lastPrice: cur,
    });
  };

  return (
    <Card className={`p-4 border-2 ${borderColor}`}>
      <div className="flex justify-between items-start mb-2">
        <h3 className="text-lg font-bold">
          {position.symbol}
          {position.positionType === 'OPTION_0DTE' && <span className="ml-2 text-xs bg-red-600 px-1.5 py-0.5 rounded">0DTE</span>}
          {isOption && position.positionType !== 'OPTION_0DTE' && <span className="ml-2 text-xs bg-purple-600 px-1.5 py-0.5 rounded">Option</span>}
          {position.runnerActive && <span className="ml-2 text-xs bg-blue-600 px-1.5 py-0.5 rounded">Runner</span>}
        </h3>
        <span className={`text-xs font-bold ${
          position.riskLevel === 'HEALTHY' ? 'text-green-400' :
          position.riskLevel === 'WARNING' ? 'text-yellow-400' : 'text-red-400'
        }`}>
          {position.riskLevel === 'HEALTHY' ? '🟢 Healthy' : position.riskLevel === 'WARNING' ? '🟡 Warning' : '🔴 Alert'}
        </span>
      </div>

      <div className="space-y-0.5 text-sm">
        <div className="text-gray-300">{Math.abs(position.quantity)}{isOption ? ' contracts' : ' shares'} @ ${position.entryPrice.toFixed(3)}</div>
        <div>Current price: ${cur.toFixed(3)} <span className={pnlPct >= 0 ? 'text-green-400' : 'text-red-400'}>({pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(2)}%)</span></div>
        <div className={pnl >= 0 ? 'text-green-400' : 'text-red-400'}>Unrealized P&L: ${pnl.toFixed(2)}</div>
        <div className="text-xs"><span className="text-green-400">MFE +{Number(position.mfe).toFixed(2)}%</span> · <span className="text-red-400">MAE {Number(position.mae).toFixed(2)}%</span></div>
        <div className={`font-mono text-xs ${!isOption && (position.holdingMinutes || 0) > 11 && !position.runnerActive ? 'text-yellow-400' : 'text-gray-400'}`}>
          Held {Math.floor(holdingSec / 60)}m {holdingSec % 60}s {!isOption && (position.holdingMinutes || 0) > 8 && !position.runnerActive ? '⏱️ Approaching time stop' : ''}
        </div>
        <div className="text-xs text-gray-400">
          {isOption ? `Partial take-profit +${Number(position.tpPctAdj ?? 10).toFixed(1)}% ($${position.takeProfit.toFixed(2)} / +$${Number(position.takeProfitDollar ?? 0).toFixed(0)}) | Disaster stop -${Number(position.slPctAdj ?? 10).toFixed(1)}%` : `Stop loss $${position.stopLoss.toFixed(2)} (-${Number(position.slPctAdj ?? 1.5).toFixed(1)}% / -$${Number(position.stopLossDollar ?? 0).toFixed(0)}) | Take profit $${position.takeProfit.toFixed(2)} (+${Number(position.tpPctAdj ?? 1.5).toFixed(1)}% / +$${Number(position.takeProfitDollar ?? 0).toFixed(0)})`}
        </div>
        {!position.priceAvailable && <div className="text-[10px] text-yellow-400">Live quote unavailable; showing the cost-price snapshot</div>}
        {position.scaleFactor && Math.abs(position.scaleFactor - 1) > 0.05 && (
          <div className="text-[10px] text-cyan-400/80">
            Position ${Number(position.positionValue).toLocaleString('en-US', { maximumFractionDigits: 0 })} · Dollar-target scaling ×{Number(position.scaleFactor).toFixed(2)} (baseline $40k)
          </div>
        )}
        {position.episodeRisk && (
          <div className={`text-[11px] rounded p-1.5 ${position.episodeRisk.allowed ? 'bg-gray-800 text-gray-300' : 'bg-red-950/50 text-red-300'}`}>
            Episode · {position.episode?.stopCount ?? 0} stops · cumulative entries ${Number(position.episode?.cumulativeEntryNotional ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })} · realized loss ${Number(position.episodeRisk.realizedLoss ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}
            {position.episodeRisk.cooldownRemainingMs > 0 && <div>New entries blocked for {Math.ceil(position.episodeRisk.cooldownRemainingMs / 1000)}s; reductions and exits remain available.</div>}
            {!position.episodeRisk.allowed && position.episodeRisk.reasons?.length > 0 && <div>{position.episodeRisk.reasons.join('; ')}</div>}
          </div>
        )}
        {position.partialTpDue && (
          <div className="text-xs text-green-300 bg-green-500/20 rounded p-1.5 mt-1">
            🎯 Reached the +{Number(position.tpPctAdj ?? 10).toFixed(0)}% partial take-profit level — consider selling half to secure capital and trailing the remainder ({Number(position.runnerTrailPct ?? 8).toFixed(1)}% peak drawdown)
          </div>
        )}
        {position.runnerExitDue && (
          <div className="text-xs text-blue-300 bg-blue-500/20 rounded p-1.5 mt-1">
            🏃 Runner drawdown triggered (peak drawdown ≥{Number(position.runnerTrailPct ?? 2)}%) — consider exiting to lock in profits
          </div>
        )}
        {position.riskLevel === 'ALERT' && !position.partialTpDue && !position.runnerExitDue && (
          <div className="text-xs text-red-300 bg-red-500/20 rounded p-1.5 mt-1">
            🔴 Stop-loss band breached while still holding — decide now: execute the stop or confirm the reason for holding
          </div>
        )}
      </div>

      <div className="flex gap-2 mt-3">
        {position.partialTpDue && Number(position.partialTpQuantity ?? 0) > 0 ? (
          <Button variant="success" size="sm" className="flex-1" onClick={() => openClose(`Partial take-profit +${Number(position.tpPctAdj ?? 10).toFixed(0)}%: sell half`, position.partialTpQuantity)}>
            Partial take-profit ({position.partialTpQuantity} contracts)
          </Button>
        ) : (
          <Button variant="outline" size="sm" className="flex-1 border-green-600 hover:bg-green-600/20 text-green-300" onClick={() => openClose('Take-profit close')}>
            Take-profit close
          </Button>
        )}
        <Button variant="outline" size="sm" className={`flex-1 border-red-600 hover:bg-red-600/20 text-red-300 ${position.riskLevel === 'ALERT' ? 'bg-red-600/30 scale-105' : ''}`} onClick={() => openClose('Stop-loss close')}>
          Stop-loss close
        </Button>
        <Button variant="outline" size="sm" onClick={() => openClose('Manual close')}>Manual</Button>
      </div>

      {ticket && <OrderTicket request={ticket} onClose={() => setTicket(null)} onDone={onOrderDone} />}
    </Card>
  );
}