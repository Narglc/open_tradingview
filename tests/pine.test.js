import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runPine, pineExamples } from '../src/pine/index.js'
import { computeBuiltin } from '../src/chart/builtins.js'

const bars = Array.from({ length: 420 }, (_, i) => {
  const price = (t) => 190 + 10 * Math.sin(t / 7) + 2 * Math.cos(t / 3)
  const open = price(i - 1),
    close = price(i)
  return {
    time: 1700000000 + i * 300,
    open,
    high: Math.max(open, close) + 0.4 + (i % 4) * 0.1,
    low: Math.min(open, close) - 0.5,
    close,
    volume: 120 + i,
  }
})
function script(body, version = 6) {
  return `//@version=${version}\nindicator("Probe", overlay=true)\n${body}`
}
function near(actual, expected) {
  assert.equal(actual.length, expected.length)
  actual.forEach((x, i) => {
    const y = expected[i]
    if (x === null || y === null) assert.equal(x, y, 'bar ' + i)
    else
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 1e-8, `bar ${i}: ${x} vs ${y}`)
  })
}
// Independent batch oracles use only candle arrays. No evaluator or TA code is shared.
function ema(series, n) {
  let prev = null
  return series.map((x) =>
    x === null ? prev : (prev = prev === null ? x : (2 * x + (n - 1) * prev) / (n + 1)),
  )
}
function rangeReference(bars, n, k, source) {
  const price = bars.map((b) => b[source])
  const width = ema(
    ema(
      price.map((x, i) => (i ? Math.abs(x - price[i - 1]) : null)),
      n,
    ),
    2 * n - 1,
  ).map((x) => (x === null ? null : x * k))
  const mid = [],
    upper = [],
    lower = [],
    signals = []
  let slope = 0,
    side = 0
  for (const [i, p] of price.entries()) {
    const prev = mid[i - 1] ?? 0
    mid[i] = width[i] === null ? null : Math.min(Math.max(prev, p - width[i]), p + width[i])
    upper[i] = mid[i] === null ? null : mid[i] + width[i]
    lower[i] = mid[i] === null ? null : mid[i] - width[i]
    if (mid[i] !== null && mid[i - 1] != null) slope = Math.sign(mid[i] - mid[i - 1]) || slope
    const next = p !== price[i - 1] && slope === Math.sign(p - mid[i]) ? slope : 0
    if (next && side === -next) signals.push([bars[i].time, next === 1 ? 'Buy' : 'Sell'])
    if (next) side = next
  }
  return { lines: [mid, upper, lower], signals }
}
function utReference(bars, n, k, ha) {
  let atr = 0,
    oldStop = null,
    last = null
  const signals = []
  for (const [i, b] of bars.entries()) {
    const prevClose = bars[i - 1]?.close ?? b.close
    const tr = Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose))
    atr = i < n ? atr + tr / n : ((n - 1) * atr + tr) / n
    const price = ha ? (b.open + b.high + b.low + b.close) / 4 : b.close
    const prev = oldStop ?? 0
    let stop = null
    if (i >= n - 1) {
      stop = price > prev ? price - k * atr : price + k * atr
      if (price > prev && last > prev) stop = Math.max(prev, stop)
      if (price < prev && last < prev) stop = Math.min(prev, stop)
    }
    if (stop !== null && oldStop !== null) {
      if (price > stop && last <= oldStop) signals.push([b.time, 'Buy'])
      if (price < stop && last >= oldStop) signals.push([b.time, 'Sell'])
    }
    oldStop = stop
    last = price
  }
  return signals
}
const markers = (r) => r.markers.map((m) => [m.time, m.text])

