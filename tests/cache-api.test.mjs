import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { marketMiddleware } from '../server/api.mjs'
import { openCandleStore } from '../server/candle-store.mjs'

const start = 1735689600 // 2025-01-01 00:00 UTC
const detail = '/api/cache?symbol=BTC&interval=5m'
const bar = time => ({ time, open: 1, high: 2, low: 1, close: 2, volume: 3 })

async function request(store, url = '/api/cache', method = 'GET') {
  const result = { headers: new Headers() }
  await marketMiddleware({ url, method }, {
    setHeader: (name, value) => result.headers.set(name, value),
    writeHead: status => { result.status = status },
    end: text => { result.body = JSON.parse(text) },
  }, () => { result.status = 404 }, store)
  return result
}

function memoryStore(t) {
  const store = openCandleStore(':memory:')
  t.after(() => store.close())
  return store
}

test('cache distinguishes disabled, empty and closed stores without requesting exchange data', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network') })
  const store = memoryStore(t)
  const empty = await request(store)
  assert.equal(empty.status, 200)
  assert.match(empty.headers.get('Content-Type'), /application\/json/)
  assert.equal(empty.headers.get('Cache-Control'), 'no-store')
  assert.equal(empty.body.enabled, true)
  assert.deepEqual(empty.body.markets, [])
  const selection = await request(store, detail)
  assert.equal(selection.status, 200)
  assert.deepEqual(selection.body, {
    enabled: true, symbol: 'BTC', interval: '5m', segments: [], truncated: false,
  })
  store.close()
  for (const disabled of [null, store]) {
    assert.deepEqual((await request(disabled)).body, { enabled: false, bytes: 0, markets: [] })
    assert.deepEqual((await request(disabled, detail)).body, {
      enabled: false, symbol: 'BTC', interval: '5m', segments: [], truncated: false,
    })
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('cache only accepts GET and validates the whole market selection even when disabled', async () => {
  for (const query of ['symbol=BTC', 'interval=5m', 'symbol=&interval=', 'symbol=BTC-USDT&interval=5m',
    'symbol=BTC&interval=toString', 'symbol=BTC&interval=3m', 'symbol=BTC&symbol=ETH&interval=1d']) {
    assert.equal((await request(null, '/api/cache?' + query)).status, 400, query)
  }
  const rejected = await request(null, detail, 'POST')
  assert.equal(rejected.status, 405)
  assert.equal(rejected.headers.get('Allow'), 'GET')
  assert.equal((await request(null, '/api/cache/extra')).status, 404)
})

test('cache counts missing bars within each closed range and returns only segment metadata', async t => {
  const store = memoryStore(t)
  const forming = Math.floor(Date.now() / 300000) * 300
  store.write('ETH', '5m', 300, [bar(start)])
  store.write('BTC', '1d', 86400, [bar(start), bar(start + 172800)])
  store.write('BTC', '5m', 300, [0, 1, 5, 7, 8].map(i => bar(start + i * 300)))
  store.write('BTC', '5m', 300, [bar(start), { ...bar(start + 2700), confirm: '0' }, bar(forming)])
  const { body } = await request(store)
  assert.ok(Number.isSafeInteger(body.bytes) && body.bytes > 0)
  assert.deepEqual(body, { enabled: true, bytes: body.bytes, markets: [
    { symbol: 'BTC', interval: '1d', count: 2, first: start, last: start + 172800, missing: 1 },
    { symbol: 'BTC', interval: '5m', count: 5, first: start, last: start + 2400, missing: 4 },
    { symbol: 'ETH', interval: '5m', count: 1, first: start, last: start, missing: 0 },
  ] })
  assert.deepEqual((await request(store, detail)).body, {
    enabled: true, symbol: 'BTC', interval: '5m', truncated: false, segments: [
      { first: start + 2100, last: start + 2400, count: 2 },
      { first: start + 1500, last: start + 1500, count: 1 },
      { first: start, last: start + 300, count: 2 },
    ],
  })
})

test('100 complete segments fit and a 101st displaces only the oldest segment', async t => {
  const store = memoryStore(t)
  const bars = Array.from({ length: 100 }, (_, i) => bar(start + i * 900))
  store.write('BTC', '5m', 300, [...bars, bar(start + 1200)])
  const full = (await request(store, detail)).body
  assert.equal(full.truncated, false)
  assert.equal(full.segments.length, 100)
  assert.deepEqual(full.segments.at(-1), { first: start, last: start, count: 1 })
  store.write('BTC', '5m', 300, [bar(start + 90000)])
  const more = (await request(store, detail)).body
  assert.equal(more.truncated, true)
  assert.equal(more.segments.length, 100)
  assert.deepEqual(more.segments[0], { first: start + 90000, last: start + 90000, count: 1 })
  assert.deepEqual(more.segments.at(-1), { first: start + 900, last: start + 1200, count: 2 })
})

function diskStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'openchart-cache-'))
  const file = join(dir, 'candles.sqlite')
  const store = openCandleStore(file)
  t.after(() => { store.close(); rmSync(dir, { recursive: true }) })
  return { file, store }
}

