export const sources = ['open', 'high', 'low', 'close', 'volume', 'hl2', 'hlc3', 'ohlc4', 'hlcc4']
export const palette = {
  aqua: '#00BCD4',
  black: '#363A45',
  blue: '#2196F3',
  fuchsia: '#E040FB',
  gray: '#787B86',
  green: '#4CAF50',
  lime: '#00E676',
  maroon: '#880E4F',
  navy: '#311B92',
  olive: '#808000',
  orange: '#FF9800',
  purple: '#9C27B0',
  red: '#F23645',
  silver: '#B2B5BE',
  teal: '#089981',
  white: '#FFFFFF',
  yellow: '#FDD835',
}
export const shapeMap = new Map([
  ['shape.labelup', 'arrowUp'],
  ['shape.triangleup', 'arrowUp'],
  ['shape.arrowup', 'arrowUp'],
  ['shape.labeldown', 'arrowDown'],
  ['shape.triangledown', 'arrowDown'],
  ['shape.arrowdown', 'arrowDown'],
  ['shape.square', 'square'],
  ['shape.circle', 'circle'],
])
export const constants = new Map([
  ...Object.entries(palette).map(([key, value]) => ['color.' + key, value]),
  ...[
    ...shapeMap.keys(),
    'barmerge.gaps_off', 'barmerge.gaps_on', 'barmerge.lookahead_off', 'barmerge.lookahead_on',
    'location.abovebar',
    'location.belowbar',
    'plot.style_line',
    'plot.style_histogram',
    'plot.style_columns',
    'hline.style_dotted',
    'hline.style_solid',
    'hline.style_dashed',
    'size.auto',
    'size.tiny',
    'size.small',
    'size.normal',
    'size.large',
    'size.huge',
  ].map((k) => [k, k]),
  ['na', null],
])

// Only expose arguments whose effects can be computed or represented by the chart API.
const signatures = {
  indicator: 'title shorttitle overlay | max_lines_count',
  study: 'title shorttitle overlay',
  plot: 'series title color linewidth style',
  fill: 'plot1 plot2 color title',
  plotshape: 'series title style location color offset text textcolor | size transp',
  hline: 'price title color linestyle linewidth',
  barcolor: 'color | title',
  alertcondition: 'condition title message',
  'color.new': 'color transp',
  bool: 'x',
  int: 'x',
  float: 'x',
  na: 'x',
  nz: 'source replacement',
  iff: 'condition then else',
  'math.abs': 'number',
  'math.max': 'a b',
  'math.min': 'a b',
  'oc.nw': 'source bandwidth repaint',
  'ta.ema': 'source length',
  'ta.sma': 'source length',
  'ta.rma': 'source length',
  'ta.rsi': 'source length',
  'ta.stdev': 'source length biased',
  'ta.macd': 'source fastlen slowlen siglen',
  'ta.bb': 'source length mult',
  'ta.highest': 'source length',
  'ta.lowest': 'source length',
  'ta.atr': 'length',
  'ta.supertrend': 'factor atrPeriod',
  'ta.dmi': 'diLength adxSmoothing',
  'ta.stoch': 'source high low length',
  'ta.cci': 'source length',
  'ta.linreg': 'source length offset',
  'ta.change': 'source length',
  'ta.crossover': 'source1 source2',
  'ta.crossunder': 'source1 source2',
  'ta.cross': 'source1 source2',
  security: 'symbol resolution expression gaps lookahead',
  'request.security': 'symbol timeframe expression gaps lookahead',
  'input.timeframe': 'defval title options | group tooltip inline',
  heikinashi: 'symbol',
}
const inputTypes = ['int', 'float', 'string', 'bool', 'source', 'color']
// Typed overloads differ for options vs ranges. Accept common positionals and named constraints.
for (const key of ['input', ...inputTypes.map((t) => 'input.' + t)])
  signatures[key] = 'defval title | minval maxval step options group tooltip inline'
