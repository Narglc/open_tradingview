import assert from 'node:assert/strict'
import test from 'node:test'
import { barTime, createHistoryView } from '../src/history.js'
import { computeBuiltin } from '../src/chart/builtins.js'

const step = 300
const openTime = 1750000200
const bars = (first, count) => Array.from({ length: count }, (_, i) => ({
  time: first + i * step, open: 10, high: 12, low: 9, close: 11, volume: 2,
}))
const cursor = url => Number(new URL(url, 'http://local').searchParams.get('before'))
const fullPage = (url, page) => page(bars(cursor(url) - 300 * step, 300))
function setup(lookback) {
  const market = { symbol: 'BTC', interval: '5m', exchange: 'OKX', candles: bars(openTime, 900) }
  const states = [], focuses = []
  const view = createHistoryView(() => market, focus => focuses.push(focus), state => states.push(state), lookback)
  const page = (data, hasMore = true) => Response.json({ ...market, candles: data, hasMore })
  return { market, states, focuses, view, page }
}

test('one older request is enough for overlapping gestures, even when the live window rolls forward', async t => {
  const { market, view, focuses, page } = setup()
  const gate = Promise.withResolvers()
  const fetch = t.mock.method(globalThis, 'fetch', () => gate.promise)
  const loading = view.extend('older')
  await view.extend('older')
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(new URL(fetch.mock.calls[0].arguments[0], 'http://local').searchParams.get('before'), String(openTime))
  market.candles = bars(openTime + step, 900)
  market.candles.at(-2).close = 11.5
  gate.resolve(page(bars(openTime - 300 * step, 300)))
  await loading
  assert.equal(view.bars.length, 1200)
  assert.deepEqual(focuses, [null])
  await view.extend('newer')
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(view.bars.length, 1201)
  assert.equal(view.bars.at(-2).close, 11.5)
  assert.equal(view.bars.at(-1).time, market.candles.at(-1).time)
  await view.goLive()
  assert.equal(view.bars, null)
  assert.equal(focuses.at(-1), 'latest')
})

test('a missing join leaves the previous chart available for retry; a successful empty page ends paging', async t => {
  const { view, states, page } = setup()
  const fetch = t.mock.method(globalThis, 'fetch', async () => page(bars(openTime - 4 * step, 3)))
  await view.extend('older')
  assert.equal(view.bars, null)
  assert.equal(states.at(-1).retryDirection, 'older')
  fetch.mock.mockImplementation(async () => page([], false))
  await view.extend('older')
  await view.extend('older')
  assert.equal(states.at(-1).hasEarlier, false)
  assert.equal(fetch.mock.callCount(), 2)
})

test('jumping directly to a distant date selects its candle and can page forward without skipping time', async t => {
  const { view, focuses, page } = setup()
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    const before = Number(new URL(url, 'http://local').searchParams.get('before'))
    return page(bars(before - 300 * step, 300))
  })
  const requested = openTime - 5000 * step
  await view.locate(requested + 88)
  const selected = view.bars
  assert.equal(selected.length, 300)
  assert.equal(focuses.at(-1), requested)
  await view.extend('newer')
  assert.deepEqual(view.bars.slice(0, selected.length), selected)
  assert.equal(view.bars[300].time, selected.at(-1).time + step)
  assert.equal(fetch.mock.callCount(), 2)
})

test('locating a long study loads missing prior candles without moving the selection', async t => {
  const { view, focuses, page } = setup(() => 300)
  const fetch = t.mock.method(globalThis, 'fetch', url => fullPage(url, page))
  const target = openTime - 5000 * step
  await view.locate(target)
  assert.equal(fetch.mock.callCount(), 2)
  const index = view.bars.findIndex(b => b.time === target)
  assert.equal(computeBuiltin('boll', { length: 300 }, view.bars).plots[0].values[index], 11)
  assert.deepEqual(focuses, [target, null])
  await view.locate(target + step)
  assert.equal(fetch.mock.callCount(), 2, 'reuse existing candles')
})

test('a long study can request at most three extra pages per jump', async t => {
  const { view, page } = setup(() => 10000)
  const fetch = t.mock.method(globalThis, 'fetch', url => fullPage(url, page))
  await view.locate(openTime - 5000 * step)
  assert.equal(fetch.mock.callCount(), 4)
  assert.equal(view.bars.length, 1200)
})

