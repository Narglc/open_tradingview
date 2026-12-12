// Pine expresses intraday timeframes in minutes. These are UTC spot markets,
// so weeks start on Monday and there are no session boundaries or DST shifts.
function period(text) {
  if (typeof text === 'string') {
    if (/^[1-9]\d*$/.test(text) && Number(text) <= 1440) return Number(text) * 60
    if (text === 'D' || text === '1D') return 86400
    if (text === 'W' || text === '1W') return 604800
  }
  throw Error('不支持的请求周期 ' + text + '，请用分钟数（如 60）、D 或 W')
}

function aggregate(candles, step, span, asOf) {
  if (span === step) return candles
  const shift = span === 604800 ? 4 * 86400 : 0
  const output = []
  let bucket
  for (const [i, c] of candles.entries()) {
    if (c.time % step) throw Error('跨周期计算要求 K 线开盘时间与 UTC 周期对齐')
    const first = Math.floor((c.time - shift) / span) * span + shift
    if (c.confirm === '0' || (i === candles.length - 1 && c.confirm !== '1' && asOf < c.time + step)) {
      bucket = null
      continue
    }
    if (c.time === first) {
      bucket = { time: first, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }
    } else if (bucket?.time === first && candles[i-1].time + step === c.time) {
      bucket.high = Math.max(bucket.high, c.high)
      bucket.low = Math.min(bucket.low, c.low)
      bucket.close = c.close
      bucket.volume += c.volume
    } else bucket = null
    if (bucket && c.time + step === first + span) output.push(bucket)
  }
  return output
}

// Re-evaluate just the assignments consumed by the requested expression in
// their original order. Reading a calculated chart variable here would apply
// its moving average or history offset at the wrong frequency.
function dependencies(program, expression) {
  const assignments = new Map()
  const selected = new Set(), mutable = new Set(), seen = new Set()
  function scan(statements) {
    for (const stmt of statements) {
      if (stmt.kind === 'assign') {
        for (const name of stmt.names) {
          if (stmt.update || stmt.persistent) mutable.add(name)
          else assignments.set(name, stmt)
        }
      }
      for (const branch of stmt.branches ?? []) scan(branch.body)
    }
  }
  scan(program.body)
  function walkFunction(body, locals) {
    for (const stmt of body) {
      if (stmt.value) walk(stmt.value, locals)
      for (const name of stmt.names ?? []) locals.add(name)
      for (const branch of stmt.branches ?? []) {
        if (branch.test) walk(branch.test, locals)
        walkFunction(branch.body, new Set(locals))
      }
    }
  }
  function walk(node, locals) {
    if (node.kind === 'name' && !locals?.has(node.name)) {
      if (mutable.has(node.name)) throw Error('跨周期表达式不能引用可变的全局变量 ' + node.name)
      const stmt = assignments.get(node.name)
      if (stmt && !selected.has(stmt)) {
        selected.add(stmt)
        walk(stmt.value)
      }
    }
    if (node.kind === 'call') {
      if (node.request || node.name === 'security') throw Error('不支持嵌套 request.security')
      if (['plot', 'plotshape', 'fill', 'hline', 'barcolor', 'indicator', 'study', 'alertcondition'].includes(node.name))
        throw Error('跨周期表达式不能引用绘图结果')
      for (const arg of node.named.values()) walk(arg, locals)
      const fn = program.functions.get(node.name)
      if (fn && !seen.has(fn)) {
        seen.add(fn)
        walkFunction(fn.body, new Set(fn.params))
      }
    }
    for (const key of ['a','b','test','yes','no']) if (node[key]) walk(node[key], locals)
    for (const item of node.items ?? []) walk(item, locals)
  }
  walk(expression)
  return program.body.filter(s => selected.has(s))
}

// With lookahead_on, the previous closed bar can be published at the next
// open. Remove one explicit offset and delay publication instead of reading
// any value (including the open) from a future higher-timeframe bar.
function previous(node) {
  if (node.kind === 'tuple') return { ...node, items: node.items.map(previous) }
  if (node.kind !== 'history' || node.offset < 1)
    throw Error('lookahead_on 需要明确引用上一根已收盘值，例如 close[1]，以免前视')
  return node.offset === 1 ? node.a : { ...node, offset: node.offset - 1 }
}

export function createRequest(node, values, env) {
  const { program, candles, info, asOf, cache, evaluate, charge, line } = env
  const ticker = info.get('syminfo.ticker')
  const exchange = info.get('syminfo.prefix')
  const pair = ticker.endsWith('USDT') ? ticker : ticker + 'USDT'
  if (!['', ticker, exchange + ':' + ticker, pair, exchange + ':' + pair].includes(values.symbol))
    throw Error('request.security 目前仅支持当前交易所的同一币对')
  const base = info.get('timeframe.period')
  const tf = values.timeframe === '' ? base : values.timeframe
  const step = period(base), span = period(tf)
  if (span < step) throw Error('请求周期不能小于主图周期，请提高参考周期或切换主图')
  if (span % step) throw Error('请求周期必须是主图周期的整数倍')
  const { gaps = 'barmerge.gaps_off', lookahead = 'barmerge.lookahead_off' } = values
  const legacy = node.name === 'security' && program.version === 4
  if (!['barmerge.gaps_off','barmerge.gaps_on'].includes(gaps) && !(legacy && typeof gaps === 'boolean'))
    throw Error('gaps 应为 barmerge.gaps_off 或 barmerge.gaps_on')
  if (!['barmerge.lookahead_off','barmerge.lookahead_on'].includes(lookahead) && !(legacy && typeof lookahead === 'boolean'))
    throw Error('lookahead 参数无效')
  const sparse = gaps === 'barmerge.gaps_on' || gaps === true
  const atOpen = span > step && (lookahead === 'barmerge.lookahead_on' || lookahead === true)
  const raw = node.named.get('expression')
  const expression = atOpen ? previous(raw) : raw
  const body = dependencies(program, expression)
  body.push({ kind: 'expr', value: expression, line })
  if (!cache.has(span)) {
    charge(candles.length)
    cache.set(span, aggregate(candles, step, span, asOf))
  }
  const remote = cache.get(span)
  const evaluateBar = evaluate(body, remote, span === 604800 ? '1w' : /D$/.test(tf) ? '1d' : String(span / 60))
  const empty = node.width > 1 ? Array(node.width).fill(null) : null
  let cursor = 0, last = empty, published = -1
  return (i, params) => {
    if (values.symbol !== params.symbol || values.timeframe !== params.timeframe ||
        values.gaps !== params.gaps || values.lookahead !== params.lookahead)
      throw Error('暂不支持动态变化的 request.security 品种、周期或合并参数')
    if (!candles[i]) return empty
    const cutoff = candles[i].time + (atOpen ? 0 : step)
    while (cursor < remote.length && remote[cursor].time + span <= cutoff) {
      published = remote[cursor].time + span
      last = evaluateBar(cursor++)
    }
    return sparse && published !== cutoff ? empty : last
  }
}