test('arbitrary source and renamed scripts produce their own history, input and market context', async () => {
  const src = script(`length = input.int(3, "Length", minval=1, maxval=8, step=1)
price = input.source(close, "Source")
active = input.bool(true, "Draw")
mode = input.string("mean", "Method", options=["mean","raw"])
paint = input.color(#123abc, "Colour")
ratio = input.float(1.0, "Ratio", step=0.1)
smooth = ta.ema(price, length)
value = active and syminfo.ticker == "ETH" and timeframe.period == "15" ? (mode == "mean" ? smooth : price) * ratio : na
plot(value, "Result", paint)
plot(price[1], "Previous")`)
  const ctx = { symbol: 'ETH', exchange: 'OKX', interval: '15m' }
  const params = { price: 'high', length: 4, ratio: 1.5, paint: '#abcdef' }
  const r = await runPine(src, bars, params, ctx)
  assert.deepEqual(
    r.inputs.map((f) => f.type),
    ['int', 'source', 'bool', 'string', 'color', 'float'],
  )
  assert.deepEqual(r.inputs[0], {
    id: 'length',
    type: 'int',
    title: 'Length',
    default: 3,
    min: 1,
    max: 8,
    step: 1,
  })
  assert.equal(r.plots[0].color, '#abcdef')
  near(
    r.plots[0].values,
    ema(
      bars.map((b) => b.high),
      4,
    ).map((v) => v * 1.5),
  )
  near(
    r.plots[1].values,
    bars.map((_, i) => bars[i - 1]?.high ?? null),
  )
  const changed = await runPine(
    src.replace('Probe', 'UT Bot Alerts').replace('* ratio', '+ ratio'),
    bars,
    params,
    ctx,
  )
  near(
    changed.plots[0].values,
    ema(
      bars.map((b) => b.high),
      4,
    ).map((v) => v + 1.5),
  )
  for (const bad of [
    { length: 9 },
    { unknown: 3 },
    { price: 'external' },
    { mode: 'other' },
    { active: 'false' },
  ])
    await assert.rejects(runPine(src, bars, bad, ctx), /参数/)
})

test('stateful functions have separate histories at each call site', async () => {
  const r = await runPine(
    script(`acc(x) =>
    var float total = 0.0
    total := total + x
    [total, x[1]]
[a, prev] = acc(close)
[b, other] = acc(volume)
plot(a)
plot(b)
plot(prev)
plot(other)`),
    bars.slice(0, 5),
  )
  for (const [j, key] of ['close', 'volume'].entries()) {
    let sum = 0
    near(
      r.plots[j].values,
      bars.slice(0, 5).map((b) => (sum += b[key])),
    )
    near(
      r.plots[j + 2].values,
      bars.slice(0, 5).map((_, i) => bars[i - 1]?.[key] ?? null),
    )
  }
})

test('flat RSI warms up to the same neutral value as the chart and resumes on price changes', async () => {
  const data = [3, 3, 3, 3, 4, 2].map((close, i) => ({ ...bars[i], close }))
  const r = await runPine(script('plot(ta.rsi(close, 2))'), data)
  near(r.plots[0].values, computeBuiltin('rsi', { length: 2 }, data).plots[0].values)
})

test('expired volume spikes do not leave a permanent error in SMA or standard deviation', async () => {
  const data = [1e18, 1, 1, 1].map((volume, i) => ({ ...bars[i], volume }))
  const r = await runPine(script('plot(ta.sma(volume, 2))\nplot(ta.stdev(volume, 2))'), data)
  near(r.plots[0].values, [null, 5e17, 1, 1])
  near(r.plots[1].values, [null, 5e17, 0, 0])
})

test('length-one smoothing follows the source exactly even after a spike', async () => {
  const data = [1e18, 1, 2].map((volume, i) => ({ ...bars[i], volume }))
  const r = await runPine(script('plot(ta.ema(volume, 1))\nplot(ta.rma(volume, 1))'), data)
  for (const p of r.plots) near(p.values, [1e18, 1, 2])
})

test('technical indicators reject non-numeric data instead of coercing it to prices', async () => {
  for (const expr of ['ta.sma("5", 2)', 'ta.rsi(true, 2)', 'ta.cross(close, "5") ? 1 : 0'])
    await assert.rejects(runPine(script(`plot(${expr})`), bars.slice(0, 3)), /数值/)
  await assert.rejects(runPine(script('plot(ta.stdev(close, 2, "false"))'), bars), /bool/)
})

test('float comparisons round to nine fractional digits without rounding the plotted data', async () => {
  const r = await runPine(script(`plot(0.1 + 0.2 == 0.3 ? 1 : 0)
plot(0.0000000004 > 0 ? 1 : 0)
plot(0.0000000006 > 0 ? 1 : 0)
plot(0.0000000004)`), bars.slice(0, 1))
  assert.deepEqual(r.plots.map((p) => p.values[0]), [1, 0, 1, 4e-10])
})

