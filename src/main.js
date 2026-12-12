import './terminal.css'
import './dialogs.css'
import './inspector.css'
import { createTerminalChart } from './chart/index.js'
import { builtinCatalog, builtinHistory, computeBuiltin } from './chart/builtins.js'
import { pineExamples, runPine } from './pine/index.js'
import { createDialogs } from './dialogs.js'
import { createInspector } from './inspector.js'
import { styledPlots } from './study-style.js'
import { barTime, createHistoryView } from './history.js'
import { createTemplateLibrary, snapshotStudies } from './templates.js'
import { $, assets, coin, el, icon, intervals, notify, percentage, periodName, price, volume } from './ui.js'

const key = 'openchart.workspace.v1'
const uid = () =>
  globalThis.crypto?.randomUUID?.() || 'study-' + Date.now() + '-' + Math.random().toString(36).slice(2)
const builtins = new Map(builtinCatalog.map((item) => [item.id, item]))
const exampleById = new Map(pineExamples.map((item) => [item.id, item]))
const makeBuiltin = (id) => ({
  id: uid(),
  kind: 'builtin',
  builtin: id,
  name: builtins.get(id).name,
  params: {},
  visible: true,
})
const makeExample = (item) => ({
  id: uid(),
  kind: 'pine',
  name: item.name,
  source: item.source,
  exampleId: item.id,
  params: {},
  visible: true,
})
const validStudy = s => s && (s.kind === 'pine'
  ? typeof s.source === 'string'
  : s.kind === 'builtin' && builtins.has(s.builtin))
const templates = createTemplateLibrary([
  { id: 'momentum', name: '短线动量', studies: ['volume', 'kdj', 'macd'].map(makeBuiltin) },
  { id: 'bands', name: '布林通道', studies: ['boll', 'volume', 'rsi'].map(makeBuiltin) },
  { id: 'community', name: '社区信号', studies: [
    { ...makeExample(exampleById.get('range')), candleColor: false },
    makeExample(exampleById.get('qqe')), makeBuiltin('volume'),
  ] },
], validStudy)
function loadWorkspace() {
  let value
  try {
    value = JSON.parse(localStorage.getItem(key))
  } catch {
    /* Start with the default workspace. */
  }
  const ids = new Set()
  const studies = Array.isArray(value?.studies) ? value.studies.filter(validStudy).map(study => {
    if (typeof study.id !== 'string' || !study.id || ids.has(study.id)) study.id = uid()
    ids.add(study.id)
    return study
  }) : null
  const firstExample = exampleById.get('range') || pineExamples[0]
  return {
    symbol: Object.hasOwn(assets, value?.symbol) ? value.symbol : 'BTC',
    interval: Object.hasOwn(intervals, value?.interval) ? value.interval : '5m',
    mode: ['candles', 'line', 'area', 'bars'].includes(value?.mode) ? value.mode : 'candles',
    detailTab: value?.detailTab === 'quote' ? 'quote' : 'readings',
    previousStudies: Array.isArray(value?.previousStudies) && value.previousStudies.every(validStudy)
      ? value.previousStudies : null,
    favorites: Array.isArray(value?.favorites)
      ? [...new Set(value.favorites.filter((s) => Object.hasOwn(assets, s)))]
      : Object.keys(assets),
    studies: studies ?? [
      makeBuiltin('boll'),
      ...(firstExample ? [{ ...makeExample(firstExample), id: 'initial-range', candleColor: false }] : []),
      makeBuiltin('volume'),
      makeBuiltin('rsi'),
    ],
  }
}
const workspace = loadWorkspace()
function persist() {
  try {
    localStorage.setItem(key, JSON.stringify(workspace))
    $('save-state').lastChild.textContent = '已保存到本机'
  } catch {
    $('save-state').lastChild.textContent = '仅本次会话'
    notify('当前浏览器无法保存工作区')
  }
}
document.querySelectorAll('[data-icon]').forEach((node) => {
  node.innerHTML = icon(node.dataset.icon)
})

