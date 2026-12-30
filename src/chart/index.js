import {
  createChart, CandlestickSeries, BarSeries, LineSeries, AreaSeries,
  ColorType, CrosshairMode, LineStyle, PriceScaleMode, createSeriesMarkers,
} from 'lightweight-charts'
import { appearance } from './appearance.js'
import { computeBuiltin } from './builtins.js'
import { quotePrecision } from '../ui.js'
import { createLegend } from './legend.js'
import { createDrawings } from './drawings.js'
import { createDrawingEditor } from './drawing-editor.js'
import { drawingPrimitive, extremesPrimitive } from './graphics.js'
import { exportChartPng } from './snapshot.js'
import { createStudy, markersFor } from './studies.js'
import { candleAtTime, centeredRange, restoreRange, watchHistoryEdges } from './viewport.js'
import './chart.css'

const modes = { candles: CandlestickSeries, bars: BarSeries, line: LineSeries, area: AreaSeries }
const basePriceFormat = quoteFormat(2)
const rightOffset = 4
const minBarSpacing = 0.01

function quoteFormat(precision) {
  return { type: 'price', precision, minMove: 1 / 10 ** precision }
}

export function createTerminalChart(container, callbacks = {}) {
  const root = document.createElement('div')
  root.className = 'otv-chart'
  const canvas = document.createElement('div')
  canvas.className = 'otv-chart-canvas'
  root.append(canvas)
  container.append(root)

  const chart = createChart(canvas, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: '#10141c' }, textColor: '#8896ac',
      fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', fontSize: 11,
      panes: { enableResize: true, separatorColor: '#303849', separatorHoverColor: '#58657e' },
    },
    grid: { vertLines: { color: '#1d2430' }, horzLines: { color: '#1d2430' } },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: '#8694aa', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#39445a' },
      horzLine: { color: '#8694aa', width: 1, style: LineStyle.Dashed, labelBackgroundColor: '#39445a' },
    },
    timeScale: { timeVisible: true, secondsVisible: false, rightOffset, borderColor: '#2a3241', minBarSpacing },
    rightPriceScale: { borderColor: '#2a3241', minimumWidth: 68, scaleMargins: { top: 0.12, bottom: 0.08 } },
    handleScale: true, handleScroll: true,
  })
  const mainPane = chart.panes()[0]
  mainPane.setPreserveEmptyPane(true)
  mainPane.setStretchFactor(3.6)
  const scale = chart.timeScale()
  const pin = document.createElement('div')
  pin.className = 'otv-chart-pin'
  pin.hidden = true
  const stamp = document.createElement('time')
  pin.append(stamp)
  root.append(pin)
  let pinnedTime = null
  function positionPin() {
    if (pinnedTime === null || disposed) return
    const x = scale.timeToCoordinate(pinnedTime)
    const width = scale.width()
    pin.hidden = x == null || x < 0 || x >= width
    if (pin.hidden) return
    pin.style.left = Math.round(x) + 'px'
    pin.style.bottom = scale.height() + 'px'
    // Keep the time label inside the plot even near the two edges.
    const half = stamp.offsetWidth / 2
    stamp.style.left = (Math.max(half, Math.min(x, width - half)) - x) + 'px'
  }
  scale.subscribeVisibleLogicalRangeChange(positionPin)
  scale.subscribeSizeChange(positionPin)
  const records = new Map()
  let candles = []
  let timeIndex = new Map()
  let identity = null
  let market = {}
  let studies = []
  let legends = []
  let groups = []
  let frame = 0
  let disposed = false
  let applying = false
  let hoverTime = null
  let hoverIndex = null
  let hoverPaused = false
  let pointerX, pointerY
  let mode = 'candles'
  let style = appearance()
  let mainOnly = false
  let priceFormat = basePriceFormat
  let priceSeries
  let priceMarkers
  let paintDrawings = () => {}
  let drawingLayer
  let editor
  let press = null
  const drawings = createDrawings({
    indexOf: time => timeIndex.get(time),
    repaint: () => paintDrawings(),
    onState(state) {
      callbacks.onDrawingState?.(state)
      editor?.update(state)
    },
    onStorageError: callbacks.onDrawingStorageError,
  })

  function priceStyle() {
    const { up, down, line } = style
    const options = { priceLineVisible: style.priceLine }
    if (mode === 'line') return { ...options, color: line, lineWidth: 2 }
    if (mode === 'area') return { ...options, lineColor: line, topColor: line + '52', bottomColor: line + '04', lineWidth: 2 }
    return { ...options, upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false }
  }
  function setAppearance(value) {
    if (disposed) return
    style = appearance(value)
    const grid = style.grid === 'dotted' ? { color: '#263042', style: LineStyle.Dotted }
      : { color: '#1d2430', style: LineStyle.Solid }
    chart.applyOptions({
      grid: {
        horzLines: { ...grid, visible: style.grid !== 'none' },
        vertLines: { ...grid, visible: ['dotted', 'solid'].includes(style.grid) },
      },
      crosshair: { mode: style.magnet ? CrosshairMode.Magnet : CrosshairMode.Normal },
    })
    // The oscillator and volume axes keep their own linear scale.
    mainPane.priceScale('right').applyOptions({
      mode: style.scale === 'log' ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      invertScale: style.inverted,
    })
    priceSeries.applyOptions(priceStyle())
    queueLayout()
  }
  function addPriceSeries() {
    priceSeries = chart.addSeries(modes[mode], { priceFormat, ...priceStyle() }, 0)
    priceSeries.attachPrimitive(extremesPrimitive(chart, priceSeries, () => ({ candles, mode, appearance: style, symbol: market.symbol })))
    priceSeries.setSeriesOrder(0)
    priceMarkers = createSeriesMarkers(priceSeries, [])
    drawingLayer = drawingPrimitive(chart, priceSeries, drawings, (shape, size) => editor?.showAnchors(shape, size))
    drawingLayer.attached = ({ requestUpdate }) => { paintDrawings = requestUpdate }
    priceSeries.attachPrimitive(drawingLayer)
  }
  addPriceSeries()

  function writePrices() {
    let data = candles
    if (mode === 'line' || mode === 'area') {
      data = candles.map(c => ({ time: c.time, value: c.close }))
    } else {
      const overrides = studies.filter(s => s.visible !== false && s.barColors?.length)
      if (overrides.length) {
        data = candles.map((c, i) => {
          const color = overrides.findLast(s => s.barColors[i])?.barColors[i]
          return color ? { ...c, color, wickColor: color, borderColor: color } : c
        })
      }
    }
    priceSeries.setData(data)
    priceMarkers.setMarkers(studies.filter(s => s.overlay).flatMap(s => markersFor(s, timeIndex)).sort((a, b) => a.time - b.time))
  }

  function syncLegends() {
    frame = 0
    if (disposed) return
    positionPin()
    const top = root.getBoundingClientRect().top
    for (const { pane, element } of groups) {
      const target = pane.getHTMLElement()
      if (!target) continue
      paneObserver.observe(target)
      element.style.top = `${target.getBoundingClientRect().top - top + 5}px`
      element.style.visibility = 'visible'
    }
  }
  const queueLayout = () => { if (!frame && !disposed) frame = requestAnimationFrame(syncLegends) }
  const paneObserver = new ResizeObserver(queueLayout)

  function buildLegends() {
    paneObserver.disconnect()
    paneObserver.observe(root)
    groups.forEach(g => g.element.remove())
    groups = []
    legends = []
    for (const study of studies) {
      if (mainOnly && !study.overlay) continue
      // Keep the controls reachable when the study's own pane has no height.
      const pane = study.visible === false ? mainPane : records.get(study.id).pane
      let group = groups.find(g => g.pane === pane)
      if (!group) {
        const element = document.createElement('div')
        element.className = 'otv-chart-legends'
        element.style.visibility = 'hidden'
        element.addEventListener('click', pauseHover, { capture: true })
        group = { pane, element }
        groups.push(group)
        root.append(element)
      }
      const legend = createLegend(study, callbacks)
      group.element.append(legend.row)
      legends.push(legend)
    }
    queueLayout()
  }

  function setReadout(time, pinned = false) {
    const index = timeIndex.get(time) ?? candleAtTime(candles, time)
    for (const legend of legends) legend.update(index >= 0 ? index : candles.length - 1)
    const selected = pinned && index >= 0 ? candles[index].time : null
    if (selected === pinnedTime) return
    pinnedTime = selected
    if (selected === null) {
      pin.hidden = true
      return
    }
    stamp.dateTime = new Date(selected * 1000).toISOString()
    stamp.textContent = stamp.dateTime.slice(5, 16).replace('T', ' ') + ' UTC'
    positionPin()
  }

  function updateHover(time, force = false) {
    const index = timeIndex.get(time) ?? null
    hoverTime = index == null ? null : time
    if (index === hoverIndex && !force) return
    hoverIndex = index
    setReadout(hoverTime)
    callbacks.onCrosshair?.(index)
  }

  function pointAt(event) {
    if (event.paneIndex !== 0 || !event.point || !timeIndex.has(event.time)) return null
    const price = priceSeries.coordinateToPrice(event.point.y)
    return Number.isFinite(price) ? { time: event.time, price } : null
  }

  function crosshair(event) {
    if (applying || disposed || hoverPaused) return
    updateHover(event.time)
    if (drawings.pending) drawings.move(pointAt(event))
  }
  function pauseHover() {
    chart.clearCrosshairPosition()
    if (!hoverPaused) {
      hoverPaused = true
      chart.applyOptions({ crosshair: { mode: CrosshairMode.Hidden } })
    }
    updateHover(null)
  }
  function trackPointer(event) {
    if (!event.isTrusted) return
    const moved = event.clientX !== pointerX || event.clientY !== pointerY
    pointerX = event.clientX
    pointerY = event.clientY
    // Moving a legend or closing a dialog generates native enter/hover events at
    // the click position. Only resume on a physical move or a new press.
    if (!hoverPaused || (!moved && event.type !== 'pointerdown') || !canvas.contains(event.target)) return
    chart.clearCrosshairPosition()
    chart.applyOptions({ crosshair: { mode: CrosshairMode.Normal } })
    hoverPaused = false
  }
  // The library coalesces rapid clicks before testing their distance. Read
  // distinct pointer releases here so two distant taps always place two points.
  function plotPosition(event) {
    const pane = mainPane.getHTMLElement()
    if (!pane) return null
    const bounds = pane.getBoundingClientRect()
    const x = event.clientX - bounds.left - chart.priceScale('left').width()
    const y = event.clientY - bounds.top
    const { width, height } = chart.paneSize(0)
    return x < 0 || x >= width || y < 0 || y >= height ? null : { x, y }
  }
  function candlePoint(point) {
    return point && pointAt({ paneIndex: 0, point, time: scale.coordinateToTime(point.x) })
  }
  function mainPlotPosition(event) {
    if (event.target.tagName !== 'CANVAS' || !mainPane.getHTMLElement()?.contains(event.target)) return null
    // Legend text lets pointer events through to allow panning underneath it.
    const legend = groups.find(group => group.pane === mainPane)?.element
    if (legend?.style.visibility === 'visible') {
      for (const row of legend.children) {
        const box = row.getBoundingClientRect()
        if (event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom) return null
      }
    }
    return plotPosition(event)
  }
  function pointerDown(event) {
    press = null
    if (event.isPrimary && event.button === 0 && mainPlotPosition(event)) {
      press = { id: event.pointerId, x: event.clientX, y: event.clientY }
    }
  }
  function checkDrag(event) {
    if (press?.id !== event.pointerId) return
    const distance = Math.abs(event.clientX - press.x) + Math.abs(event.clientY - press.y)
    if (distance >= 5) press = null
  }
  function pointerUp(event) {
    checkDrag(event)
    if (press?.id !== event.pointerId) return
    press = null
    const position = mainPlotPosition(event)
    if (!position) return
    if (!drawings.active) {
      const hit = drawingLayer.findDrawing(position.x, position.y, event.pointerType === 'touch' ? 10 : 6)
      editor.pick(hit)
      if (hit) return
    }
    const point = candlePoint(position)
    if (!point) return
    if (drawings.active) drawings.click(point)
    else callbacks.onInspectBar?.(timeIndex.get(point.time))
  }
  const input = new AbortController()
  editor = createDrawingEditor(root, chart, drawings, event => candlePoint(plotPosition(event)), input.signal)
  const interruptGesture = callbacks.onHistoryEdge
    ? watchHistoryEdges(canvas, scale, () => candles, callbacks.onHistoryEdge, input.signal)
    : null
  const listen = (name, handler) => canvas.addEventListener(name, handler, { signal: input.signal, passive: true })
  listen('pointerdown', pointerDown)
  listen('pointermove', checkDrag)
  listen('pointerup', pointerUp)
  listen('pointercancel', () => { press = null })
  listen('pointerleave', () => { press = null })
  for (const name of ['pointermove', 'pointerdown']) {
    window.addEventListener(name, trackPointer, { capture: true, passive: true, signal: input.signal })
  }
  window.addEventListener('storage', event => drawings.storageChanged(event.key), { signal: input.signal })
  chart.subscribeCrosshairMove(crosshair)

  function setTool(next = 'cursor') {
    press = null
    if (disposed) return
    editor.dismiss()
    root.classList.toggle('otv-chart-tools', drawings.setTool(next) !== 'crosshair')
  }
  function undoDrawing() {
    press = null
    if (!disposed) drawings.undo()
  }
  function redoDrawing() {
    press = null
    if (!disposed) drawings.redo()
  }
  function clearDrawings() {
    press = null
    if (!disposed) drawings.clear()
  }
  async function exportPng() {
    if (disposed) throw Error('图表已关闭')
    return exportChartPng(chart, market, groups)
  }
  // Lightweight Charts applies logical ranges on its next animation frame.
  // A focus/zoom and a data refresh in the same turn must compose in order.
  let pendingRange = null
  let rangeFrame = 0
  let anchoredPlot = null
  function visibleRange() { return pendingRange ?? scale.getVisibleLogicalRange() }
  function getViewTime(preferredTime) {
    if (!candles.length) return null
    const { from, to } = visibleRange() ?? { from: 0, to: candles.length - 1 }
    const selected = timeIndex.get(preferredTime)
    if (selected >= from && selected <= to) return preferredTime
    // Keep the visual center even when part of the viewport is empty.
    const center = Math.round((from + to) / 2)
    return candles[Math.max(0, Math.min(candles.length - 1, center))].time
  }
  function showRange(range, anchorWidth = 0) {
    interruptGesture?.()
    const width = scale.width()
    if (anchorWidth && width && width !== anchorWidth) {
      // Older prices can widen the labels at the right. Keep both the left
      // edge and the pixels per candle when the plot gives up that space.
      const bars = Math.max(2, (range.to - range.from + 1) * width / anchorWidth)
      range = { from: range.from, to: range.from + bars - 1 }
    }
    anchoredPlot = anchorWidth && width ? { width, hostWidth: root.clientWidth } : null
    pendingRange = range
    scale.setVisibleLogicalRange(range)
    cancelAnimationFrame(rangeFrame)
    rangeFrame = requestAnimationFrame(() => {
      pendingRange = null
      interruptGesture?.()
    })
  }
  function resizedPlot(width) {
    const prior = anchoredPlot
    if (!prior || width === prior.width) return
    anchoredPlot = null
    if (!width || root.clientWidth !== prior.hostWidth) return
    const range = visibleRange()
    if (!range) return
    // Measure the current view in case the user has panned since setData.
    const bars = pendingRange ? range.to - range.from + 1 : prior.width / scale.options().barSpacing
    showRange({ from: range.to - bars + 1, to: range.to }, prior.width)
  }
  scale.subscribeSizeChange(resizedPlot)
  function fit() {
    if (candles.length) showRange({ from: 0, to: candles.length - 1 + rightOffset })
  }
  function setVisibleBars(n) {
    if (n === 'all' || n === Infinity) { fit(); return }
    const count = Number(n)
    if (!candles.length || !Number.isFinite(count) || count < 1) return
    const to = candles.length - 0.5
    showRange({ from: to - Math.min(candles.length, Math.round(count)), to })
  }
  function defaultBars() {
    return Math.max(30, Math.min(140, Math.round((root.clientWidth - 68) / 8)))
  }
  function zoom(factor) {
    if (disposed || !candles.length || !Number.isFinite(factor) || factor <= 0 || factor === 1) return
    const range = visibleRange()
    if (!range) return
    const bars = (range.to - range.from + 1) / factor
    const limit = Math.max(2, scale.width() / minBarSpacing)
    showRange(centeredRange((range.from + range.to) / 2, Math.max(2, Math.min(limit, bars))))
  }
  function focusTime(epochSeconds) {
    const index = candleAtTime(candles, epochSeconds)
    if (disposed || index < 0) return false
    const range = visibleRange()
    const bars = range ? range.to - range.from + 1 : defaultBars()
    // Even a one-candle result gets context on both sides. Avoid stretching a
    // candle across the pane or losing a short page in an old, very wide view.
    const count = candles.length < 30 ? 30 : Math.max(3, Math.min(candles.length, bars))
    pauseHover()
    mainPane.priceScale('right').setAutoScale(true)
    showRange(centeredRange(index, count))
    return true
  }
  function reset() {
    if (disposed) return
    pauseHover()
    for (const pane of chart.panes()) pane.priceScale('right').setAutoScale(true)
    if (!candles.length) return
    const count = Math.min(candles.length, defaultBars())
    showRange({ from: candles.length - count - 0.5, to: candles.length - 0.5 + rightOffset })
  }

  function manualPriceRange(pane) {
    const axis = pane.priceScale('right')
    return axis.options().autoScale ? null : axis.getVisibleRange()
  }
  function restoreManualPrice(pane, saved) {
    // Removing the last series on a scale implicitly re-enables autoscale.
    if (saved && pane.priceScale('right').options().autoScale) pane.priceScale('right').setVisibleRange(saved)
  }

  function setData({ candles: next = [], symbol, interval, exchange, studies: requested, followLatest = true }) {
    if (disposed) return
    interruptGesture?.()
    const key = JSON.stringify([exchange, symbol, interval])
    const same = key === identity
    const nextIndex = new Map(next.map((c, i) => [c.time, i]))
    const range = same ? restoreRange(visibleRange(), candles, next, nextIndex, followLatest) : null
    const anchorWidth = range && (!followLatest || next[0].time < candles[0].time) ? scale.width() : 0
    const nextStudies = requested ?? ['volume', 'rsi'].map(id => ({ id, visible: true, ...computeBuiltin(id, {}, next) }))
    applying = true
    try {
      if (!same) { press = null; hoverTime = null }
      const active = new Map(nextStudies.map(s => [s.id, s]))
      for (const [id, record] of records) {
        const nextStudy = active.get(id)
        if (!nextStudy || Boolean(nextStudy.overlay) !== (record.pane === mainPane)) {
          record.destroy()
          records.delete(id)
        }
      }
      const close = next.at(-1)?.close
      const precision = quotePrecision(symbol, close)
      priceFormat = quoteFormat(quotePrecision(symbol, close, true))
      const quoteUnitFormat = quoteFormat(precision)
      candles = next
      studies = nextStudies.map(s => s.format === 'price' ? { ...s, precision } : s)
      timeIndex = nextIndex
      identity = key
      market = { symbol, interval, exchange }
      priceSeries.applyOptions({ priceFormat })
      if (!same || scale.options().shiftVisibleRangeOnNewBar !== followLatest) {
        // The native scroll gesture also keeps a starting offset. Let the
        // library compensate it when a newer history page arrives mid-drag.
        scale.applyOptions({ secondsVisible: /^\d+s$/i.test(interval || ''), shiftVisibleRangeOnNewBar: followLatest })
      }
      writePrices()
      let nextPaneIndex = 1
      for (const study of studies) {
        let record = records.get(study.id)
        if (!record) {
          const pane = study.overlay ? mainPane : chart.addPane(true)
          if (!study.overlay) {
            pane.setStretchFactor(1)
            pane.priceScale('right').applyOptions({ scaleMargins: { top: 0.23, bottom: 0.09 } })
          }
          record = createStudy(chart, pane, () => { if (pane !== mainPane) chart.removePane(pane.paneIndex()) })
          records.set(study.id, record)
        }
        if (!study.overlay) {
          const index = record.pane.paneIndex()
          if (index !== nextPaneIndex) chart.swapPanes(index, nextPaneIndex)
          record.pane.setVisible(!mainOnly && study.visible !== false)
          nextPaneIndex++
        }
        const paneFormat = study.format === 'price' ? quoteUnitFormat : basePriceFormat
        const manual = same && !study.overlay ? manualPriceRange(record.pane) : null
        record.update(study, candles, timeIndex, study.overlay ? priceFormat : paneFormat)
        restoreManualPrice(record.pane, manual)
      }
      buildLegends()
      if (range) showRange(range, anchorWidth)
      else reset()
      if (same) drawings.reconcile()
      else drawings.select(key)
      updateHover(hoverTime, true)
    } finally { applying = false }
  }

  function focusMain(value) {
    if (disposed || mainOnly === value) return
    mainOnly = value
    for (const study of studies) {
      if (!study.overlay) records.get(study.id).pane.setVisible(!mainOnly && study.visible !== false)
    }
    buildLegends()
    setReadout(pinnedTime ?? hoverTime, pinnedTime != null)
  }

  function setMode(next) {
    const canonical = ({ candlestick: 'candles', candle: 'candles', bar: 'bars' })[next] || next
    if (!Object.hasOwn(modes, canonical) || canonical === mode || disposed) return
    interruptGesture?.()
    const range = visibleRange()
    const manual = manualPriceRange(mainPane)
    press = null
    drawings.cancel()
    priceMarkers.detach()
    priceSeries.detachPrimitive(drawingLayer)
    chart.removeSeries(priceSeries)
    mode = canonical
    addPriceSeries()
    writePrices()
    restoreManualPrice(mainPane, manual)
    if (range) showRange(range)
  }

  function destroy() {
    if (disposed) return
    disposed = true
    cancelAnimationFrame(frame)
    cancelAnimationFrame(rangeFrame)
    paneObserver.disconnect()
    scale.unsubscribeVisibleLogicalRangeChange(positionPin)
    scale.unsubscribeSizeChange(positionPin)
    scale.unsubscribeSizeChange(resizedPlot)
    chart.unsubscribeCrosshairMove(crosshair)
    input.abort()
    chart.remove()
    root.remove()
    records.clear()
    groups = legends = candles = studies = []
    timeIndex.clear()
  }

  return { setData, fit, reset, zoom, focusTime, getViewTime, setReadout, destroy, setMode, setAppearance, focusMain, setTool, undoDrawing, redoDrawing, clearDrawings, exportPng, setVisibleBars }
}