test('crosses use the same precision as an explicit comparison on tiny moves', async () => {
  const r = await runPine(script(`x = bar_index == 0 ? 0.3 : bar_index == 1 ? 0.1 + 0.2 : 0.31
plot(ta.crossover(x, 0.3) ? 1 : 0)
plot(ta.crossunder(0.3, x) ? 1 : 0)
plot(ta.cross(x, 0.3) ? 1 : 0)`), bars.slice(0, 4))
  for (const p of r.plots) near(p.values, [0, 0, 1, 0])
})

test('v4 aliases do not shadow community functions in newer scripts', async () => {
  const src = script('bb(x) => x + 1\nplot(bb(bar_index))', 5)
  near((await runPine(src, bars.slice(0, 3))).plots[0].values, [1, 2, 3])
})

test('MACD and BB tuples match chart plots, including changed inputs and historical components', async () => {
  const src = script(`price = input.source(close)
fast = input.int(12)
length = input.int(20)
mult = input.float(2.0)
[dif, dea, hist] = ta.macd(price, fastlen=fast, slowlen=26, siglen=9)
[basis, upper, lower] = ta.bb(series=price, length=length, mult=mult)
plot(hist, style=plot.style_columns)
plot(dif)
plot(dea)
plot(basis)
plot(upper)
plot(lower)
plot(hist[1])
plot(upper[2])`)
  for (const params of [{}, { price: 'hlc3', fast: 5, length: 7, mult: 1.5 }]) {
    const r = await runPine(src, bars, params)
    const source = params.price
    const macd = computeBuiltin('macd', { source, fastLength: params.fast }, bars).plots
    const bb = computeBuiltin('boll', { source, length: params.length, mult: params.mult }, bars).plots
    const expected = [...macd, ...bb].map((p) => p.values)
    expected.push([null, ...macd[0].values.slice(0, -1)], [null, null, ...bb[1].values.slice(0, -2)])
    expected.forEach((values, j) => near(r.plots[j].values, values))
  }
  const empty = await runPine(src, [])
  assert.equal(empty.inputs.length, 4)
  assert.ok(empty.plots.every((p) => p.values.length === 0))
})

test('v4 tuple aliases allow repeated discards, skip missing samples and preserve warm-up gaps', async () => {
  const src = `//@version=4
study("Gaps")
x = bar_index == 3 ? na : bar_index[1]
[_, _, hist] = macd(x, 1, 3, 3)
[_, upper, lower] = bb(x, 2, 1)
plot(hist)
plot(upper)
plot(lower[1])`
  const r = await runPine(src, bars.slice(0, 6))
  near(r.plots[0].values, [null, 0, 0.25, 0.25, 0.5, 0.1875])
  near(r.plots[1].values, [null, null, 1, 1, 3, 4])
  near(r.plots[2].values, [null, null, null, 0, 0, 1])
})

test('tuple results require matching declarations and bounded fixed lengths', async () => {
  for (const [body, error] of [
    ['[a,b] = ta.bb(close, 2, 1)', /元组/],
    ['var [a,b,c] = ta.bb(close, 2, 1)', /元组/],
    ['[a,b,c] = ta.bb(close, 2, 1)\n[a,b,c] := ta.bb(close, 3, 1)', /元组/],
    ['a = ta.macd(close, 2, 3, 1)', /元组/],
    ['[_,_,h] = ta.macd(close, 2, 3, 1)\nplot(_)', /标识符/],
    ['[a,a,b] = ta.bb(close, 2, 1)', /重复声明/],
    ['[a,b,c] = ta.bb(close, 2, "1")', /数值/],
    ['[a,b,c] = ta.macd(close, 0, 3, 1)', /周期/],
    ['[a,b,c] = ta.macd(close, 2, 5001, 1)', /周期/],
    ['[a,b,c] = ta.macd(close, 2, 3, bar_index + 1)', /动态/],
    ['[a,b,c] = ta.bb(close, 1.5, 1)', /周期/],
  ]) await assert.rejects(runPine(script(body), bars.slice(0, 3)), error, body)
})