let market = null
let candleRevision = 0
let signature = ''
let paintVersion = 0
let marketVersion = 0
let studyGeneration = 0
let pollTimer, marketController, dialogs
let lastChartKey = ''
const results = new Map()
const errors = new Map()
const pendingEdits = new WeakMap()
const inspector = createInspector($('inspector-panel'), bar => {
  chart.setReadout(bar.time, inspector.pinnedTime === bar.time)
  showOHLC(bar)
})
let drawingState = { canUndo: false, canClear: false }
let renderedFrame = null
let pendingFocus = null
let historyRetry = null
let historicalInstant = null
const historyView = createHistoryView(() => market, async focus => {
  clearRangePreset()
  pendingFocus = focus
  candleRevision++
  if (focus !== null) {
    inspector.clear()
  }
  await redraw()
}, ({ bars, hasEarlier, busy, error, retryDirection }) => {
  historyRetry = retryDirection
  const nav = document.querySelector('.history-nav')
  for (const button of nav.querySelectorAll('button')) button.disabled = !market
  nav.querySelector('[data-act="history-older"]').disabled = !market || !!busy || !hasEarlier
  $('quote-label').hidden = !bars
  $('history-strip').hidden = !bars && !busy && !error && hasEarlier
  $('history-retry').hidden = !retryDirection
  let label = ''
  if (bars) {
    const date = time => new Date(time * 1000).toISOString().slice(0, 10)
    label = '历史浏览 · ' + date(bars[0].time) + ' 至 ' + date(bars.at(-1).time) + ' UTC'
  }
  const status = busy ? '正在读取历史 K 线…' : error || (!hasEarlier ? '已到可用历史起点' : '')
  $('history-state').textContent = status || label
}, () => builtinHistory(workspace.studies))
function chartFrame() {
  return market && historyView.bars ? { ...market, historical: true, candles: historyView.bars } : market
}
let exportReady = false
let exporting = false
const exportButton = document.querySelector('[data-act="export-chart"]')
function updateExportButton() {
  exportButton.disabled = !exportReady || exporting
}
function updateDrawingButtons() {
  document.querySelector('[data-act="undo-drawing"]').disabled = !renderedFrame || !drawingState.canUndo
  document.querySelector('[data-act="clear-drawings"]').disabled = !renderedFrame || !drawingState.canClear
}
const chart = createTerminalChart($('chart-host'), {
  onSettings: (id) => dialogs.settings(id),
  onToggle: toggle,
  onRemove: remove,
  onCrosshair: index => inspector.setHover(index),
  onInspectBar: index => inspector.selectBar(index),
  onHistoryEdge: direction => historyView.extend(direction),
  onDrawingStorageError: () => notify('画线仅在本页保留，浏览器本地存储不可用或已满'),
  onDrawingState(state) {
    drawingState = state
    updateDrawingButtons()
  },
})
const catalog = [
  ...builtinCatalog.map((item) => ({ ...item, group: '内置指标' })),
  ...pineExamples.map((item) => ({
    ...item,
    group: 'Pine 指标',
    description:
      {
        range: '区间过滤通道 · Pine v5 示例',
        ut: 'ATR 跟踪信号 · Pine v4 示例',
        qqe: '双 QQE 动量柱 · Pine v6 示例',
      }[item.id] || item.author,
  })),
]
function studyInputId(study) {
  return study.kind === 'pine' ? study.source : study.builtin
}
async function calculate(study, frame, revision) {
  const saved = results.get(study.id)
  const params = JSON.stringify(study.params || {})
  const input = studyInputId(study)
  if (saved && saved.revision === revision && saved.input === input && saved.params === params)
    return saved.output
  if (study.kind === 'pine') {
    return runPine(study.source, frame.candles, study.params || {}, {
      symbol: frame.symbol, interval: frame.interval, exchange: frame.exchange,
    })
  }
  return computeBuiltin(study.builtin, study.params || {}, frame.candles)
}
function remember(study, revision, output) {
  results.set(study.id, {
    input: studyInputId(study), params: JSON.stringify(study.params || {}), revision, output,
  })
}
function forChart(study, output) {
  return {
    ...output,
    plots: styledPlots(output.plots, study.plotStyles),
    id: study.id,
    visible: study.visible !== false,
    barColors: study.candleColor === false ? undefined : output.barColors,
  }
}
function draw(frame, studies) {
  inspector.setData(frame, studies)
  chart.setData({
    candles: frame.candles,
    symbol: frame.symbol,
    interval: frame.interval,
    exchange: frame.exchange,
    studies,
    followLatest: !historyView.bars,
  })
  renderedFrame = frame
  if (pendingFocus === 'latest') {
    chart.reset()
    inspector.setHover(null)
  } else if (pendingFocus !== null && chart.focusTime(pendingFocus)) {
    inspector.selectBar(frame.candles.findIndex(bar => bar.time === pendingFocus))
  }
  pendingFocus = null
  chart.setReadout(inspector.selectedBar?.time, inspector.pinnedTime === inspector.selectedBar?.time)
  showOHLC()
  updateDrawingButtons()
}
async function redraw() {
  if (!market) return
  const frame = chartFrame()
  const revision = candleRevision
  const version = ++paintVersion
  exportReady = false
  updateExportButton()
  const specs = [...workspace.studies]
  const jobs = specs.map(s => calculate(s, frame, revision))
  const complete = Promise.allSettled(jobs)
  const chartKey = frame.symbol + ':' + frame.interval
  if (chartKey !== lastChartKey && specs.some(s => s.kind === 'pine')) {
    // Draw candles while the workers run. A bad saved study must not block the chart.
    const initial = await Promise.allSettled(jobs.map((job, i) => specs[i].kind === 'builtin' ? job : null))
    if (version !== paintVersion || revision !== candleRevision) return
    const immediate = initial.flatMap((entry, i) =>
      entry.status === 'fulfilled' && entry.value ? [forChart(specs[i], entry.value)] : [])
    draw(frame, immediate)
    lastChartKey = chartKey
  }
  const output = await complete
  if (version !== paintVersion || revision !== candleRevision) return
  const studies = []
  for (const [index, entry] of output.entries()) {
    const spec = specs[index]
    if (entry.status === 'fulfilled') {
      errors.delete(spec.id)
      remember(spec, revision, entry.value)
      studies.push(forChart(spec, entry.value))
    } else {
      const message = entry.reason?.message || '指标计算失败'
      if (errors.get(spec.id) !== message) notify(spec.name + ' · ' + message)
      errors.set(spec.id, message)
    }
  }
  draw(frame, studies)
  lastChartKey = chartKey
  const failed = specs.filter(s => s.visible !== false && errors.has(s.id))
  const warning = $('study-errors')
  warning.hidden = !failed.length
  warning.textContent = failed.length + ' 个指标异常 · 查看'
  exportReady = !failed.length
  exportButton.title = exportReady ? '导出图表 PNG' : '可见指标计算失败，请调整、隐藏或移除后再导出'
  updateExportButton()
  document.body.dataset.ready = 'true'
}
function requireMarket() {
  if (!market) throw Error('行情尚在加载，请稍后重试')
  return chartFrame()
}
// An edit can outlive its dialog, and a fresh set of candles can arrive while
// Pine is running. Only commit results for the still-current action and frame.
async function commitStudies(specs, commit, isCurrent = () => true) {
  const generation = studyGeneration
  const selectedMarket = marketVersion
  for (let attempt = 0; attempt < 3; attempt++) {
    const frame = requireMarket()
    const revision = candleRevision
    const checks = await Promise.allSettled(specs.map(s => calculate(s, frame, revision)))
    if (generation !== studyGeneration || selectedMarket !== marketVersion || !isCurrent())
      throw Error('图表已更改，请重新选择指标')
    if (revision !== candleRevision) continue
    for (const [i, check] of checks.entries()) {
      if (check.status === 'rejected') {
        const message = check.reason?.message || '指标计算失败'
        throw Error(specs.length === 1 ? message : (specs[i].name || 'Pine') + ' · ' + message)
      }
    }
    const outputs = checks.map(check => check.value)
    commit(outputs)
    specs.forEach((s, i) => remember(s, revision, outputs[i]))
    persist()
    await redraw()
    return
  }
  throw Error('计算期间行情已多次更新，请重试')
}
function beginEdit(study) {
  if (!study) return
  const token = Symbol()
  pendingEdits.set(study, token)
  return () => pendingEdits.get(study) === token && workspace.studies.includes(study)
}
async function add(item) {
  if (item.group === 'Pine 指标') return savePine(item.source, null, item.id)
  const study = makeBuiltin(item.id)
  workspace.studies.push(study)
  persist()
  await redraw()
  notify('已添加 ' + study.name)
}
function compatibleInputs(previous, next, params) {
  const saved = new Map(previous.map(def => [def.id, def]))
  const kept = {}
  for (const def of next) {
    const old = saved.get(def.id)
    if (!old || old.type !== def.type || !Object.hasOwn(params, def.id)) continue
    const value = params[def.id]
    // Let edited defaults take effect on inputs the user hasn't customized.
    if (value === old.default || (def.options && !def.options.includes(value))) continue
    if ((def.min != null && value < def.min) || (def.max != null && value > def.max)) continue
    kept[def.id] = value
  }
  return kept
}
async function savePine(source, id, exampleId, isOpen = () => true) {
  if (!source.trim()) throw Error('请先粘贴 Pine Script 源码')
  const old = workspace.studies.find((item) => item.id === id)
  if (id && !old) throw Error('指标已移除，请重新选择')
  const study = {
    ...old,
    id: old?.id || uid(),
    kind: 'pine',
    source,
    visible: old?.visible ?? true,
    exampleId: exampleId || '',
    params: old?.source === source ? old.params : {},
  }
  const isCurrentEdit = beginEdit(old)
  const previous = results.get(id)?.output
  if (old && previous && old.source !== source && !exampleId && Object.keys(old.params ?? {}).length) {
    // Read the new input declarations in the same bounded worker as the chart.
    const frame = requireMarket()
    const next = await runPine(source, frame.candles.slice(0, 1), {}, {
      symbol: frame.symbol, interval: frame.interval, exchange: frame.exchange,
    })
    if (!isOpen() || !isCurrentEdit()) return
    study.params = compatibleInputs(previous.inputs, next.inputs, old.params)
  }
  await commitStudies([study], ([result]) => {
    study.name = result.title
    if (old) {
      const samePlots = previous?.plots.length === result.plots.length && previous.plots.every((p, i) =>
        p.type === result.plots[i].type && p.title === result.plots[i].title)
      if (!samePlots) delete old.plotStyles
      Object.assign(old, { name: study.name, source, exampleId: study.exampleId, params: study.params })
    } else workspace.studies.push(study)
  }, () => isOpen() && (!old || isCurrentEdit()))
}
async function setParams(id, params, style, isOpen) {
  const study = workspace.studies.find((item) => item.id === id)
  if (!study) throw Error('指标已移除，请重新选择')
  const currentEdit = beginEdit(study)
  await commitStudies([{ ...study, params }], () => {
    study.params = params
    if (typeof style.candleColor === 'boolean') study.candleColor = style.candleColor
    if (style.plotStyles) study.plotStyles = style.plotStyles
    else delete study.plotStyles
  }, () => isOpen() && currentEdit())
}
function toggle(id) {
  const study = workspace.studies.find((item) => item.id === id)
  if (study) {
    study.visible = study.visible === false
    persist()
    redraw()
  }
}
function remove(id) {
  workspace.studies = workspace.studies.filter((item) => item.id !== id)
  results.delete(id)
  errors.delete(id)
  persist()
  redraw()
}
function favorite(symbol) {
  workspace.favorites = workspace.favorites.includes(symbol)
    ? workspace.favorites.filter((s) => s !== symbol)
    : [...workspace.favorites, symbol]
  persist()
  renderWatch()
}
async function applyStudies(specs, restore = false) {
  studyGeneration++
  const before = JSON.stringify(workspace.studies)
  const next = snapshotStudies(specs).map(s => ({ ...s, id: uid() }))
  await commitStudies(next, () => {
    workspace.previousStudies = restore ? null : snapshotStudies(workspace.studies)
    for (const study of workspace.studies) {
      results.delete(study.id)
      errors.delete(study.id)
    }
    workspace.studies = next
  }, () => JSON.stringify(workspace.studies) === before)
}
dialogs = createDialogs({
  workspace,
  catalog,
  examples: pineExamples,
  add,
  savePine,
  setParams,
  toggle,
  remove,
  selectSymbol,
  favorite,
  inputs(id) {
    const spec = workspace.studies.find((s) => s.id === id)
    return spec?.kind === 'builtin' ? builtins.get(spec.builtin).inputs : results.get(id)?.output.inputs || []
  },
  hasBarColors: (id) => !!results.get(id)?.output.barColors?.length,
  plots: id => results.get(id)?.output.plots ?? [],
  studyTitle: id => results.get(id)?.output.title,
  studyError: (id) => errors.get(id),
  viewTime: () => inspector.selectedBar && new Date(inspector.selectedBar.time * 1000).toISOString(),
  locate: (time, onLocated) => historyView.locate(time, () => {
    historicalInstant = time
    onLocated()
  }),
  cancelLocate: historyView.cancelLocate,
  templates,
  applyTemplate: t => applyStudies(t.studies),
  undoTemplate: () => workspace.previousStudies && applyStudies(workspace.previousStudies, true),
  selectTool: setTool,
  getDrawingState: () => renderedFrame ? drawingState : { canUndo: false, canClear: false },
  undoDrawing: () => chart.undoDrawing(),
  clearDrawings: () => { chart.clearDrawings(); setTool('crosshair') },
})

