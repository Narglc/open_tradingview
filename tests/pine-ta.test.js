import test from 'node:test'
import assert from 'node:assert/strict'
import { runPine, pineExamples } from '../src/pine/index.js'

function candles(prices) {
  return prices.map((close, i) => ({
    time: 1700000000 + i * 60, open: close, high: close + 1, low: close - 1, close, volume: i + 1,
  }))
}

function script(body) {
  return `//@version=6\nindicator("TA")\n${body}`
}

function near(plot, expected) {
  assert.equal(plot.values.length, expected.length)
  plot.values.forEach((x, i) => {
    if (expected[i] === null) assert.equal(x, null, 'bar ' + i)
    else assert.ok(Number.isFinite(x) && Math.abs(x - expected[i]) < 1e-8, `bar ${i}: ${x} vs ${expected[i]}`)
  })
}

const swings = candles([10, 10, 12, 13, 14, 13, 11, 11, 15])
const trail = [null, 12, 12, 10.75, 11.875, 11.875, 13.53125, 13.265625, 11.3671875]

test('Supertrend starts bearish, trails the ATR bands and flips only on a strict break', async () => {
  const r = await runPine(script(`[line, dir] = ta.supertrend(atrPeriod=2, factor=1.0)
plot(line)
plot(dir)
plot(dir[1])`), swings)
  near(r.plots[0], trail)
  near(r.plots[1], [1, 1, 1, -1, -1, -1, 1, 1, -1])
  near(r.plots[2], [null, 1, 1, 1, -1, -1, -1, 1, 1])
})

test('DMI smooths price changes and true ranges together, then smooths DX separately', async () => {
  const data = candles([10, 12, 11, 11, 14, 14])
  // Both sides expand equally on the fourth bar. Neither earns directional movement.
  data[3].high = 13
  data[3].low = 9
  const r = await runPine(script(`[plus, minus, adx] = ta.dmi(adxSmoothing=3, diLength=2)
plot(plus)
plot(minus)
plot(adx)`), data)
  near(r.plots[0], [null, null, 40, 200 / 13, 1000 / 29, 200 / 9])
  near(r.plots[1], [null, null, 20, 100 / 13, 100 / 29, 20 / 9])
  near(r.plots[2], [null, null, null, null, 4900 / 99, 17900 / 297])
})

test('DMI handles zero range and recovers when prices start moving', async () => {
  const data = candles([8, 8, 8, 9]).map((b) => ({ ...b, high: b.close, low: b.close }))
  const r = await runPine(script(`[p, m, a] = ta.dmi(1, 2)
plot(p)
plot(m)
plot(a)`), data)
  near(r.plots[0], [null, 0, 0, 100])
  near(r.plots[1], [null, 0, 0, 0])
  near(r.plots[2], [null, null, 0, 50])
})

test('DMI treats equally sized decimal moves as a tie at Pine comparison precision', async () => {
  const data = candles([0.2, 0.2])
  data[0].high = data[0].low = 0.2
  data[1].high = 0.3
  data[1].low = 0.1
  const r = await runPine(script('[p, m, a] = ta.dmi(1, 1)\nplot(p)\nplot(m)\nplot(a)'), data)
  for (const plot of r.plots) near(plot, [null, 0])
})

test('change detects Supertrend turns and uses the actual prior bar across missing samples', async () => {
  const r = await runPine(script(`[_, dir] = ta.supertrend(1, 2)
plot(ta.change(dir))
plot(ta.change(dir < 0) ? 1 : 0)
plot(ta.change(source=bar_index == 2 ? na : close, length=2))`), swings)
  near(r.plots[0], [null, 0, 0, -2, 0, 0, 2, 0, -2])
  near(r.plots[1], [0, 0, 0, 1, 0, 0, 1, 0, 1])
  near(r.plots[2], [null, null, null, 3, null, 0, -3, -2, 4])
})

