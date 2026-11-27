'use client';
/**
 * DailyTargetBanner — stop-trading rule after a +15% daily target (rule 2, updated 2026-11-25).
 * Soft emerald gradient with a shimmer; collapses to a compact pill without blocking trade controls.
 * Reaching the target triggers the stop-trading rule; the system does not force it, and execution remains with the user.
 */
import { useState } from 'react';

export function DailyTargetBanner({ target }: { target: any }) {
  const [collapsed, setCollapsed] = useState(false);
  if (!target) return null;

  const pct = target.dayPct ?? 0;
  const achieved = target.achieved;
  const progress = Math.min(100, Math.max(0, (pct / (target.targetPct || 15)) * 100));

  if (!achieved) {
    // Target not reached: show only a slim progress bar.
    return (
      <div className="flex items-center gap-3 px-4 py-1.5 text-xs text-gray-500">
        <span title="Measured from the first valid NAV observation on this ET trading day; not official prior-close performance.">Since first observation {pct >= 0 ? '+' : ''}{pct.toFixed(2)}%</span>
        <div className="flex-1 h-1 rounded-full bg-gray-800 overflow-hidden max-w-xs">
          <div className="h-full bg-gradient-to-r from-emerald-600 to-emerald-400 transition-all duration-700" style={{ width: `${progress}%` }} />
        </div>
        <span>Stop trading at +{target.targetPct}% (rule)</span>
      </div>
    );
  }

  if (collapsed) {
    return (
      <button onClick={() => setCollapsed(false)}
        className="mx-4 mt-2 px-3 py-1 rounded-full text-xs bg-emerald-900/40 text-emerald-300 border border-emerald-700/40 hover:bg-emerald-900/60 transition-colors">
        🏆 +{pct.toFixed(1)}% target reached · Stop trading · Click to expand
      </button>
    );
  }

  return (
    <div className="mx-4 mt-2 relative overflow-hidden rounded-xl border border-emerald-500/60 bg-gradient-to-r from-emerald-950/80 via-teal-950/60 to-emerald-950/80">
      {/* Shimmer sweep */}
      <div className="absolute inset-0 opacity-20 pointer-events-none"
        style={{ background: 'linear-gradient(105deg, transparent 40%, rgba(110,231,183,0.4) 50%, transparent 60%)', backgroundSize: '200% 100%', animation: 'shimmer 3s ease-in-out infinite' }} />
      <style>{`@keyframes shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }`}</style>
      <div className="relative flex items-center justify-between px-5 py-3">
        <div className="flex items-center gap-3">
          <span className="text-2xl">🏆</span>
          <div>
            <div className="text-emerald-200 font-semibold text-sm">NAV +{pct.toFixed(2)}% (+${target.dayPnl?.toLocaleString('en-US', { maximumFractionDigits: 0 })}) since first observation reached the +{target.targetPct}% stop-trading target</div>
            <div className="text-emerald-400/80 text-xs mt-0.5">Rule: stop when the target is reached; no more trading today · No new positions for the rest of the day; only manage existing positions · You control execution, but discipline is what compounds returns</div>
          </div>
        </div>
        <button onClick={() => setCollapsed(true)} className="text-emerald-500/60 hover:text-emerald-300 text-xs px-2 py-1 transition-colors">Collapse ✕</button>
      </div>
    </div>
  );
}