test('highest and lowest use the current window, expire ties and support both overloads', async () => {
  const data = [5, 5, 2, 1, 3, 4, 4].map((close, i) => ({
    ...bars[i], open: close, high: close + 1, low: close - 1, close,
  }))
  const r = await runPine(script(`n = input.int(3)
hi = ta.highest(n)
plot(hi)
plot(ta.lowest(length=n))
plot(ta.highest(close, length=n))
plot(ta.lowest(source=close, length=n))
plot(hi[1])
plot(ta.highest(high, n)[1])
plot(ta.lowest(n)[2])
plot(high > ta.highest(n)[1] ? 1 : 0)`, 5), data)
  near(r.plots[0].values, [null, null, 6, 6, 4, 5, 5])
  near(r.plots[1].values, [null, null, 1, 0, 0, 0, 2])
  near(r.plots[2].values, [null, null, 5, 5, 3, 4, 4])
  near(r.plots[3].values, [null, null, 2, 1, 1, 1, 3])
  for (const j of [4, 5]) near(r.plots[j].values, [null, null, null, 6, 6, 4, 5])
  near(r.plots[6].values, [null, null, null, null, 1, 0, 0])
  near(r.plots[7].values, [0, 0, 0, 0, 0, 1, 0])
})

test('v4 extrema ignore na within the last n bars without carrying expired values forward', async () => {
  const r = await runPine(`//@version=4
study("Extrema")
x = bar_index % 3 == 0 ? -bar_index : na
plot(highest(x, 2))
plot(lowest(x, 2))
plot(lowest(1))`, bars.slice(0, 6))
  for (const j of [0, 1]) near(r.plots[j].values, [null, 0, null, -3, -3, null])
  near(r.plots[2].values, bars.slice(0, 6).map((b) => b.low))
})

test('expression histories advance once per evaluation and stay local to each function call', async () => {
  const r = await runPine(script(`prev(x) => ta.ema(x, 3)[1]
plot(prev(bar_index))
plot(prev(-bar_index))
plot((bar_index + 10)[2])
plot(ta.sma(bar_index, 2)[0])
plot(not (bar_index > 0)[1] ? 1 : 0)`), bars.slice(0, 5))
  near(r.plots[0].values, [null, 0, 0.5, 1.25, 2.125])
  near(r.plots[1].values, [null, 0, -0.5, -1.25, -2.125])
  near(r.plots[2].values, [null, null, 10, 11, 12])
  near(r.plots[3].values, [null, 0.5, 1.5, 2.5, 3.5])
  near(r.plots[4].values, [1, 1, 0, 0, 0])
})

test('extrema and expression history keep the same length, offset and storage limits', async () => {
  for (const [expr, error] of [
    ['ta.highest()', /实参/],
    ['ta.highest(source=close)', /实参/],
    ['ta.lowest(0)', /周期/],
    ['ta.highest(high, 5001)', /周期/],
    ['ta.lowest(bar_index + 1)', /动态/],
    ['ta.highest(2)[5001]', /历史偏移/],
    ['ta.lowest(2)[bar_index]', /历史偏移/],
    ['ta.ema(close, 2)[1][1]', /历史引用/],
    ['ta.macd(close, 2, 3, 1)[1]', /元组/],
  ]) await assert.rejects(runPine(script(`plot(${expr})`), bars.slice(0, 3)), error, expr)
  const body = Array.from({ length: 201 }, (_, i) => `x${i} = (close + ${i})[5000]`).join('\n')
  await assert.rejects(runPine(script(body), bars.slice(0, 1)), /历史缓存/)
})

test('default Range Filter computes each band, fill, colour and reversal', async () => {
  const ex = pineExamples[0]
  assert.equal(ex.id, 'range')
  for (const [length, factor, price] of [
    [100, 3, 'close'],
    [14, 1.6, 'high'],
  ]) {
    const r = await runPine(ex.source, bars, { length, factor, price })
    assert.equal(r.overlay, true)
    const expected = rangeReference(bars, length, factor, price)
    r.plots.forEach((p, i) => near(p.values, expected.lines[i]))
    assert.deepEqual(markers(r), expected.signals)
    assert.ok(expected.signals.length > 10)
    assert.deepEqual(
      r.fills.map((f) => [f.from, f.to]),
      [
        [1, 0],
        [2, 0],
      ],
    )
    assert.equal(r.plots[0].colors.length, bars.length)
    assert.equal(r.barColors.length, bars.length)
    for (const m of r.markers) assert.equal(m.position, m.text === 'Buy' ? 'belowBar' : 'aboveBar')
  }
})

