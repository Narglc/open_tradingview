import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultFile = fileURLToPath(new URL('../.runtime/candles.sqlite', import.meta.url))

// Local acceleration only. A read-only filesystem, lock or damaged file must
// not turn a good exchange response into a market outage.
export function openCandleStore(file = defaultFile) {
  let db
  const disable = error => {
    try { db?.close() } catch { /* already closed */ }
    db = null
    console.warn('历史缓存不可用，继续使用交易所接口', error.message)
  }
  try {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    const sqlite = process.getBuiltinModule('node:sqlite')
    if (!sqlite) throw Error('需要带 node:sqlite 的 Node.js')
    db = new sqlite.DatabaseSync(file)
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=100; PRAGMA synchronous=NORMAL;')
    db.exec(readFileSync(new URL('./candles.sql', import.meta.url), 'utf8'))
    const query = db.prepare(`SELECT time, open, high, low, close, volume FROM okx_spot_usdt
      WHERE symbol=? AND interval=? AND time BETWEEN ? AND ? ORDER BY time`)
    const insert = db.prepare(`INSERT INTO okx_spot_usdt VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(symbol,interval,time) DO UPDATE SET open=excluded.open,high=excluded.high,
      low=excluded.low,close=excluded.close,volume=excluded.volume`)
    const saved = new Map()
    return {
      read(symbol, interval, step, last, count) {
        if (!db || last + step > Date.now() / 1000) return null
        try {
          const first = last - (count - 1) * step
          const rows = query.all(symbol, interval, first, last)
          if (rows.length !== count || rows.some((row, i) => row.time !== first + i * step)) return null
          return rows.map(row => ({ ...row }))
        } catch (error) {
          disable(error)
          return null
        }
      },
      write(symbol, interval, step, candles, observedAt) {
        if (!db || !candles.length) return
        const key = symbol + ':' + interval
        const now = Date.now() / 1000
        const cutoff = Math.min(observedAt ?? now, now)
        // A rolling 900-bar live window normally adds one closed candle. Keep
        // history-page backfills independent of this per-process watermark.
        const watermark = observedAt == null ? 0 : saved.get(key) ?? 0
        const rows = candles.filter(c => c.time > watermark && c.time + step <= cutoff && c.confirm !== '0')
        if (!rows.length) return
        try {
          db.exec('BEGIN IMMEDIATE')
          for (const c of rows) insert.run(symbol, interval, c.time, c.open, c.high, c.low, c.close, c.volume)
          db.exec('COMMIT')
          if (observedAt != null) saved.set(key, rows.at(-1).time)
        } catch (error) {
          if (db.isTransaction) db.exec('ROLLBACK')
          if (error.errcode !== 5) disable(error)
        }
      },
      close() { db?.close(); db = null },
    }
  } catch (error) {
    disable(error)
    return null
  }
}
