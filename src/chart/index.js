import {
  createChart, CandlestickSeries, BarSeries, LineSeries, AreaSeries,
  ColorType, CrosshairMode, LineStyle, createSeriesMarkers,
} from 'lightweight-charts'
import { computeBuiltin, UP, DOWN } from './builtins.js'
import { quoteDecimals } from '../ui.js'
import { createLegend } from './legend.js'
import { createDrawings } from './drawings.js'
import { drawingPrimitive } from './graphics.js'
import { exportChartPng } from './snapshot.js'
import { createStudy, markersFor } from './studies.js'
import { restoreRange } from './viewport.js'
import './chart.css'

const modes = { candles: CandlestickSeries, bars: BarSeries, line: LineSeries, area: AreaSeries }
const basePriceFormat = { type: 'price', precision: 2, minMove: 0.01 }

function quoteFormat(price) {
  if (!price || !Number.isFinite(price)) return basePriceFormat
  const precision = Math.min(12, Math.max(2, 3 - Math.floor(Math.log10(Math.abs(price)))))
  return { type: 'price', precision, minMove: 10 ** -precision }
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
    timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 4, borderColor: '#2a3241', minBarSpacing: 0.01 },
    rightPriceScale: { borderColor: '#2a3241', minimumWidth: 68, scaleMargins: { top: 0.12, bottom: 0.08 } },
    handleScale: true, handleScroll: true,
  })
  const mainPane = chart.panes()[0]
  mainPane.setPreserveEmptyPane(true)
  mainPane.setStretchFactor(3.6)
  const scale = chart.timeScale()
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
  let mode = 'candles'
  let priceSeries
  let priceMarkers
  let paintDrawings = () => {}
  let drawingLayer
  let press = null
  const drawings = createDrawings({
    indexOf: time => timeIndex.get(time),
    repaint: () => paintDrawings(),
    onState: callbacks.onDrawingState,
    onStorageError: callbacks.onDrawingStorageError,
  })

  function addPriceSeries() {
    const options = { priceFormat: quoteFormat(candles.at(-1)?.close), priceLineColor: '', priceLineWidth: 1 }
    if (mode === 'line') Object.assign(options, { color: '#6a9dff', lineWidth: 2 })
    else if (mode === 'area') Object.assign(options, { lineColor: '#6a9dff', topColor: 'rgba(72,124,236,0.34)', bottomColor: 'rgba(72,124,236,0.02)', lineWidth: 2 })
    else Object.assign(options, { upColor: UP, downColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, borderVisible: false })
    priceSeries = chart.addSeries(modes[mode], options, 0)
    priceSeries.setSeriesOrder(0)
    priceMarkers = createSeriesMarkers(priceSeries, [])
    drawingLayer = drawingPrimitive(chart, priceSeries, () => drawings.items)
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
      const { pane } = records.get(study.id)
      let group = groups.find(g => g.pane === pane)
      if (!group) {
        const element = document.createElement('div')
        element.className = 'otv-chart-legends'
        element.style.visibility = 'hidden'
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

  function updateHover(time, force = false) {
    const index = timeIndex.get(time) ?? null
    hoverTime = index == null ? null : time
    if (index === hoverIndex && !force) return
    hoverIndex = index
    for (const legend of legends) legend.update(index ?? candles.length - 1)
    callbacks.onCrosshair?.(index)
  }

  function pointAt(event) {
    if (event.paneIndex !== 0 || !event.point || !timeIndex.has(event.time)) return null
    const price = priceSeries.coordinateToPrice(event.point.y)
    return Number.isFinite(price) ? { time: event.time, price } : null
  }

  function crosshair(event) {
    if (applying || disposed) return
    updateHover(event.time)
    if (drawings.pending) drawings.move(pointAt(event))
  }
  // The library coalesces rapid clicks before testing their distance. Read
  // distinct pointer releases here so two distant taps always place two points.
  function mainPlotPoint(event) {
    const pane = mainPane.getHTMLElement()
    if (event.target.tagName !== 'CANVAS' || !pane?.contains(event.target)) return null
    // Legend text lets pointer events through to allow panning underneath it.
    const legend = groups.find(group => group.pane === mainPane)?.element
    if (legend?.style.visibility === 'visible') {
      for (const row of legend.children) {
        const box = row.getBoundingClientRect()
        if (event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom) return null
      }
    }
    const bounds = pane.getBoundingClientRect()
    const x = event.clientX - bounds.left - chart.priceScale('left').width()
    const y = event.clientY - bounds.top
    const { width, height } = chart.paneSize(0)
    if (x < 0 || x >= width || y < 0 || y >= height) return null
    return pointAt({ paneIndex: 0, point: { x, y }, time: scale.coordinateToTime(x) })
  }
  function pointerDown(event) {
    press = null
    if ((drawings.active || callbacks.onInspectBar) && event.isPrimary && event.button === 0 && mainPlotPoint(event)) {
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
    const point = mainPlotPoint(event)
    if (!point) return
    if (drawings.active) drawings.click(point)
    else callbacks.onInspectBar?.(timeIndex.get(point.time))
  }
  const input = new AbortController()
  const listen = (name, handler) => canvas.addEventListener(name, handler, { signal: input.signal, passive: true })
  listen('pointerdown', pointerDown)
  listen('pointermove', checkDrag)
  listen('pointerup', pointerUp)
  listen('pointercancel', () => { press = null })
  listen('pointerleave', () => { press = null })
  window.addEventListener('storage', event => drawings.storageChanged(event.key), { signal: input.signal })
  chart.subscribeCrosshairMove(crosshair)

  function setTool(next = 'cursor') {
    press = null
    if (!disposed) root.classList.toggle('otv-chart-tools', drawings.setTool(next) !== 'crosshair')
  }
  function undoDrawing() {
    press = null
    if (!disposed) drawings.undo()
  }
  function clearDrawings() {
    press = null
    if (!disposed) drawings.clear()
  }
  async function exportPng() {
    if (disposed) throw Error('图表已关闭')
    return exportChartPng(chart, market, groups)
  }
  function fit() { if (candles.length) scale.fitContent() }
  function setVisibleBars(n) {
    if (n === 'all' || n === Infinity) { fit(); return }
    const count = Number(n)
    if (!candles.length || !Number.isFinite(count) || count < 1) return
    const to = candles.length - 0.5
    scale.setVisibleLogicalRange({ from: to - Math.min(candles.length, Math.round(count)), to })
  }
  function reset() {
    for (const pane of chart.panes()) pane.priceScale('right').setAutoScale(true)
    if (!candles.length) return
    const count = Math.min(candles.length, Math.max(30, Math.min(140, Math.round((root.clientWidth - 68) / 8))))
    scale.setVisibleLogicalRange({ from: candles.length - count - 0.5, to: candles.length + 3.5 })
  }

  function setData({ candles: next = [], symbol, interval, exchange, studies: requested }) {
    if (disposed) return
    const key = JSON.stringify([exchange, symbol, interval])
    const same = key === identity
    const nextIndex = new Map(next.map((c, i) => [c.time, i]))
    const range = same ? restoreRange(scale.getVisibleLogicalRange(), candles, next, nextIndex) : null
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
      const priceFormat = quoteFormat(next.at(-1)?.close)
      const precision = Math.max(priceFormat.precision, quoteDecimals[symbol] ?? 0)
      const quoteUnitFormat = { type: 'price', precision, minMove: 10 ** -precision }
      candles = next
      studies = nextStudies.map(s => s.format === 'price' ? { ...s, precision } : s)
      timeIndex = nextIndex
      identity = key
      market = { symbol, interval, exchange }
      priceSeries.applyOptions({ priceFormat })
      if (!same) scale.applyOptions({ secondsVisible: /^\d+s$/i.test(interval || '') })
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
          nextPaneIndex++
        }
        const paneFormat = study.format === 'price' ? quoteUnitFormat : basePriceFormat
        record.update(study, candles, timeIndex, study.overlay ? priceFormat : paneFormat)
      }
      buildLegends()
      if (range) scale.setVisibleLogicalRange(range)
      else reset()
      if (same) drawings.reconcile()
      else drawings.select(key)
      updateHover(hoverTime, true)
    } finally { applying = false }
  }

  function setMode(next) {
    const canonical = ({ candlestick: 'candles', candle: 'candles', bar: 'bars' })[next] || next
    if (!Object.hasOwn(modes, canonical) || canonical === mode || disposed) return
    const range = scale.getVisibleLogicalRange()
    press = null
    drawings.cancel()
    priceMarkers.detach()
    priceSeries.detachPrimitive(drawingLayer)
    chart.removeSeries(priceSeries)
    mode = canonical
    addPriceSeries()
    writePrices()
    if (range) scale.setVisibleLogicalRange(range)
  }

  function destroy() {
    if (disposed) return
    disposed = true
    cancelAnimationFrame(frame)
    paneObserver.disconnect()
    chart.unsubscribeCrosshairMove(crosshair)
    input.abort()
    chart.remove()
    root.remove()
    records.clear()
    groups = legends = candles = studies = []
    timeIndex.clear()
  }

  return { setData, fit, reset, destroy, setMode, setTool, undoDrawing, clearDrawings, exportPng, setVisibleBars }
}
