import { visibleExtremes } from './appearance.js'
import { price } from '../ui.js'
import { anchorIndices, drawingColor, measurementLabels } from './drawings.js'

// Primitives draw in the chart's CSS-pixel coordinate space. The library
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

function line(ctx, x, y, x2, y2) {
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x2, y2)
  ctx.stroke()
}

const retracements = [
  [0, '#a8b5ca'], [23.6, '#ef8882'], [38.2, '#e9b260'], [50, '#7ccfa0'],
  [61.8, '#52c6bb'], [78.6, '#79a7ff'], [100, '#a8b5ca'],
]

function fib(ctx, size, series, item, x, y, x2, y2, levels) {
  const left = Math.max(0, Math.min(x, x2)), right = Math.min(size.width, Math.max(x, x2))
  if (right < left) return
  const formatter = series.priceFormatter()
  ctx.lineWidth = 1
  ctx.font = '11px Inter, system-ui, sans-serif'
  ctx.textBaseline = 'middle'
  let previous = y2
  for (const [i, [, fallback]] of retracements.entries()) {
    // Zero is the end of the move, regardless of which way it was drawn.
    const level = levels[i][1]
    const color = item.color ?? fallback
    ctx.fillStyle = color + '18'
    ctx.fillRect(left, previous, right - left, level - previous)
    previous = level
    ctx.strokeStyle = color
    line(ctx, left, level, right, level)
  }
  // Keep every line but skip overlapping labels, reserving space for the starting price.
  let lastLabel = -Infinity
  for (const [i, [percent, color]] of retracements.entries()) {
    const ratio = percent / 100
    const level = levels[i][1]
    if (level < 0 || level > size.height || Math.abs(level - lastLabel) < 16) continue
    if (percent > 0 && percent < 100 && Math.abs(level - y) < 16) continue
    lastLabel = level
    const price = item.end.price + (item.start.price - item.end.price) * ratio
    const label = percent + '%  ' + formatter.format(price)
    const width = ctx.measureText(label).width
    const labelX = Math.max(4, Math.min(left + 8, size.width - width - 4))
    ctx.fillStyle = '#141d2b'
    ctx.fillRect(labelX - 3, level - 7, width + 6, 14)
    ctx.fillStyle = item.color ?? color
    ctx.fillText(label, labelX, level)
  }
}

function channelLines(x, y, x2, y2, x3, y3) {
  const dx = x2 - x, dy = y2 - y
  if (!dx && !dy) return []
  // Extend both rails to include the third anchor. Use the price axis for a vertical baseline.
  const t = dx ? (x3 - x) / dx : (y3 - y) / dy
  const offsetX = x3 - (x + dx * t), offsetY = y3 - (y + dy * t)
  const from = Math.min(0, t), to = Math.max(1, t)
  const ax = x + from * dx, ay = y + from * dy
  const bx = x + to * dx, by = y + to * dy
  return [0, 1, 0.5].map(n => [ax + n * offsetX, ay + n * offsetY, bx + n * offsetX, by + n * offsetY])
}

function channel(ctx, lines, x3, y3) {
  if (!lines.length) return
  const [[ax, ay, bx, by], [cx, cy, dx, dy]] = lines
  ctx.fillStyle = ctx.strokeStyle + '1f'
  ctx.beginPath()
  ctx.moveTo(ax, ay)
  ctx.lineTo(bx, by)
  ctx.lineTo(dx, dy)
  ctx.lineTo(cx, cy)
  ctx.fill()
  line(ctx, ...lines[0])
  line(ctx, ...lines[1])
  ctx.setLineDash([5, 4])
  ctx.lineWidth = 1
  line(ctx, ...lines[2])
  ctx.setLineDash([])
  dot(ctx, x3, y3, '#10141c')
}

