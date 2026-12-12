export const UP = '#22c6a0'
export const DOWN = '#ef6578'

const sources = {
  close: c => c.close,
  open: c => c.open,
  high: c => c.high,
  low: c => c.low,
  hl2: c => (c.high + c.low) / 2,
  hlc3: c => (c.high + c.low + c.close) / 3,
  ohlc4: c => (c.open + c.high + c.low + c.close) / 4,
}
const lengthInput = (id, title, value) => ({ id, title, type: 'int', default: value, min: 1, max: 10000, step: 1 })
const sourceInput = () => ({ id: 'source', title: '数据源', type: 'source', default: 'close', options: Object.keys(sources) })
const offsetInput = () => ({ id: 'offset', title: '绘图偏移（根，正数右移）', type: 'int', default: 0, min: -500, max: 500, step: 1 })
const maTypes = ['SMA', 'EMA', 'WMA', 'RMA', 'VWMA']

export const builtinCatalog = [
  { id: 'rsi', name: 'RSI', description: '相对强弱指数 · Wilder 平滑', inputs: [
    lengthInput('length', '周期', 14), sourceInput(),
    { id: 'smoothingType', title: 'RSI 平滑均线', type: 'string', default: 'SMA', options: ['None', ...maTypes] },
    lengthInput('smoothingLength', '平滑周期', 14),
    { id: 'overbought', title: '超买线', type: 'float', default: 70, min: 0, max: 100, step: 0.1 },
    { id: 'oversold', title: '超卖线', type: 'float', default: 30, min: 0, max: 100, step: 0.1 },
  ] },
  { id: 'boll', name: 'BOLL', description: '布林带 · 可选基线与总体标准差', inputs: [
    lengthInput('length', '周期', 20), sourceInput(), { id: 'mult', title: '标准差倍数', type: 'float', default: 2, min: 0, max: 100, step: 0.1 },
    { id: 'basisType', title: '基线类型', type: 'string', default: 'SMA', options: maTypes },
    offsetInput(),
  ] },
  { id: 'volume', name: 'VOLUME', description: '基础币成交量与均量线', inputs: [
    { id: 'showMA', title: '显示均量线', type: 'bool', default: true }, lengthInput('maLength', '均量周期', 20),
    { id: 'usePreviousClose', title: '根据前收盘价着色', type: 'bool', default: false },
  ] },
  { id: 'kdj', name: 'KDJ', description: '随机指标 · K、D、J 三线', inputs: [
    lengthInput('length', 'RSV 周期', 9), lengthInput('kLength', 'K 平滑周期', 3),
    lengthInput('dLength', 'D 平滑周期', 3),
  ] },
  { id: 'macd', name: 'MACD', description: '平滑异同移动平均线 · DIF、DEA 与柱状图', inputs: [
    lengthInput('fastLength', '快线周期', 12), lengthInput('slowLength', '慢线周期', 26),
    lengthInput('signalLength', '信号周期', 9), sourceInput(),
    { id: 'maType', title: '快慢线均线类型', type: 'string', default: 'EMA', options: ['EMA', 'SMA'] },
    { id: 'signalType', title: '信号线均线类型', type: 'string', default: 'EMA', options: ['EMA', 'SMA'] },
  ] },
  { id: 'ma', name: 'MA', description: '简单移动平均线 · SMA', inputs: [
    lengthInput('length', '周期', 20), sourceInput(), offsetInput(),
  ] },
  { id: 'ema', name: 'EMA', description: '指数移动平均线 · EMA', inputs: [
    lengthInput('length', '周期', 9), sourceInput(), offsetInput(),
  ] },
]

function numeric(value, input) {
  const n = value == null || value === '' ? NaN : Number(value)
  if (!Number.isFinite(n)) return input.default
  return Math.min(input.max, Math.max(input.min, input.type === 'int' ? Math.trunc(n) : n))
}

function line(title, values, color) {
  return { title, type: 'line', values, color, lineWidth: 1 }
}

function rsi(values, length) {
  let gain = 0
  let loss = 0
  return values.map((value, i) => {
    if (!i) return null
    const delta = value - values[i - 1]
    const up = Math.max(delta, 0)
    const down = Math.max(-delta, 0)
    if (i <= length) {
      gain += up / length
      loss += down / length
      if (i < length) return null
    } else {
      gain += (up - gain) / length
      loss += (down - loss) / length
    }
    return gain + loss === 0 ? 50 : 100 * (gain / (gain + loss))
  })
}

// Center each block before summing squares to retain small spreads at large prices.
// Rebuilding a window once per block keeps the whole calculation linear.
function rolling(values, length, visit, start = 0) {
  let origin = 0
  let sum = 0
  let squares = 0
  for (let i = start + length - 1; i < values.length; i++) {
    if ((i - start + 1) % length === 0) {
      origin = values[i]
      sum = squares = 0
      for (let j = i - length + 1; j <= i; j++) {
        const d = values[j] - origin
        sum += d
        squares += d * d
      }
    } else {
      const added = values[i] - origin
      const removed = values[i - length] - origin
      sum += added - removed
      squares += (added - removed) * (added + removed)
    }
    const mean = sum / length
    visit(i, origin + mean, Math.sqrt(Math.max(0, squares / length - mean * mean)))
  }
}

