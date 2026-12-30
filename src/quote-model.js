import { seconds } from './periods.js'

export function closeClock(frame, now) {
  const bar = frame?.candles.at(-1)
  if (!bar || frame.historical || frame.mode !== 'live' || bar.confirm === '1' || now < bar.time) return null
  const left = bar.time + seconds[frame.interval] - Math.floor(now)
  if (!(left > 0)) return null
  const pad = n => String(n).padStart(2, '0')
  return (left >= 3600 ? pad(Math.floor(left / 3600)) + ':' : '') +
    pad(Math.floor(left / 60) % 60) + ':' + pad(left % 60)
}

export function rangePosition(q) {
  if (!q || ![q.low,q.high,q.price].every(Number.isFinite) || q.high < q.low) return null
  if (q.high === q.low) return 50
  return Math.min(100, Math.max(0, 100 * (q.price - q.low) / (q.high - q.low)))
}

export function orderSymbols(symbols, quoteFor, field, direction) {
  if (!field) return symbols
  const sign = direction === 'asc' ? 1 : -1
  return [...symbols].sort((a,b) => {
    if (field === 'symbol') return sign * a.localeCompare(b)
    const x = quoteFor(a)?.[field], y = quoteFor(b)?.[field]
    if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : 0
    return Number.isFinite(y) ? sign * (x - y) : -1
  })
}
