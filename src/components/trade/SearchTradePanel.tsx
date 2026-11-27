'use client';
/**
 * SearchTradePanel — search "QQQ" -> underlying + leveraged ETFs (TQQQ/SQQQ)
 * + option chain. Market/limit buttons, live amount in ticket.
 */
import { useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { OrderTicket, TicketRequest } from '@/components/trade/OrderTicket';

const HAN_TEXT = /[\u3400-\u9fff]/;

function englishError(value: unknown, fallback: string): string {
  const message = String(value ?? '').trim();
  return message && !HAN_TEXT.test(message) ? message : fallback;
}

function priceOf(q: any): number {
  return parseFloat(q?.last_price ?? q?.price ?? q?.cur_price ?? 0);
}
function changeOf(q: any): number {
  return parseFloat(q?.change_rate ?? q?.change_percent ?? 0);
}

export function SearchTradePanel() {
  const [query, setQuery] = useState('');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [ticket, setTicket] = useState<TicketRequest | null>(null);
  const [chain, setChain] = useState<any[]>([]);
  const [chainLoading, setChainLoading] = useState(false);
  const [expiry, setExpiry] = useState('');
  const [showChain, setShowChain] = useState(false);

  const search = async (q?: string) => {
    const s = (q ?? query).trim();
    if (!s) return;
    setLoading(true); setError(''); setData(null); setChain([]); setShowChain(false);
    try {
      const res = await fetch(`/api/moomoo/search?q=${encodeURIComponent(s)}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Search failed.');
      setData(d);
      if (!d.found) setError(`No quote found for ${s}. Check the symbol.`);
    } catch (e: any) { setError(englishError(e.message, 'Search failed. Please try again.')); }
    finally { setLoading(false); }
  };

  const loadChain = async (exp?: string) => {
    if (!data?.symbol) return;
    setChainLoading(true); setShowChain(true);
    try {
      const url = `/api/moomoo/option-chain?symbol=${data.symbol}${exp ? `&expiry=${exp}` : ''}`;
      const res = await fetch(url);
      const d = await res.json();
      const raw = Array.isArray(d.chain) ? d.chain : [];
      if (exp) {
        setChain(prev => [...prev.filter((c: any) => c.expiry_date !== exp), ...raw]);
      } else {
        setChain(raw);
        const expiries = (d.expiries || []).sort();
        if (expiries.length) { setExpiry(String(expiries[0])); loadChain(String(expiries[0])); return; }
      }
    } catch (e: any) { setError('Failed to load the option chain: ' + englishError(e.message, 'Please try again.')); }
    finally { setChainLoading(false); }
  };

  const openTicket = (symbol: string, action: 'BUY' | 'SELL', q: any, isOption = false) => {
    setTicket({
      symbol, action, quantity: 1, orderType: 'MARKET',
      lastPrice: priceOf(q), reason: isOption ? 'Option-chain order' : 'Search-panel order',
    });
  };

  const openLimit = (symbol: string, q: any) => {
    setTicket({ symbol, action: 'BUY', quantity: 1, orderType: 'LIMIT', price: priceOf(q), lastPrice: priceOf(q), reason: 'Limit buy' });
  };

  const expiries = Array.from(new Set(chain.map((c: any) => String(c.expiry_date || '')))).filter(Boolean).sort();
  const rows = chain.filter((c: any) => String(c.expiry_date || '') === expiry);
  const strikes = Array.from(new Set(rows.map((c: any) => parseFloat(c.strike_price ?? 0)))).sort((a, b) => a - b);
  const findContract = (strike: number, type: 'CALL' | 'PUT') => rows.find((c: any) =>
    parseFloat(c.strike_price ?? 0) === strike &&
    String(c.option_type || '').toUpperCase().includes(type === 'CALL' ? 'C' : 'P'));
  const contractSymbol = (c: any) => c.code || c.symbol || '';

  return (
    <Card className="p-4">
      <div className="flex flex-wrap gap-2 mb-3">
        <Input value={query} onChange={e => setQuery(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && search()}
          placeholder="Search: QQQ / SPY / ASST / BE / SNDK / MU / COIN / GS / AMD / RKLB ..." />
        <Button onClick={() => search()} disabled={loading}>{loading ? 'Searching…' : 'Search'}</Button>
        {['QQQ', 'SPY', 'ASST', 'SNDK', 'BE'].map(s => (
          <Button key={s} variant="ghost" size="sm" onClick={() => { setQuery(s); search(s); }}>{s}</Button>
        ))}
      </div>

      {error && <p className="text-sm text-red-400 mb-2">{error}</p>}

      {data?.found && (
        <div className="space-y-3">
          <div className="flex items-center justify-between bg-gray-800 rounded p-3">
            <div>
              <span className="font-bold text-lg">{data.symbol}</span>
              <span className="text-xs text-gray-400 ml-2">{data.name}</span>
              <div className="text-sm">
                ${priceOf(data.quote).toFixed(2)}
                <span className={`ml-2 text-xs ${changeOf(data.quote) >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                  {changeOf(data.quote) >= 0 ? '+' : ''}{changeOf(data.quote).toFixed(2)}%
                </span>
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="success" size="sm" onClick={() => openTicket(data.symbol, 'BUY', data.quote)}>Market Buy</Button>
              <Button variant="outline" size="sm" className="border-green-600 text-green-300" onClick={() => openLimit(data.symbol, data.quote)}>Limit Buy</Button>
              <Button variant="destructive" size="sm" onClick={() => openTicket(data.symbol, 'SELL', data.quote)}>Sell</Button>
              <Button variant="outline" size="sm" onClick={() => loadChain()}>Option Chain</Button>
            </div>
          </div>

          {data.etfs?.length > 0 && (
            <div>
              <p className="text-xs text-gray-400 mb-1.5">Related leveraged ETFs</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {data.etfs.map((e: any) => (
                  <div key={e.symbol} className="flex items-center justify-between bg-gray-800/60 rounded p-2.5">
                    <div>
                      <span className="font-semibold text-sm">{e.symbol}</span>
                      <span className="text-[10px] bg-purple-600/40 text-purple-200 px-1.5 py-0.5 rounded ml-1.5">{e.leverage}</span>
                      <div className="text-[11px] text-gray-400">{e.name}</div>
                      {e.quote && <div className="text-xs">${priceOf(e.quote).toFixed(2)}
                        <span className={`ml-1 ${changeOf(e.quote) >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                          {changeOf(e.quote) >= 0 ? '+' : ''}{changeOf(e.quote).toFixed(2)}%
                        </span></div>}
                    </div>
                    <div className="flex gap-1.5">
                      <Button variant="success" size="sm" className="h-7 text-xs" onClick={() => openTicket(e.symbol, 'BUY', e.quote)}>Market Buy</Button>
                      <Button variant="outline" size="sm" className="h-7 text-xs border-green-700 text-green-300" onClick={() => openLimit(e.symbol, e.quote)}>Limit Buy</Button>
                      <Button variant="destructive" size="sm" className="h-7 text-xs" onClick={() => openTicket(e.symbol, 'SELL', e.quote)}>Sell</Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {showChain && (
            <div>
              <div className="flex items-center gap-2 mb-2">
                <p className="text-xs text-gray-400">Option chain</p>
                {chainLoading && <span className="text-xs text-gray-500">Loading…</span>}
                {expiries.length > 0 && (
                  <select value={expiry} onChange={e => { setExpiry(e.target.value); loadChain(e.target.value); }}
                    className="bg-gray-800 border border-gray-700 rounded text-xs px-2 py-1">
                    {expiries.map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                )}
              </div>
              {!chainLoading && rows.length === 0 && <p className="text-xs text-gray-500">No option-chain data for this symbol</p>}
              {strikes.length > 0 && (
                <div className="max-h-72 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="text-gray-500 sticky top-0 bg-gray-900">
                      <tr>
                        <th className="text-left p-1">CALL Last Price</th>
                        <th className="p-1">Strike Price</th>
                        <th className="text-right p-1">PUT Last Price</th>
                      </tr>
                    </thead>
                    <tbody>
                      {strikes.map(k => {
                        const c = findContract(k, 'CALL');
                        const p = findContract(k, 'PUT');
                        const fmt = (x: any) => x ? (x.last_price !== undefined ? `$${parseFloat(x.last_price).toFixed(2)}` : 'Loading quote…') : '—';
                        return (
                          <tr key={k} className="border-t border-gray-800 hover:bg-gray-800/50">
                            <td className="p-1">
                              {c ? <button className="text-green-300 hover:underline" onClick={() => openTicket(contractSymbol(c), 'BUY', c, true)}>{fmt(c)}</button> : '—'}
                            </td>
                            <td className="p-1 text-center font-mono font-semibold">{k}</td>
                            <td className="p-1 text-right">
                              {p ? <button className="text-red-300 hover:underline" onClick={() => openTicket(contractSymbol(p), 'BUY', p, true)}>{fmt(p)}</button> : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <p className="text-[10px] text-gray-500 mt-1">Click a price to open the order ticket (you can change the side, quantity, or limit price) · For 0DTE options, place the stop at the underlying thesis level</p>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {ticket && <OrderTicket request={ticket} onClose={() => setTicket(null)} />}
    </Card>
  );
}