test('failed or interrupted lookback never loses or replaces the new selection', async t => {
  const { view, states, focuses, page } = setup(() => 900)
  const target = openTime - 5000 * step
  const fetch = t.mock.method(globalThis, 'fetch', url => cursor(url) > target
    ? fullPage(url, page) : new Response(null, { status: 503 }))
  await view.locate(target)
  assert.equal(states.at(-1).retryDirection, 'older')
  assert.equal(fetch.mock.callCount(), 2)
  assert.ok(view.bars.some(b => b.time === target))
  const gate = Promise.withResolvers()
  const requested = Promise.withResolvers()
  fetch.mock.mockImplementation(url => { requested.resolve(url); return gate.promise })
  const jump = view.locate(target)
  const url = await requested.promise
  await view.goLive()
  gate.resolve(fullPage(url, page))
  await jump
  assert.equal(view.bars, null)
  assert.equal(focuses.at(-1), 'latest')
  assert.equal(fetch.mock.callCount(), 3)
})

test('changing markets or returning to live discards late history results', async t => {
  const { view, focuses, page } = setup()
  const gate = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', () => gate.promise)
  const loading = view.extend('older')
  view.reset()
  gate.resolve(page(bars(openTime - step, 1)))
  await loading
  assert.equal(view.bars, null)
  assert.deepEqual(focuses, [])
})

test('unavailable dates and a dismissed date dialog keep the selected chart intact', async t => {
  const { view, states, focuses, page } = setup()
  await view.locate(openTime)
  const selected = view.bars
  const fetch = t.mock.method(globalThis, 'fetch', async () => page([], false))
  const accepted = t.mock.fn()
  await assert.rejects(view.locate(openTime - 1000 * step, accepted), /没有这根 K 线/)
  assert.equal(states.at(-1).error, '')
  assert.equal(view.bars, selected)
  const gate = Promise.withResolvers()
  fetch.mock.mockImplementation(() => gate.promise)
  const loading = view.locate(openTime - 2000 * step, accepted)
  view.cancelLocate()
  assert.ok(fetch.mock.calls.at(-1).arguments[1].signal.aborted)
  gate.resolve(page(bars(openTime - 2010 * step, 30)))
  await loading
  assert.equal(view.bars, selected)
  assert.deepEqual(focuses, [openTime])
  assert.equal(accepted.mock.callCount(), 0)
})

test('locating a frozen, now closed last candle corrects its OHLCV without replacing the window', async t => {
  const { market, view, focuses, page } = setup()
  const fetch = t.mock.method(globalThis, 'fetch', url => fullPage(url, page))
  await view.extend('older')
  const original = view.bars
  const tail = original.at(-1)
  const final = { ...tail, open: 10.5, high: 13, low: 8, close: 12, volume: 4 }
  market.candles = [final, ...bars(tail.time + step, 2)]
  view.updateControls()
  assert.equal(view.bars, original)
  await view.locate(tail.time)
  assert.deepEqual(view.bars.slice(0, -1), original.slice(0, -1))
  assert.deepEqual(view.bars.at(-1), final)
  assert.equal(original.at(-1), tail)
  assert.deepEqual(focuses, [null, tail.time])
  assert.equal(fetch.mock.callCount(), 1)
})

test('refreshClosed changes only a confirmed, differing tail and never focuses or redraws the chart', async t => {
  const { market, view, focuses, page } = setup()
  const tail = market.candles.at(-1)
  t.mock.timers.enable({ apis: ['Date'], now: (tail.time + 10) * 1000 })
  assert.equal(view.refreshClosed(), false)
  await view.locate(openTime)
  const original = view.bars
  market.candles = [...market.candles.slice(0, -1), { ...tail, volume: 3 }]
  assert.equal(view.refreshClosed(), false)
  t.mock.timers.tick(step * 1000)
  market.candles = [{ ...tail }, ...bars(tail.time + step, 1)]
  assert.equal(view.refreshClosed(), false)
  assert.equal(view.bars, original)
  market.candles[0] = { ...tail, volume: 4 }
  const gate = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', () => gate.promise)
  const reading = view.extend('older')
  assert.equal(view.refreshClosed(), false)
  gate.resolve(page([], false))
  await reading
  assert.equal(view.refreshClosed(), true)
  assert.equal(view.bars.length, original.length)
  assert.equal(view.bars[0], original[0])
  assert.equal(view.bars.at(-1).volume, 4)
  assert.equal(original.at(-1).volume, 2)
  assert.equal(view.refreshClosed(), false)
  assert.deepEqual(focuses, [openTime])
})

