/**
 * Moomoo client — official moomoo CLI (OAuth). Credentials live in the CLI
 * token store, never in this codebase. Competition account 5857187 only.
 */
import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';

const execFileAsync = promisify(execFile);

export const ACCOUNT_ID = process.env.MOOMOO_ACCOUNT_ID || '5857187';
const MARKET = process.env.MOOMOO_MARKET || 'US';

function resolveMoomooBin(): string {
  if (process.env.MOOMOO_BIN) return process.env.MOOMOO_BIN;
  if (process.platform === 'win32' && process.env.APPDATA) {
    const npmVendor = path.join(process.env.APPDATA, 'npm', 'node_modules', '@moomoo', 'moomoo-cli', 'npm', 'vendor', 'moomoo.exe');
    if (fs.existsSync(npmVendor)) return npmVendor;
  }
  return 'moomoo';
}

const MOOMOO_BIN = resolveMoomooBin();

export function normalizeSymbol(sym: string): string {
  const s = sym.trim().toUpperCase();
  if (/^(US|HK|SH|SZ|JP|SG)\./.test(s)) return s;
  return `US.${s}`;
}

export function isBrokerRateLimit(error: unknown): boolean {
  return /RATE_LIMIT|too many requests|rate[-_ ]?limit/i.test(String(error ?? ''));
}

/** Respect the broker's Retry-After hint instead of hammering a limited read API. */
export function brokerRetryAfterMs(error: unknown, fallbackMs = 15_000): number {
  const message = String(error ?? '');
  const match = message.match(/(?:retry[-_ ]?after|retrying automatically in)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)/i);
  if (match) {
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    const ms = unit.startsWith('ms') || unit.startsWith('millisecond') ? amount : amount * 1000;
    if (Number.isFinite(ms) && ms > 0) return Math.min(Math.ceil(ms), 60_000);
  }
  return fallbackMs;
}

/** Short, user-facing errors; never echo CLI paths, usage text, or credentials. */
export function brokerPublicError(error: unknown, fallback = 'Broker data is temporarily unavailable.'): string {
  const message = String(error ?? '');
  if (isBrokerRateLimit(error)) {
    const seconds = Math.ceil(brokerRetryAfterMs(error) / 1000);
    return `Moomoo read rate limit reached. Retrying automatically in ${seconds}s.`;
  }
  if (/invalid or expired|unauthorized|authentication|token.*expired/i.test(message)) {
    return 'Moomoo authorization expired. Reconnect the broker and try again.';
  }
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) {
    return 'Moomoo request timed out. Retrying automatically.';
  }
  const firstLine = message.split(/\r?\n/)[0].trim();
  const detail = firstLine.includes(' Error: ')
    ? firstLine.split(' Error: ').slice(1).join(' Error: ').trim()
    : firstLine.replace(/^Command failed:\s*/i, '').trim();
  return detail && detail.length <= 240 ? detail : fallback;
}

async function cli(args: string[], timeoutMs = 25000): Promise<any> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(MOOMOO_BIN, [...args, '--format', 'json'], {
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf-8',
    }));
  } catch (error) {
    throw new Error(brokerPublicError(error));
  }
  const text = stdout.trim();
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/[\[{][\s\S]*[\]}]/);
    if (m) return JSON.parse(m[0]);
    throw new Error(`CLI returned non-JSON: ${text.slice(0, 300)}`);
  }
}

export class MoomooClient {
  private readBlockedUntil = 0;

  /** All read paths share one circuit breaker; order writes are never auto-retried. */
  private async read(args: string[], timeoutMs?: number) {
    const remaining = this.readBlockedUntil - Date.now();
    if (remaining > 0) {
      throw new Error(`Moomoo read rate limit reached. Retrying automatically in ${Math.ceil(remaining / 1000)}s.`);
    }
    try {
      return await cli(args, timeoutMs);
    } catch (error) {
      if (isBrokerRateLimit(error)) {
        this.readBlockedUntil = Date.now() + brokerRetryAfterMs(error);
      }
      throw error;
    }
  }

  async getQuote(symbols: string | string[]) {
    const list = (Array.isArray(symbols) ? symbols : [symbols]).map(normalizeSymbol);
    const data = await this.read(['quote', ...list]);
    return Array.isArray(data) ? data : [data];
  }

