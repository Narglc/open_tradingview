import { createNW } from './nadaraya.js'
import { createRequest } from './security.js'
import { prepare } from './program.js'
import { comparisonValue, constants, sources, marketValue, ta, withTransparency } from './builtins.js'
import { draw, inputValue } from './output.js'

const drawing = new Set([
  'indicator',
  'study',
  'plot',
  'plotshape',
  'fill',
  'hline',
  'alertcondition',
  'barcolor',
])
const number = (x) => {
  if (typeof x !== 'number') throw Error('需要数值表达式')
  return x
}
const numeric = (x) => (Number.isFinite(x) ? x : null)
const frame = () => ({ values: new Map(), history: new Map(), calls: new Map(), types: new Map() })
const comparisons = new Set(['==', '!=', '<', '<=', '>', '>='])

function binary(op, a, b) {
  if (op === 'and')
    return a === false || b === false ? false : a == null || b == null ? null : Boolean(a && b)
  if (op === 'or') return a || b ? true : a == null || b == null ? null : false
  if (a == null || b == null) return null
  if (comparisons.has(op)) {
    a = comparisonValue(a)
    b = comparisonValue(b)
  }
  switch (op) {
    case '==':
      return a === b
    case '!=':
      return a !== b
    case '>':
      return a > b
    case '<':
      return a < b
    case '>=':
      return a >= b
    case '<=':
      return a <= b
    case '+':
      if (typeof a === 'string' && typeof b === 'string') {
        if (a.length + b.length > 16000) throw Error('字符串长度超限')
        return a + b
      }
      return numeric(number(a) + number(b))
    case '-':
      return numeric(number(a) - number(b))
    case '*':
      return numeric(number(a) * number(b))
    case '/':
      return b === 0 ? null : numeric(number(a) / number(b))
    case '%':
      return b === 0 ? null : numeric(number(a) % number(b))
  }
}

function timeframe(interval, version) {
  const s = String(interval)
  if (/^\d+$/.test(s)) return s
  const m = s.match(/^(\d+)([smhdwMDWH])$/)
  if (!m) throw Error('不支持的图表周期 ' + s)
  const [, n, u] = m
  if (u === 'm') return n
  if (u === 'h' || u === 'H') return String(Number(n) * 60)
  return (version < 6 && n === '1' && ['d', 'D', 'w', 'W', 'M'].includes(u) ? '' : n) + u.toUpperCase()
}

export function interpret(source, candles, params = {}, context = {}) {
  const p = prepare(source)
  if (!Array.isArray(candles) || candles.length > 50000) throw Error('每次最多处理 50000 根蜡烛')
  for (const [i, b] of candles.entries()) {
    if (
      !b ||
      !Number.isSafeInteger(b.time) ||
      !['open', 'high', 'low', 'close', 'volume'].every((k) => Number.isFinite(b[k])) ||
      (i > 0 && b.time <= candles[i - 1].time)
    )
      throw Error(`第 ${i + 1} 根蜡烛无效，时间必须严格递增`)
  }
  for (const key of Object.keys(params)) if (!p.inputIds.has(key)) throw Error('未知输入参数 ' + key)
  const budget = { operations: 0, history: 0, frames: 1, requests: 0, cache: new Map() }
  return evaluate(p, candles, params, context, budget)
}