test('an old forming tail outside the quote window can be finalized on explicit selection', async t => {
  const { market, view, page } = setup()
  const tail = market.candles.at(-1)
  market.asOf = tail.time + 10
  await view.locate(openTime)
  const first = view.bars[0]
  market.candles = bars(tail.time + 1000 * step, 900)
  const final = { ...tail, volume: 5 }
  const fetch = t.mock.method(globalThis, 'fetch', url => {
    assert.equal(cursor(url), tail.time + step)
    return page([final])
  })
  assert.equal(view.refreshClosed(), false)
  await view.locate(tail.time)
  await view.locate(tail.time)
  assert.equal(view.bars.length, 900)
  assert.equal(view.bars[0], first)
  assert.deepEqual(view.bars.at(-1), final)
  assert.equal(fetch.mock.callCount(), 1)
})

test('a date just beyond the historical window retains the same BOLL warm-up as panning', async t => {
  const { view, page } = setup()
  const fetch = t.mock.method(globalThis, 'fetch', url => fullPage(url, page))
  const target = openTime - 5000 * step
  await view.locate(target)
  await view.extend('older')
  const existing = view.bars
  const next = existing.at(-1).time + step
  await view.locate(next)
  const index = view.bars.findIndex(b => b.time === next)
  assert.equal(index, 600)
  assert.deepEqual(view.bars.slice(0, index), existing)
  const basis = candles => computeBuiltin('boll', { length: 300 }, candles).plots[0].values[index]
  const located = basis(view.bars)
  assert.equal(located, 11)
  const other = setup().view
  await other.locate(target)
  await other.extend('older')
  await other.extend('newer')
  assert.equal(basis(other.bars), located)
  assert.equal(fetch.mock.callCount(), 6)
})

test('date pages join at either adjacent edge and a distant jump makes just one request', async t => {
  const { market, view, page } = setup()
  const fetch = t.mock.method(globalThis, 'fetch', url => fullPage(url, page))
  const first = market.candles[0].time
  const last = market.candles.at(-1).time
  await view.locate(first - 61 * step)
  assert.equal(view.bars.length, 1200)
  assert.equal(view.bars.at(-1).time, last)
  await view.locate(last + 240 * step)
  assert.equal(view.bars.length, 1500)
  assert.equal(view.bars[0].time, first - 300 * step)
  view.bars.forEach((b, i) => assert.equal(b.time, view.bars[0].time + i * step))
  await view.locate(first - 5000 * step)
  assert.equal(view.bars.length, 300)
  assert.equal(fetch.mock.callCount(), 3)
})

test('date merge evicts the opposite edge at 50000 bars and preserves an established start when retained', async t => {
  const { market, view, states, page } = setup()
  market.candles = bars(openTime, 50000)
  const last = market.candles.at(-1).time
  const fetch = t.mock.method(globalThis, 'fetch', () => page([], false))
  await view.extend('older')
  assert.equal(states.at(-1).hasEarlier, false)
  fetch.mock.mockImplementation(url => fullPage(url, page))
  await view.locate(last + step)
  assert.equal(view.bars.length, 50000)
  assert.equal(view.bars[0].time, openTime + 61 * step)
  assert.equal(view.bars.at(-1).time, last + 61 * step)
  assert.equal(states.at(-1).hasEarlier, true)
  market.candles = bars(last + 500 * step, 900)
  fetch.mock.mockImplementation(url => page(bars(cursor(url) - 300 * step, 300), false))
  await view.locate(openTime)
  assert.equal(view.bars[0].time, openTime - 239 * step)
  assert.equal(states.at(-1).hasEarlier, false)
  await view.locate(openTime + step)
  assert.equal(view.bars.length, 50000)
  assert.equal(view.bars.at(-1).time, openTime + (50000 - 240) * step)
  assert.equal(states.at(-1).hasEarlier, false)
})

