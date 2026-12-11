import test from 'node:test'
import assert from 'node:assert/strict'
import { getMarket } from '../server/market.mjs'
import { computeBuiltin } from '../src/chart/builtins.js'
import { runPine } from '../src/pine/index.js'

const formulas = [
  '//@version=6',
  'indicator("OHLCV parity")',
  'plot(ta.rsi(close, 14))',
  'mean = ta.sma(close, 20)',
  'width = 2 * ta.stdev(close, 20)',
  'plot(mean)',
  'plot(mean + width)',
  'plot(mean - width)',
  'plot(volume)',
  'dif = ta.ema(close, 12) - ta.ema(close, 26)',
  'dea = ta.ema(dif, 9)',
  'plot(dif - dea)',
  'plot(dif)',
  'plot(dea)',
]
for (const symbol of ['BTC', 'DOGE']) {
  test(symbol + ' public closed candles match built-in and pasted Pine values', async () => {
    const frame = await getMarket(symbol, '5m', { snapshotOnly: true })
    const candles = frame.candles.slice(0, -1)
    const source = await runPine(formulas.join('\n'), candles)
    const built = [
      computeBuiltin('rsi', {}, candles).plots[0],
      ...computeBuiltin('boll', {}, candles).plots,
      computeBuiltin('volume', {}, candles).plots[0],
      ...computeBuiltin('macd', {}, candles).plots,
    ]
    for (const [i, plot] of built.entries()) {
      for (const [j, actual] of plot.values.entries()) {
        const expected = source.plots[i].values[j]
        if (actual === null || expected === null) assert.equal(actual, expected)
        else
          assert.ok(
            Math.abs(actual - expected) < Math.max(1, Math.abs(expected)) * 1e-9,
            plot.title + ' at ' + candles[j].time + ' returned ' + actual + ', expected ' + expected,
          )
      }
    }
  })
}