function evaluate(p, candles, params, context, budget, remote = false) {
  const result = { title: '', overlay: false, inputs: [], plots: [], fills: [], markers: [], levels: [] }
  const global = frame(),
    active = new Set(),
    inputs = new Map()
  const symbol = context.symbol ?? 'BTC',
    exchange = context.exchange ?? 'OKX'
  const info = new Map([
    ['syminfo.ticker', symbol],
    ['syminfo.prefix', exchange],
    ['syminfo.tickerid', exchange + ':' + symbol],
    ['timeframe.period', timeframe(context.interval ?? '5m', p.version)],
  ])
  if (p.version < 6)
    for (const [key, value] of [
      ['color.red', '#FF5252'],
      ['color.teal', '#00897B'],
      ['color.yellow', '#FFEB3B'],
    ])
      info.set(key, value)
  let i = 0, line = 1
  const charge = (amount = 1) => {
    budget.operations += amount
    if (budget.operations > 30000000) throw Error('Pine 运算量超限，请缩短历史或周期')
  }
  function reserveHistory(size) {
    budget.history += size
    if (budget.history > 1000000) throw Error('历史缓存超限')
  }
  function newWindow(size) {
    reserveHistory(size)
    return []
  }
  const bool = (x) => {
    if (x == null) return p.version === 6 ? false : null
    if (typeof x === 'boolean') return x
    if (typeof x === 'number' && p.version < 6) return x !== 0
    throw Error('条件表达式需要 bool')
  }
  function past(f, key, offset, current) {
    if (!offset) return current
    const h = f.history.get(key)
    if (h && h.count >= offset) return h.data[(h.count - offset) % h.data.length]
    return p.version === 6 && typeof current === 'boolean' ? false : null
  }
  function remember(f, key, size, value) {
    if (!size) return
    let h = f.history.get(key)
    if (!h) {
      reserveHistory(size)
      h = { data: Array(size), count: 0 }
      f.history.set(key, h)
    }
    h.data[h.count++ % size] = value
  }
  function read(name, f, offset = 0) {
    const owner = f.values.has(name) ? f : global.values.has(name) ? global : null
    if (owner) return past(owner, name, offset, owner.values.get(name))
    const b = candles[i - offset]
    if (sources.includes(name)) return b ? marketValue(b, name) : null
    if (name === 'bar_index') return i >= offset ? i - offset : null
    if (name === 'time') return b ? b.time * 1000 : null
    if (offset > i) return null
    if (info.has(name)) return info.get(name)
    if (constants.has(name)) return constants.get(name)
    throw Error('变量尚未初始化 ' + name)
  }
  function commit(f) {
    for (const [name, value] of f.values) remember(f, name, p.offsets.get(name), value)
  }
  function expr(n, f) {
    charge()
    switch (n.kind) {
      case 'literal':
        return n.value
      case 'name':
        return read(n.name, f)
      case 'history': {
        if (n.a.kind === 'name') return read(n.a.name, f, n.offset)
        // Evaluate once on the current bar, even while the requested history is empty.
        const current = expr(n.a, f)
        if (Array.isArray(current)) throw Error('元组需要先解包再引用历史')
        const value = past(f, n, n.offset, current)
        remember(f, n, n.offset, current)
        return value
      }
      case 'tuple':
        return n.items.map((k) => expr(k, f))
      case 'choose':
        return bool(expr(n.test, f)) ? expr(n.yes, f) : expr(n.no, f)
      case 'unary': {
        const a = expr(n.a, f)
        if (n.op === 'not') {
          const v = bool(a)
          return v === null ? null : !v
        }
        return a == null ? null : n.op === '-' ? -number(a) : number(a)
      }
      case 'binary': {
        let a = expr(n.a, f)
        if (n.op === 'or' || n.op === 'and') {
          a = bool(a)
          if (p.version === 6 && ((n.op === 'and' && !a) || (n.op === 'or' && a))) return a
          return binary(n.op, a, bool(expr(n.b, f)))
        }
        const value = binary(n.op, a, expr(n.b, f))
        if (value !== null && n.op === '/' && n.constType === 'int') return Math.trunc(value)
        if (value == null && p.version === 6 && comparisons.has(n.op))
          return false
        return value
      }
      case 'call':
        return call(n, f)
    }
  }
  function call(n, f) {
    let state = f.calls.get(n)
    if (!state) {
      state = {}
      f.calls.set(n, state)
    }
    const name = n.name
    let field = inputs.get(n)
    if (field) return field.type === 'source' ? read(field.value, global) : field.value
    const v = Object.create(null)
    for (const [key, arg] of n.named) {
      if (n.request && key === 'expression') continue
      v[key] = expr(arg, f)
    }
    if (n.request) {
      if (remote) throw Error('不支持嵌套 request.security')
      if (!state.project) {
        if (++budget.requests > 40) throw Error('每个脚本最多使用 40 个跨周期请求')
        state.project = createRequest(n, v, {
          program: p, candles, info, line, charge, cache: budget.cache, asOf: context.asOf,
          evaluate: (body, bars, interval) =>
            evaluate({ ...p, body }, bars, params, { ...context, interval }, budget, true),
        })
      }
      return state.project(i, v)
    }
    if (n.id) {
      field = inputValue(n, v, params, result.inputs)
      inputs.set(n, field)
      return field.type === 'source' ? read(field.value, global) : field.value
    }
    const fn = p.functions.get(name)
    if (fn) {
      if (active.has(fn) || active.size >= 32) throw Error('不支持递归或超过 32 层的函数调用')
      if (!state.frame) {
        if (++budget.frames > 4000) throw Error('函数调用点过多')
        state.frame = frame()
      }
      active.add(fn)
      for (const param of fn.params) state.frame.values.set(param, v[param])
      const callLine = line
      const value = block(fn.body, state.frame)
      commit(state.frame)
      active.delete(fn)
      line = callLine
      return value
    }
    if (name === 'oc.nw') {
      if (remote) throw Error('oc.nw 仅支持当前图表周期')
      if (!state.kernel) {
        state.kernel = createNW(candles, v, charge, reserveHistory)
        result.repainting = Boolean(result.repainting || v.repaint)
      }
      return state.kernel(i, v)
    }
    if (drawing.has(name)) return draw(name, state, v, result, i, candles)
    // prepare() validates the required arguments for each signature, including OHLC-only studies.
    if (name.startsWith('ta.'))
      return ta(name, state, v, candles[i] ?? { high: 0, low: 0 }, candles[i - 1], charge, newWindow)
    switch (name) {
      case 'color.new':
        return withTransparency(v.color, v.transp)
      case 'na':
        return v.x == null
      case 'nz':
        return v.source ?? v.replacement ?? 0
      case 'bool':
        return v.x == null ? (p.version === 6 ? false : null) : Boolean(v.x)
      case 'int':
        return v.x == null ? null : Math.trunc(number(v.x))
      case 'float':
        return v.x == null ? null : number(v.x)
      case 'iff':
        return bool(v.condition) ? v.then : v.else
      case 'math.abs':
        return v.number == null ? null : Math.abs(number(v.number))
      case 'math.max':
        return v.a == null || v.b == null ? null : Math.max(number(v.a), number(v.b))
      case 'math.min':
        return v.a == null || v.b == null ? null : Math.min(number(v.a), number(v.b))
      case 'heikinashi':
        return 'HA:' + v.symbol
      case 'security':
        return candles[i] ? marketValue(candles[i], 'ohlc4') : null
    }
    throw Error('不支持的调用 ' + name)
  }
  function block(body, f) {
    let value = null
    for (const s of body) {
      line = s.line
      if (s.kind === 'function') continue
      if (s.kind === 'if') {
        value = null
        for (const b of s.branches)
          if (!b.test || bool(expr(b.test, f))) {
            value = block(b.body, f)
            break
          }
        continue
      }
      if (s.persistent && f.values.has(s.names[0])) {
        value = f.values.get(s.names[0])
        continue
      }
      value = expr(s.value, f)
      if (s.kind === 'assign') {
        if (s.names.length === 1) {
          const name = s.names[0]
          if (Array.isArray(value)) throw Error('元组需要匹配的多个赋值目标')
          if (name === '_') continue
          if (s.dataType) f.types.set(name, s.dataType)
          const type = f.types.get(name)
          if (value != null && type) {
            const valid =
              type === 'float'
                ? Number.isFinite(value)
                : type === 'int'
                  ? Number.isInteger(value)
                  : type === 'bool'
                    ? typeof value === 'boolean'
                    : type === 'color'
                      ? typeof value === 'string' && /^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(value)
                      : typeof value === 'string'
            if (!valid) throw Error(name + ' 的值与声明类型 ' + type + ' 不符')
          }
          f.values.set(name, value)
        } else {
          if (!Array.isArray(value) || value.length !== s.names.length) throw Error('元组赋值长度不匹配')
          s.names.forEach((name, j) => {
            if (name !== '_') f.values.set(name, value[j])
          })
        }
      }
    }
    return value
  }
  // Each request has its own variables, history and TA state. All evaluators
  // share one budget, and the parent advances this one only at publication.
  if (remote) return index => {
    i = index
    const value = block(p.body, global)
    commit(global)
    return value
  }
  try {
    for (i = 0; i < Math.max(1, candles.length); i++) {
      block(p.body, global)
      commit(global)
      if (i === 0 && (candles.length * result.plots.length > 3000000 || result.plots.length > 128))
        throw Error('绘图数据量超限')
      if (result.markers.length > 150000) throw Error('标记数量超限')
    }
    if (!candles.length) {
      for (const plot of result.plots) plot.values = []
      if (result.barColors) result.barColors = []
    }
    result.markers.sort((a, b) => a.time - b.time)
    return result
  } catch (e) {
    const error = Error(`Pine 第 ${line} 行：${e.message}`)
    // A valid saved timeframe can become invalid when the chart changes.
    // Let settings repair it after reload without exposing partial plot values.
    if (result.inputs.length === p.inputIds.size) error.inputs = result.inputs
    throw error
  }
}