test('UT alerts compute the Wilder ATR and both ordinary and Heikin Ashi signals', async () => {
  const src = pineExamples.find((ex) => ex.id === 'ut').source
  const outcomes = []
  for (const [period, key, useHA] of [
    [10, 1, false],
    [10, 1, true],
    [5, 2, false],
  ]) {
    const r = await runPine(src, bars, { period, key, useHA })
    assert.deepEqual(r.plots, [])
    assert.deepEqual(markers(r), utReference(bars, period, key, useHA))
    assert.ok(r.markers.length > 10)
    outcomes.push(markers(r))
  }
  assert.notDeepEqual(outcomes[0], outcomes[1])
  assert.notDeepEqual(outcomes[0], outcomes[2])
})

test('QQE columns warm up from Wilder RSI and independently smoothed inputs', async () => {
  const ex = pineExamples.find((ex) => ex.id === 'qqe')
  const r = await runPine(ex.source, bars)
  assert.equal(r.overlay, false)
  assert.deepEqual(
    r.plots.map((p) => p.type),
    ['line', 'histogram', 'histogram', 'histogram'],
  )
  const prices = bars.map((b) => b.close),
    rsi = []
  let gain = 0,
    loss = 0
  for (const [i, p] of prices.entries()) {
    const d = i ? p - prices[i - 1] : 0
    gain = (i <= 6 ? gain : (gain * 5) / 6) + Math.max(0, d) / 6
    loss = (i <= 6 ? loss : (loss * 5) / 6) + Math.max(0, -d) / 6
    rsi.push(i < 6 ? null : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss))
  }
  near(
    r.plots[1].values,
    ema(rsi, 5).map((x) => (x === null ? null : x - 50)),
  )
  // Compute both independent channels from the batch RSI oscillator.
  const oscillator = ema(rsi, 5)
  const width = ema(
    oscillator.map((x, i) =>
      x == null || oscillator[i - 1] == null ? null : Math.abs(x - oscillator[i - 1]),
    ),
    11,
  )
  function channel(factor) {
    let lower = null,
      upper = null,
      oldLower = null,
      oldUpper = null,
      direction = 0
    const crossed = (a, b, prevA, prevB) =>
      [a, b, prevA, prevB].every(Number.isFinite) && ((a > b && prevA <= prevB) || (a < b && prevA >= prevB))
    return oscillator.map((x, i) => {
      if (width[i] === null) return null
      const prev = oscillator[i - 1]
      if (crossed(x, upper, prev, oldUpper)) direction = 1
      else if (crossed(lower, x, oldLower, prev)) direction = -1
      oldUpper = upper
      oldLower = lower
      const hi = x + factor * width[i],
        lo = x - factor * width[i]
      upper = upper !== null && x < upper && prev < upper ? Math.min(upper, hi) : hi
      lower = lower !== null && x > lower && prev > lower ? Math.max(lower, lo) : lo
      return (direction === 1 ? lower : upper) - 50
    })
  }
  near(r.plots[0].values, channel(1.61))
  const primary = channel(3)
  const confirmed = (x, i, sign) => {
    if (i < 49 || x === null) return null
    const segment = primary.slice(i - 49, i + 1)
    if (segment.some((x) => x === null)) return null
    const mean = segment.reduce((a, b) => a + b, 0) / 50
    const sd = Math.sqrt(segment.reduce((a, b) => a + (b - mean) ** 2, 0) / 50)
    const centered = x - 50
    return sign * centered > 3 && sign * (centered - mean) > 0.35 * sd ? centered : null
  }
  near(
    r.plots[2].values,
    oscillator.map((x, i) => confirmed(x, i, 1)),
  )
  near(
    r.plots[3].values,
    oscillator.map((x, i) => confirmed(x, i, -1)),
  )
  assert.deepEqual(
    r.levels.map((l) => l.value),
    [0],
  )
  assert.ok(r.plots.slice(2).every((p) => p.values.some(Number.isFinite) && p.values.includes(null)))
  const changed = await runPine(ex.source, bars, { firstWidth: 1.2, secondLen: 12, secondSource: 'open' })
  assert.notDeepEqual(r.plots[1].values, changed.plots[1].values)
})

