import assert from 'node:assert/strict'
import { getMarket } from '../server/market.mjs'
import { computeBuiltin } from '../src/chart/builtins.js'

// Compare closed bars. The opening time returned by the scanner belongs to the
// current bar, whereas a field with [1] describes its completed predecessor.
const cases = [
  ['BTC', '5m', 5],
  ['ETH', '15m', 15],
  ['DOGE', '1h', 60],
]
for (const [symbol, interval, minutes] of cases) {
  const field = (name) => name + '|' + minutes
  const url = new URL('https://scanner.tradingview.com/symbol')
  url.searchParams.set('symbol', 'OKX:' + symbol + 'USDT')
  url.searchParams.set(
    'fields',
    [
      'name',
      'exchange',
      field('time'),
      ...['close', 'RSI', 'BB.upper', 'BB.lower', 'volume', 'MACD.macd', 'MACD.signal'].map((name) => field(name + '[1]')),
    ].join(','),
  )
  const [data, response] = await Promise.all([
    getMarket(symbol, interval),
    fetch(url, { signal: AbortSignal.timeout(8000) }),
  ])
  assert.equal(data.mode, 'live', 'OKX returned a snapshot')
  assert.ok(response.ok, 'TradingView HTTP ' + response.status)
  const tv = await response.json()
  assert.equal(tv.exchange, 'OKX')
  assert.equal(tv.name, symbol + 'USDT')
  const time = tv[field('time')] - minutes * 60
  const i = data.candles.findIndex((c) => c.time === time)
  assert.ok(i > 100 && i < data.candles.length - 1, 'Matching closed bar unavailable')
  const rsi = computeBuiltin('rsi', {}, data.candles)
  const boll = computeBuiltin('boll', {}, data.candles)
  const volume = computeBuiltin('volume', {}, data.candles)
  const macd = computeBuiltin('macd', {}, data.candles)
  const observed = {
    close: data.candles[i].close,
    RSI: rsi.plots[0].values[i],
    'BB.upper': boll.plots[1].values[i],
    'BB.lower': boll.plots[2].values[i],
    volume: volume.plots[0].values[i],
    'MACD.macd': macd.plots[1].values[i],
    'MACD.signal': macd.plots[2].values[i],
  }
  for (const [metric, value] of Object.entries(observed)) {
    const reference = tv[field(metric + '[1]')]
    assert.ok(Number.isFinite(reference), 'Missing reference for ' + metric)
    assert.ok(
      Number.isFinite(value) && Math.abs(value - reference) <= Math.max(1, Math.abs(reference)) * 1e-9,
      symbol + ' ' + metric + ' differs: ' + value + ' vs ' + reference,
    )
  }
  console.log(symbol + '/USDT', interval, new Date(time * 1000).toISOString(), JSON.stringify(observed))
}
