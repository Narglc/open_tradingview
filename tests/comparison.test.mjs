import assert from 'node:assert/strict'
import test from 'node:test'
import { getMarket } from '../server/market.mjs'
import { compareMarkets, createComparisonSource, defaultSymbols } from '../src/comparison-model.js'
import { comparisonPlot } from '../src/comparison-chart.js'

const frame = (symbol, candles, overrides = {}) => ({
  exchange: 'OKX', interval: '5m', mode: 'live', symbol, asOf: 3600, quotes: [],
  candles: candles.map(([time, close, confirm]) => ({ time, close, confirm })),
  ...overrides,
})

test('the current main symbol comes first and its default peer is distinct', () => {
  assert.deepEqual(defaultSymbols('BTC'), ['BTC', 'ETH'])
  assert.deepEqual(defaultSymbols('ETH'), ['ETH', 'BTC'])
  assert.deepEqual(defaultSymbols('DOGE'), ['DOGE', 'BTC'])
})

test('rank from a shared close to a shared close, never the quote or an unconfirmed tail', () => {
  const btc = frame('BTC', [[0, 5], [300, 80], [600, 90], [900, 60], [1200, 1000, '0']])
  const eth = frame('ETH', [[300, 20], [600, 10], [900, 30], [1200, 10]], {
    mode: 'snapshot', asOf: 600, candlesAsOf: 1500,
  })
  const result = compareMarkets([btc, eth], '24h')
  assert.deepEqual([result.start, result.end], [600, 1200]) // UTC close, not candle open
  assert.deepEqual(result.series.map(row => row.values), [[0, 12.5, -25], [0, -50, 50]])
  assert.deepEqual(result.ranking.map(row => [row.symbol, row.startPrice, row.endPrice, row.change]),
    [['ETH', 20, 30, 50], ['BTC', 80, 60, -25]])
  assert.deepEqual(result.snapshots, ['ETH'])
  assert.equal(result.partial, true)
  assert.equal(result.lagging, true)
})

test('a legacy snapshot never matures on the browser clock, explicit confirmation still counts', () => {
  const btc = frame('BTC', [[0, 10], [300, 11], [600, 12, '1']])
  const eth = frame('ETH', [[0, 10], [300, 12], [600, 15]], { mode: 'snapshot', candlesAsOf: 899 })
  assert.equal(compareMarkets([btc, eth], '24h').end, 600)
  eth.candles.at(-1).confirm = '1'
  assert.equal(compareMarkets([btc, eth], '24h').end, 900)
})

test('a gap is a blank at the original time, with no interpolation or shift to the next candle', () => {
  const btc = frame('BTC', [[0, 100], [300, 125], [600, 75], [900, 150], [1200, 50]])
  const sol = frame('SOL', [[0, 4], [301, 2], [600, 0], [900, 8, '0'], [1200, 6]])
  const { series } = compareMarkets([btc, sol], '24h')
  assert.deepEqual(series[0].values, [0, 25, -25, 50, -50])
  assert.deepEqual(series[1].values, [0, null, null, null, 50])
  assert.deepEqual(series.map(row => row.missing), [0, 3])
})

test('do not rank one symbol or invent a baseline without two common closed candles in range', () => {
  const btc = frame('BTC', [[0, 5], [300, 10], [600, 20]])
  for (const other of [
    [], [frame('ETH', [])], [frame('ETH', [[0, 0], [600, 3], [900, 6]])],
    [frame('ETH', [[900, 3], [1200, 6]])],
  ]) assert.deepEqual(compareMarkets([btc, ...other], '24h').series, [])
  const far = [[0, 10, '1'], [86700, 20, '1']]
  assert.deepEqual(compareMarkets([frame('BTC', far), frame('SOL', far)], '24h').series, [])
})

test('bundled OKX snapshots cover the exact lookback plus the baseline, excluding the open candle', async () => {
  for (const [range, interval, span, points] of [
    ['24h', '5m', 86400, 289], ['7天', '15m', 604800, 673], ['30天', '1h', 2592000, 721],
  ]) {
    const symbols = ['BTC', 'ETH', 'SOL', 'XRP']
    const markets = await Promise.all(symbols.map(symbol => getMarket(symbol, interval, { snapshotOnly: true })))
    const result = compareMarkets(markets, range)
    assert.deepEqual(result.snapshots, symbols)
    assert.equal(result.end - result.start, span)
    assert.equal(result.end, Math.min(...markets.map(market => market.candles.at(-1).time)))
    assert.equal(result.partial, false)
    for (const row of result.series) {
      assert.equal(row.values.length, points)
      assert.equal(row.values[0], 0)
      assert.equal(row.missing, 0)
      assert.ok(row.values.every(Number.isFinite))
    }
  }
})

