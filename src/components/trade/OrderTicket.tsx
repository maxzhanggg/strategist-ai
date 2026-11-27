'use client';
/**
 * OrderTicket — TWO-STEP order flow with live amount calculation (moomoo parity).
 * Step 1: preview -> pre-filled ticket + warnings. Step 2: user confirm -> execute.
 */
import { useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const HAN_TEXT = /[\u3400-\u9fff]/;

function englishError(value: unknown, fallback: string): string {
  const message = String(value ?? '').trim();
  return message && !HAN_TEXT.test(message) ? message : fallback;
}

function englishWarning(warning: unknown, isOption: boolean, riskPlan: any): string {
  const text = String(warning ?? '').trim();
  if (!HAN_TEXT.test(text)) return text;
  if (text.includes('×') && riskPlan?.scaleClamped) {
    return `Position-size scaling hit a boundary at ×${riskPlan.scaleFactor}; dollar targets differ from the $${riskPlan.baseTakeProfitDollar} baseline.`;
  }
  if (isOption && text.includes('100')) {
    return `1 options contract = 100 shares · Dynamic partial take-profit +${riskPlan?.takeProfitPct ?? 0}% / disaster stop -${riskPlan?.stopLossPct ?? 0}% / primary stop at the underlying thesis level.`;
  }
  if (text.includes('%')) return 'Projected position size exceeds a configured risk limit.';
  if (text.includes('$')) return 'Insufficient cash or notional exceeds a broker limit.';
  return 'Risk warning: review position size, exposure, cash, and broker limits before confirming.';
}

export interface TicketRequest {
  symbol: string;
  action: 'BUY' | 'SELL';
  quantity: number;
  orderType: 'MARKET' | 'LIMIT';
  price?: number;
  reason?: string;
  thesisKey?: string;
  underlyingThesisStop?: number;
  maxQty?: number;
  lastPrice?: number;
}

export function OrderTicket({ request, onClose, onDone }: {
  request: TicketRequest;
  onClose: () => void;
  onDone?: () => void;
}) {
  const [qty, setQty] = useState(request.quantity);
  const [orderType, setOrderType] = useState(request.orderType);
  const [price, setPrice] = useState(request.price ?? request.lastPrice ?? 0);
  const [preview, setPreview] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState('');

  const isOption = /\d{6}[CP]\d+$/.test(request.symbol);
  const mult = isOption ? 100 : 1;
  const refPrice = orderType === 'LIMIT' ? Number(price) : (request.lastPrice ?? 0);
  const liveAmount = refPrice * Number(qty || 0) * mult;

  const doPreview = async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/orders/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: request.symbol, action: request.action, quantity: Number(qty),
          orderType, price: orderType === 'LIMIT' ? Number(price) : undefined, reason: request.reason,
          thesisKey: request.thesisKey, underlyingThesisStop: request.underlyingThesisStop,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Order preview failed.');
      setPreview(data);
    } catch (e: any) { setError(englishError(e.message, 'Order preview failed. Please try again.')); } finally { setLoading(false); }
  };

  const doExecute = async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/orders/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendingId: preview.pendingId }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Order submission failed.');
      setResult(data);
      onDone?.();
    } catch (e: any) { setError(englishError(e.message, 'Order submission failed. Please try again.')); setPreview(null); } finally { setLoading(false); }
  };

  return (
    <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
      <Card className="p-6 w-full max-w-md border-2 border-blue-600">
        <h3 className="text-lg font-bold mb-1">
          {request.action === 'BUY' ? '🟢 Buy' : '🔴 Sell'} {request.symbol}
        </h3>
        <p className="text-xs text-gray-400 mb-4">Account 5857187 · Competition paper account · {isOption ? 'Option (1 contract = 100 shares)' : 'Stock/ETF'}</p>

        {!preview && !result && (
          <div className="space-y-3">
            <div className="flex gap-2">
              <Button variant={orderType === 'MARKET' ? 'default' : 'outline'} size="sm" className="flex-1" onClick={() => setOrderType('MARKET')}>Market Order</Button>
              <Button variant={orderType === 'LIMIT' ? 'default' : 'outline'} size="sm" className="flex-1" onClick={() => setOrderType('LIMIT')}>Limit Order</Button>
            </div>
            <div>
              <label className="text-xs text-gray-400">Quantity{request.maxQty ? ` (maximum ${request.action === 'BUY' ? 'buy' : 'sell'} ${request.maxQty})` : ''}</label>
              <Input type="number" min={1} value={qty} onChange={e => setQty(Number(e.target.value))} />
              {request.maxQty ? (
                <div className="flex gap-1 mt-1">
                  {[0.25, 0.5, 1].map(f => (
                    <Button key={f} variant="ghost" size="sm" onClick={() => setQty(Math.max(1, Math.floor(request.maxQty! * f)))}>
                      {f === 1 ? 'All' : `${f * 100}%`}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
            {orderType === 'LIMIT' && (
              <div>
                <label className="text-xs text-gray-400">Limit price</label>
                <Input type="number" step="0.01" value={price} onChange={e => setPrice(Number(e.target.value))} />
              </div>
            )}

            <div className="bg-gray-800 rounded p-3 space-y-1">
              <div className="flex justify-between text-sm">
                <span className="text-gray-400">{orderType === 'LIMIT' ? 'Limit price' : 'Reference market price'}</span>
                <span className="font-mono">${refPrice > 0 ? refPrice.toFixed(2) : '—'}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-400">Quantity × multiplier</span>
                <span className="font-mono">{qty || 0} × {mult}</span>
              </div>
              <div className="flex justify-between text-base font-bold border-t border-gray-700 pt-1.5">
                <span>{request.action === 'BUY' ? 'Estimated buy amount' : 'Estimated sell amount'}</span>
                <span className={`font-mono ${request.action === 'BUY' ? 'text-green-400' : 'text-red-400'}`}>
                  ${liveAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              {orderType === 'MARKET' && <p className="text-[10px] text-gray-500">Market orders are estimated at the latest price; actual fills depend on the order book.</p>}
              {isOption && <p className="text-[10px] text-gray-500">Option amount = premium × contracts × 100 · Hybrid exit: +10% partial take-profit / primary stop at the underlying thesis level</p>}
            </div>

            {error && <p className="text-sm text-red-400">{error}</p>}
            <div className="flex gap-3 pt-2">
              <Button className="flex-1" onClick={doPreview} disabled={loading || qty <= 0 || (orderType === 'LIMIT' && !(price > 0))}>
                {loading ? 'Previewing…' : 'Preview Order'}
              </Button>
              <Button variant="outline" className="flex-1" onClick={onClose}>Cancel</Button>
            </div>
          </div>
        )}

        {preview && !result && (
          <div className="space-y-2 text-sm">
            <div className="bg-gray-800 rounded p-3 space-y-1">
              <p>Symbol: <b>{preview.symbol}</b></p>
              <p>Side: {preview.action === 'BUY' ? 'Buy' : 'Sell'} {preview.quantity} {isOption ? 'contracts' : 'shares'}</p>
              <p>Type: {preview.orderType === 'MARKET' ? 'Market' : `Limit $${preview.price}`}</p>
              <p>Last price: ${Number(preview.lastPrice).toFixed(2)}</p>
              <p className="border-t border-gray-700 pt-1">
                Amount breakdown: ${Number(preview.orderType === 'LIMIT' ? preview.price : preview.lastPrice).toFixed(2)} × {preview.quantity} × {preview.multiplier} =
                <b className="text-base"> ${Number(preview.estimatedValue).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b>
              </p>
              <p>Quantity after fill: <b>{preview.projectedQuantity}</b> · Current quantity: {preview.observedQuantity}</p>
              {preview.dailyFillLimit && (
                <p className={preview.dailyFillLimit.remaining <= 10 ? 'text-yellow-400' : 'text-gray-400'}>
                  Daily filled orders: <b>{preview.dailyFillLimit.totalCommitted}/{preview.dailyFillLimit.cap}</b> · {preview.dailyFillLimit.remaining} slots remain
                </p>
              )}
            </div>
            {preview.riskPlan && (
              <div className="bg-gray-900 rounded p-3 space-y-1 text-xs">
                <div className="flex justify-between"><span className="text-gray-400">Managed position value</span><b>${Number(preview.riskPlan.positionValue).toLocaleString('en-US', { maximumFractionDigits: 0 })}</b></div>
                <div className="flex justify-between"><span className="text-gray-400">Dynamic scaling / NAV</span><span className="text-cyan-300">×{preview.riskPlan.scaleFactor} / ${Number(preview.riskPlan.nav).toLocaleString('en-US', { maximumFractionDigits: 0 })}</span></div>
                <div className="flex justify-between"><span className="text-gray-400">Take-profit plan</span><span className="text-green-300">+{preview.riskPlan.takeProfitPct}% → ${preview.riskPlan.takeProfit} (+${Number(preview.riskPlan.takeProfitDollar).toFixed(0)})</span></div>
                <div className="flex justify-between"><span className="text-gray-400">Stop-loss plan</span><span className="text-red-300">-{preview.riskPlan.stopLossPct}% → ${preview.riskPlan.stopLoss} (-${Number(preview.riskPlan.stopLossDollar).toFixed(0)})</span></div>
                <div className="text-[10px] text-gray-500">Plan fingerprint {preview.planFingerprint} · Execution requires revalidation within {preview.planExpiresInSec}s</div>
              </div>
            )}
            {preview.warnings?.map((w: string, i: number) => (
              <p key={i} className="text-yellow-400 text-xs">⚠️ {englishWarning(w, isOption, preview.riskPlan)}</p>
            ))}
            <p className="text-xs text-gray-500">{englishError(preview.note, 'Preview only; nothing has been submitted. Confirmation rechecks the account, positions, and price. Only clicking Confirm submits to moomoo.')} (valid for {preview.expiresInSec}s)</p>
            {error && <p className="text-sm text-red-400">{error}</p>}
            <div className="flex gap-3 pt-2">
              <Button variant={request.action === 'BUY' ? 'success' : 'destructive'} className="flex-1" onClick={doExecute} disabled={loading}>
                {loading ? 'Submitting…' : '✅ Confirm Order'}
              </Button>
              <Button variant="outline" className="flex-1" onClick={() => setPreview(null)}>Back to Edit</Button>
            </div>
          </div>
        )}

        {result && (
          <div className="space-y-3">
            <p className="text-green-400 font-bold">✅ Submitted to moomoo</p>
            <p className="text-xs text-gray-400 break-all">Order ID: {JSON.stringify(result.orderId)}</p>
            <Button className="w-full" onClick={onClose}>Done</Button>
          </div>
        )}
      </Card>
    </div>
  );
}