test('a stale snapshot pages forward through the exchange to the current bar and resumes next period', async t => {
  const { market, view, focuses, page } = setup()
  market.mode = 'snapshot'
  const current = openTime + 3000 * step
  t.mock.timers.enable({ apis: ['Date'], now: current * 1000 })
  const fetch = t.mock.method(globalThis, 'fetch', url => fullPage(url, page))
  await view.locate(current - 370 * step)
  const first = view.bars[0]
  await view.extend('newer')
  await view.extend('newer')
  assert.equal(view.bars[0], first)
  assert.equal(view.bars.at(-1).time, current)
  view.bars.forEach((b, i) => assert.equal(b.time, first.time + i * step))
  await view.extend('newer')
  assert.equal(fetch.mock.callCount(), 3)
  t.mock.timers.tick(step * 1000)
  await view.extend('newer')
  assert.equal(view.bars.at(-1).time, current + step)
  assert.equal(fetch.mock.callCount(), 4)
  assert.deepEqual(focuses, [current - 370 * step, null, null, null])
})

test('forward empty pages, gaps and upstream failures preserve the chart and retry the same cursor', async t => {
  const { market, view, states, focuses, page } = setup()
  market.mode = 'snapshot'
  const target = openTime + 2000 * step
  const fetch = t.mock.method(globalThis, 'fetch', url => fullPage(url, page))
  await view.locate(target)
  const original = view.bars
  const last = original.at(-1).time
  for (const fail of [() => page([], false), () => page([original.at(-1)]), () => page(bars(last + 2 * step, 2)),
    () => new Response(null, { status: 503 })]) {
    fetch.mock.mockImplementation(fail)
    await view.extend('newer')
    assert.equal(view.bars, original)
    assert.equal(states.at(-1).retryDirection, 'newer')
    assert.equal(states.at(-1).hasEarlier, true)
    assert.deepEqual(focuses, [target])
  }
  fetch.mock.mockImplementation(() => page(bars(last + step, 2), false))
  await view.extend('newer', true)
  assert.equal(view.bars.at(-1).time, last + 2 * step)
  assert.equal(states.at(-1).error, '')
  assert.equal(states.at(-1).hasEarlier, true)
  assert.equal(focuses.at(-1), last)
  assert.equal(fetch.mock.callCount(), 6)
  assert.equal(new Set(fetch.mock.calls.slice(1).map(call => cursor(call.arguments[0]))).size, 1)
})

test('locate publishes the selected bars and calls onLocated immediately before drawing', async () => {
  const { market } = setup()
  const events = []
  const draw = Promise.withResolvers()
  const view = createHistoryView(() => market, time => { events.push(['draw', time]); return draw.promise }, () => {})
  const locating = view.locate(openTime, () => { events.push(['accepted', view.bars[0].time]) })
  assert.deepEqual(events, [['accepted', openTime], ['draw', openTime]])
  draw.resolve()
  await locating
})

test('an explicitly open tail cannot be confirmed by the clock or a stale history response', async t => {
  const { market, view, page } = setup()
  const tail = market.candles.at(-1)
  tail.confirm = '0'
  market.candlesAsOf = tail.time + step + 1
  await view.locate(openTime)
  const original = view.bars
  assert.equal(view.refreshClosed(), false)
  const fetch = t.mock.method(globalThis, 'fetch', () => page([tail]))
  await assert.rejects(view.locate(tail.time), /未确认/)
  assert.equal(view.bars, original)
  fetch.mock.mockImplementation(() => page([{ ...tail, confirm: '1', volume: 4 }]))
  await view.locate(tail.time)
  await view.locate(tail.time)
  assert.equal(view.bars.at(-1).volume, 4)
  assert.equal(fetch.mock.callCount(), 2)
})

test('legacy market tails use candle observation time instead of the oldest ticker', async () => {
  const { market, view } = setup()
  const tail = market.candles.at(-1)
  market.asOf = tail.time
  await view.locate(openTime)
  market.candles = [...market.candles.slice(0, -1), { ...tail, volume: 5 }]
  market.candlesAsOf = tail.time + step
  assert.equal(view.refreshClosed(), true)
  assert.equal(view.bars.at(-1).volume, 5)
})

