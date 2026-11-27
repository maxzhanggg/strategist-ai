'use client';

/**
 * QuantPanel — independent click-triggered QQQ and SPY 1-second analyses.
 * Every click fetches fresh 1-second bars; there is no 1-minute substitution and no order path.
 */
import { useCallback, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { OrderTicket, TicketRequest } from '@/components/trade/OrderTicket';
import type { QuantSymbol } from '@/lib/quant/symbols';

const HAN_TEXT = /[\u3400-\u9fff]/;
const OPTION_SYMBOL = /\d{6}[CP]\d+$/i;
const SYMBOLS: QuantSymbol[] = ['QQQ', 'SPY'];

const REGIME_LABEL: Record<string, { text: string; cls: string }> = {
  MEAN_REVERSION: { text: 'Mean reversion', cls: 'bg-purple-600/40 text-purple-200' },
  DRIFT: { text: 'Trend drift', cls: 'bg-blue-600/40 text-blue-200' },
  RANDOM_WALK: { text: 'Random walk · No trade', cls: 'bg-gray-600/40 text-gray-300' },
  UNKNOWN: { text: 'Outside RTH · No trade', cls: 'bg-gray-600/40 text-gray-300' },
};

interface SymbolState {
  data: any;
  running: boolean;
  error: string;
}

function englishError(value: unknown, fallback: string): string {
  const message = String(value ?? '').trim();
  return message && !HAN_TEXT.test(message) ? message : fallback;
}

function englishQuantReason(signal: any): string {
  const reason = String(signal?.reason ?? '').trim();
  if (reason && !HAN_TEXT.test(reason)) return reason;

  if (signal?.minutes_since_open == null) return 'Market closed: no intraday signal.';
  const minutesSinceOpen = Number(signal.minutes_since_open);
  if (minutesSinceOpen < 0) return 'Market closed or pre-market: no intraday signal.';
  if (minutesSinceOpen < 60) return 'First hour after open: noise-dominated IVDDC observation window.';

  const z = Number(signal?.z_score ?? 0).toFixed(2);
  const vr5 = Number(signal?.vr5 ?? 0).toFixed(2);
  const halfLife = signal?.ou_half_life_min == null ? 'n/a' : `${Number(signal.ou_half_life_min).toFixed(1)} min`;
  switch (signal?.regime) {
    case 'MEAN_REVERSION':
      return `OU mean reversion: z=${z}; half-life ${halfLife}; VR5=${vr5}.`;
    case 'DRIFT':
      return `Trend drift: z=${z}; VR5=${vr5}.`;
    case 'RANDOM_WALK':
      return `Random walk: VR5=${vr5} is near 1; no tradable structure.`;
    default:
      return 'No actionable signal in the current market regime.';
  }
}

function englishIvWarning(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!HAN_TEXT.test(text)) return text;
  return 'IV rank is elevated; watch for an IV collapse when buying option premium.';
}

function isOptionsPlan(plan: any): boolean {
  return Boolean(plan && (plan.instrumentType === 'OPTION' || OPTION_SYMBOL.test(String(plan.symbol || ''))));
}

function formatClock(value: unknown): string {
  const at = new Date(String(value ?? '')).getTime();
  return Number.isFinite(at) ? new Date(at).toLocaleTimeString('en-US', { hour12: false }) : 'n/a';
}

