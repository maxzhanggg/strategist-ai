export const QUANT_SYMBOLS = ['QQQ', 'SPY'] as const;

export type QuantSymbol = (typeof QUANT_SYMBOLS)[number];

/** The combined default remains for backward compatibility; the Dashboard always sends one symbol. */
export function normalizeQuantSymbols(value: string | null | undefined): QuantSymbol[] {
  const raw = String(value ?? '').trim().toUpperCase();
  if (!raw) return [...QUANT_SYMBOLS];
  if (!QUANT_SYMBOLS.includes(raw as QuantSymbol)) {
    throw new Error('symbol must be QQQ or SPY');
  }
  return [raw as QuantSymbol];
}