  async getKline(symbol: string, ktype = 1, num = 120) {
    return this.read(['kline', normalizeSymbol(symbol), '--ktype', String(ktype), '--num', String(num)]);
  }

  async getTicker(symbol: string, num = 100, period?: 'BEFORE' | 'NORMAL' | 'AFTER' | 'OVERNIGHT') {
    const args = ['ticker', normalizeSymbol(symbol), '--num', String(num)];
    if (period) args.push('--period', period);
    return this.read(args);
  }

  async getOptionChain(symbol: string, start?: string, end?: string) {
    const args = ['option', 'chain', normalizeSymbol(symbol)];
    if (start) args.push('--start', start);
    if (end) args.push('--end', end);
    return this.read(args, 30000);
  }

  async searchNews(keyword: string, size = 5) {
    return this.read(['search', keyword, '--type', 'news', '--page-size', String(size)]);
  }

  async searchSymbol(keyword: string) {
    return this.read(['search', keyword, '--type', 'feed', '--page-size', '10']);
  }

  async getMarketState() {
    return this.read(['market-state']);
  }

  async getSimFunds() {
    return this.read(['sim', 'account', 'funds', '--account', ACCOUNT_ID]);
  }

  async getSimPositions() {
    const d = await this.read(['sim', 'position', '--account', ACCOUNT_ID, '--market', MARKET]);
    return d.positions || [];
  }

  async getSimOrders() {
    const d = await this.read(['sim', 'order', 'list', '--account', ACCOUNT_ID, '--market', MARKET]);
    return d.orders || d;
  }

  /** Complete historical order set for an exact time window; deduplicated by order_id. */
  async getSimOrderHistory(startUs: number, endUs: number) {
    const orders = new Map<string, any>();
    let nextKey = '';
    for (let page = 0; page < 100; page++) {
      const args = ['sim', 'order', 'history', '--account', ACCOUNT_ID, '--market', MARKET,
        '--start', String(startUs), '--end', String(endUs), '--page-size', '100'];
      if (nextKey) args.push('--next-key', nextKey);
      const d = await this.read(args, 30000);
      const rows = d?.data?.orders || d?.orders || (Array.isArray(d?.data) ? d.data : []);
      for (const order of rows) {
        const id = String(order?.order_id ?? order?.orderId ?? order?.id ?? '');
        if (id) orders.set(id, order);
      }
      const pagination = d?.pagination || d?.data?.pagination || {};
      if (!pagination.has_more) return Array.from(orders.values());
      nextKey = String(pagination.next_key || pagination.nextKey || '');
      if (!nextKey) throw new Error('Order-history pagination cursor missing; daily fill limit cannot be verified');
    }
    throw new Error('Order-history pagination exceeded 100 pages; daily fill limit cannot be verified');
  }

  async getSimMaxQty(symbol: string, orderType: 'market' | 'limit', price?: number) {
    const args = ['sim', 'order', 'max-qty', normalizeSymbol(symbol),
      '--account', ACCOUNT_ID, '--market', MARKET, '--type', orderType];
    if (price !== undefined) args.push('--price', String(price));
    return this.read(args);
  }

  /** ONLY called after user confirmation (two-step gate in direct-order.ts). */
  async simOrder(params: {
    symbol: string;
    side: 'buy' | 'sell';
    qty: number;
    orderType: 'market' | 'limit';
    price?: number;
    session?: 'intraday' | 'extended';
    text?: string;
  }) {
    const args = ['sim', 'order', params.side, normalizeSymbol(params.symbol), String(params.qty),
      '--account', ACCOUNT_ID, '--market', MARKET, '--type', params.orderType];
    if (params.orderType === 'limit' && params.price !== undefined) {
      args.push('--price', String(params.price));
    }
    if (params.session === 'extended') args.push('--session', 'extended');
    if (params.text) args.push('--text', params.text.replace(/"/g, '').slice(0, 90));
    return cli(args, 30000);
  }

  async simCancel(orderId: string) {
    return cli(['sim', 'order', 'cancel', orderId, '--account', ACCOUNT_ID, '--market', MARKET]);
  }
}

let instance: MoomooClient | null = null;
export function getMoomooClient(): MoomooClient {
  if (!instance) instance = new MoomooClient();
  return instance;
}