import assert from 'node:assert/strict'
import test from 'node:test'
import { mergeCandle, parseTicker, subscribe } from '../src/okx-stream.js'
import { watchMarket } from '../src/market-feed.js'

const now = 1767225600
const row = (time, close = 101, volume = 11, confirm = '0') =>
  [String(time * 1000), '100', '110', '90', String(close), String(volume), '0', '0', confirm]
const bar = time => ({ time, open: 100, high: 110, low: 90, close: 101, volume: 10 })
const frame = { symbol:'BTC', interval:'5m', exchange:'OKX', mode:'live', asOf:now,
  quotes:[], candles:[bar(now - 300), {...bar(now), confirm:'0'}] }

test('live candles replace in place, close exactly once and never skip a bar', () => {
  const live = mergeCandle(frame, row(now, 103), now + 5)
  assert.equal(live.candles.length, 2)
  assert.equal(live.candles.at(-1).close, 103)
  assert.equal(frame.candles.at(-1).close, 101)
  assert.equal(mergeCandle(live, row(now, 100, 9), now + 5), null)
  assert.equal(mergeCandle(live, row(now + 300), now + 301), 'gap')
  const final = mergeCandle(live, row(now, 108, 15, '1'), now + 300)
  assert.equal(final.candles.at(-1).confirm, '1')
  assert.equal(mergeCandle(final, row(now, 101, 20), now + 300), null)
  const next = mergeCandle(final, row(now + 300), now + 300)
  assert.deepEqual(next.candles.map(c => c.time), [now, now + 300])
  assert.equal(next.candles[0].close, 108)
  assert.equal(mergeCandle(next, row(now + 900), now + 901), 'gap')
  for (const invalid of [row(now + 1), row(now + 300), row(now, 500), row(now, 1, -1), row(now, 'NaN'), [], null])
    assert.equal(mergeCandle(frame, invalid, now + 1), null)
})

test('tickers only accept fresh and valid matching spot quotes', () => {
  const raw = { instId: 'BTC-USDT', instType:'SPOT', ts: String(now*1000), last:'105', low24h:'88', high24h:'112', open24h:'100', vol24h:'32' }
  assert.equal(parseTicker('BTC', raw, now).changePct, 5)
  for (const invalid of [{ instId:'ETH-USDT' }, { ts:'1' }, { last:'Infinity' }, { high24h:'101' }, { vol24h:'' }, { open24h: '0' }])
    assert.equal(parseTicker('BTC',{...raw, ...invalid},now), null)
})

function fakeSockets(t) {
  const sockets = []
  class Socket {
    constructor(url) { this.url = url; this.sent = []; sockets.push(this) }
    send(value) { this.sent.push(value) }
    open() { this.readyState = 1; this.onopen() }
    close() { this.readyState = 3; this.onclose?.() }
    receive(data) { this.onmessage({data:JSON.stringify(data)}) }
  }
  const real = globalThis.WebSocket
  globalThis.WebSocket = Socket
  t.after(() => { globalThis.WebSocket = real })
  t.mock.timers.enable({ apis: ['setTimeout','Date'], now: now*1000 })
  return sockets
}

test('one socket shares subscriptions, reconnects, removes obsolete handlers and stops on last release', t => {
  const sockets = fakeSockets(t)
  const arg = {channel:'candle5m',instId:'BTC-USDT'}
  const seen = []
  const first = subscribe('business', arg, () => seen.push(1))
  const second = subscribe('business', arg, () => seen.push(2))
  assert.equal(sockets.length, 1)
  sockets[0].open()
  assert.deepEqual(JSON.parse(sockets[0].sent[0]).args, [arg])
  sockets[0].receive({ arg, data:[row(now)] })
  first()
  sockets[0].receive({ arg, data:[row(now)] })
  sockets[0].close()
  t.mock.timers.tick(2200)
  assert.equal(sockets.length, 2)
  sockets[1].open()
  sockets[0].receive({ arg, data:[row(now)] })
  sockets[1].receive({ arg, data:[row(now)] })
  second()
  t.mock.timers.tick(90000)
  assert.equal(sockets.length, 2)
  assert.equal(sockets[1].readyState, 3)
  assert.deepEqual(seen, [1,2,2,2])
})

test('stream failure immediately falls back to HTTP without rolling back fresher prices', async t => {
  const sockets = fakeSockets(t)
  const poll = t.mock.method(globalThis,'fetch',async () => Response.json(frame))
  const seen = []
  const stop = watchMarket({initial:frame,symbol:'BTC', interval:'5m',onFrame: f => seen.push(f), onError: assert.fail})
  t.after(stop)
  sockets[0].open()
  sockets[0].receive({arg:{channel:'candle5m',instId:'BTC-USDT'},data:[row(now,104)]})
  assert.equal(seen.at(-1).transport,'ws')
  sockets[0].close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(poll.mock.callCount(),1)
  assert.equal(seen.at(-1).candles.at(-1).close,104)
  assert.notEqual(seen.at(-1).transport,'ws')
  stop()
  t.mock.timers.tick(90000)
  assert.equal(poll.mock.callCount(),1)
})

test('stale watchlist quotes fall back to HTTP even while candle pushes are healthy', async t => {
  const sockets = fakeSockets(t)
  const poll = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...frame, quotes: [{ symbol: 'ETH', price: 20 }] }))
  const seen = []
  const stop = watchMarket({ initial: frame, symbol: 'BTC', interval: '5m', quotesHealthy: () => false,
    onFrame: f => seen.push(f), onError: assert.fail })
  t.after(stop)
  sockets[0].open()
  sockets[0].receive({ arg:{channel:'candle5m',instId:'BTC-USDT'}, data: [row(now, 102)] })
  t.mock.timers.tick(8000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(poll.mock.callCount(), 1)
  assert.equal(seen.at(-1).quotes[0].price, 20)
  assert.equal(seen.at(-1).candles.at(-1).close, 102)
  assert.equal(seen.at(-1).transport, 'ws')
})