function movingAverage(type, values, length, candles, start = 0) {
  const out = Array(values.length).fill(null)
  if (start >= values.length) return out
  if (type === 'SMA') {
    rolling(values, length, (i, mean) => { out[i] = mean }, start)
    return out
  }
  if (type === 'EMA' || type === 'RMA') {
    let i = start
    let mean = values[i]
    const alpha = type === 'EMA' ? 2 / (length + 1) : 1 / length
    if (type === 'RMA') {
      if (start + length > values.length) return out
      for (i = start + 1; i < start + length; i++) mean += (values[i] - mean) / (i - start + 1)
      i--
    }
    out[i] = mean
    for (i++; i < values.length; i++) {
      mean += alpha * (values[i] - mean)
      out[i] = mean
    }
    return out
  }
  if (type === 'VWMA') {
    // Combine a suffix of the previous block with a prefix of the current
    // block. Subtracting an expired volume spike can erase tiny valid trades.
    const suffixVolume = [0]
    const suffixValue = [0]
    for (let block = start; block < values.length; block += length) {
      if (block > start) {
        for (let k = 1; k < length; k++) {
          const j = block - k
          suffixVolume[k] = suffixVolume[k - 1] + candles[j].volume
          suffixValue[k] = suffixValue[k - 1] + candles[j].volume * values[j]
        }
      }
      let volume = 0
      let weighted = 0
      for (let i = block; i < Math.min(values.length, block + length); i++) {
        volume += candles[i].volume
        weighted += candles[i].volume * values[i]
        if (i < start + length - 1) continue
        const k = length - 1 - (i - block)
        const total = suffixVolume[k] + volume
        if (total > 0) out[i] = (suffixValue[k] + weighted) / total
      }
    }
    return out
  }
  // WMA weights increase from 1 on the oldest bar to length on the newest.
  let sum = 0
  let weighted = 0
  const divisor = length * (length + 1) / 2
  for (let i = start + length - 1; i < values.length; i++) {
    const first = i - length + 1
    if ((first - start) % length === 0) {
      sum = weighted = 0
      for (let j = first; j <= i; j++) {
        weighted += (j - first + 1) * values[j]
        sum += values[j]
      }
    } else {
      weighted += length * values[i] - sum
      sum += values[i] - values[first - 1]
    }
    out[i] = weighted / divisor
  }
  return out
}

function kdjPlots(candles, { length, kLength, dLength }) {
  const kValues = Array(candles.length).fill(null)
  const dValues = kValues.slice()
  const jValues = kValues.slice()
  let rsv = 50
  let k = 50
  let d = 50
  // Keep only candidates for the rolling high and low. Each index enters
  // and leaves each queue at most once, including on very long lookbacks.
  const highs = new Int32Array(candles.length)
  const lows = new Int32Array(candles.length)
  let highStart = 0, highEnd = 0, lowStart = 0, lowEnd = 0
  for (const [i, bar] of candles.entries()) {
    if (highStart < highEnd && highs[highStart] <= i - length) highStart++
    if (lowStart < lowEnd && lows[lowStart] <= i - length) lowStart++
    while (highEnd > highStart && candles[highs[highEnd - 1]].high <= bar.high) highEnd--
    while (lowEnd > lowStart && candles[lows[lowEnd - 1]].low >= bar.low) lowEnd--
    highs[highEnd++] = i
    lows[lowEnd++] = i
    if (i < length - 1) continue
    const high = candles[highs[highStart]].high
    const low = candles[lows[lowStart]].low
    const close = bar.close
    if (high > low) rsv = 100 * ((close - low) / (high - low))
    k += (rsv - k) / kLength
    d += (k - d) / dLength
    kValues[i] = k
    dValues[i] = d
    jValues[i] = 3 * k - 2 * d
  }
  return [line('K', kValues, '#f2bd64'), line('D', dValues, '#6799ff'), line('J', jValues, '#c28af2')]
}

function macdPlots(values, { fastLength, slowLength, signalLength, maType, signalType }, candles) {
  const fast = movingAverage(maType, values, fastLength, candles)
  const slow = movingAverage(maType, values, slowLength, candles)
  const dif = fast.map((value, i) => value === null || slow[i] === null ? null : value - slow[i])
  const start = maType === 'SMA' ? Math.max(fastLength, slowLength) - 1 : 0
  const dea = movingAverage(signalType, dif, signalLength, candles, start)
  const histogram = dif.map((value, i) => dea[i] === null ? null : value - dea[i])
  const colors = histogram.map((value, i) => {
    if (value === null) return null
    const rising = histogram[i - 1] != null && value > histogram[i - 1]
    if (value >= 0) return rising ? '#26a69a' : '#b2dfdb'
    return rising ? '#ffcdd2' : '#ff5252'
  })
  return [
    { title: '柱状图', type: 'histogram', values: histogram, colors, color: '#26a69a' },
    line('DIF', dif, '#4385ff'), line('DEA', dea, '#ff8c38'),
  ]
}