test('Supertrend and DMI identify bad arguments and tuple use on the failing line', async () => {
  for (const [body, reason] of [
    ['[_, _] = ta.supertrend(1)', /实参.*ta\.supertrend/],
    ['[_, _] = ta.supertrend("2", 3)', /factor.*数值/],
    ['[_, _] = ta.supertrend(1, 0)', /周期/],
    ['[_, _] = ta.supertrend(1, 1 + bar_index)', /动态/],
    ['[_, _, _] = ta.dmi(1.5, 3)', /周期/],
    ['[_, _, _] = ta.dmi(2, 5001)', /周期/],
    ['[_, _, _] = ta.dmi(2, 1 + bar_index)', /动态/],
    ['[p, m] = ta.dmi(2, 2)', /元组/],
    ['plot(ta.supertrend(1, 2)[1])', /元组/],
  ]) await assert.rejects(runPine(script(body), swings), new RegExp('第 3 行.*' + reason.source), body)
})

test('stochastic uses the supplied extrema and expires ties in the current window', async () => {
  const data = candles([5, 5, 2, 1, 3, 4, 4])
  const r = await runPine(script(`plot(ta.stoch(close, high + 1, low, 3))
plot(ta.stoch(source=close, peak=high + 1, valley=low, period=3))
plot(ta.stoch(close, high=high + 1, low=low, length=3))`), data)
  for (const p of r.plots) near(p, [null, null, 100 / 6, 100 / 7, 60, 400 / 6, 50])
})

test('stochastic does not divide by zero or reuse stale extrema across gaps', async () => {
  const r = await runPine(script(`peaks = bar_index >= 2 and bar_index <= 3 ? na : close
plot(ta.stoch(close, peaks, close, 2))
plot(ta.stoch(bar_index == 2 ? na : close, high, low, 2))`), candles([3, 3, 2, 1, 3]))
  near(r.plots[0], [null, null, 0, null, 100])
  near(r.plots[1], [null, 50, null, 100 / 3, 75])
})

test('CCI uses mean absolute deviation of the last valid samples and leaves gaps for undefined ratios', async () => {
  const r = await runPine(script(`x = bar_index == 3 ? na : close
plot(ta.cci(source=x, length=3))`), candles([1, 2, 4, 9, 4, 4, 2, 3]))
  near(r.plots[0], [null, null, 100, null, 50, null, -100, 0])
})

test('CCI cannot turn a flat decimal window into a signal through rounding', async () => {
  const r = await runPine(script('plot(ta.cci(close, 3))'), candles([0.2, 0.1, 0.1, 0.1, 0.1]))
  near(r.plots[0], [null, null, -50, null, null])
})

test('linear regression evaluates offsets on the same fitted window and includes na bars', async () => {
  const r = await runPine(script(`x = bar_index == 5 ? na : close
fit(shift) => ta.linreg(x, length=3, offset=shift)
plot(fit(0))
plot(fit(1))
plot(fit(-1))
plot(ta.linreg(x, 3, 0)[1])`), candles([1, 2, 6, 4, 4, 9, 6, 7, 8]))
  near(r.plots[0], [null, null, 5.5, 5, 11 / 3, null, null, null, 8])
  near(r.plots[1], [null, null, 3, 4, 14 / 3, null, null, null, 7])
  near(r.plots[2], [null, null, 8, 6, 8 / 3, null, null, null, 9])
  near(r.plots[3], [null, null, null, 5.5, 5, 11 / 3, null, null, null])
})

test('linear regression handles full history at the longest period within the work budget', async () => {
  const data = candles(Array.from({ length: 50000 }, (_, i) => 2 * i + 7))
  const r = await runPine(script('plot(ta.linreg(close, 5000, -2))'), data)
  const values = r.plots[0].values
  assert.equal(values[4998], null)
  assert.equal(values[4999], 10009)
  assert.equal(values.at(-1), 100009)
})

