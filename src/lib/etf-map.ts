/**
 * Underlying -> leveraged/inverse ETF map (curated from user's traded symbols).
 */
export const ETF_MAP: Record<string, { symbol: string; name: string; leverage: string }[]> = {
  QQQ: [
    { symbol: 'TQQQ', name: 'ProShares UltraPro QQQ', leverage: '3x long' },
    { symbol: 'SQQQ', name: 'ProShares UltraPro Short QQQ', leverage: '3x short' },
  ],
  SPY: [
    { symbol: 'SPXL', name: 'Direxion Daily S&P 500 Bull 3X', leverage: '3x long' },
    { symbol: 'SPXS', name: 'Direxion Daily S&P 500 Bear 3X', leverage: '3x short' },
    { symbol: 'SSO', name: 'ProShares Ultra S&P500', leverage: '2x long' },
  ],
  ASST: [{ symbol: 'ASSX', name: 'T-REX 2X Long ASST Daily Target ETF', leverage: '2x long' }],
  BE: [
    { symbol: 'BEX', name: 'Tradr 2X Long BE Daily ETF', leverage: '2x long' },
    { symbol: 'BEZ', name: 'Tradr 2X Short BE Daily ETF', leverage: '2x short' },
  ],
  COIN: [{ symbol: 'CONL', name: 'GraniteShares 2x Long COIN Daily ETF', leverage: '2x long' }],
  AMD: [{ symbol: 'AMDL', name: 'GraniteShares 2x Long AMD Daily ETF', leverage: '2x long' }],
  SNDK: [
    { symbol: 'SNDQ', name: 'Tradr 2X Short SNDK Daily ETF', leverage: '2x short' },
    { symbol: 'SNXX', name: 'Tradr 2X Long SNDK Daily ETF', leverage: '2x long' },
  ],
  NVDA: [
    { symbol: 'NVDL', name: 'GraniteShares 2x Long NVDA Daily ETF', leverage: '2x long' },
    { symbol: 'NVD', name: 'GraniteShares 2x Short NVDA Daily ETF', leverage: '2x short' },
  ],
  TSLA: [
    { symbol: 'TSLL', name: 'Direxion Daily TSLA Bull 2X', leverage: '2x long' },
    { symbol: 'TSLZ', name: 'Direxion Daily TSLA Bear 1X', leverage: '1x short' },
  ],
  MSTR: [
    { symbol: 'MSTU', name: 'T-REX 2X Long MSTR Daily Target', leverage: '2x long' },
    { symbol: 'MSTZ', name: 'T-REX 2X Inverse MSTR Daily Target', leverage: '2x short' },
  ],
  MU: [{ symbol: 'MUU', name: 'Direxion Daily MU Bull 2X', leverage: '2x long' }],
  SOXX: [
    { symbol: 'SOXL', name: 'Direxion Daily Semiconductor Bull 3x', leverage: '3x long' },
    { symbol: 'SOXS', name: 'Direxion Daily Semiconductor Bear 3x', leverage: '3x short' },
  ],
  GS: [{ symbol: 'FAS', name: 'Direxion Daily Financial Bull 3x', leverage: '3x long (financials)' }],
  RKLB: [],
  ANT: [],
};

export function relatedETFs(symbol: string) {
  const bare = symbol.replace(/^US\./i, '').toUpperCase();
  return ETF_MAP[bare] || [];
}