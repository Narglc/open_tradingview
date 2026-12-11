import { measurementLabels } from './drawings.js'

// Both primitives draw in the chart's CSS-pixel coordinate space. The library
// supplies the current pixel ratio and clips each primitive to its own pane.
function primitive(draw, layer) {
  const renderer = { draw: target => target.useMediaCoordinateSpace(({ context, mediaSize }) => {
    context.save()
    try { draw(context, mediaSize) } finally { context.restore() }
  }) }
  const views = [{ zOrder: () => layer, renderer: () => renderer }]
  return { paneViews: () => views }
}

export function bandPrimitive(chart, series, getData) {
  return primitive(ctx => {
    const { study, candles } = getData()
    const scale = chart.timeScale()
    const range = scale.getVisibleLogicalRange()
    if (!range || study.visible === false) return
    const offset = study.offset || 0
    const first = Math.max(0, Math.floor(range.from) - offset - 1)
    const last = Math.min(candles.length - 1, Math.ceil(range.to) - offset + 1)
    // A displaced series can have no points inside candle history. Its pane's
    // price series still supplies a coordinate system in the empty margin.
    const axis = offset && study.overlay ? chart.panes()[0].getSeries()[0] : series
    for (const fill of study.fills || []) {
      const top = study.plots[fill.from]?.values
      const bottom = study.plots[fill.to]?.values
      if (!top || !bottom) continue
      ctx.fillStyle = fill.color
      let reverse = []
      const close = () => {
        if (!reverse.length) return
        for (let j = reverse.length - 1; j >= 0; j--) ctx.lineTo(...reverse[j])
        ctx.closePath()
        ctx.fill()
        reverse = []
      }
      for (let i = first; i <= last; i++) {
        if (!Number.isFinite(top[i]) || !Number.isFinite(bottom[i])) {
          close()
          continue
        }
        const x = scale.logicalToCoordinate(i + offset)
        const a = axis.priceToCoordinate(top[i])
        const b = axis.priceToCoordinate(bottom[i])
        if (x == null || a == null || b == null) { close(); continue }
        if (!reverse.length) { ctx.beginPath(); ctx.moveTo(x, a) }
        else ctx.lineTo(x, a)
        reverse.push([x, b])
      }
      close()
    }
    if (!offset) return
    // Native lines cover existing timestamps. Extend only the displaced ends
    // into empty chart space without adding artificial dates to the time axis.
    const from = offset > 0 ? Math.max(first, candles.length - 1 - offset) : first
    const to = offset < 0 ? Math.min(last, -offset) : last
    for (const plot of study.plots) {
      let connected = false
      ctx.strokeStyle = plot.color
      ctx.lineWidth = plot.lineWidth || 1
      ctx.beginPath()
      for (let i = from; i <= to; i++) {
        const y = Number.isFinite(plot.values[i]) ? axis.priceToCoordinate(plot.values[i]) : null
        const x = scale.logicalToCoordinate(i + offset)
        if (x == null || y == null) { connected = false; continue }
        if (connected) ctx.lineTo(x, y)
        else ctx.moveTo(x, y)
        connected = true
      }
      ctx.stroke()
    }
  }, 'bottom')
}

function dot(ctx, x, y, color) {
  ctx.beginPath()
  ctx.arc(x, y, 3, 0, 2 * Math.PI)
  ctx.fillStyle = color
  ctx.fill()
  ctx.stroke()
}

function measure(ctx, size, x, y, x2, y2, item, bars) {
  const left = Math.min(x, x2), right = Math.max(x, x2)
  const top = Math.min(y, y2), bottom = Math.max(y, y2)
  if (right < 0 || left > size.width || bottom < 0 || top > size.height) return

  const rising = item.end.price >= item.start.price
  const color = rising ? '#69d9bc' : '#ff919e'
  ctx.strokeStyle = color
  ctx.fillStyle = rising ? 'rgba(52, 192, 151, 0.20)' : 'rgba(235, 100, 123, 0.20)'
  ctx.fillRect(left, top, right - left, bottom - top)
  ctx.strokeRect(left, top, right - left, bottom - top)
  ctx.setLineDash([4, 3])
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x2, y2)
  ctx.stroke()
  ctx.setLineDash([])
  dot(ctx, x, y, '#10141c')
  dot(ctx, x2, y2, color)

  const labels = measurementLabels(item.start.price, item.end.price, bars)
  ctx.font = '600 12px Inter, system-ui, sans-serif'
  const width = Math.min(size.width - 4, 14 + Math.max(...labels.map(s => ctx.measureText(s).width)))
  if (width <= 14) return
  const center = (Math.max(0, left) + Math.min(right, size.width)) / 2
  const boxX = Math.max(2, Math.min(size.width - width - 2, center - width / 2))
  const height = 36
  const boxY = bottom + 6 + height <= size.height ? bottom + 6 : Math.max(2, Math.min(size.height - height - 2, top - height - 6))
  ctx.fillStyle = '#18232f'
  ctx.fillRect(boxX, boxY, width, height)
  ctx.fillStyle = color
  ctx.fillRect(boxX, boxY, 2, height)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.fillStyle = '#eff4fb'
  labels.forEach((label, i) => ctx.fillText(label, boxX + width / 2, boxY + 10 + 16 * i, width - 10))
}

export function drawingPrimitive(chart, series, getLines) {
  return primitive((ctx, size) => {
    const scale = chart.timeScale()
    for (const item of getLines()) {
      const { type, start, end } = item
      const y = series.priceToCoordinate(start.price)
      if (y == null) continue
      ctx.strokeStyle = '#e7aa65'
      ctx.lineWidth = 1.5
      if (type === 'horizontal') {
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(size.width, y)
        ctx.stroke()
        continue
      }
      const first = scale.timeToIndex(start.time)
      if (!end) {
        const x = first == null ? null : scale.logicalToCoordinate(first)
        if (x != null) dot(ctx, x, y, '#10141c')
        continue
      }
      const last = scale.timeToIndex(end.time)
      if (first == null && last == null) continue
      // A rolling window can evict one endpoint while the segment is still in view.
      const bars = first != null && last != null ? last - first : item.bars
      const x = scale.logicalToCoordinate(first ?? last - bars)
      const x2 = scale.logicalToCoordinate(last ?? first + bars)
      const y2 = series.priceToCoordinate(end.price)
      if (x == null || x2 == null || y2 == null) continue
      if (type === 'measure') {
        measure(ctx, size, x, y, x2, y2, item, bars)
      } else {
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(x2, y2)
        ctx.stroke()
      }
    }
  }, 'top')
}
