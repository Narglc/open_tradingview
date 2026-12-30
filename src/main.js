import './terminal.css'
import './dialogs.css'
import './inspector.css'
import './workbench.css'
import { createChartSettings, modes } from './chart-settings.js'
import { createCommandMenu, terminalCommands } from './command-menu.js'
import { createComparison } from './comparison.js'
import { createTerminalChart } from './chart/index.js'
import { builtinHistory } from './chart/builtins.js'
import { createDialogs } from './dialogs.js'
import { createInspector } from './inspector.js'
import { createStudyManager } from './study-manager.js'
import { barTime, createHistoryView } from './history.js'
import { $, assets, el, icon, intervals, notify, periodName } from './ui.js'
import { createCacheDialog } from './cache-dialog.js'
import { createProfileDialog } from './profile-dialog.js'
import { workspace, persist, profiles } from './workspace.js'
import { createQuotePanel } from './quote-panel.js'
import { createAlerts } from './alerts.js'
import { createMultichart } from './multichart.js'
import { readMarket, watchMarket, watchQuotes } from './market-feed.js'

document.querySelectorAll('[data-icon]').forEach((node) => {
  node.innerHTML = icon(node.dataset.icon)
})

let market = null
let candleRevision = 0
let signature = ''
let paintVersion = 0
let marketVersion = 0
let stopFeed, dialogs
let lastChartKey = ''
const inspector = createInspector($('inspector-panel'), bar => {
  chart.setReadout(bar.time, inspector.pinnedTime === bar.time)
  showOHLC(bar)
})
const { tickClock, showOHLC, renderWatch, renderInstrument, renderQuotes, feed, showDataTime, updateQuotes, quotesHealthy } = createQuotePanel({
  workspace, getMarket: () => market, selectedBar: () => inspector.selectedBar, selectSymbol,
})
const alerts = createAlerts({ button: $('alerts-button'), notify, currentWorkspace: () => profiles.current.id })
const layout = createMultichart({ button: $('layout-button'), watchMarket, selectMarket, workspace, persist })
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
}, ({ bars, hasEarlier, localPage, busy, error, retryDirection }) => {
  historyRetry = retryDirection
  const nav = document.querySelector('.history-nav')
  for (const button of nav.querySelectorAll('button')) button.disabled = !market
  nav.querySelector('[data-act="history-older"]').disabled = !market || !!busy || !hasEarlier
  $('quote-label').hidden = !bars
  tickClock(!!bars)
  $('history-strip').hidden = !bars && !busy && !error && hasEarlier
  $('history-retry').hidden = !retryDirection
  $('history-local').hidden = !localPage || !!busy || !!error
  let label = ''
  if (bars) {
    const date = time => new Date(time * 1000).toISOString().slice(0, 10)
    label = '历史浏览 · ' + date(bars[0].time) + ' 至 ' + date(bars.at(-1).time) + ' UTC'
  }
  const status = busy ? '正在读取历史 K 线…' : error || (!hasEarlier ? '已到可用历史起点' : '')
  $('history-state').textContent = status || label
}, () => builtinHistory(workspace.studies))
function chartFrame() {
  if (!market || !historyView.bars) return market
  return { ...market, historical: true, candles: historyView.bars, candlesAsOf: historyView.confirmedThrough }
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
const studyManager = createStudyManager({
  chartFrame, getRevision: () => candleRevision, getMarketVersion: () => marketVersion, redraw,
})
const chart = createTerminalChart($('chart-host'), {
  onSettings: (id) => dialogs.settings(id),
  onToggle: studyManager.actions.toggle,
  onRemove: studyManager.actions.remove,
  onCrosshair: index => inspector.setHover(index),
  onInspectBar: index => inspector.selectBar(index),
  onHistoryEdge: direction => historyView.extend(direction),
  onDrawingStorageError: () => notify('画线仅在本页保留，浏览器本地存储不可用或已满'),
  onDrawingState(state) {
    drawingState = state
    updateDrawingButtons()
  },
})
let focusedStudies = null
function focusMain(next) {
  focusedStudies = next ? new Set(workspace.studies.filter(s => s.visible !== false).map(s => s.id)) : null
  chart.focusMain(next)
  const button = $('focus-button')
  button.setAttribute('aria-pressed', String(next))
  button.title = next ? '恢复副图 (F)' : '专注主图，暂时收起副图 (F)'
  button.querySelector('span').textContent = next ? '恢复副图' : '专注主图'
}
$('focus-button').addEventListener('click', () => focusMain(!focusedStudies))
function draw(frame, studies) {
  $('study-count').textContent = workspace.studies.length
  // Reveal a new subpane even when it was added through the command menu.
  if (focusedStudies && studies.some(s => !s.overlay && s.visible && !focusedStudies.has(s.id))) focusMain(false)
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
  layout.update(frame)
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
async function redraw(allowProgress = false) {
  if (!market) return
  const frame = chartFrame()
  const revision = candleRevision
  const version = ++paintVersion
  exportReady = false
  updateExportButton()
  const chartKey = frame.symbol + ':' + frame.interval
  const current = () => version === paintVersion && (allowProgress || revision === candleRevision)
  const preview = chartKey === lastChartKey ? null : immediate => {
    draw(frame, immediate)
    lastChartKey = chartKey
  }
  const result = await studyManager.evaluate(frame, revision, current, preview)
  if (!result || !current()) return
  const { studies, failed } = result
  draw(frame, studies)
  if (!frame.historical) {
    if (revision === candleRevision) {
      liveStudies = studies
      alerts.update(market, studies)
    }
  } else updateLiveAlerts()
  lastChartKey = chartKey
  const warning = $('study-errors')
  warning.hidden = !failed.length
  warning.textContent = failed.length + ' 个指标异常 · 查看'
  exportReady = !failed.length
  exportButton.title = exportReady ? '导出图表 PNG' : '可见指标计算失败，请调整、隐藏或移除后再导出'
  updateExportButton()
  document.body.dataset.ready = 'true'
}
function favorite(symbol) {
  workspace.favorites = workspace.favorites.includes(symbol)
    ? workspace.favorites.filter((s) => s !== symbol)
    : [...workspace.favorites, symbol]
  persist()
  renderWatch()
}
dialogs = createDialogs({
  workspace, getChartFrame: chartFrame,
  ...studyManager.actions,
  selectSymbol,
  favorite,
  viewTime: () => inspector.selectedBar && new Date(inspector.selectedBar.time * 1000).toISOString(),
  locate: (time, onLocated) => historyView.locate(time, () => {
    historicalInstant = time
    onLocated()
  }),
  cancelLocate: historyView.cancelLocate,
  selectTool: setTool,
  getDrawingState: () => renderedFrame ? drawingState : { canUndo: false, canClear: false },
  undoDrawing: () => chart.undoDrawing(),
  clearDrawings: () => { chart.clearDrawings(); setTool('crosshair') },
})

// A historical chart and its indicators must never be used to trigger alerts.
// Calculate the live window separately only while a rule or the editor needs it.
let alertRevision = 0, stopQuotes
let liveStudies = []
async function updateLiveAlerts() {
  if (!market || !historyView.bars) return
  if (!$('alerts-dialog').open && !Number($('alerts-button').dataset.count)) return
  const version = ++alertRevision
  const frame = market
  const studies = await studyManager.liveReadings(frame)
  if (version !== alertRevision || frame !== market || !historyView.bars) return
  liveStudies = studies
  alerts.update(frame, studies)
}
$('alerts-button').addEventListener('click', updateLiveAlerts)
function markCached() {
  market = { ...market, mode: 'snapshot' }
  alerts.update(market, liveStudies)
  feed('连接中断 · 缓存')
  $('feed-state').title = '连接中断，保留最近有效行情'
  document.body.dataset.feed = 'snapshot'
  document.body.dataset.transport = 'cache'
  renderQuotes()
  showDataTime('最近有效 K 线', market.candlesAsOf ?? market.asOf)
}
// A busy Pine script can take longer than the interval between ticks. Finish
// the current chart, then draw the newest complete window. User actions and
// alert monitoring keep their own revision checks and bypass this coalescing.
let renderingMarket
function renderMarket() {
  const combine = !historyView.bars && !$('alerts-dialog').open && !Number($('alerts-button').dataset.count)
  if (combine && renderingMarket) {
    renderingMarket.pending = true
    return
  }
  const batch = renderingMarket = combine ? { pending: false } : null
  const version = marketVersion
  redraw(combine).catch(err => {
    if (marketVersion !== version) return
    $('chart-message').textContent = err.message
    $('chart-message').hidden = false
  }).finally(() => {
    if (!batch || renderingMarket !== batch) return
    renderingMarket = null
    if (batch.pending && !historyView.bars) renderMarket()
  })
}
function acceptFrame(frame) {
  if (frame.symbol !== workspace.symbol || frame.interval !== workspace.interval || !frame.candles?.length)
    return
  if (market && (frame.candlesAsOf ?? frame.asOf) < (market.candlesAsOf ?? market.asOf)) {
    if (frame.mode === 'snapshot') markCached()
    return
  }
  const first = !market
  const modeChanged = market?.mode !== frame.mode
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
  if (live && !stopQuotes && frame.exchange === 'OKX') stopQuotes = watchQuotes(updateQuotes)
  const streaming = live && frame.transport === 'ws'
  feed(frame.exchange + (streaming ? ' 推送' : live ? ' 轮询' : ' 快照'), live)
  $('feed-state').title = streaming ? 'WebSocket 实时推送' : live ? 'HTTP 轮询，等待实时推送' : '历史快照'
  document.body.dataset.transport = live ? frame.transport : 'cache'
  showDataTime(live ? 'K 线更新' : '历史快照', frame.candlesAsOf ?? frame.asOf)
  document.body.dataset.feed = frame.mode
  if (first) renderInstrument()
  renderQuotes()
  showOHLC()
  if (!updateChart && (changed || modeChanged)) {
    if (historyView.bars) updateLiveAlerts()
    else if (renderedFrame) alerts.update(frame, liveStudies)
  }
  if (updateChart) renderMarket()
}
function connectMarket(initial) {
  stopFeed = watchMarket({
    symbol: workspace.symbol, interval: workspace.interval, initial, quotesHealthy,
    onFrame: acceptFrame,
    onError() {
      if (market) markCached()
      else {
        feed('行情暂不可用')
        $('chart-message').textContent = '行情暂不可用，正在重试…'
        $('chart-message').hidden = false
      }
    },
  })
}
function startMarketChange() {
  renderingMarket = null
  marketVersion++
  stopFeed?.()
  alertRevision++
  liveStudies = []
  alerts.update(null, [])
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
}
function loadMarket() {
  startMarketChange()
  historicalInstant = null
  historyView.reset()
  $('chart-message').textContent = '正在载入 ' + workspace.symbol + ' K 线…'
  $('chart-message').hidden = false
  $('chart-host').style.visibility = 'hidden'
  feed('正在连接')
  $('feed-state').title = '正在连接行情'
  document.body.dataset.feed = 'connecting'
  document.body.dataset.transport = 'connecting'
  $('data-stamp').textContent = '载入行情中'
  renderInstrument()
  renderQuotes()
  showOHLC()
  connectMarket()
}
function selectMarket(symbol, interval) {
  if (!Object.hasOwn(assets, symbol) || !Object.hasOwn(intervals, interval)) return false
  workspace.symbol = symbol
  workspace.interval = interval
  persist()
  loadMarket()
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
      startMarketChange()
      historicalInstant = time
      workspace.interval = interval
      persist()
      connectMarket(frame)
    }, signal => readMarket(workspace.symbol, interval, false, signal))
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
  if (tool === 'rectangle') notify('依次点选矩形的两个对角')
  if (tool === 'fib') notify('依次点选波段起点和终点，绘制斐波那契回撤')
  if (tool === 'channel') notify('前两点确定趋势，第三点确定通道宽度')
  const mobileTools = document.querySelector('[data-act="drawing-tools"]')
  mobileTools.classList.toggle('active', tool !== 'crosshair')
}
for (const node of document.querySelectorAll('[data-tool]')) {
  node.hidden = false
  node.setAttribute('aria-pressed', String(node.dataset.tool === 'crosshair'))
  node.addEventListener('click', () => setTool(node.dataset.tool))
}
document.querySelector('[data-act="clear-drawings"]').hidden = false
function setMode(mode) {
  workspace.mode = mode
  chart.setMode(mode)
  $('chart-mode').querySelector('span').textContent = modes[mode]
  $('chart-mode').title = '切换图表样式 · ' + modes[mode]
}
$('chart-mode').hidden = false
setMode(workspace.mode)
chart.setAppearance(workspace.appearance)
const settings = createChartSettings({
  workspace,
  apply(mode, appearance) {
    workspace.appearance = appearance
    setMode(mode)
    chart.setAppearance(appearance)
    persist()
  },
})
$('settings-button').addEventListener('click', settings.open)
const commands = createCommandMenu(() => terminalCommands({
  workspace, api: studyManager.actions, selectSymbol, selectInterval, setTool, dialogs, assets, periodName,
}), notify)
$('command-button').addEventListener('click',commands.open)
const comparison = createComparison({button: $('compare-button'),workspace})
const cacheDialog = createCacheDialog({
  button: $('cache-button'),
  workspace,
  cancelLocate: historyView.cancelLocate,
  locate(symbol, interval, time) {
    const changing = !market || symbol !== workspace.symbol || interval !== workspace.interval
    const load = changing ? signal => readMarket(symbol, interval, true, signal) : undefined
    return historyView.locate(time, frame => {
      historicalInstant = time
      if (!changing) return
      startMarketChange()
      workspace.symbol = symbol
      workspace.interval = interval
      persist()
      connectMarket(frame)
    }, load, { symbol, interval })
  },
})
const profileDialog = createProfileDialog($('profile-button'), profiles, () => {
  focusMain(false)
  layout.reset()
  studyManager.reset()
  lastChartKey = ''
  setTool('crosshair')
  setMode(workspace.mode)
  chart.setAppearance(workspace.appearance)
  setDetailTab(workspace.detailTab, false)
  loadMarket()
  pendingFocus = 'latest'
  $('save-state').lastChild.textContent = '本地工作区'
})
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
  if (document.querySelector('dialog[open]') || event.target.matches('input,textarea,select') ||
      event.target.isContentEditable || event.isComposing || event.altKey) return
  if (event.ctrlKey || event.metaKey) {
    if (event.key.toLowerCase() === 'k') {
      event.preventDefault()
      commands.open()
    }
    return
  }
  const action = {
    '/': dialogs.symbols,
    i: () => dialogs.library(),
    t: () => dialogs.templates(),
    g: () => { if (market) dialogs.historyDate() },
    p: () => dialogs.pine(),
    a: () => $('alerts-button').click(),
    l: () => layout.open(),
    w: profileDialog.open,
    c: cacheDialog.open,
    b: comparison.open,
    f: () => focusMain(!focusedStudies),
    '?': dialogs.help,
    Escape: () => {
      if (focusedStudies) focusMain(false)
      setTool('crosshair')
      if (mobileWatch.matches) setWatch(false)
    },
  }[event.key]
  if (action) {
    event.preventDefault()
    action()
  }
})
const clock = () => {
  tickClock(!!historyView.bars)
  $('utc-clock').textContent = new Date().toISOString().slice(11, 19) + ' UTC'
}
clock()
setInterval(clock, 1000)
loadMarket()
