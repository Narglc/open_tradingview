import { seconds } from './periods.js'

export const alertsKey = 'openchart.alerts.v1'
export const conditions = { up: '上穿', down: '下穿', both: '双向穿越' }
export const frequencies = { live: '实时', close: '收盘确认' }
const historyLimit = 100
const finite = Number.isFinite
const sameMarket = (a, b) => a && b && a.symbol === b.symbol && a.exchange === b.exchange && a.interval === b.interval

export function describe(rule, direction = rule.condition) {
  const target = finite(rule.right) ? String(rule.right) : rule.right.label
  return [rule.left.label, conditions[direction], target].join(' ')
}

function validRef(ref) {
  return typeof ref?.key === 'string' && typeof ref.label === 'string' && typeof ref.signature === 'string'
}

function validRule(r) {
  return typeof r?.id === 'string' && typeof r.exchange === 'string' && typeof r.symbol === 'string' &&
    Object.hasOwn(seconds, r.interval) && Object.hasOwn(conditions, r.condition) &&
    Object.hasOwn(frequencies, r.frequency) && validRef(r.left) && (finite(r.right) || validRef(r.right))
}

// OKX omits the flag for most closed bars. Use the observation time, never the browser clock.
function readFrame(frame, studies) {
  const { symbol, interval, exchange, candles, mode } = frame
  const end = candles.length - 1
  const tail = candles[end]
  const asOf = frame.candlesAsOf ?? frame.asOf
  const closed = bar => String(bar.confirm) === '1' ||
    (bar.confirm == null && (bar !== tail || asOf >= bar.time + seconds[interval]))
  const index = closed(tail) ? end : end - 1
  const last = candles[index] && closed(candles[index]) ? candles[index] : null
  const market = { symbol, interval, exchange, mode, asOf, live: tail.time, close: last?.time }
  const sources = new Map()
  sources.set('price', {
    key: 'price', label: '价格', signature: 'price', live: tail.close, close: last?.close,
  })
  const groups = new Map()
  for (const study of studies) {
    const offset = study.offset ?? 0
    if (!study.id || !Number.isInteger(offset)) continue
    for (const [i, plot] of (study.plots ?? []).entries()) {
      const mode = study.repainting == null ? '' : study.repainting ? ' · 重绘' : ' · 非重绘'
      const name = (study.title || '未命名指标') + mode
      const title = plot.title || '曲线 ' + (i + 1)
      const key = JSON.stringify([study.id, i])
      const signature = JSON.stringify([name, title, i, offset])
      const label = name + ' · ' + title
      const group = groups.get(label) ?? []
      const aligned = plot.values?.length === candles.length && offset >= 0
      const source = {
        key, signature, label,
        live: aligned ? plot.values[end - offset] : null,
        close: aligned && last ? plot.values[index - offset] : null,
        disabled: offset < 0,
      }
      group.push(source)
      groups.set(label, group)
      sources.set(key, source)
    }
  }
  for (const group of groups.values()) {
    group.forEach((source, i) => {
      source.unique = group.length === 1
      if (!source.unique) source.label += ' #' + (i + 1)
    })
  }
  return { market, sources }
}

