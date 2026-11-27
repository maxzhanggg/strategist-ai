/**
 * Daily target tracker — 每日+15%收益目标（与 Python/TS 共享策略配置）。
 * 基准=每个ET交易日首次有效净资产观测（持久化，重启不丢）。
 * 达标→提醒收手（执行权仍在用户，只提醒不强制）。
 */
import fs from 'fs';
import path from 'path';
import { getTimeToClose } from './utils/timezone';
import { TRADING_POLICY } from './risk/position-plan';

const BASELINE_PATH = path.join(process.cwd(), 'data', 'day_baseline.json');
const TARGET_PCT = TRADING_POLICY.risk.daily_target_pct;

export interface DailyTarget {
  dateET: string;
  baseline: number;
  current: number;
  dayPct: number;
  dayPnl: number;
  targetPct: number;
  achieved: boolean;
}

export function trackDailyTarget(netAsset: number): DailyTarget {
  const todayET = getTimeToClose().marketDateET;
  if (!Number.isFinite(netAsset) || netAsset <= 0) {
    return { dateET: todayET, baseline: 0, current: netAsset, dayPct: 0, dayPnl: 0, targetPct: TARGET_PCT, achieved: false };
  }
  let rec: { date: string; baseline: number } | null = null;
  try {
    rec = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf-8'));
  } catch { /* first run */ }
  if (!rec || rec.date !== todayET || !(rec.baseline > 0)) {
    rec = { date: todayET, baseline: netAsset };
    try {
      fs.mkdirSync(path.dirname(BASELINE_PATH), { recursive: true });
      fs.writeFileSync(BASELINE_PATH, JSON.stringify(rec));
    } catch { /* non-fatal */ }
  }
  const dayPnl = netAsset - rec.baseline;
  const dayPct = rec.baseline > 0 ? (dayPnl / rec.baseline) * 100 : 0;
  return {
    dateET: todayET,
    baseline: rec.baseline,
    current: netAsset,
    dayPct,
    dayPnl,
    targetPct: TARGET_PCT,
    achieved: dayPct >= TARGET_PCT,
  };
}

/**
 * 美元目标缩放（规则1）：TP/SL基准校准于$40k仓位。
 * 固定美元目标模型：调整% = 基准% × (REF / 仓位$)。
 * 例: 3% TP @ $20k仓位 → 3% × (40k/20k) = 6%（美元目标$1200不变）。
 * 缩放因子限制在[0.5, 3]，防止极小仓位产生荒谬带宽。
 */
export function dollarScale(positionValue: number): number {
  const { position_ref_usd: ref, scale_min: min, scale_max: max } = TRADING_POLICY.sizing;
  if (!Number.isFinite(positionValue) || positionValue <= 0) return 1;
  return Math.min(max, Math.max(min, ref / positionValue));
}