function measure(ctx, size, x, y, x2, y2, item, bars) {
  const left = Math.min(x, x2), right = Math.max(x, x2)
  const top = Math.min(y, y2), bottom = Math.max(y, y2)
  if (right < 0 || left > size.width || bottom < 0 || top > size.height) return

  const rising = item.end.price >= item.start.price
  const color = ctx.strokeStyle
  ctx.fillStyle = item.color ? color + '33' : rising ? 'rgba(52, 192, 151, 0.20)' : 'rgba(235, 100, 123, 0.20)'
  ctx.fillRect(left, top, right - left, bottom - top)
  ctx.strokeRect(left, top, right - left, bottom - top)
  ctx.setLineDash([4, 3])
  line(ctx, x, y, x2, y2)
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

// Hit-test the same finite segments that are painted, leaving the shaded
// interiors free for inspecting candles. All coordinates are CSS pixels.
function project(item, scale, series, width) {
  const { type, start, end, third } = item
  const y = series.priceToCoordinate(start.price)
  if (y == null) return null
  const positions = anchorIndices(item, time => scale.timeToIndex(time))
  if (type === 'horizontal') {
    const x = positions && scale.logicalToCoordinate(positions.start)
    return { start: [x != null && x >= 0 && x < width ? x : width / 2, y], lines: [[0, y, width, y]] }
  }
  if (!positions) return null
  const x = scale.logicalToCoordinate(positions.start)
  if (x == null) return null
  const shape = { start: [x, y], lines: [] }
  if (!end) return shape
  const x2 = scale.logicalToCoordinate(positions.end)
  const y2 = series.priceToCoordinate(end.price)
  if (x2 == null || y2 == null) return null
  shape.end = [x2, y2]
  shape.bars = positions.end - positions.start
  if (type === 'rectangle' || type === 'measure') {
    shape.lines = [[x, y, x2, y], [x2, y, x2, y2], [x2, y2, x, y2], [x, y2, x, y]]
    if (type === 'measure') shape.lines.push([x, y, x2, y2])
  } else if (type === 'fib') {
    shape.lines = retracements.map(([percent]) => {
      const level = y2 + (y - y2) * (percent / 100)
      return [x, level, x2, level]
    })
  } else if (type === 'channel' && third) {
    const x3 = scale.logicalToCoordinate(positions.third), y3 = series.priceToCoordinate(third.price)
    if (x3 == null || y3 == null) return null
    shape.third = [x3, y3]
    shape.lines = channelLines(x, y, x2, y2, x3, y3)
  } else shape.lines = [[x, y, x2, y2]]
  return shape
}

function nearSegment(x, y, [ax, ay, bx, by], tolerance) {
  const dx = bx - ax, dy = by - ay
  const t = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)
  const ratio = Math.max(0, Math.min(1, t))
  return Math.hypot(x - ax - ratio * dx, y - ay - ratio * dy) <= tolerance
}

export function drawingPrimitive(chart, series, drawings, showAnchors) {
  const scale = chart.timeScale()
  const layer = primitive((ctx, size) => {
    let selected = null
    for (const item of drawings.items) {
      const shape = project(item, scale, series, size.width)
      if (!shape) continue
      if (item.id && item.id === drawings.selection?.id) selected = shape
      const { type } = item
      const [x, y] = shape.start
      ctx.strokeStyle = drawingColor(item)
      ctx.lineWidth = 1.5
      if (type === 'horizontal' || (type === 'trend' && shape.end)) {
        line(ctx, ...shape.lines[0])
        continue
      }
      if (!shape.end) {
        dot(ctx, x, y, '#10141c')
        continue
      }
      const [x2, y2] = shape.end
      if (type === 'measure') {
        measure(ctx, size, x, y, x2, y2, item, shape.bars)
        continue
      }
      if (type === 'rectangle') {
        ctx.fillStyle = ctx.strokeStyle + '21'
        ctx.fillRect(x, y, x2 - x, y2 - y)
        ctx.strokeRect(x, y, x2 - x, y2 - y)
      } else if (type === 'fib') {
        fib(ctx, size, series, item, x, y, x2, y2, shape.lines)
      } else if (type === 'channel') {
        if (!shape.third) line(ctx, x, y, x2, y2)
        else channel(ctx, shape.lines, ...shape.third)
      }
      dot(ctx, x, y, '#10141c')
      dot(ctx, x2, y2, '#10141c')
    }
    showAnchors(selected, size)
  }, 'top')
  layer.findDrawing = (x, y, tolerance) => {
    const { width } = chart.paneSize(0)
    return drawings.items.findLast(item =>
      project(item, scale, series, width)?.lines.some(segment => nearSegment(x, y, segment, tolerance)))
  }
  return layer
}

export function extremesPrimitive(chart, series, current) {
  return primitive((ctx, size) => {
    const { candles, mode, appearance, symbol } = current()
    if (!appearance.extremes || size.height < 100 || size.width < 165) return
    const scale = chart.timeScale()
    const points = visibleExtremes(candles, scale.getVisibleLogicalRange(), mode)
    ctx.font = '11px ui-monospace, monospace'
    ctx.textBaseline = 'middle'
    for (const [i, p] of points.entries()) {
      const x = scale.logicalToCoordinate(p.index), y = series.priceToCoordinate(p.price)
      if (x == null || y == null || y < 0 || y > size.height) continue
      const text = price(p.price, symbol)
      const w = ctx.measureText(text).width
      const dir = x + 24 + w <= size.width ? 1 : -1
      const above = (i === 0) !== appearance.inverted
      const labelY = Math.min(size.height - 10, Math.max(10, y + (above ? -12 : 12)))
      const labelX = dir === 1 ? x + 19 : x - 19 - w
      ctx.strokeStyle = '#8192ab'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x + 7 * dir, labelY)
      ctx.lineTo(x + 15 * dir, labelY)
      ctx.stroke()
      ctx.fillStyle = '#10141cea'
      ctx.fillRect(labelX - 2, labelY - 7, w + 4, 14)
      ctx.fillStyle = '#b2c2d9'
      ctx.fillText(text, labelX, labelY)
    }
  }, 'normal')
}