test('adjacent date pages must finalize a snapshot tail before it becomes an interior bar', async t => {
  const { market, view, page } = setup()
  const tail = market.candles.at(-1)
  market.asOf = tail.time + 1
  const target = tail.time + 240 * step
  const fetch = t.mock.method(globalThis, 'fetch', url => cursor(url) === tail.time + step
    ? page([{ ...tail, volume: 9 }]) : fullPage(url, page))
  await view.locate(target)
  assert.equal(view.bars.length, 1200)
  assert.equal(view.bars[899].volume, 9)
  assert.equal(tail.volume, 2)
  assert.equal(fetch.mock.callCount(), 2)
})

test('an adjacent live window cannot bury an unconfirmed tail on failure or retry', async t => {
  const { market, view, states, page } = setup()
  const tail = market.candles.at(-1)
  market.candlesAsOf = tail.time + 1
  await view.locate(openTime)
  const original = view.bars
  market.candles = bars(tail.time + step, 900)
  const fetch = t.mock.method(globalThis, 'fetch', () => page([], false))
  await view.extend('newer')
  assert.equal(view.bars, original)
  assert.equal(states.at(-1).retryDirection, 'newer')
  fetch.mock.mockImplementation(() => page([{ ...tail, volume: 7 }]))
  await view.extend('newer')
  assert.equal(view.bars[899].volume, 7)
  assert.equal(view.bars.length, 1800)
})

const minuteMarket = () => ({
  symbol: 'BTC', interval: '1m', exchange: 'OKX',
  candles: bars(openTime, 10).map((bar, i) => ({ ...bar, time: openTime + i * 60 })),
})