test('a full history page bridges a disk cache gap and the merged range survives reopen', async t => {
  const { file, store } = diskStore(t)
  store.write('BTC', '5m', 300, [bar(start - 90300), bar(start)])
  assert.equal((await request(store)).body.markets[0].missing, 300)
  assert.equal((await request(store, detail)).body.segments.length, 2)
  const data = Array.from({ length: 300 }, (_, i) =>
    [String((start - (i + 1) * 300) * 1000), '1', '2', '1', '2', '3', '0', '0', '1'])
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json({ code: '0', data }))
  const history = '/api/history?symbol=BTC&interval=5m&before=' + start
  const page = await request(store, history)
  assert.equal(page.headers.get('X-OpenChart-Cache'), 'MISS')
  assert.equal(page.body.candles.length, 300)
  assert.equal((await request(store, history)).headers.get('X-OpenChart-Cache'), 'HIT')
  assert.equal(fetch.mock.callCount(), 1)
  const range = { first: start - 90300, last: start, count: 302 }
  const summary = (await request(store)).body
  assert.ok(Number.isSafeInteger(summary.bytes) && summary.bytes > 0)
  assert.deepEqual(summary.markets, [{ symbol: 'BTC', interval: '5m', ...range, missing: 0 }])
  assert.deepEqual((await request(store, detail)).body.segments, [range])
  store.close()
  const reopened = openCandleStore(file)
  try {
    assert.deepEqual((await request(reopened)).body, summary)
    assert.deepEqual((await request(reopened, detail)).body.segments, [range])
  } finally {
    reopened.close()
  }
})

test('large imported ranges yield to other work and merge correctly across scan boundaries', async t => {
  const { file, store } = diskStore(t)
  assert.deepEqual((await request(store)).body.markets, [])
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const importer = new DatabaseSync(file)
  try {
    importer.exec(`WITH RECURSIVE bars(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM bars WHERE n<50000)
      INSERT INTO okx_spot_usdt SELECT 'BTC','5m',1735689600-300*n,1,2,1,2,3 FROM bars
      WHERE n NOT IN (20000,20001)`)
  } finally {
    importer.close()
  }
  for (const url of ['/api/cache', detail]) {
    let yielded = false
    setImmediate(() => { yielded = true })
    const { body } = await request(store, url)
    assert.ok(yielded, url)
    if (url === detail) {
      assert.deepEqual(body.segments, [
        { first: start - 19999 * 300, last: start, count: 20000 },
        { first: start - 50000 * 300, last: start - 20002 * 300, count: 29999 },
      ])
    } else {
      assert.deepEqual(body.markets, [
        { symbol: 'BTC', interval: '5m', first: start - 50000 * 300, last: start, count: 49999, missing: 2 },
      ])
    }
  }
})