export function createAlertBook(storage, currentWorkspace = () => 'default') {
  // Curves with the same title in two workspaces can have different source
  // code or parameters. Pre-workspace indicator rules belong to the default.
  function inScope(rule) {
    return (rule.left.key === 'price' && finite(rule.right)) ||
      (rule.workspaceId ?? 'default') === currentWorkspace()
  }
  const samples = new Map()
  const pending = new Set()
  const book = {
    rules: [], history: [], market: null, sources: new Map(), warning: '',
    add, toggle, remove, update, status, restore,
  }
  function restore() {
    try {
      const saved = JSON.parse((storage ?? localStorage).getItem(alertsKey) || '{}')
      book.rules = Array.isArray(saved.rules) ? saved.rules.filter(validRule) : []
      book.history = Array.isArray(saved.history) ? saved.history.filter(e =>
        typeof e?.description === 'string' && finite(e.at) && finite(e.time) &&
        finite(e.left) && finite(e.right) && Math.abs(e.at) < 8.64e15 && Math.abs(e.time) < 8.64e12,
      ).slice(0, historyLimit) : []
      samples.clear()
      pending.clear()
      for (const rule of book.rules) {
        if (rule.left.unique || rule.right.unique) pending.add(rule.id)
      }
    } catch {
      book.warning = '无法读取本地提醒，请检查浏览器存储。'
    }
  }
  function save() {
    try {
      const { rules, history } = book
      const target = storage ?? localStorage
      target.setItem(alertsKey, JSON.stringify({ rules, history }))
      book.warning = ''
    } catch {
      book.warning = '无法保存到本机，本次更改仅在当前页面有效。'
    }
  }
  function reference(key) {
    if (finite(key)) return key
    const source = book.sources.get(key)
    if (!source || source.disabled) throw Error('请选择可用曲线或输入有效阈值')
    const { signature, label, unique } = source
    return { key, signature, label, unique }
  }
  function add({ left, right, condition, frequency }) {
    if (!book.market) throw Error('请等待行情加载')
    if (left === right) throw Error('请选择两条不同的曲线')
    const { symbol, interval, exchange } = book.market
    const rule = {
      id: globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random(),
      symbol, interval, exchange, condition, frequency, paused: false,
      left: reference(left), right: reference(right),
    }
    if (left !== 'price' || !finite(right)) rule.workspaceId = currentWorkspace()
    if (!validRule(rule)) throw Error('提醒条件无效')
    if (book.rules.some(r => inScope(r) && sameMarket(r, rule) && r.condition === condition && r.frequency === frequency &&
      r.left.key === left && r.left.signature === rule.left.signature &&
      (finite(right) ? right === r.right : r.right.key === right && r.right.signature === rule.right.signature)))
      throw Error('该提醒已存在')
    book.rules.unshift(rule)
    observe(rule)
    save()
  }
  function toggle(id) {
    const rule = book.rules.find(r => r.id === id)
    if (!rule) return
    samples.delete(id)
    rule.paused = !rule.paused
    observe(rule)
    save()
  }
  function remove(id) {
    book.rules = book.rules.filter(r => r.id !== id)
    pending.delete(id)
    samples.delete(id)
    save()
  }

  // Unsaved default studies receive fresh IDs on reload. Never replace a line lost mid-session.
  function rebind(rule) {
    // The first live draw may contain only prices until the Pine worker resolves.
    if (book.sources.size === 1) return
    for (const ref of [rule.left, rule.right]) {
      if (finite(ref) || book.sources.has(ref.key) || !ref.unique) continue
      const match = [...book.sources.values()].find(s => s.unique && s.signature === ref.signature)
      if (match) ref.key = match.key
    }
    pending.delete(rule.id)
  }
  function source(ref) {
    const item = book.sources.get(ref.key)
    return item?.signature === ref.signature && !item.disabled ? item : null
  }
  function status(rule) {
    if (rule.paused) return '已暂停'
    if (!inScope(rule)) return '等待切回工作区'
    if (!sameMarket(rule, book.market)) return '等待切回'
    if (!source(rule.left) || (!finite(rule.right) && !source(rule.right))) return '曲线不可用'
    if (book.market.mode !== 'live') return '等待实时行情'
    return samples.has(rule.id) ? '监测中' : '等待读数'
  }
  function observe(rule) {
    const { market, history } = book
    const { frequency, id, condition, symbol, interval, exchange } = rule
    const time = market?.[frequency]
    const left = source(rule.left)?.[frequency]
    const right = finite(rule.right) ? rule.right : source(rule.right)?.[frequency]
    if (rule.paused || !inScope(rule) || !sameMarket(rule, market) || market.mode !== 'live' ||
        !finite(time) || !finite(left) || !finite(right)) {
      samples.delete(id)
      return
    }
    const prev = samples.get(id)
    if (prev && (time < prev.time || (time === prev.time && frequency === 'close'))) return
    samples.set(id, { time, left, right })
    if (!prev || time - prev.time > seconds[interval] || time <= (rule.lastFired ?? -Infinity)) return
    const up = prev.left <= prev.right && left > right
    const down = prev.left >= prev.right && left < right
    const direction = up ? 'up' : down ? 'down' : null
    if (!direction || (condition !== 'both' && condition !== direction)) return
    rule.lastFired = time
    const event = {
      id, time, at: Date.now(), symbol, interval, exchange, direction, frequency,
      left, right, description: describe(rule, direction),
    }
    history.unshift(event)
    if (history.length > historyLimit) history.length = historyLimit
    return event
  }
  function update(frame, studies = []) {
    if (frame?.historical) return []
    if (!frame?.candles?.length || !Object.hasOwn(seconds, frame.interval)) {
      book.market = null
      book.sources.clear()
      samples.clear()
      return []
    }
    const next = readFrame(frame, studies)
    const { market } = next
    const old = book.market
    if (sameMarket(old, market) && old.mode === 'live' && market.mode === 'live' &&
        (market.live < old.live || market.asOf < old.asOf)) return []
    Object.assign(book, next)
    const events = []
    for (const rule of book.rules) {
      if (pending.has(rule.id) && inScope(rule) && sameMarket(rule, market) && market.mode === 'live')
        rebind(rule)
      const event = observe(rule)
      if (event) events.push(event)
    }
    if (events.length) save()
    return events
  }
  restore()
  return book
}