function showOHLC(bar = inspector.selectedBar) {
  const root = $('ohlc')
  root.replaceChildren()
  for (const [label, field] of [
    ['开', 'open'],
    ['高', 'high'],
    ['低', 'low'],
    ['收', 'close'],
  ]) {
    const pair = el('span', '', label)
    pair.append(
      el('b', bar ? (bar.close >= bar.open ? 'up' : 'down') : '', price(bar?.[field], workspace.symbol)),
    )
    root.append(pair)
  }
}
function renderWatch() {
  const root = $('watch-rows')
  root.replaceChildren()
  workspace.favorites.forEach((symbol) => {
    const quote = market?.quotes.find((q) => q.symbol === symbol)
    const row = el('button', 'watch-row' + (workspace.symbol === symbol ? ' is-selected' : ''))
    row.setAttribute('aria-label', '查看 ' + symbol + ' 行情')
    row.setAttribute('aria-pressed', String(workspace.symbol === symbol))
    const asset = el('span', 'row-asset')
    const text = el('span')
    text.append(el('strong', '', symbol), el('small', '', assets[symbol].en))
    asset.append(coin(symbol), text)
    row.append(
      asset,
      el('span', 'watch-num', price(quote?.price, symbol)),
      el('span', 'watch-pct ' + tone(quote?.changePct), percentage(quote?.changePct)),
    )
    row.addEventListener('click', () => selectSymbol(symbol))
    root.append(row)
  })
  if (!workspace.favorites.length) root.append(el('p', 'watch-empty', '点右上角 +，用星标添加自选币种'))
}
function tone(change) {
  return Number.isFinite(change) ? (change >= 0 ? 'up' : 'down') : ''
}
function renderInstrument() {
  const symbol = workspace.symbol
  $('symbol-button-name').textContent = symbol + 'USDT'
  $('instrument-title').textContent = assets[symbol].name + ' / 泰达币'
  $('instrument-meta').textContent =
    symbol + '/USDT  ·  ' + periodName[workspace.interval] + (market ? '  ·  ' + market.exchange : '')
  $('detail-name').textContent = assets[symbol].name
  $('detail-pair').textContent = symbol + ' / USDT'
  for (const id of ['chart-coin', 'detail-coin']) {
    const mark = coin(symbol)
    mark.id = id
    $(id).replaceWith(mark)
  }
  for (const btn of $('intervals').children)
    btn.setAttribute('aria-pressed', String(btn.dataset.interval === workspace.interval))
}
function drawSpark() {
  const canvas = $('spark')
  const width = canvas.clientWidth
  if (!width) return
  const height = canvas.clientHeight,
    scale = window.devicePixelRatio || 1
  canvas.width = width * scale
  canvas.height = height * scale
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)
  const values = market?.candles.slice(-48).map((c) => c.close) || []
  if (values.length < 2) return
  const low = Math.min(...values),
    high = Math.max(...values)
  const pointY = (v) => 5 + ((high - v) / (high - low || 1)) * (height - 10)
  const color = values.at(-1) >= values[0] ? [50, 197, 161] : [243, 116, 132]
  const rgb = color.join(',')
  ctx.beginPath()
  values.forEach((v, i) => {
    const x = 1 + (i / (values.length - 1)) * (width - 2)
    if (!i) ctx.moveTo(x, pointY(v))
    else ctx.lineTo(x, pointY(v))
  })
  ctx.strokeStyle = 'rgb(' + rgb + ')'
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.lineTo(width - 1, height)
  ctx.lineTo(1, height)
  ctx.closePath()
  const fill = ctx.createLinearGradient(0, 0, 0, height)
  fill.addColorStop(0, 'rgba(' + rgb + ',.18)')
  fill.addColorStop(1, 'rgba(' + rgb + ',0)')
  ctx.fillStyle = fill
  ctx.fill()
}
function renderQuotes() {
  renderWatch()
  const symbol = workspace.symbol
  const q = market?.quotes.find((item) => item.symbol === symbol)
  $('heading-price').textContent = price(q?.price ?? market?.candles.at(-1)?.close, symbol)
  $('heading-change').className = tone(q?.changePct)
  $('heading-change').textContent = q ? percentage(q.changePct) + ' · 24h' : ''
  $('last-price').textContent = price(q?.price, symbol)
  $('quote-change').className = 'quote-change ' + tone(q?.changePct)
  $('quote-change').textContent = percentage(q?.changePct) + '  (24h)'
  $('day-low').textContent = price(q?.low, symbol)
  $('day-high').textContent = price(q?.high, symbol)
  $('day-volume').textContent = q ? volume(q.volume) + ' ' + symbol : '—'
  $('quote-exchange').textContent = market ? market.exchange + ' · 现货' : '—'
  $('range-pin').hidden = !q
  if (q)
    $('range-pin').style.left =
      Math.max(0, Math.min(100, ((q.price - q.low) / (q.high - q.low || 1)) * 100)) + '%'
  drawSpark()
}
function feed(status, live = false) {
  $('feed-state').classList.toggle('live', live)
  $('feed-state').lastElementChild.textContent = status
}
function showDataTime(label, seconds) {
  $('data-stamp').textContent =
    label + ' · ' + new Date(seconds * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
}
function markCached() {
  feed('连接中断 · 缓存')
  document.body.dataset.feed = 'snapshot'
  showDataTime('最近有效 K 线', market.candlesAsOf ?? market.asOf)
}
function acceptFrame(frame) {
  if (frame.symbol !== workspace.symbol || frame.interval !== workspace.interval || !frame.candles?.length)
    return
  if (market && (frame.candlesAsOf ?? frame.asOf) < (market.candlesAsOf ?? market.asOf)) {
    if (frame.mode === 'snapshot') markCached()
    return
  }
  market = frame
  const next = JSON.stringify(frame.candles)
  const changed = next !== signature
  signature = next
  const updateChart = historyView.bars ? historyView.refreshClosed() : changed
  if (updateChart) candleRevision++
  historyView.updateControls()
  $('chart-message').hidden = true
  $('chart-host').style.visibility = ''
  const live = frame.mode === 'live'
  feed(frame.exchange + (live ? ' 实时' : ' 快照'), live)
  showDataTime(live ? 'K 线更新' : '历史快照', frame.candlesAsOf ?? frame.asOf)
  document.body.dataset.feed = frame.mode
  renderInstrument()
  renderQuotes()
  showOHLC()
  if (updateChart)
    redraw().catch((err) => {
      $('chart-message').textContent = err.message
      $('chart-message').hidden = false
    })
  const last = frame.quotes.find((q) => q.symbol === frame.symbol)
  document.title = frame.symbol + ' ' + price(last?.price, frame.symbol) + ' · OpenChart'
}
async function readMarket(interval, snapshot, signal) {
  const qs = new URLSearchParams({
    symbol: workspace.symbol,
    interval,
    snapshot: snapshot ? '1' : '0',
  })
  const response = await fetch('/api/market?' + qs, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    cache: 'no-store',
  })
  if (!response.ok) throw Error('行情请求失败，HTTP ' + response.status)
  const frame = await response.json()
  if (frame.symbol !== qs.get('symbol') || frame.interval !== interval || !frame.candles?.length)
    throw Error('行情数据与所选币对或周期不符')
  return frame
}
async function refresh(version, signal) {
  if (version !== marketVersion || signal.aborted) return
  try {
    const frame = await readMarket(workspace.interval, false, signal)
    if (version === marketVersion) acceptFrame(frame)
  } catch {
    if (version === marketVersion && !signal.aborted) {
      if (market) markCached()
      else {
        feed('行情暂不可用')
        $('chart-message').textContent = '行情暂不可用，正在重试…'
        $('chart-message').hidden = false
      }
    }
  } finally {
    if (version === marketVersion && !signal.aborted)
      pollTimer = setTimeout(() => refresh(version, signal), document.hidden ? 30000 : 8000)
  }
}
function startMarketChange() {
  const version = ++marketVersion
  marketController?.abort()
  marketController = new AbortController()
  const signal = marketController.signal
  clearTimeout(pollTimer)
  paintVersion++
  candleRevision++
  market = null
  renderedFrame = null
  pendingFocus = null
  clearRangePreset()
  $('study-errors').hidden = true
  updateDrawingButtons()
  inspector.setData(null, [])
  exportReady = false
  updateExportButton()
  signature = ''
  document.body.dataset.ready = 'false'
  return { version, signal }
}
async function loadMarket() {
  const { version, signal } = startMarketChange()
  historicalInstant = null
  historyView.reset()
  $('chart-message').textContent = '正在载入 ' + workspace.symbol + ' K 线…'
  $('chart-message').hidden = false
  $('chart-host').style.visibility = 'hidden'
  feed('正在连接')
  $('data-stamp').textContent = '载入行情中'
  renderInstrument()
  renderQuotes()
  showOHLC()
  try {
    const frame = await readMarket(workspace.interval, true, signal)
    if (version === marketVersion) acceptFrame(frame)
  } catch {
    /* The current feed is also available without a snapshot. */
  }
  if (version === marketVersion) refresh(version, signal)
}
async function selectInterval(interval) {
  if (interval === workspace.interval) {
    historyView.cancelLocate()
    return
  }
  if (!historyView.bars) {
    workspace.interval = interval
    persist()
    loadMarket()
    return
  }

  // Preserve the exact instant on a 5m → 1h → 5m round trip.
  const visible = pendingFocus ?? chart.getViewTime(inspector.pinnedTime)
  const time = historicalInstant != null && barTime(historicalInstant, workspace.interval) === visible
    ? historicalInstant : visible
  try {
    await historyView.locate(time, frame => {
      // Commit the new feed only after its history is available. Until then
      // the original chart, selection and live polling remain usable.
      const { version, signal } = startMarketChange()
      historicalInstant = time
      workspace.interval = interval
      persist()
      acceptFrame(frame)
      pollTimer = setTimeout(() => refresh(version, signal), 8000)
    }, signal => readMarket(interval, false, signal))
  } catch (err) {
    notify('未能切换到' + periodName[interval] + ' · ' + err.message)
  }
}
function selectSymbol(symbol) {
  if (!Object.hasOwn(assets, symbol)) return
  if (window.matchMedia('(max-width:950px)').matches) setWatch(false)
  if (symbol !== workspace.symbol) {
    workspace.symbol = symbol
    persist()
    loadMarket()
  }
}
for (const [id, label] of Object.entries(intervals)) {
  const btn = el('button', '', label)
  btn.dataset.interval = id
  btn.setAttribute('aria-label', periodName[id])
  btn.addEventListener('click', () => selectInterval(id))
  $('intervals').append(btn)
}
const mobileWatch = window.matchMedia('(max-width:950px)')
function setDetailTab(tab, save = true) {
  workspace.detailTab = tab
  for (const button of document.querySelectorAll('[data-detail-tab]')) {
    const selected = button.dataset.detailTab === tab
    button.setAttribute('aria-selected', String(selected))
    button.tabIndex = selected ? 0 : -1
    $(button.getAttribute('aria-controls')).hidden = !selected
  }
  if (tab === 'quote') requestAnimationFrame(drawSpark)
  if (save) persist()
}
for (const button of document.querySelectorAll('[data-detail-tab]')) {
  button.addEventListener('click', () => setDetailTab(button.dataset.detailTab))
  button.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const tab = event.key === 'Home' ? 'readings' : event.key === 'End' ? 'quote'
      : button.dataset.detailTab === 'quote' ? 'readings' : 'quote'
    setDetailTab(tab)
    $(tab === 'quote' ? 'quote-tab' : 'readings-tab').focus()
  })
}
setDetailTab(workspace.detailTab, false)
function setWatch(open) {
  if (mobileWatch.matches) {
    document.body.classList.toggle('watch-open', open)
    $('drawer-scrim').hidden = !open
  } else document.body.classList.toggle('watch-closed', !open)
  requestAnimationFrame(drawSpark)
}
mobileWatch.addEventListener('change', () => {
  document.body.classList.remove('watch-open', 'watch-closed')
  $('drawer-scrim').hidden = true
})
function clearRangePreset() {
  document.querySelectorAll('[data-bars]').forEach((b) => b.classList.remove('active'))
}
function resetView() {
  chart.reset()
  clearRangePreset()
}
function setTool(tool) {
  chart.setTool(tool === 'crosshair' ? 'cursor' : tool)
  document
    .querySelectorAll('[data-tool]')
    .forEach(b => {
      const selected = b.dataset.tool === tool
      b.classList.toggle('selected', selected)
      b.setAttribute('aria-pressed', String(selected))
    })
  if (tool === 'trend') notify('在主图依次点选趋势线的两个端点')
  if (tool === 'horizontal') notify('点击主图设置水平线价格')
  if (tool === 'measure') notify('在主图依次点选测量的起点和终点')
  const mobileTools = document.querySelector('[data-act="drawing-tools"]')
  mobileTools.classList.toggle('active', tool !== 'crosshair')
}
for (const node of document.querySelectorAll('[data-tool]')) {
  node.hidden = false
  node.setAttribute('aria-pressed', String(node.dataset.tool === 'crosshair'))
  node.addEventListener('click', () => setTool(node.dataset.tool))
}
document.querySelector('[data-act="clear-drawings"]').hidden = false
const modes = { candles: '蜡烛图', line: '折线图', area: '面积图', bars: '美国线' }
function setMode(mode) {
  workspace.mode = mode
  chart.setMode(mode)
  $('chart-mode').title = '切换图表样式 · ' + modes[mode]
}
$('chart-mode').hidden = false
setMode(workspace.mode)
document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-act]')
  if (!button) return
  switch (button.dataset.act) {
    case 'home':
      if ($('modal').open) dialogs.close()
      resetView()
      break
    case 'symbols':
      dialogs.symbols()
      break
    case 'library':
      dialogs.library()
      break
    case 'templates':
      dialogs.templates()
      break
    case 'drawing-tools':
      dialogs.drawingTools()
      break
    case 'inspect':
      setDetailTab('readings')
      setWatch(true)
      $('readings-tab').scrollIntoView({ block: 'nearest' })
      break
    case 'applied':
      dialogs.library('active')
      break
    case 'pine':
      dialogs.pine()
      break
    case 'help':
      dialogs.help()
      break
    case 'fit':
      chart.fit()
      break
    case 'zoom-in':
    case 'zoom-out':
      chart.zoom(button.dataset.act === 'zoom-in' ? 1.4 : 1 / 1.4)
      clearRangePreset()
      break
    case 'history-older':
      await historyView.extend('older', true)
      break
    case 'history-retry':
      if (historyRetry) await historyView.extend(historyRetry, true)
      break
    case 'history-date':
      dialogs.historyDate()
      break
    case 'history-live':
      historicalInstant = null
      await historyView.goLive()
      break
    case 'reset':
      resetView()
      break
    case 'clear-drawings':
      chart.clearDrawings()
      setTool('crosshair')
      notify('已清除画线')
      break
    case 'undo-drawing':
      chart.undoDrawing()
      break
    case 'export-chart': {
      const frame = renderedFrame
      if (!frame || !exportReady || exporting) break
      exporting = true
      updateExportButton()
      try {
        const blob = await chart.exportPng()
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-')
        link.download = [frame.exchange, frame.symbol + 'USDT', frame.interval, stamp + 'Z'].join('-') + '.png'
        document.body.append(link)
        link.click()
        link.remove()
        setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      } catch (error) {
        notify(error.message || '图表 PNG 导出失败')
      } finally {
        exporting = false
        updateExportButton()
      }
      break
    }
    case 'watch':
      setWatch(
        mobileWatch.matches
          ? !document.body.classList.contains('watch-open')
          : document.body.classList.contains('watch-closed'),
      )
      break
    case 'mode': {
      const names = Object.keys(modes)
      setMode(names[(names.indexOf(workspace.mode) + 1) % names.length])
      persist()
      notify(modes[workspace.mode])
      break
    }
    case 'fullscreen':
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
        else await document.documentElement.requestFullscreen()
      } catch {
        notify('浏览器当前无法进入全屏')
      }
      break
  }
})
document.querySelectorAll('[data-bars]').forEach((btn) =>
  btn.addEventListener('click', () => {
    chart.setVisibleBars(btn.dataset.bars === 'all' ? 'all' : Number(btn.dataset.bars))
    document.querySelectorAll('[data-bars]').forEach((b) => b.classList.toggle('active', b === btn))
  }),
)
document.addEventListener('keydown', (event) => {
  if (
    $('modal').open ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.target.matches('input,textarea,select')
  )
    return
  const action = {
    '/': dialogs.symbols,
    i: () => dialogs.library(),
    t: () => dialogs.templates(),
    g: () => { if (market) dialogs.historyDate() },
    p: () => dialogs.pine(),
    '?': dialogs.help,
    Escape: () => {
      setTool('crosshair')
      if (mobileWatch.matches) setWatch(false)
    },
  }[event.key]
  if (action) {
    event.preventDefault()
    action()
  }
})
new ResizeObserver(drawSpark).observe($('spark').parentElement)
const clock = () => {
  $('utc-clock').textContent = new Date().toISOString().slice(11, 19) + ' UTC'
}
clock()
setInterval(clock, 1000)
loadMarket()