test('interval changes align in UTC, replace the old window and publish before drawing', async t => {
  for (const [interval, size] of Object.entries({ '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }))
    assert.equal(barTime(openTime + 59, interval), openTime + 59 - (openTime + 59) % size)
  let { market, page } = setup()
  const next = minuteMarket()
  const events = []
  let state
  const view = createHistoryView(() => market, target => events.push(['draw', target, market.interval]), s => { state = s })
  const fetch = t.mock.method(globalThis, 'fetch', () => page([], false))
  await view.locate(openTime)
  await view.extend('older')
  assert.equal(state.hasEarlier, false)
  const old = view.bars
  const gate = Promise.withResolvers()
  const switching = view.locate(openTime + 89, loaded => {
    assert.equal(loaded, next)
    assert.equal(view.bars, next.candles)
    events.push(['switch', loaded.interval])
    market = loaded
  }, signal => {
    assert.ok(signal instanceof AbortSignal)
    return gate.promise
  })
  assert.equal(state.busy, 'locate')
  assert.equal(view.bars, old)
  gate.resolve(next)
  await switching
  assert.equal(state.hasEarlier, true)
  assert.deepEqual(events.slice(-2), [['switch', '1m'], ['draw', openTime + 60, '1m']])
  assert.equal(fetch.mock.callCount(), 1)
})

test('an interval change fetches and joins only the new interval history', async t => {
  const { view, focuses } = setup()
  await view.locate(openTime)
  const next = minuteMarket()
  const target = openTime - 61 * 60
  const fetch = t.mock.method(globalThis, 'fetch', url => {
    assert.equal(new URL(url, 'http://local').searchParams.get('interval'), '1m')
    assert.equal(cursor(url), openTime)
    const candles = bars(target, 61).map((bar, i) => ({ ...bar, time: target + i * 60 }))
    return Response.json({ ...next, candles, hasMore: true })
  })
  await view.locate(target + 28, undefined, async () => next)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(view.bars.length, 71)
  assert.equal(view.bars.at(-1), next.candles.at(-1))
  assert.equal(focuses.at(-1), target)
})

test('failed and cancelled interval loads preserve the previous window, retry and selection', async t => {
  const { view, states, focuses } = setup()
  await view.locate(openTime)
  const fetch = t.mock.method(globalThis, 'fetch', () => new Response(null, { status: 503 }))
  await view.extend('older')
  const prior = states.at(-1)
  const accepted = t.mock.fn()
  await assert.rejects(view.locate(openTime, accepted, async () => { throw Error('offline') }), /offline/)
  assert.deepEqual(states.at(-1), prior)
  await assert.rejects(view.locate(openTime - 100000, accepted, async () => minuteMarket()), /503/)
  assert.deepEqual(states.at(-1), prior)
  const gate = Promise.withResolvers()
  let signal
  const loading = view.locate(openTime, accepted, s => { signal = s; return gate.promise })
  view.cancelLocate()
  assert.ok(signal.aborted)
  gate.resolve(minuteMarket())
  await loading
  assert.deepEqual(states.at(-1), prior)
  const history = Promise.withResolvers()
  const started = Promise.withResolvers()
  fetch.mock.mockImplementation((url, options) => { started.resolve(options.signal); return history.promise })
  const paging = view.locate(openTime - 100000, accepted, async () => minuteMarket())
  const historySignal = await started.promise
  view.cancelLocate()
  assert.ok(historySignal.aborted)
  history.resolve(new Response(null, { status: 503 }))
  await paging
  assert.deepEqual(states.at(-1), prior)
  assert.equal(view.bars, prior.bars)
  assert.equal(accepted.mock.callCount(), 0)
  assert.deepEqual(focuses, [openTime])
})

test('switching symbols or superseding an interval change discards its late response', async t => {
  const { view, focuses } = setup()
  await view.locate(openTime)
  const accepted = t.mock.fn()
  for (const reset of [false, true]) {
    const gate = Promise.withResolvers()
    const load = t.mock.fn(() => gate.promise)
    const pending = view.locate(openTime, accepted, load)
    if (reset) view.reset()
    else await view.locate(openTime + 60, undefined, async () => minuteMarket())
    assert.ok(load.mock.calls[0].arguments[0].aborted)
    const current = view.bars
    gate.resolve(minuteMarket())
    await pending
    assert.equal(view.bars, current)
  }
  assert.equal(view.bars, null)
  assert.equal(accepted.mock.callCount(), 0)
  assert.deepEqual(focuses, [openTime, openTime + 60])
})

test('a failed interval change leaves an old forming tail eligible for correction', async t => {
  const { view, market, page } = setup()
  const tail = market.candles.at(-1)
  market.candlesAsOf = tail.time + 1
  await view.locate(openTime)
  const next = minuteMarket()
  next.candles.splice(1, 1)
  await assert.rejects(view.locate(openTime + 60, undefined, async () => next), /没有这根/)
  const fetch = t.mock.method(globalThis, 'fetch', () => page([{ ...tail, volume: 7 }]))
  await view.locate(tail.time)
  assert.equal(view.bars.at(-1).volume, 7)
  assert.equal(fetch.mock.callCount(), 1)
})

test('cache jumps explicitly select a market and open even isolated local segments, with no background backfill', async t => {
  const { view, market, states, focuses } = setup(() => 500)
  const eth = { ...market, symbol: 'ETH' }
  const requested = { symbol: 'ETH', interval: '5m' }
  const target = openTime - 800 * step
  eth.candlesAsOf = target - step
  const slice = bars(target, 3)
  let accept = 0
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    ...eth, candles: slice, hasMore: true, local: true,
  }))
  await view.locate(target + 6, frame => { Object.assign(market, frame); accept++ }, async () => eth, requested)
  assert.equal(fetch.mock.callCount(), 1)
  const query = new URL(fetch.mock.calls[0].arguments[0], 'http://local').searchParams
  assert.equal(query.get('at'), String(target))
  assert.equal(query.get('symbol'), 'ETH')
  assert.equal(accept, 1)
  assert.deepEqual(view.bars, slice)
  assert.equal(view.confirmedThrough, target + 3 * step)
  assert.deepEqual(focuses, [target])
  assert.equal(states.at(-1).localPage, true)
})

test('cache navigation rejects a different symbol or failed page before touching the original selection', async t => {
  const { view, market, states } = setup()
  const eth = { ...market, symbol: 'ETH' }
  const next = { symbol: 'ETH', interval: '5m' }
  const commit = t.mock.fn()
  await view.locate(openTime)
  const original = view.bars
  const before = states.at(-1)
  t.mock.method(globalThis, 'fetch', async () => new Response(null, {status:503}))
  await assert.rejects(view.locate(openTime,commit,async () => market,next), /无效/)
  await assert.rejects(view.locate(openTime,commit,async () => eth,next), /503/)
  assert.equal(commit.mock.callCount(), 0)
  assert.equal(view.bars, original)
  assert.deepEqual(states.at(-1), before)
})
