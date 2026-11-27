'use client';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';

const HAN_TEXT = /[\u3400-\u9fff]/;

function englishRiskMessage(violation: any, metrics: any): string {
  const message = String(violation?.message ?? '');
  if (message && !HAN_TEXT.test(message)) return message;

  switch (violation?.type) {
    case 'POSITION_SIZE':
      return `${violation.position?.symbol || 'Position'} exceeds the single-position limit.`;
    case 'TOTAL_EXPOSURE':
      return `Total exposure ${Number(metrics.totalExposure).toFixed(1)}% exceeds the 80% limit.`;
    case 'DRAWDOWN':
      return `Drawdown ${Math.max(0, Number(metrics.maxDrawdown)).toFixed(1)}% exceeds the 10% limit — KILL SWITCH: new positions frozen; consider reducing exposure.`;
    case 'TIME_LIMIT':
      return `${violation.position?.symbol || 'Position'} has exceeded the holding time stop.`;
    default:
      return 'Risk limit exceeded. Review exposure before placing new orders.';
  }
}

interface RiskBarProps {
  metrics: any;
  account?: { netAsset: number; cash: number } | null;
  fresh?: boolean;
}

export function RiskBar({ metrics, account, fresh = true }: RiskBarProps) {
  if (!metrics) return <Card className="p-4 text-sm text-gray-500">Loading risk data…</Card>;

  return (
    <Card className="p-4">
      <div className="flex justify-between items-center mb-3">
        <h3 className="text-base font-semibold">Portfolio risk {!fresh && <span className="ml-2 rounded bg-yellow-500/15 px-2 py-0.5 text-[10px] font-normal text-yellow-400">Delayed data</span>}</h3>
        {account && (
          <span className="text-xs text-gray-400">
            Net assets <b className="text-gray-100">${account.netAsset.toLocaleString('en-US', { maximumFractionDigits: 0 })}</b> · Cash ${account.cash.toLocaleString('en-US', { maximumFractionDigits: 0 })}
          </span>
        )}
      </div>

      <div className="space-y-2.5">
        <div>
          <div className="flex justify-between text-xs mb-1">
            <span>Total exposure</span>
            <span className={metrics.totalExposure > 80 ? 'text-yellow-400' : 'text-green-400'}>
              {metrics.totalExposure.toFixed(1)}% / 80%
            </span>
          </div>
          <Progress value={metrics.totalExposure} max={80} />
        </div>
        <div>
          <div className="flex justify-between text-xs mb-1">
            <span>Largest position</span>
            <span className={metrics.largestPosition > 20 ? 'text-red-400' : 'text-green-400'}>
              {metrics.largestPosition.toFixed(1)}% / 20%
            </span>
          </div>
          <Progress value={metrics.largestPosition} max={20} />
        </div>
        <div>
          <div className="flex justify-between text-xs mb-1">
            <span>Drawdown from peak</span>
            <span className={metrics.maxDrawdown > 10 ? 'text-red-400' : 'text-green-400'}>
              {Math.max(0, metrics.maxDrawdown).toFixed(1)}% / 10%
            </span>
          </div>
          <Progress value={Math.max(0, metrics.maxDrawdown)} max={10} />
        </div>
        <div className="flex justify-between text-xs text-gray-400">
          <span>Open positions</span><span>{metrics.positionCount}</span>
        </div>
      </div>

      {metrics.violations.length > 0 && (
        <div className="mt-3 space-y-1.5">
          {metrics.violations.map((v: any, idx: number) => (
            <div key={idx} className={`text-xs p-2 rounded ${v.severity === 'ALERT' ? 'bg-red-500/20 text-red-300' : 'bg-yellow-500/20 text-yellow-300'}`}>
              ⚠️ {englishRiskMessage(v, metrics)}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}