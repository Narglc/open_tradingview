import test from 'node:test'
import assert from 'node:assert/strict'
import { builtinCatalog, builtinHistory, computeBuiltin, DOWN, UP } from '../src/chart/builtins.js'
import { restoreRange } from '../src/chart/viewport.js'

const bars = values => values.map((close, i) => ({
  time: i * 60, open: close + (i % 2 ? 1 : -1), close, high: close + 2, low: close - 2, volume: 10 * (i + 1),
}))

test('catalog defaults produce aligned data, including empty input and warm-up', () => {
  for (const { id, inputs } of builtinCatalog) {
    const params = Object.fromEntries(inputs.map(p => [p.id, p.default]))
    for (const data of [[], bars([5]), bars([5, 5, 5])]) {
      const study = computeBuiltin(id, params, data)
      for (const plot of study.plots) assert.equal(plot.values.length, data.length)
      assert.deepEqual(study, computeBuiltin(id, {}, data))
    }
  }
})

test('history covers the longest visible study, including smoothing and positive plot offsets', () => {
  const study = (builtin, params) => ({ kind: 'builtin', builtin, params })
  const studies = [
    study('boll', { length: 300, offset: 50 }), study('ema', { length: 301, offset: -100 }),
    { ...study('ma', { length: 400 }), visible: false }, { kind: 'pine' },
    study('volume', { showMA: false, maLength: 500 }),
  ]
  assert.equal(builtinHistory(studies), 350)
  assert.equal(builtinHistory([study('rsi', { length: 300 })]), 314)
  assert.equal(builtinHistory([study('macd', { slowLength: 300 })]), 308)
  assert.equal(builtinHistory([study('kdj', {}), study('volume', {})]), 20)
})

test('the MA and EMA overlays reuse the respective BOLL baselines with an independent shift', () => {
  const data = bars([5, 6, 1, 8, 14, 12])
  for (const [id, basisType] of [['ma', 'SMA'], ['ema', 'EMA']]) {
    const params = { length: 3, source: 'hl2', offset: -2 }
    const curve = computeBuiltin(id, params, data)
    assert.equal(curve.overlay, true)
    assert.equal(curve.offset, -2)
    assert.equal(curve.plots.length, 1)
    const boll = computeBuiltin('boll', { ...params, basisType }, data)
    assert.deepEqual(curve.plots[0].values, boll.plots[0].values)
  }
})

test('KDJ rolling extremes include equal highs and lows until their last occurrence expires', () => {
  const data = bars([4, 9, 9, 1, 1, 6, 4, 3, 8, 6])
  for (const length of [1, 2, 4, 10, 11]) {
    const k = computeBuiltin('kdj', { length, kLength: 1 }, data).plots[0].values
    for (const [i, bar] of data.entries()) {
      if (i < length - 1) {
        assert.equal(k[i], null)
        continue
      }
      const points = data.slice(i - length + 1, i + 1)
      const high = Math.max(...points.map(p => p.high))
      const low = Math.min(...points.map(p => p.low))
      assert.ok(Math.abs(k[i] - 100 * (bar.close - low) / (high - low)) < 1e-10)
    }
  }
})

test('RSI seeds on 14 changes and then applies Wilder smoothing', () => {
  const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46, 46.03, 46.41, 46.22, 45.64]
  const study = computeBuiltin('rsi', {}, bars(closes))
  const values = study.plots[0].values
  assert.deepEqual(values.slice(0, 14), Array(14).fill(null))
  assert.deepEqual(values.slice(14).map(v => Number(v.toFixed(2))), [70.46, 66.25, 66.48, 69.35, 66.29, 57.92])
  assert.deepEqual(study.levels.map(l => l.value), [30, 50, 70])
  const last = values => computeBuiltin('rsi', { length: 2 }, bars(values)).plots[0].values.at(-1)
  assert.deepEqual([last([1, 2, 3]), last([3, 2, 1]), last([3, 3, 3])], [100, 0, 50])
})

test('BOLL uses the selected source, rolling population variance and plot-index fill', () => {
  const data = bars([1, 2, 5, 3, 1, 9, 10, 2, 3].map(x => 1e9 + x / 100))
  const study = computeBuiltin('boll', { source: 'open', length: 3, mult: 1.5 }, data)
  const { from, to } = study.fills[0]
  assert.equal(study.overlay, true)
  for (let i = 0; i < data.length; i++) {
    if (i < 2) { assert.ok(study.plots.every(p => p.values[i] === null)); continue }
    const points = data.slice(i - 2, i + 1).map(c => c.open)
    const mean = points.reduce((a, b) => a + b) / points.length
    const sd = Math.sqrt(points.reduce((a, b) => a + (b - mean) ** 2, 0) / points.length)
    assert.ok(Math.abs(study.plots[from].values[i] - mean - sd * 1.5) < 3e-7)
    assert.ok(Math.abs(study.plots[to].values[i] - mean + sd * 1.5) < 3e-7)
  }
})