test('rolling indicator windows share the history budget across function calls', async () => {
  const calls = Array.from({ length: 50 }, () => 'measure(close)').join('\n')
  const src = script(`measure(x) =>
    k = ta.stoch(x, high, low, 5000)
    c = ta.cci(x, 5000)
    l = ta.linreg(x, 5000, 0)
    k + c + l
${calls}
plot(ta.cci(close, 2))`)
  await assert.rejects(runPine(src, swings), /第 58 行.*历史缓存/)
})

test('v4 technical aliases work alongside tuple discards and history reads', async () => {
  const r = await runPine(`//@version=4
study("Legacy")
[line, _] = supertrend(1, 2)
[_, _, strength] = dmi(1, 1)
plot(line)
plot(strength)
plot(stoch(close, high, low, 2))
plot(cci(close, 2))
plot(linreg(close, 2, 0)[1])`, swings.slice(0, 3))
  near(r.plots[0], [null, 12, 12])
  near(r.plots[1], [null, 0, 100])
  near(r.plots[2], [null, 50, 75])
  near(r.plots[3], [null, null, 100 / 1.5])
  near(r.plots[4], [null, null, 10])
})

test('new aliases keep existing v4 community functions callable by their original names', async () => {
  const r = await runPine(`//@version=4
study("Community")
supertrend(x) => x + 2
plot(supertrend(close))
plot(change(close))`, swings.slice(0, 3))
  near(r.plots[0], [12, 12, 14])
  near(r.plots[1], [null, 0, 2])
})

test('window functions diagnose incorrect inputs, periods and offsets on the call line', async () => {
  for (const [expr, reason] of [
    ['ta.stoch(close, true, low, 3)', /数值/],
    ['ta.stoch(close, high, "low", 3)', /数值/],
    ['ta.stoch(close, high, low, 0)', /周期/],
    ['ta.stoch(close, high, low, period=3, length=4)', /重复参数/],
    ['ta.cci(false, 3)', /数值/],
    ['ta.cci(close, 1 + bar_index)', /动态/],
    ['ta.linreg(close, 5001, 0)', /周期/],
    ['ta.linreg(close, 3)', /实参.*ta\.linreg.*offset/],
    ['ta.linreg(close, 3, 0.1)', /offset.*整数/],
    ['ta.linreg(close, 3, bar_index)', /动态.*offset/],
    ['ta.linreg(close, 3, -5001)', /offset.*5000/],
    ['ta.change("bad")', /数值/],
    ['ta.change(close, 0)', /周期/],
    ['ta.change(close, bar_index + 1)', /动态/],
  ]) await assert.rejects(runPine(script(`plot(${expr})`), swings), new RegExp('第 3 行.*' + reason.source), expr)
})

test('an argument returned by a function does not move the diagnostic into the function body', async () => {
  await assert.rejects(runPine(script('bad(x) => x - x\nplot(ta.cci(close, bad(2)))'), swings), /第 4 行.*周期/)
})

test('the Supertrend editor example can be run immediately and configured to mark each turn', async () => {
  const example = pineExamples.find((ex) => ex.id === 'supertrend')
  assert.ok(example, 'Supertrend is missing from the editor examples')
  const defaults = await runPine(example.source, candles(Array(12).fill(10)))
  assert.equal(defaults.overlay, true)
  assert.equal(defaults.title, example.name)
  near(defaults.plots[0], [...Array(9).fill(null), 16, 16, 16])
  assert.deepEqual(defaults.markers, [])

  const params = { atrPeriod: 2, factor: 1 }
  const r = await runPine(example.source, swings, params)
  near(r.plots[0], trail)
  assert.deepEqual(r.markers.map((m) => [m.time, m.position]), [
    [swings[3].time, 'belowBar'], [swings[6].time, 'aboveBar'], [swings[8].time, 'belowBar'],
  ])
  assert.notEqual(r.plots[0].colors[2], r.plots[0].colors[3])
  const hidden = await runPine(example.source, swings, { ...params, showTurns: false })
  assert.deepEqual(hidden.markers, [])
  near(hidden.plots[0], trail)
  const empty = await runPine(example.source, [])
  assert.equal(empty.inputs.length, 3)
  assert.deepEqual(empty.plots[0].values, [])
})