test('unsupported syntax, history, MTF data and drawings fail explicitly', async () => {
  for (const stmt of [
    'strategy.entry("L", true)',
    'plot(ta.unsupported(close))',
    'plot(close[bar_index])',
    'if false\n    unknown(close)',
    'plot(close, offset=1)',
    'plotshape(true, location=location.absolute)',
    'plot(request.security("X","D",close))',
    'plot(ta.ema(close))',
    'plot(globalThis.location)',
    'x = security(heikinashi(syminfo.tickerid), "D", close)',
    'for x = 0 to 20\n    plot(x)',
  ]) {
    await assert.rejects(runPine(script(stmt), bars), /Pine|参数|函数|语法|标识符/)
  }
  await assert.rejects(
    runPine(script('a=plot(close)\nb=plot(low)\nfill(a,b,bar_index<2?color.red:color.green)'), bars),
    /fill/,
  )
  const empty = await runPine(pineExamples[0].source, [])
  assert.equal(empty.inputs.length, 3)
  assert.ok(empty.plots.every((p) => p.values.length === 0))
})

// Only examples based on a specific publication have external reference scripts.
for (const id of ['range', 'ut', 'qqe']) {
  const ex = pineExamples.find((example) => example.id === id)
  test(
    'public original ' + ex.id + ' computes the same plots and signals',
    { skip: !process.env.PINE_FIXTURE_DIR && 'set PINE_FIXTURE_DIR to compare original sources' },
    async () => {
      const src = readFileSync(join(process.env.PINE_FIXTURE_DIR, ex.id + '.pine'), 'utf8')
      const paramSets = {
        range: [
          [
            { per: 14, mult: 1.6, src: 'high' },
            { length: 14, factor: 1.6, price: 'high' },
          ],
        ],
        ut: [
          [
            { c: 6, a: 2, h: true },
            { period: 6, key: 2, useHA: true },
          ],
        ],
        qqe: [
          [
            { rsiLengthPrimary: 9, qqeFactorSecondary: 2.8, sourceSecondary: 'open' },
            { firstLen: 9, secondWidth: 2.8, secondSource: 'open' },
          ],
        ],
      }
      for (const [a, b] of [[{}, {}], ...paramSets[ex.id]]) {
        const result = await runPine(src, bars, a)
        const example = await runPine(ex.source, bars, b)
        assert.equal(result.inputs.length, { range: 3, ut: 3, qqe: 12 }[ex.id])
        assert.equal(result.overlay, example.overlay)
        assert.equal(result.plots.length, example.plots.length)
        result.plots.forEach((p, i) => {
          near(p.values, example.plots[i].values)
          assert.deepEqual(p.colors, example.plots[i].colors)
        })
        assert.deepEqual(result.markers, example.markers)
        assert.deepEqual(result.fills, example.fills)
        assert.deepEqual(result.barColors, example.barColors)
        assert.deepEqual(result.levels, example.levels)
      }
    },
  )
}

test('Pine version determines constant division, timeframe strings and the red palette', async () => {
  const body = 'k=3\nplot(k/2, color=color.red)\nplot(timeframe.period=="1D" ? 1 : 0)'
  const old = await runPine(script(body, 5), bars.slice(0, 1), {}, { interval: '1d' })
  const modern = await runPine(script(body, 6), bars.slice(0, 1), {}, { interval: '1d' })
  assert.deepEqual(
    old.plots.map((p) => p.values[0]),
    [1, 0],
  )
  assert.deepEqual(
    modern.plots.map((p) => p.values[0]),
    [1.5, 1],
  )
  assert.equal(old.plots[0].color, '#FF5252')
  assert.equal(modern.plots[0].color, '#F23645')
})