test('VOLUME uses base units, candle direction, configurable mean and zero volume', () => {
  const data = bars([100, 100, 100])
  data[2].volume = 0
  const study = computeBuiltin('volume', { maLength: 2 }, data)
  assert.deepEqual(study.plots[0].values, [10, 20, 0])
  assert.deepEqual(study.plots[0].colors, [UP, DOWN, UP])
  assert.deepEqual(study.plots[1].values, [null, 15, 10])
  assert.equal(computeBuiltin('volume', { showMA: false }, data).plots.length, 1)
})

test('viewport preserves fractional zoom across prepends, appends and partial pages', () => {
  const data = Array.from({ length: 100 }, (_, time) => ({ time }))
  const index = bars => new Map(bars.map((c, i) => [c.time, i]))
  const previous = data.slice(20, 80)
  assert.deepEqual(restoreRange({ from: 5.25, to: 22.75 }, previous, data, index(data)), { from: 25.25, to: 42.75 })
  assert.deepEqual(restoreRange({ from: 42, to: 62 }, previous, data, index(data)), { from: 82, to: 102 })
  const partial = data.slice(40)
  assert.deepEqual(restoreRange({ from: 9, to: 30 }, previous, partial, index(partial)), { from: -11, to: 10 })
})

function close(actual, expected) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-10, `expected ${expected}, got ${actual}`)
}

test('KDJ smooths the rolling high/low RSV from 50 and lets J exceed 100', () => {
  const candles = [
    [10, 0, 5], [10, 0, 10], [10, 0, 10], [10, 0, 0], [5, 5, 5], [5, 5, 5], [7, 6, 7],
  ].map(([high, low, close]) => ({ high, low, close }))
  const study = computeBuiltin('kdj', { length: 2, kLength: 2, dLength: 2 }, candles)
  assert.equal(study.overlay, false)
  assert.deepEqual(study.plots.map(p => p.title), ['K', 'D', 'J'])
  assert.deepEqual(study.plots[0].values, [null, 75, 87.5, 43.75, 46.875, 48.4375, 74.21875])
  assert.deepEqual(study.plots[1].values, [null, 62.5, 75, 59.375, 53.125, 50.78125, 62.5])
  assert.deepEqual(study.plots[2].values, [null, 100, 112.5, 12.5, 34.375, 43.75, 97.65625])
  const unsmoothedK = computeBuiltin('kdj', { length: 2, kLength: 1, dLength: 4 }, candles)
  assert.equal(unsmoothedK.plots[1].values[1], 62.5)
})

test('KDJ keeps the last RSV through a flat window and starts a flat market at 50', () => {
  const flat = { high: 10, low: 10, close: 10 }
  const params = { length: 2, kLength: 1, dLength: 1 }
  const candles = [{ ...flat, low: 5 }, flat, flat]
  for (const plot of computeBuiltin('kdj', params, candles).plots) assert.deepEqual(plot.values, [null, 100, 100])
  const defaults = computeBuiltin('kdj', {}, Array(9).fill(flat))
  for (const plot of defaults.plots) assert.deepEqual(plot.values, [...Array(8).fill(null), 50])
  assert.deepEqual(defaults.levels.map(l => l.value), [20, 80])
})

test('MACD draws the unscaled difference from the signal, with four momentum colors', () => {
  const data = bars([10, 14, 14, 10, 9, 12])
  const study = computeBuiltin('macd', { fastLength: 1, slowLength: 3, signalLength: 3 }, data)
  assert.equal(study.overlay, false)
  assert.deepEqual(study.levels.map(l => l.value), [0])
  const [histogram, dif, dea] = study.plots
  assert.equal(histogram.type, 'histogram')
  assert.deepEqual(dif.values, [0, 2, 1, -1.5, -1.25, 0.875])
  assert.deepEqual(dea.values, [0, 1, 1, -0.25, -0.75, 0.0625])
  assert.deepEqual(histogram.values, [0, 1, 0, -1.25, -0.5, 0.8125])
  assert.equal(new Set(histogram.colors.slice(1, 5)).size, 4)
  assert.equal(histogram.colors[1], histogram.colors[5])
})

test('MACD applies independent price and signal averages starting at their first valid inputs', () => {
  const candles = bars([10, 20, 30, 14, 10]).map(c => ({ ...c, open: c.close, close: 10 }))
  const params = { source: 'open', fastLength: 2, slowLength: 3, signalLength: 2, maType: 'SMA', signalType: 'SMA' }
  const [histogram, dif, dea] = computeBuiltin('macd', params, candles).plots
  assert.deepEqual(dif.values.slice(0, 3), [null, null, 5])
  assert.deepEqual(dea.values.slice(0, 3), [null, null, null])
  close(dea.values[3], 17 / 6)
  close(histogram.values[4], -10 / 3)
  const mixed = computeBuiltin('macd', { ...params, signalType: 'EMA' }, candles)
  assert.deepEqual(mixed.plots[0].values.slice(0, 3), [null, null, 0])
})

