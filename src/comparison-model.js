import { seconds } from './periods.js'
import { readMarket } from './market-feed.js'

export const ranges = {
  '24h': { interval: '5m', days: 1 },
  '7天': { interval: '15m', days: 7 },
  '30天': { interval: '1h', days: 30 },
}

export function defaultSymbols(primary) {
  return [primary, primary === 'BTC' ? 'ETH' : 'BTC']
}

// The market API timestamps the open. An unflagged tail can only be
// confirmed by the candle observation, never by the age of a snapshot.
function closedPrices(frame, step) {
  const prices = new Map()
  const observed = frame.candlesAsOf ?? frame.asOf ?? frame.candles.at(-1)?.time
  for (const { time, close, confirm } of frame.candles) {
    if (!Number.isSafeInteger(time) || time % step || !Number.isFinite(close) || close <= 0) continue
    const end = time + step
    if (confirm == null ? observed >= end : String(confirm) === '1') prices.set(end, close)
  }
  return prices
}

export function compareMarkets(frames, range) {
  const { interval, days } = ranges[range]
  const step = seconds[interval]
  const snapshots = frames.filter(frame => frame.mode === 'snapshot').map(frame => frame.symbol)
  const empty = { interval, step, snapshots, series: [], ranking: [] }
  if (frames.length < 2 || frames.some(frame => frame.interval !== interval)) return empty
  const prices = frames.map(frame => closedPrices(frame, step))
  const common = [...prices[0].keys()].filter(time => prices.every(map => map.has(time)))
  const end = Math.max(...common)
  const target = end - days * 86400
  const start = Math.min(...common.filter(time => time >= target))
  if (!(start < end)) return empty

  // Keep the full time axis. Only the endpoints must exist for every
  // market. Missing interior observations break that line alone.
  const series = prices.map((map, index) => {
    const startPrice = map.get(start), endPrice = map.get(end)
    const values = []
    let missing = 0
    for (let time = start; time <= end; time += step) {
      const price = map.get(time)
      if (price == null) missing++
      values.push(price == null ? null : (price - startPrice) / startPrice * 100)
    }
    return { symbol: frames[index].symbol, startPrice, endPrice, values, missing, change: values.at(-1) }
  })
  return {
    interval, step, snapshots, start, end, partial: start > target,
    lagging: prices.some(map => Math.max(...map.keys()) > end),
    series, ranking: [...series].sort((a, b) => b.change - a.change),
  }
}

// Pool only the selected HTTP reads, with no subscription or polling timer.
// The key space is bounded by the spot list and the three comparison periods.
export function createComparisonSource() {
  const cache = new Map()
  let revision = 0

  function cancel(keep = []) {
    revision++
    for (const [key, entry] of cache) {
      if (entry.expires == null && !keep.includes(key)) {
        entry.controller.abort()
        cache.delete(key)
      }
    }
  }

  function read(key, symbol, interval, refresh) {
    const previous = cache.get(key)
    if (previous && (previous.expires == null || (!refresh && previous.expires > Date.now())))
      return previous.promise
    const entry = { controller: new AbortController() }
    cache.set(key, entry)
    entry.promise = readMarket(symbol, interval, false, entry.controller.signal).then(frame => {
      if (frame.exchange !== 'OKX' || !Array.isArray(frame.candles) || frame.candles.some(bar => !bar))
        throw Error('无效的 OKX 行情')
      const now = Date.now(), period = seconds[interval] * 1000
      entry.expires = Math.min(now + 30000, now - now % period + period)
      return frame
    }).catch(error => {
      if (cache.get(key) === entry) cache.delete(key)
      throw error
    })
    return entry.promise
  }

  async function load(symbols, range, refresh = false) {
    const { interval } = ranges[range]
    const keys = symbols.length < 2 ? [] : symbols.map(symbol => symbol + ':' + interval)
    cancel(keys)
    const current = revision
    const results = await Promise.allSettled(keys.map((key, i) => read(key, symbols[i], interval, refresh)))
    if (current !== revision) return
    const failed = symbols.filter((_, i) => results[i]?.status === 'rejected')
    if (failed.length) return { failed, series: [] }
    return compareMarkets(results.map(result => result.value), range)
  }

  return { load, cancel }
}
