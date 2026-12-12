// Exchange spelling matters here: a bare 1D would roll over at UTC+8.
export const periods = {
  '1m': ['1m', 60], '5m': ['5m', 300], '15m': ['15m', 900],
  '1h': ['1H', 3600], '4h': ['4H', 14400], '1d': ['1Dutc', 86400],
}
export const seconds = Object.fromEntries(Object.entries(periods).map(([key, [, step]]) => [key, step]))