test('BOLL bases agree with hand-calculated three-bar references, all use price population deviation', () => {
  const candles = bars([1, 2, 4, 8])
  const references = { SMA: 14 / 3, EMA: 5.375, WMA: 34 / 6, RMA: 38 / 9, VWMA: 480 / 90 }
  for (const [basisType, mean] of Object.entries(references)) {
    const { plots } = computeBuiltin('boll', { length: 3, basisType }, candles)
    close(plots[0].values[3], mean)
    close(plots[1].values[3], mean + 2 * Math.sqrt(56) / 3)
    close(plots[2].values[3], mean - 2 * Math.sqrt(56) / 3)
    assert.deepEqual(plots[0].values.slice(0, 2), basisType === 'EMA' ? [1, 1.5] : [null, null])
    assert.deepEqual(plots[1].values.slice(0, 2), [null, null])
  }
})

test('RSI smoothing uses valid oscillator samples; 14+14 needs 28 closes for the first SMA', () => {
  const candles = bars([10, 12, 11, 14, 13, 15])
  const first = 200 / 3, second = 800 / 9, third = 800 / 13
  const mean = (first + second + third) / 3
  const emaSecond = (first + second) / 2
  const expected = {
    SMA: mean, RMA: mean, EMA: (emaSecond + third) / 2,
    WMA: (first + 2 * second + 3 * third) / 6,
    VWMA: (first * 30 + second * 40 + third * 50) / 120,
  }
  for (const [smoothingType, reference] of Object.entries(expected)) {
    const study = computeBuiltin('rsi', { length: 2, smoothingLength: 3, smoothingType, oversold: 22.5, overbought: 77.5 }, candles)
    const [raw, smooth] = study.plots
    close(raw.values[4], third)
    close(smooth.values[4], reference)
    assert.deepEqual(smooth.values.slice(0, 2), [null, null])
    assert.deepEqual(study.levels.map(l => l.value), [22.5, 50, 77.5])
    assert.equal(study.precision, 2)
  }
  const defaults = computeBuiltin('rsi', {}, bars(Array(28).fill(10)))
  assert.equal(defaults.plots[1].values.findIndex(Number.isFinite), 27)
  assert.equal(defaults.plots[1].values[27], 50)
  assert.equal(computeBuiltin('rsi', { smoothingType: 'None' }, candles).plots.length, 1)
  assert.throws(() => computeBuiltin('rsi', { oversold: 75 }, candles), /超买线必须高于超卖线/)
})

test('zero-volume VWMA windows stay empty and recover when trading resumes', () => {
  const data = bars([1, 2, 3, 4, 5, 6, 7, 8, 9])
  data.forEach((c, i) => { c.volume = [0.1, 0.2, 0, 0, 0, 2, 0, 0, 0][i] })
  const { plots } = computeBuiltin('boll', { basisType: 'VWMA', length: 3 }, data)
  for (const i of [4, 8]) assert.ok(plots.every(p => p.values[i] === null))
  for (const i of [5, 6, 7]) close(plots[0].values[i], 6)
  const spike = bars([1, 2, 3, 4])
  spike.forEach((c, i) => { c.volume = i ? 0.00001 : 1e16 })
  close(computeBuiltin('boll', { basisType: 'VWMA', length: 3 }, spike).plots[0].values[3], 3)
})

test('BOLL display offset leaves every calculated bar unchanged; future candles cannot revise a prefix', () => {
  const data = bars([3, 4, 2, 9, 7, 6, 4, 9, 12, 8])
  for (const kind of ['boll', 'rsi']) {
    for (const type of ['SMA', 'EMA', 'RMA', 'WMA', 'VWMA']) {
      const params = { basisType: type, smoothingType: type, length: 2, smoothingLength: 3 }
      const raw = computeBuiltin(kind, params, data)
      for (const offset of [-5, 0, 5]) {
        for (let n = 1; n <= data.length; n++) {
          const part = computeBuiltin(kind, { ...params, offset }, data.slice(0, n))
          if (kind === 'boll') assert.equal(part.offset, offset)
          part.plots.forEach((p, i) => assert.deepEqual(p.values, raw.plots[i].values.slice(0, n)))
        }
      }
    }
  }
})

test('previous-close colouring handles gap-ups, gap-downs, a flat close and the first bar', () => {
  const candles = bars([10, 12, 11, 11])
  const opens = [11, 13, 10, 12]
  opens.forEach((open, i) => { candles[i].open = open })
  const original = computeBuiltin('volume', {}, candles)
  const compared = computeBuiltin('volume', { usePreviousClose: true }, candles)
  assert.deepEqual(original.plots[0].colors, [DOWN, DOWN, UP, DOWN])
  assert.deepEqual(compared.plots[0].colors, [DOWN, UP, DOWN, UP])
  assert.deepEqual(compared.plots[0].values, original.plots[0].values)
  assert.deepEqual(compared.plots[1], original.plots[1])
})