export function QuantPanel() {
  const [states, setStates] = useState<Record<QuantSymbol, SymbolState>>({
    QQQ: { data: null, running: false, error: '' },
    SPY: { data: null, running: false, error: '' },
  });
  const [ticket, setTicket] = useState<TicketRequest | null>(null);
  const inFlight = useRef<Record<QuantSymbol, boolean>>({ QQQ: false, SPY: false });

  const analyze = useCallback(async (symbol: QuantSymbol) => {
    if (inFlight.current[symbol]) return;
    inFlight.current[symbol] = true;
    setStates(prev => ({ ...prev, [symbol]: { data: null, running: true, error: '' } }));
    try {
      const marketRes = await fetch('/api/market/time-to-close', { cache: 'no-store' });
      const market = await marketRes.json();
      if (!marketRes.ok) throw new Error(market.error || 'Unable to verify market status.');
      if (!market.isMarketOpen) {
        throw new Error(`${symbol} options analysis is available only after the US cash open (9:30 AM ET). Use Advisor chat for pre-market decisions.`);
      }

      const res = await fetch(`/api/quant/signal?force=1&symbol=${symbol}`, { cache: 'no-store' });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Options analysis failed.');
      const signal = d.underlyings?.[symbol];
      if (!signal || signal.error) throw new Error(signal?.error || `No ${symbol} analysis returned.`);
      setStates(prev => ({ ...prev, [symbol]: { data: d, running: false, error: '' } }));
    } catch (e: any) {
      setStates(prev => ({
        ...prev,
        [symbol]: { data: null, running: false, error: englishError(e.message, `${symbol} analysis failed. Please try again.`) },
      }));
    } finally {
      inFlight.current[symbol] = false;
    }
  }, []);

  const openOptions = (symbol: QuantSymbol, underlying: any) => {
    const plan = underlying?.proposed_plan;
    if (!isOptionsPlan(plan) || !(plan.suggestedQuantity > 0)) return;
    setTicket({
      symbol: plan.symbol,
      action: 'BUY',
      quantity: plan.suggestedQuantity,
      orderType: 'MARKET',
      lastPrice: plan.currentPrice,
      reason: `${symbol} 1s analysis ${underlying.signal} · price ${underlying.analyzed_price} at ${underlying.kline_last_bar_at} · ${plan.fingerprint} · dynamic TP ${plan.takeProfitPct}% / SL ${plan.stopLossPct}%`,
    });
  };

  return (
    <Card className="h-full min-h-0 flex flex-col p-3">
      <div className="flex items-start justify-between gap-3 mb-2">
        <div>
          <h2 className="text-sm font-semibold">Post-open 1-Second Options Analysis</h2>
          <p className="text-[10px] text-gray-500">Independent QQQ / SPY · fresh 1-second bars fetched after each click · no 1-minute fallback · manual preview only</p>
        </div>
        <span className="text-[10px] text-gray-500 whitespace-nowrap">Click only · Local Python · Zero QCA credits</span>
      </div>

      <div className="grid grid-cols-2 gap-2 flex-1 min-h-0">
        {SYMBOLS.map(symbol => {
          const state = states[symbol];
          const data = state.data;
          const s = data?.underlyings?.[symbol];
          const plan = s?.proposed_plan;
          const optionPlan = isOptionsPlan(plan) ? plan : null;
          const reg = REGIME_LABEL[s?.regime] || REGIME_LABEL.RANDOM_WALK;
          const sigCls = s?.signal === 'BUY' ? 'text-green-400' : s?.signal === 'SELL' ? 'text-red-400' : 'text-gray-400';

          return (
            <section key={symbol} className="min-h-0 min-w-0 flex flex-col bg-gray-800/60 border border-gray-700/60 rounded-lg overflow-hidden">
              <div className="flex items-center justify-between gap-2 px-2.5 py-2 border-b border-gray-700/60 bg-gray-800/80">
                <div>
                  <div className="font-bold text-sm">{symbol}</div>
                  <div className="text-[10px] text-gray-500">1s bars + tick tape</div>
                </div>
                <Button
                  size="sm"
                  className="h-7 text-[11px] bg-emerald-700 hover:bg-emerald-600"
                  onClick={() => analyze(symbol)}
                  disabled={state.running}
                >
                  {state.running ? 'Analyzing…' : `Analyze ${symbol}`}
                </Button>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1.5">
                {state.error && <p className="text-[11px] text-red-400">{state.error}</p>}
                {state.running && <p className="text-[11px] text-gray-400">Fetching fresh quote → 1s K-lines → tick tape → account snapshot → quant_core.py…</p>}
                {!state.data && !state.running && !state.error && (
                  <p className="text-[11px] text-gray-500 leading-relaxed">
                    Click Analyze {symbol} after 9:30 AM ET. The model uses only the fresh 1-second bars returned by that click. If 1-second data is missing or stale, analysis stops instead of substituting 1-minute bars.
                  </p>
                )}

                {data && s && (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-lg font-bold leading-none">${Number(s.analyzed_price ?? s.last).toFixed(3)}</div>
                        <div className="text-[10px] text-gray-500">Price used · last fresh 1s close · {formatClock(s.kline_last_bar_at)}</div>
                      </div>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${reg.cls}`}>{reg.text}</span>
                    </div>
                    <div className="flex items-center gap-2 text-sm">
                      <span className={`font-bold ${sigCls}`}>{s.signal}</span>
                      <span className="text-[10px] text-gray-400">Confidence {s.confidence} · z={s.z_score} · VR5 ({s.vr5_horizon_seconds || 5}s)={s.vr5}</span>
                    </div>
                    <div className="text-[10px] text-gray-500">
                      Analyzed {formatClock(data.ts)} · {s.bar_count || 0} × 1s bars · last bar {Math.round(Number(s.kline_age_ms || 0) / 1000)}s ago
                      {s.live_quote != null ? ` · live quote $${Number(s.live_quote).toFixed(3)}` : ' · live quote unavailable'}
                    </div>
                    {s.ou_half_life_min != null && <div className="text-[10px] text-gray-500">OU half-life {Number(s.ou_half_life_min).toFixed(2)} min · σ annualized={s.sigma_ann_pct}%</div>}
                    {s.microstructure?.available && (
                      <div className="text-[10px] text-gray-500">
                        Tick tape {s.microstructure.fresh ? 'live' : 'stale'} · {s.microstructure.period || 'period n/a'} · {s.microstructure.count} ticks · imbalance {s.microstructure.directionalImbalance == null ? 'n/a' : `${(Number(s.microstructure.directionalImbalance) * 100).toFixed(1)}%`} · {s.tick_confirmation}
                      </div>
                    )}
                    {data.dataFresh === false && <div className="text-[10px] text-yellow-400">Delayed account snapshot — options plan disabled.</div>}
                    {data.accountError && <div className="text-[10px] text-red-400">Account error: {englishError(data.accountError, 'unavailable')}</div>}
                    <p className="text-[11px] text-gray-400 leading-snug">{englishQuantReason(s)}</p>

                    {optionPlan && (
                      <div className="bg-gray-900/70 rounded p-2 text-[10px] space-y-0.5">
                        <div className="flex justify-between gap-2"><span className="text-gray-400">{optionPlan.symbol}</span><b>{optionPlan.suggestedQuantity} contracts · ${Number(optionPlan.positionValue).toLocaleString('en-US', { maximumFractionDigits: 0 })}</b></div>
                        <div className="flex justify-between"><span className="text-gray-400">0DTE premium</span><span>${Number(optionPlan.currentPrice).toFixed(2)} · ×{optionPlan.multiplier}</span></div>
                        <div className="flex justify-between"><span className="text-gray-400">Dynamic TP / SL</span><span className="text-green-300">+{optionPlan.takeProfitPct}%</span><span className="text-red-300">-{optionPlan.stopLossPct}%</span></div>
                        <div className="flex justify-between"><span className="text-gray-400">Position scale</span><span className="text-cyan-300">×{optionPlan.scaleFactor}</span></div>
                        {s.option_candidate?.tick?.available && <div className="text-gray-500">Option ticks {s.option_candidate.tick.fresh ? 'live' : 'stale'} · {s.option_candidate.tick.period || 'period n/a'} · {s.option_candidate.tick.count} records</div>}
                      </div>
                    )}

                    {s.signal !== 'WAIT' && (
                      <Button
                        variant={s.signal === 'BUY' ? 'success' : 'destructive'}
                        size="sm"
                        className="h-7 text-[11px] w-full"
                        disabled={!optionPlan || !(optionPlan.suggestedQuantity > 0)}
                        onClick={() => openOptions(symbol, s)}
                      >
                        {optionPlan ? `Preview ${symbol} options · ${optionPlan.suggestedQuantity} contracts` : 'No options plan available'}
                      </Button>
                    )}

                    {s.episode_risk && (
                      <div className={`rounded p-1.5 text-[10px] ${s.episode_risk.allowed ? 'bg-emerald-950/40 text-emerald-300' : 'bg-red-950/40 text-red-300'}`}>
                        <div className="flex justify-between gap-2"><span>Episode {s.risk_verdict}</span><span>Stops {s.episode_risk.stopCount} · Entries ${Number(s.episode_risk.cumulativeEntryNotional || 0).toFixed(0)}</span></div>
                        {s.episode_risk.cooldownRemainingMs > 0 && <div>Cooldown {Math.ceil(s.episode_risk.cooldownRemainingMs / 1000)}s</div>}
                      </div>
                    )}
                    {s.iv_warning && <p className="text-[10px] text-yellow-400">{englishIvWarning(s.iv_warning)}</p>}
                  </>
                )}
              </div>
            </section>
          );
        })}
      </div>
      {ticket && <OrderTicket request={ticket} onClose={() => setTicket(null)} />}
    </Card>
  );
}