export const aliases = new Map(
  Object.keys(signatures)
    .filter((k) => k.startsWith('ta.') || k.startsWith('math.'))
    .map((k) => [k.split('.')[1], k]),
)
export const builtinArgs = new Map(Object.entries(signatures))

export function marketValue(bar, name) {
  switch (name) {
    case 'hl2':
      return (bar.high + bar.low) / 2
    case 'hlc3':
      return (bar.high + bar.low + bar.close) / 3
    case 'ohlc4':
      return (bar.open + bar.high + bar.low + bar.close) / 4
    case 'hlcc4':
      return (bar.high + bar.low + 2 * bar.close) / 4
    default:
      return bar[name]
  }
}

export function withTransparency(color, transp = 0) {
  if (color === null) return null
  if (typeof color !== 'string' || !/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(color))
    throw Error('需要 #RRGGBB 或 #RRGGBBAA 颜色')
  if (!Number.isFinite(transp) || transp < 0 || transp > 100) throw Error('透明度必须为 0 至 100')
  return (
    color.slice(0, 7) +
    (transp
      ? Math.round(((100 - transp) * 255) / 100)
          .toString(16)
          .padStart(2, '0')
      : '')
  )
}

function lengthOf(state, n, key = 'length') {
  if (!Number.isInteger(n) || n < 1 || n > 5000) throw Error(`指标周期 ${key} 必须是 1 至 5000 的整数`)
  if (state.length !== undefined && n !== state.length) throw Error('暂不支持动态变化的指标周期 ' + key)
  state.length = n
  return n
}
function average(state, x, n, rma) {
  if (x == null) return state.avg ?? null
  if (n === 1) return (state.avg = x)
  if (state.avg == null) {
    if (!rma) return (state.avg = x)
    state.sum = (state.sum ?? 0) + x
    state.count = (state.count ?? 0) + 1
    if (state.count < n) return null
    return (state.avg = state.sum / n)
  }
  return (state.avg += (rma ? 1 / n : 2 / (n + 1)) * (x - state.avg))
}

// Neumaier summation keeps small samples when a large value leaves the window.
function addSample(state, value) {
  const sum = state.sum ?? 0
  const next = sum + value
  const error = Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum
  state.error = (state.error ?? 0) + error
  state.sum = next
}

function checkSource(x, key = 'source') {
  if (x != null && !Number.isFinite(x)) throw Error(`指标参数 ${key} 需要数值序列`)
}

// Pine compares floats at nine decimal places, without changing the underlying series.
export function comparisonValue(x) {
  return typeof x === 'number' && !Number.isInteger(x) ? Number(x.toFixed(9)) : x
}

// A monotone queue keeps the best candidate at the head. Missing bars still age the window.
function extreme(state, x, n, highest, charge, newWindow) {
  const q = (state.queue ??= newWindow(n))
  const i = state.count ?? 0
  let head = state.head ?? 0,
    tail = state.tail ?? 0
  if (head < tail && q[head % n].index <= i - n) head++
  if (x != null) {
    while (tail > head) {
      const last = q[(tail - 1) % n].value
      if (highest ? last > x : last < x) break
      charge()
      tail--
    }
    q[tail++ % n] = { index: i, value: x }
  }
  state.count = i + 1
  state.head = head
  state.tail = tail
  return state.count < n || head === tail ? null : q[head % n].value
}

function trueRange(bar, previous) {
  return previous
    ? Math.max(bar.high - bar.low, Math.abs(bar.high - previous.close), Math.abs(bar.low - previous.close))
    : bar.high - bar.low
}

