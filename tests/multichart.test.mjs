import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutSettings, linkedIndex, shareMarkets } from '../src/multichart-model.js'

const start = Date.UTC(2026, 5, 1) / 1000
const frame = (symbol = 'ETH', offset = 0) => ({
  symbol, interval: '5m', candlesAsOf: start + 900 + offset, asOf: start + 900,
  candles: [0, 300, 900].map(delta => ({ time: start + delta })),
})

test('layout preferences restore only supported selections, keeping independent defaults', () => {
  const primary = { symbol: 'ETH', interval: '1h' }
  const defaults = layoutSettings(null, primary)
  assert.equal(defaults.layout, 'single')
  assert.deepEqual(defaults.panes.map(p => p.symbol), ['BTC', 'SOL', 'XRP'])
  assert.ok(defaults.panes.every(p => p.interval === '1h' && p.average === 'off'))
  const saved = { layout: 'grid', syncInterval: true, syncCursor: false,
    panes: [{ symbol: 'LINK', average: 'ema21', interval: '1d' }, null, { symbol: 'toString', interval: '5h', average: 'custom' }] }
  const settings = layoutSettings(saved, primary)
  assert.deepEqual(settings, { ...saved, panes: [saved.panes[0], ...defaults.panes.slice(1)] })
  assert.deepEqual(layoutSettings({ layout: '__proto__', syncInterval: 'yes' }, primary), defaults)
  assert.deepEqual(layoutSettings(JSON.parse(JSON.stringify(settings)), primary), settings)
})

test('the linked readout uses the containing interval, never a nearby candle across a gap', () => {
  const market = frame()
  for (const [delta, index] of [[-1, -1], [0, 0], [299, 0], [300, 1], [600, -1], [899, -1], [1199, 2], [1200, -1]])
    assert.equal(linkedIndex(market, start + delta), index)
  assert.equal(linkedIndex({ ...market, interval: '1d', candles: [{ time: start }] }, start + 86399), 0)
  assert.equal(linkedIndex(market, null), -1)
})

test('identical markets share one subscription, replay synchronously and release after the last pane', () => {
  const requests = []
  const watch = shareMarkets(request => {
    const stop = () => { request.stopped = true }
    requests.push(request)
    request.onFrame(frame(request.symbol))
    return stop
  })
  const a = [], b = []
  const subscribe = (symbol, target) => watch({ symbol, interval: '5m', onFrame: data => target.push(data), onError: assert.fail })
  const stopA = subscribe('ETH', a)
  const stopB = subscribe('ETH', b)
  const stopOther = subscribe('SOL', [])
  assert.equal(requests.length, 2)
  assert.equal(a[0], b[0])
  stopA()
  stopA()
  assert.ok(!requests[0].stopped)
  requests[0].onFrame(frame('ETH', 2))
  assert.equal(a.length, 1)
  assert.equal(b.length, 2)
  stopB()
  assert.ok(requests[0].stopped)
  const stopAgain = subscribe('ETH', a)
  requests[0].onFrame(frame('ETH', 3))
  requests[0].onError()
  assert.equal(a.length, 2)
  stopAgain()
  stopOther()
  assert.ok(requests.every(request => request.stopped))
})

test('a delayed ticker cannot hide a new candle and stale or mismatched observations cannot replace it', () => {
  let feed
  const watch = shareMarkets(request => { feed = request; return () => {} })
  const seen = []
  const stop = watch({ symbol: 'ETH', interval: '5m', onFrame: f => seen.push(f), onError: () => seen.push('error') })
  const current = frame()
  const next = { ...frame('ETH', 10), asOf: current.asOf - 40 }
  feed.onFrame(current)
  feed.onFrame(next)
  feed.onFrame({ ...current, mode: 'snapshot' })
  feed.onFrame(frame('SOL', 11))
  feed.onFrame({ ...next, candles: [] })
  feed.onFrame({ ...next, interval: '1m' })
  assert.deepEqual(seen, [current, next, 'error', 'error', 'error', 'error'])
  const replay = []
  const stopOther = watch({ ...next, onFrame: f => replay.push(f), onError: () => replay.push('error') })
  assert.deepEqual(replay, [next, 'error'])
  feed.onFrame(current)
  feed.onFrame(next)
  assert.equal(replay.at(-1), next)
  stopOther()
  stop()
})
