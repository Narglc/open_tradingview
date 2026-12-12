import { setImmediate } from 'node:timers/promises'
import { marketPeriod } from './market.mjs'

const batchSize = 4096
const segmentLimit = 100

// DatabaseSync runs on the market request thread. Seek by the primary key,
// aggregate only a bounded page, then let other requests run between pages.
async function* ranges(db, symbol, interval, step) {
  const page = db.prepare(`SELECT min(time) AS first, max(time) AS last, count(*) AS count
    FROM (SELECT time FROM okx_spot_usdt
          WHERE symbol=? AND interval=? AND time<=? ORDER BY time DESC LIMIT ?)`)
  let end = Math.floor(Date.now() / 1000) - step
  while (true) {
    const range = page.get(symbol, interval, end, batchSize)
    if (!range.count) return
    yield range
    if (range.count < batchSize) return
    end = range.first - 1
    await setImmediate()
  }
}

export async function cacheSummary(db) {
  // Logical database size includes committed pages still in the WAL.
  const { bytes } = db.prepare('SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size').get()
  // Seek past the entire previous key prefix instead of scanning it again.
  const next = db.prepare(`SELECT symbol, interval FROM okx_spot_usdt
    WHERE (symbol, interval, time) > (?, ?, 9223372036854775807)
    ORDER BY symbol, interval, time LIMIT 1`)
  const markets = []
  let pair = next.get('', '')
  while (pair) {
    const { symbol, interval } = pair
    const [, step] = marketPeriod(symbol, interval)
    let first, last, count = 0
    for await (const range of ranges(db, symbol, interval, step)) {
      last ??= range.last
      first = range.first
      count += range.count
    }
    if (count) markets.push({ symbol, interval, first, last, count, missing: (last - first) / step + 1 - count })
    pair = next.get(symbol, interval)
    if (pair) await setImmediate()
  }
  return { bytes, markets }
}

export async function cacheSegments(db, symbol, interval, step) {
  const times = db.prepare(`SELECT time FROM okx_spot_usdt
    WHERE symbol=? AND interval=? AND time BETWEEN ? AND ? ORDER BY time DESC`)
  const segments = []
  function append(first, last, count) {
    const newer = segments.at(-1)
    if (newer && newer.first === last + step) {
      newer.first = first
      newer.count += count
    } else if (segments.length === segmentLimit) {
      return false
    } else {
      segments.push({ first, last, count })
    }
    return true
  }

  for await (const { first, last, count } of ranges(db, symbol, interval, step)) {
    // Keys are unique and aligned. Only inspect individual times in gapped pages.
    if (last - first === (count - 1) * step) {
      if (!append(first, last, count)) return { segments, truncated: true }
    } else {
      for (const { time } of times.all(symbol, interval, first, last)) {
        if (!append(time, time, 1)) return { segments, truncated: true }
      }
    }
  }
  return { segments, truncated: false }
}