function supertrend(state, v, bar, previous) {
  const n = lengthOf(state, v.atrPeriod, 'atrPeriod')
  if (v.factor != null && !Number.isFinite(v.factor)) throw Error('ta.supertrend 的 factor 需要数值')
  const atr = average(state, trueRange(bar, previous), n, true)
  if (atr == null || v.factor == null) return [null, state.direction ?? 1]
  const mid = marketValue(bar, 'hl2')
  let upper = mid + v.factor * atr, lower = mid - v.factor * atr
  let direction = 1
  if (state.direction !== undefined) {
    const prior = comparisonValue(previous.close)
    if (prior <= comparisonValue(state.upper)) upper = Math.min(upper, state.upper)
    if (prior >= comparisonValue(state.lower)) lower = Math.max(lower, state.lower)
    const close = comparisonValue(bar.close)
    if (state.direction === 1) direction = close > comparisonValue(upper) ? -1 : 1
    else direction = close < comparisonValue(lower) ? 1 : -1
  }
  state.upper = upper
  state.lower = lower
  state.direction = direction
  return [direction === 1 ? upper : lower, direction]
}

function dmi(state, v, bar, previous) {
  const n = lengthOf(state, v.diLength, 'diLength')
  const adx = (state.adx ??= {})
  const smoothing = lengthOf(adx, v.adxSmoothing, 'adxSmoothing')
  // DI starts with the first pair of bars. Its true range must use the same samples as DM.
  if (!previous) return [null, null, null]
  const up = bar.high - previous.high, down = previous.low - bar.low
  const u = comparisonValue(up), d = comparisonValue(down)
  const tr = average(state, trueRange(bar, previous), n, true)
  const pos = average((state.pos ??= {}), u > d && u > 0 ? up : 0, n, true)
  const neg = average((state.neg ??= {}), d > u && d > 0 ? down : 0, n, true)
  if (tr == null) return [null, null, null]
  const plus = tr ? 100 * pos / tr : 0
  const minus = tr ? 100 * neg / tr : 0
  const dx = plus + minus ? 100 * Math.abs(plus - minus) / (plus + minus) : 0
  return [plus, minus, average(adx, dx, smoothing, true)]
}

function linreg(state, x, n, offset, newWindow) {
  if (!Number.isInteger(offset) || Math.abs(offset) > 5000)
    throw Error('ta.linreg 的 offset 必须是 -5000 至 5000 的整数')
  if (state.offset !== undefined && offset !== state.offset) throw Error('暂不支持动态变化的 offset')
  state.offset = offset
  const q = (state.queue ??= newWindow(n))
  // A missing observation invalidates every fit containing that bar.
  if (x == null || n === 1) {
    q.length = 0
    state.pos = state.sum = state.error = 0
    state.products = state.wrapped = null
    return null
  }
  const pos = state.pos ?? 0
  // Use ring slots as x coordinates so an expired product is subtracted exactly as added.
  const products = (state.products ??= {})
  if (q.length === n) {
    addSample(state, -q[pos])
    addSample(products, -pos * q[pos])
  }
  addSample(state, x)
  addSample(products, pos * x)
  q[pos] = x
  const head = (state.pos = (pos + 1) % n)
  if (!head) state.wrapped = { sum: 0, error: 0 }
  else if (state.wrapped) addSample(state.wrapped, x)
  if (q.length < n) return null
  // Slots before head belong at the right end of the fit, so their indices gain n.
  const sum = state.sum + state.error
  const weighted = products.sum + products.error + n * (state.wrapped.sum + state.wrapped.error)
  const center = (n - 1) / 2
  const covariance = weighted - (head + center) * sum
  const slope = covariance / (n * (n * n - 1) / 12)
  return sum / n + slope * (center - offset)
}

