import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runPine, pineExamples } from '../src/pine/index.js'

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

// An optional directory of original sources allows comparisons against a specific publication.
for (const ex of pineExamples) {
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