function interceptMarket(t, respond) {
  const requests = []
  t.mock.method(globalThis, 'fetch', (path, { signal }) => {
    const url = new URL(path, 'http://localhost')
    assert.equal(url.pathname, '/api/market')
    const { symbol, interval, snapshot } = Object.fromEntries(url.searchParams)
    requests.push({ symbol, interval, snapshot, signal })
    const data = frame(symbol, [[0, 100], [300, 110], [900, 125], [1800, 150]], { interval })
    return respond ? respond(data) : Response.json(data)
  })
  return requests
}

test('read only newly selected symbols, refresh on demand and expire the short-lived cache', async t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const requests = interceptMarket(t)
  const source = createComparisonSource()
  const pair = ['BTC', 'ETH']
  assert.equal((await source.load(pair, '24h')).series.length, 2)
  await source.load([...pair, 'SOL'], '24h')
  await source.load(pair, '24h')
  await source.load(['BTC'], '24h')
  assert.deepEqual(requests.map(r => [r.symbol, r.interval, r.snapshot]),
    [['BTC', '5m', '0'], ['ETH', '5m', '0'], ['SOL', '5m', '0']])
  await source.load(pair, '24h', true)
  assert.equal(requests.length, 5)
  now += 61000
  await source.load(pair, '24h')
  assert.equal(requests.length, 7)
})

test('overlapping selections reuse pending reads and ignore obsolete selection results', async t => {
  const gate = Promise.withResolvers()
  const requests = interceptMarket(t, async data => {
    await gate.promise
    return Response.json(data)
  })
  const source = createComparisonSource()
  const first = source.load(['BTC', 'ETH'], '24h')
  const second = source.load(['BTC', 'SOL'], '24h')
  assert.deepEqual(requests.map(r => [r.symbol, r.signal.aborted]), [['BTC', false], ['ETH', true], ['SOL', false]])
  gate.resolve()
  assert.equal(await first, undefined)
  assert.deepEqual((await second).series.map(row => row.symbol), ['BTC', 'SOL'])
})

test('changing period and closing abort requests even when an old response arrives late', async t => {
  const requests = interceptMarket(t)
  const source = createComparisonSource()
  const pair = ['ETH', 'BTC']
  const old = source.load(pair, '7天')
  const latest = source.load(pair, '30天')
  assert.deepEqual(requests.map(r => r.interval), ['15m', '15m', '1h', '1h'])
  assert.deepEqual(requests.map(r => r.signal.aborted), [true, true, false, false])
  source.cancel()
  assert.ok(requests.every(r => r.signal.aborted))
  assert.deepEqual(await Promise.all([old, latest]), [undefined, undefined])
  await source.load(pair, '7天')
  assert.equal(requests.length, 6)
})

test('an HTTP error identifies the missing symbol and cannot silently change the comparison set', async t => {
  let fail = true
  const requests = interceptMarket(t, data => data.symbol === 'SOL' && fail
    ? new Response(null, { status: 503 }) : Response.json(data))
  const source = createComparisonSource()
  const symbols = ['BTC', 'ETH', 'SOL']
  const failed = await source.load(symbols, '24h')
  assert.deepEqual(failed.failed, ['SOL'])
  assert.deepEqual(failed.series, [])
  fail = false
  assert.equal((await source.load(symbols, '24h')).series.length, 3)
  assert.deepEqual(requests.map(r => r.symbol), [...symbols, 'SOL'])
})

test('a malformed market page is retryable instead of leaving the dialog loading', async t => {
  interceptMarket(t, data => Response.json(data.symbol === 'ETH' ? { ...data, candles: [null] } : data))
  const result = await createComparisonSource().load(['BTC', 'ETH'], '24h')
  assert.deepEqual(result.failed, ['ETH'])
})

test('the plot breaks only the missing line and the cursor still lands on the missing time at mobile width', () => {
  const data = compareMarkets([
    frame('BTC', [[0, 10], [300, 12], [600, 11], [900, 13], [1200, 14]]),
    frame('ETH', [[0, 10], [300, 8], [900, 9], [1200, 7]]),
  ], '24h')
  const plot = comparisonPlot(data, 280, 190)
  assert.equal(plot.paths[0].match(/M/g).length, 1)
  assert.equal(plot.paths[1].match(/M/g).length, 2)
  assert.equal(plot.indexAt((plot.x(0) + plot.x(4)) / 2), 2)
  assert.equal(plot.indexAt(-10), 0)
  assert.equal(plot.indexAt(280), 4)
  assert.ok(plot.y(-30) > plot.y(0) && plot.y(0) > plot.y(40))
})

test('a flat market has a visible zero line and finite plot coordinates', () => {
  const bars = [[0, 10], [300, 10]]
  const data = compareMarkets([frame('BTC', bars), frame('ETH', bars)], '24h')
  const plot = comparisonPlot(data, 880, 310)
  assert.ok(plot.y(0) > 0 && plot.y(0) < 310)
  assert.ok(plot.ticks.includes(0))
  assert.doesNotMatch(plot.paths.join(' '), /NaN|Infinity/)
})
