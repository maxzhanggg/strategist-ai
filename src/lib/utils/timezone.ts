/**
 * Timezone utilities — market clock America/New_York, display Asia/Hong_Kong.
 */
const MARKET_TZ = 'America/New_York';
const DISPLAY_TZ = process.env.DEFAULT_TIMEZONE || 'Asia/Hong_Kong';

/** NYSE/Nasdaq full-day closures for the competition window and following year. */
const US_MARKET_HOLIDAYS = new Set([
  '2026-01-01', // New Year's Day
  '2026-01-19', // Martin Luther King Jr. Day
  '2026-02-16', // Presidents' Day
  '2026-04-03', // Good Friday
  '2026-05-25', // Memorial Day
  '2026-06-19', // Juneteenth
  '2026-07-03', // Independence Day observed
  '2026-09-07', // Labor Day
  '2026-11-26', // Thanksgiving
  '2026-12-25', // Christmas
  '2027-01-01', // New Year's Day
  '2027-01-18', // Martin Luther King Jr. Day
  '2027-02-15', // Presidents' Day
  '2027-03-26', // Good Friday
  '2027-05-31', // Memorial Day
  '2027-06-18', // Juneteenth observed
  '2027-07-05', // Independence Day observed
  '2027-09-06', // Labor Day
  '2027-11-25', // Thanksgiving
  '2027-12-24', // Christmas observed
]);

/** Early-close days use a 1:00 PM ET cash close and a 12:50 PM forced-close review. */
const US_MARKET_EARLY_CLOSE: Record<string, number> = {
  '2026-11-27': 13 * 60,
  '2026-12-24': 13 * 60,
  '2027-11-26': 13 * 60,
};

function etParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: MARKET_TZ,
    hour12: false,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  return {
    weekday: parts.weekday,
    hour: parseInt(parts.hour, 10) % 24,
    minute: parseInt(parts.minute, 10),
    second: parseInt(parts.second, 10),
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

export interface TimeToClose {
  hours: number;
  minutes: number;
  seconds: number;
  totalSeconds: number;
  marketDateET: string;
  displayHK: string;
  phase: 'PREMARKET' | 'OPEN' | 'FORCE_CLOSE_WINDOW' | 'AFTERHOURS' | 'CLOSED';
}

export type TickerPeriod = 'BEFORE' | 'NORMAL' | 'AFTER' | 'OVERNIGHT';

/** moomoo ticker defaults to NORMAL, which can return the prior session tape pre-market. */
export function tickerPeriodForPhase(phase: TimeToClose['phase']): TickerPeriod {
  if (phase === 'PREMARKET') return 'BEFORE';
  if (phase === 'OPEN' || phase === 'FORCE_CLOSE_WINDOW') return 'NORMAL';
  if (phase === 'AFTERHOURS') return 'AFTER';
  return 'OVERNIGHT';
}

function etOffsetMinutesAt(date: Date): number {
  const part = new Intl.DateTimeFormat('en-US', {
    timeZone: MARKET_TZ,
    timeZoneName: 'shortOffset',
  }).formatToParts(date).find((p) => p.type === 'timeZoneName')?.value || 'GMT';
  const match = part.match(/^GMT([+-])(\d{1,2})(?::(\d{2}))?$/);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3] || 0);
  return match[1] === '+' ? minutes : -minutes;
}

/** Exact America/New_York calendar-day bounds, including 23/25-hour DST days. */
export function getEtDayBounds(now = new Date()) {
  const dayET = getTimeToClose(now).marketDateET;
  const [year, month, day] = dayET.split('-').map(Number);
  const utcMidnight = Date.UTC(year, month - 1, day);
  const startMs = utcMidnight - etOffsetMinutesAt(new Date(utcMidnight)) * 60_000;
  const nextUtcMidnight = utcMidnight + 24 * 60 * 60_000;
  const endMs = nextUtcMidnight - etOffsetMinutesAt(new Date(nextUtcMidnight)) * 60_000;
  return { dayET, startMs, endMs, startUs: startMs * 1000, endUs: endMs * 1000 };
}

export function getTimeToClose(now = new Date()): TimeToClose {
  const et = etParts(now);
  const mins = et.hour * 60 + et.minute;
  const isWeekday = !['Sat', 'Sun'].includes(et.weekday);
  const tradingDay = isWeekday && !US_MARKET_HOLIDAYS.has(et.dateStr);
  const OPEN = 9 * 60 + 30;
  const CLOSE = US_MARKET_EARLY_CLOSE[et.dateStr] ?? 16 * 60;
  const FORCE = CLOSE - 10;

  let phase: TimeToClose['phase'] = 'CLOSED';
  if (tradingDay) {
    if (mins < OPEN) phase = 'PREMARKET';
    else if (mins < FORCE) phase = 'OPEN';
    else if (mins < CLOSE) phase = 'FORCE_CLOSE_WINDOW';
    else if (mins < 20 * 60) phase = 'AFTERHOURS';
  }
  let secsToClose = tradingDay ? (CLOSE - mins) * 60 - et.second : 0;
  if (secsToClose < 0) secsToClose += 24 * 3600;

  const hk = new Intl.DateTimeFormat('zh-CN', {
    timeZone: DISPLAY_TZ,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);

  return {
    hours: Math.floor(secsToClose / 3600),
    minutes: Math.floor((secsToClose % 3600) / 60),
    seconds: secsToClose % 60,
    totalSeconds: secsToClose,
    marketDateET: et.dateStr,
    displayHK: hk,
    phase,
  };
}

export function shouldTriggerForceClose(now = new Date()): boolean {
  return getTimeToClose(now).phase === 'FORCE_CLOSE_WINDOW';
}

export function isMarketOpen(now = new Date()): boolean {
  return getTimeToClose(now).phase === 'OPEN';
}

export function isTradingDay(now = new Date()): boolean {
  const et = etParts(now);
  return !['Sat', 'Sun'].includes(et.weekday) && !US_MARKET_HOLIDAYS.has(et.dateStr);
}

/** Normalize epoch seconds, milliseconds, microseconds or nanoseconds to milliseconds. */
export function epochTimestampMs(value: unknown): number {
  const raw = String(value ?? '').trim();
  if (!raw) return 0;
  if (/^[+-]?\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (n >= 1e17) return Math.round(n / 1e6); // nanoseconds
    if (n >= 1e14) return Math.round(n / 1e3); // microseconds
    if (n >= 1e11) return Math.round(n);      // milliseconds
    if (n >= 1e8) return Math.round(n * 1e3); // seconds
    return Math.round(n);
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function minutesSinceOpen(now = new Date()): number | null {
  if (!isTradingDay(now)) return null;
  const et = etParts(now);
  return et.hour * 60 + et.minute - (9 * 60 + 30);
}

export const timezone = { getTimeToClose, shouldTriggerForceClose, isMarketOpen, isTradingDay, minutesSinceOpen };