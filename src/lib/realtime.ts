/**
 * Realtime state reader — consumes data/realtime_state.json written by
 * scripts/opend_bridge.py. Quote and account freshness are independent:
 * a ticking quote must never make stale funds/positions look current.
 */
import fs from 'fs';
import path from 'path';

const STATE_PATH = path.join(process.cwd(), 'data', 'realtime_state.json');
const FRESH_MS = 3000;

export interface RealtimeState {
  updated: string;
  quotes_updated?: string;
  account_updated?: string;
  quotes: Record<string, any>;
  positions: any[];
  funds: any;
  connected: boolean;
  quote_connected?: boolean;
  account_connected?: boolean;
  last_account_error?: string | null;
  last_quote_error?: string | null;
  push_count: number;
}

function readState(): RealtimeState | null {
  try {
    if (!fs.existsSync(STATE_PATH)) return null;
    const raw = fs.readFileSync(STATE_PATH, 'utf-8');
    const s: RealtimeState = JSON.parse(raw);
    if (!s.updated) return null;
    return s;
  } catch {
    return null;
  }
}

function fresh(timestamp: string | undefined, now = Date.now()): boolean {
  if (!timestamp) return false;
  const at = new Date(timestamp).getTime();
  return Number.isFinite(at) && now - at >= 0 && now - at <= FRESH_MS;
}

/** Fresh quotes only. Account fields may be stale and must not be consumed. */
export function readQuoteRealtime(now = Date.now()): RealtimeState | null {
  const s = readState();
  if (!s || s.quote_connected === false) return null;
  if (!fresh(s.quotes_updated || s.updated, now)) return null;
  return s;
}

/** Fresh account snapshot only. Requires a successful RPC in the last 3 seconds. */
export function readAccountRealtime(now = Date.now()): RealtimeState | null {
  const s = readState();
  if (!s || s.account_connected === false) return null;
  if (!fresh(s.account_updated || s.updated, now)) return null;
  if (!s.funds || !Array.isArray(s.positions)) return null;
  return s;
}

/** Backward-compatible combined reader; callers should prefer the split readers. */
export function readRealtime(now = Date.now()): RealtimeState | null {
  const s = readState();
  if (!s) return null;
  return fresh(s.updated, now) ? s : null;
}

/** Normalize bridge positions (US. prefix, market_val) to CLI-like shape. */
export function normalizePositions(positions: any[]) {
  return positions
    .filter(p => Number(p.qty) !== 0 && Number(p.cost_price) > 0)
    .map(p => ({
      symbol: String(p.symbol).replace(/^US\./, ''),
      qty: String(p.qty),
      cost_price: String(p.cost_price),
      buy_avg_price: String(p.cost_price),
      cur_price: String(p.cur_price || 0),
      mv: String(p.market_val || 0),
      profit: String(p.pl_val || 0),
      profit_ratio: String(p.pl_ratio || 0),
      pstn_id: String(p.symbol),
      stock_name: String(p.symbol),
    }));
}

export function normalizeQuotes(quotes: Record<string, any>): Map<string, any> {
  const m = new Map<string, any>();
  for (const [sym, q] of Object.entries(quotes || {})) {
    const bare = sym.replace(/^US\./, '');
    m.set(bare, { ...q, code: bare, symbol: bare });
  }
  return m;
}