export function ta(name, state, v, bar, previous, charge, newWindow) {
  if (name === 'ta.supertrend') return supertrend(state, v, bar, previous)
  if (name === 'ta.dmi') return dmi(state, v, bar, previous)
  const x = v.source
  if (name === 'ta.change') {
    const n = lengthOf(state, v.length === undefined ? 1 : v.length)
    if (x != null) {
      if (typeof x !== 'boolean') checkSource(x)
      state.type ??= typeof x
      if (state.type !== typeof x) throw Error('ta.change 的 source 不能混用数值和 bool')
    }
    const q = (state.queue ??= newWindow(n))
    const pos = state.pos ?? 0
    const prior = q[pos]
    q[pos] = x
    state.pos = (pos + 1) % n
    if (x == null || prior == null) return typeof x === 'boolean' ? false : null
    return typeof x === 'boolean' ? x !== prior : x - prior
  }
  if (name.startsWith('ta.cross')) {
    checkSource(v.source1, 'source1')
    checkSource(v.source2, 'source2')
    const a = comparisonValue(v.source1), b = comparisonValue(v.source2)
    const ok = [a, b, state.a, state.b].every(Number.isFinite)
    const up = ok && a > b && state.a <= state.b,
      down = ok && a < b && state.a >= state.b
    state.a = a
    state.b = b
    return name === 'ta.cross' ? up || down : name === 'ta.crossover' ? up : down
  }
  checkSource(x)
  if (name === 'ta.macd') {
    const fast = (state.fast ??= {}),
      slow = (state.slow ??= {}),
      signal = (state.signal ??= {})
    const a = average(fast, x, lengthOf(fast, v.fastlen, 'fastlen'))
    const b = average(slow, x, lengthOf(slow, v.slowlen, 'slowlen'))
    const dif = a == null ? null : a - b
    const dea = average(signal, x == null ? null : dif, lengthOf(signal, v.siglen, 'siglen'))
    return [dif, dea, dif == null ? null : dif - dea]
  }
  const n = lengthOf(state, v.length)
  if (name === 'ta.linreg') return linreg(state, x, n, v.offset, newWindow)
  if (name === 'ta.stoch') {
    checkSource(v.high, 'high')
    checkSource(v.low, 'low')
    const hi = extreme((state.high ??= {}), v.high, n, true, charge, newWindow)
    const lo = extreme((state.low ??= {}), v.low, n, false, charge, newWindow)
    return x == null || hi == null || lo == null || hi === lo ? null : 100 * (x - lo) / (hi - lo)
  }
  if (name === 'ta.highest' || name === 'ta.lowest')
    return extreme(state, x, n, name === 'ta.highest', charge, newWindow)
  if (name === 'ta.atr') return average(state, trueRange(bar, previous), n, true)
  if (name === 'ta.ema' || name === 'ta.rma') return average(state, x, n, name === 'ta.rma')
  if (name === 'ta.rsi') {
    if (x == null) return state.last ?? null
    const prior = state.previous
    state.previous = x
    if (prior == null) return null
    const up = average((state.up ??= {}), Math.max(x - prior, 0), n, true)
    const down = average((state.down ??= {}), Math.max(prior - x, 0), n, true)
    if (up == null) return null
    return (state.last = up + down === 0 ? 50 : 100 * (up / (up + down)))
  }
  const bands = name === 'ta.bb'
  if (bands) checkSource(v.mult, 'mult')
  if (v.biased !== undefined && typeof v.biased !== 'boolean') throw Error('biased 需要 bool')
  const q = (state.queue ??= newWindow(n))
  if (x != null) {
    const pos = state.pos ?? 0
    if (q.length === n) addSample(state, -q[pos])
    addSample(state, x)
    q[pos] = x
    state.pos = (pos + 1) % n
  }
  if (q.length < n) return bands ? [null, null, null] : null
  const mean = (state.sum + state.error) / n
  if (name === 'ta.sma') return mean
  if (name === 'ta.cci' && x == null) return null
  charge(n)
  if (name === 'ta.cci') {
    // A flat decimal window may differ by one rounding step from its computed mean.
    let flat = true, deviation = 0
    for (const value of q) {
      if (value !== x) flat = false
      deviation += Math.abs(value - mean)
    }
    return flat ? null : (x - mean) / (0.015 * (deviation / n))
  }
  const divisor = v.biased === false ? n - 1 : n
  if (!divisor) return null
  const sd = Math.sqrt(q.reduce((acc, value) => acc + (value - mean) ** 2, 0) / divisor)
  if (!bands) return sd
  if (v.mult == null) return [mean, null, null]
  const width = v.mult * sd
  return [mean, mean + width, mean - width]
}
