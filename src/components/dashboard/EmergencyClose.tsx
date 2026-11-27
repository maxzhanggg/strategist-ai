'use client';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';

const HAN_TEXT = /[\u3400-\u9fff]/;

function englishError(value: unknown, fallback: string): string {
  const message = String(value ?? '').trim();
  return message && !HAN_TEXT.test(message) ? message : fallback;
}

interface Props {
  positions: any[];
  onDone: () => void;
}

/**
 * Emergency close-all control — always available in the header.
 * Two steps: click → preview all positions → confirm → submit reversing market orders.
 * Never triggers automatically; execution always remains with the user.
 */
export function EmergencyClose({ positions, onDone }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ success?: boolean; orders?: any[]; errors?: string[] } | null>(null);

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) setOpen(false); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [busy]);

  const active = positions.filter((p: any) => Math.abs(p.quantity || 0) > 0);
  const totalValue = active.reduce((s: number, p: any) => s + (p.positionValue || 0), 0);

  const doClose = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/orders/close-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Emergency close-all (confirmed by user in dialog)' }),
      });
      setResult(await res.json());
      onDone();
    } catch (e: any) {
      setResult({ success: false, errors: [englishError(e.message, 'Close-all request failed.')] });
    }
    setBusy(false);
  };

  return (
    <>
      <button
        onClick={() => { setOpen(true); setResult(null); }}
        className="bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-bold px-4 py-2 rounded-lg text-sm shadow-lg shadow-red-900/50 whitespace-nowrap transition-colors"
        title="Emergency close-all (market orders, two-step confirmation)"
      >
        🛑 Emergency Close All
      </button>

      {open && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => !busy && setOpen(false)}>
          <div className="bg-gray-900 border-2 border-red-600 rounded-xl max-w-2xl w-full p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            {!result ? (
              <>
                <h3 className="text-lg font-bold text-red-400 mb-1">🛑 Emergency Close All — Market Orders</h3>
                <p className="text-xs text-gray-400 mb-4">
                  The following <b className="text-gray-200">{active.length}</b> positions will be closed in full with reversing <b>market orders</b> (1 options contract = 100 shares).
                  This is step 2: only clicking the red button below submits the orders to moomoo.
                </p>
                {active.length === 0 ? (
                  <p className="text-gray-500 py-8 text-center">No active positions</p>
                ) : (
                  <div className="max-h-64 overflow-auto rounded border border-gray-800 mb-4">
                    <table className="w-full text-sm">
                      <thead className="text-xs text-gray-500 sticky top-0 bg-gray-900">
                        <tr>
                          <th className="p-2 text-left">Symbol</th>
                          <th className="p-2 text-right">Quantity</th>
                          <th className="p-2 text-right">Last price</th>
                          <th className="p-2 text-right">Market value</th>
                          <th className="p-2 text-right">Unrealized P&amp;L</th>
                        </tr>
                      </thead>
                      <tbody>
                        {active.map((p: any) => (
                          <tr key={p.id} className="border-t border-gray-800">
                            <td className="p-2">{p.symbol}<div className="text-xs text-gray-500">{p.positionType === 'STOCK' ? 'Stock/ETF' : 'Option (×100)'}</div></td>
                            <td className="p-2 text-right">{p.quantity}</td>
                            <td className="p-2 text-right">${p.currentPrice}</td>
                            <td className="p-2 text-right">${(p.positionValue || 0).toFixed(0)}</td>
                            <td className={`p-2 text-right ${(p.unrealizedPnL || 0) >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                              {(p.unrealizedPnL || 0) >= 0 ? '+' : ''}{(p.unrealizedPnL || 0).toFixed(0)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="flex gap-3 justify-end">
                  <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>Cancel (Esc)</Button>
                  <Button
                    onClick={doClose}
                    disabled={busy || active.length === 0}
                    className="bg-red-600 hover:bg-red-500 text-white font-bold"
                  >
                    {busy ? 'Submitting…' : `✅ Confirm Close All (approx. notional $${totalValue.toFixed(0)})`}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <h3 className={`text-lg font-bold mb-2 ${result.success ? 'text-green-400' : 'text-yellow-400'}`}>
                  {result.success ? '✅ All positions closed' : '⚠️ Partially completed'}
                </h3>
                <ul className="text-sm text-gray-300 space-y-1 mb-4 max-h-64 overflow-auto">
                  {(result.orders || []).map((o: any, i: number) => (
                    <li key={i}>✅ {o.symbol} ×{o.qty} — {o.result?.order_id ? 'Order ' + o.result.order_id : 'Submitted'}</li>
                  ))}
                  {(result.errors || []).map((er: string, i: number) => (
                    <li key={'e' + i} className="text-red-400">❌ {englishError(er, 'A close request failed.')}</li>
                  ))}
                </ul>
                <div className="flex justify-end">
                  <Button variant="outline" onClick={() => setOpen(false)}>Close</Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