function settings(kind, params) {
  const definition = builtinCatalog.find(item => item.id === kind)
  if (!definition) throw new RangeError(`未知内置指标 ${kind}`)
  const p = {}
  for (const input of definition.inputs) {
    const value = params?.[input.id] ?? input.default
    if (input.options) p[input.id] = input.options.includes(value) ? value : input.default
    else if (input.type === 'bool') p[input.id] = value === true || value === 'true' || value === 1
    else p[input.id] = numeric(value, input)
  }
  return { definition, p }
}

// Number of candles through the selected bar. For recursive averages this is
// a warm-up target, not a guarantee of convergence to the full-history value.
export function builtinHistory(studies) {
  let required = 1
  for (const { kind, visible, builtin, params } of studies) {
    if (kind !== 'builtin' || visible === false) continue
    const { p } = settings(builtin, params)
    let count
    if (builtin === 'volume') count = p.showMA ? p.maLength : 1
    else if (builtin === 'macd') count = Math.max(p.fastLength, p.slowLength) + p.signalLength - 1
    else if (builtin === 'rsi') count = p.length + (p.smoothingType === 'None' ? 1 : p.smoothingLength)
    else count = p.length + Math.max(0, p.offset ?? 0)
    required = Math.max(required, count)
  }
  return required
}

export function computeBuiltin(kind, params = {}, candles = []) {
  const { definition, p } = settings(kind, params)
  const study = { title: definition.name, overlay: kind === 'boll', plots: [], fills: [], markers: [] }
  if (kind === 'volume') {
    const values = candles.map(c => c.volume)
    const colors = candles.map((c, i) => {
      const reference = p.usePreviousClose && i > 0 ? candles[i - 1].close : c.open
      return c.close >= reference ? UP : DOWN
    })
    study.plots.push({ title: 'VOL', type: 'histogram', values, color: UP, colors })
    if (p.showMA) {
      const mean = movingAverage('SMA', values, p.maLength, candles)
      study.plots.push(line(`MA ${p.maLength}`, mean, '#e5ad60'))
    }
    return study
  }
  if (kind === 'kdj') {
    study.title = `KDJ (${p.length}, ${p.kLength}, ${p.dLength})`
    study.precision = 2
    study.plots = kdjPlots(candles, p)
    study.levels = [20, 80].map(value => ({ value, color: '#51576a', title: String(value) }))
    return study
  }
  const values = candles.map(sources[p.source])
  if (kind === 'ma' || kind === 'ema') {
    const type = kind === 'ma' ? 'SMA' : 'EMA'
    study.title = `${definition.name} (${p.length}, ${p.source}${p.offset ? ', ' + p.offset : ''})`
    study.overlay = true
    study.offset = p.offset
    study.plots = [line(type, movingAverage(type, values, p.length, candles), kind === 'ma' ? '#57b8ff' : '#f3a74b')]
    return study
  }
  if (kind === 'macd') {
    study.title = `MACD (${p.fastLength}, ${p.slowLength}, ${p.signalLength})`
    study.format = 'price'
    study.plots = macdPlots(values, p, candles)
    study.levels = [{ value: 0, color: '#51576a', title: '0' }]
    return study
  }
  if (kind === 'rsi') {
    if (p.oversold >= p.overbought) throw new RangeError('RSI 超买线必须高于超卖线')
    study.title = `RSI (${p.length})`
    study.precision = 2
    const raw = rsi(values, p.length)
    study.plots.push(line('RSI', raw, '#b99af7'))
    if (p.smoothingType !== 'None') {
      const smooth = movingAverage(p.smoothingType, raw, p.smoothingLength, candles, p.length)
      study.plots.push(line(`${p.smoothingType} ${p.smoothingLength}`, smooth, '#e5ad60'))
    }
    study.levels = [p.oversold, 50, p.overbought].map(value => ({ value, color: '#51576a', title: String(value) }))
    return study
  }
  const mid = p.basisType === 'SMA' ? Array(values.length).fill(null) : movingAverage(p.basisType, values, p.length, candles)
  const upper = Array(values.length).fill(null)
  const lower = upper.slice()
  rolling(values, p.length, (i, m, sd) => {
    if (p.basisType === 'SMA') mid[i] = m
    if (mid[i] === null) return
    upper[i] = mid[i] + p.mult * sd
    lower[i] = mid[i] - p.mult * sd
  })
  study.title = `BOLL (${p.basisType}, ${p.length}, ${p.mult}${p.offset ? ', ' + (p.offset > 0 ? '+' : '') + p.offset : ''})`
  study.offset = p.offset
  study.plots = [line('Basis', mid, '#e5ad60'), line('Upper', upper, '#729eff'), line('Lower', lower, '#729eff')]
  study.fills.push({ from: 1, to: 2, color: 'rgba(95,140,245,0.11)' })
  return study
}
