import { UP, DOWN } from './chart/builtins.js'
import { el, intervals, quotePrecision, volume } from './ui.js'

// Trim only after the full chart window has warmed up recursive and higher-timeframe studies.
export function previewWindow(frame, output) {
  const candles = frame.candles.slice(-72)
  const tail = values => values?.slice(-candles.length)
  const start = frame.candles.length - candles.length - (output.offset || 0)
  const aligned = values => output.offset && values
    ? candles.map((_, i) => values[start + i] ?? null)
    : tail(values)
  return {
    ...output, candles,
    barColors: tail(output.barColors),
    markers: output.markers.filter(m => m.time >= candles[0].time),
    plots: output.plots.map(p => ({ ...p, values: aligned(p.values), colors: aligned(p.colors) })),
  }
}

const width = 432, height = 200

function svgElement(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  return node
}

function scale(values, top, bottom) {
  const min = Math.min(...values)
  const max = Math.max(...values)
  if (min >= max) return () => (top + bottom) / 2
  return value => bottom - (value - min) * (bottom - top) / (max - min)
}

function graph({ candles, overlay, plots, barColors, markers, levels = [], fills, repainting }) {
  const svg = svgElement('svg', { viewBox: '0 0 432 200', preserveAspectRatio: 'none', 'aria-hidden': true })
  const step = width / Math.max(candles.length, 12)
  const x = i => width - step * (candles.length - i - 0.5)
  const body = Math.min(9, step * 0.63)
  const prices = candles.flatMap(c => [c.low, c.high])
  const data = plots.flatMap(p => p.values.filter(Number.isFinite))
  data.push(...levels.map(l => l.value))
  if (plots.some(p => p.type === 'histogram')) data.push(0)
  const priceY = overlay ? scale([...prices, ...data], 14, height - 14) : scale(prices, 6, 71)
  const y = overlay ? priceY : scale(data, 89, height - 7)
  function line(d, stroke, weight = 1, dashed = false) {
    svg.append(svgElement('path', {
      d, fill: 'none', stroke, 'stroke-width': weight, 'vector-effect': 'non-scaling-stroke',
      ...(dashed && { 'stroke-dasharray': '3 4' }),
    }))
  }
  for (let n = 1; n < 6; n++) line('M' + n * 72 + ' 0v200', '#202937', 0.8)
  if (overlay) {
    for (const pos of [40, 80, 120, 160]) line('M0 ' + pos + 'h432', '#2a3342', 1, true)
  } else line('M0 80h432', '#364051')
  for (const level of levels) line('M0 ' + y(level.value) + 'h432', level.color, 0.8, true)

  for (const fill of fills) {
    const upper = [], lower = []
    plots[fill.from].values.forEach((v, i) => {
      const other = plots[fill.to].values[i]
      if (!Number.isFinite(v) || !Number.isFinite(other)) return
      upper.push(x(i) + ',' + y(v))
      lower.push(x(i) + ',' + y(other))
    })
    if (upper.length) svg.append(svgElement('polygon', { points: upper.concat(lower.reverse()).join(' '), fill: fill.color }))
  }
  candles.forEach((bar, i) => {
    const color = barColors?.[i] || (bar.close >= bar.open ? UP : DOWN)
    const open = priceY(bar.open), close = priceY(bar.close)
    line('M' + x(i) + ' ' + priceY(bar.high) + 'V' + priceY(bar.low), color)
    svg.append(svgElement('rect', {
      x: x(i) - body / 2, width: body, y: Math.min(open, close), height: Math.max(1, Math.abs(open - close)), fill: color,
    }))
  })
  for (const plot of plots) {
    let path = '', stroke
    const flush = () => {
      if (path) line(path, stroke, plot.lineWidth === 2 ? 2 : 1.5, repainting)
      path = ''
    }
    plot.values.forEach((value, i) => {
      if (!Number.isFinite(value)) return flush()
      const color = plot.colors?.[i] || plot.color
      if (plot.type === 'histogram') {
        svg.append(svgElement('rect', {
          x: x(i) - body / 2, width: body, y: y(Math.max(value, 0)), height: Math.abs(y(value) - y(0)), fill: color,
        }))
        return
      }
      if (path && stroke !== color) {
        flush()
        path = 'M' + x(i - 1) + ' ' + y(plot.values[i - 1])
      }
      stroke = color
      path += (path ? 'L' : 'M') + x(i) + ' ' + y(value)
    })
    flush()
  }
  for (const mark of markers) {
    const i = candles.findIndex(c => c.time === mark.time)
    if (i < 0) continue
    const below = mark.position === 'belowBar'
    const tip = below ? priceY(candles[i].low) + 3 : priceY(candles[i].high) - 3
    svg.append(svgElement('path', {
      d: 'M' + x(i) + ' ' + tip + 'l4 ' + (below ? 6 : -6) + 'h-8Z', fill: mark.color,
    }))
  }
  return svg
}

const stamp = bar => new Date(bar.time * 1000).toISOString().slice(5, 16).replace('T', ' ')

export function renderPreview(frame, output, item) {
  const view = previewWindow(frame, output)
  const { candles, plots } = view
  const root = el('div', 'ic-preview')
  root.setAttribute('role', 'img')
  root.setAttribute('aria-label', item.name + ' 指标预览')
  const meta = el('div', 'ic-meta')
  const mode = frame.historical ? '历史窗口' : frame.mode === 'snapshot' ? '行情快照' : '当前图表'
  meta.append(el('strong', '', frame.symbol + '/USDT · ' + (intervals[frame.interval] || frame.interval)))
  if (output.repainting != null)
    meta.append(el('b', output.repainting ? 'ic-repainting' : '', output.repainting ? '重绘' : '非重绘'))
  meta.append(el('span', '', mode + ' · ' + candles.length + ' 根'))
  const dates = el('div', 'ic-dates')
  const utc = el('span', '', 'UTC')
  dates.append(el('span', '', stamp(candles[0])), utc, el('span', '', stamp(candles.at(-1))))
  const legend = el('div', 'ic-legend')
  const base = item.baseId ?? item.id
  const decimals = view.overlay || base === 'macd' ? quotePrecision(frame.symbol, candles.at(-1).close) : 2
  const format = new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  const readings = plots.length ? plots : [{ title: '收盘', values: candles.map(c => c.close), colors: view.barColors }]
  const cells = readings.map(plot => {
    const pair = el('span')
    const swatch = el('i')
    const number = el('b')
    pair.append(swatch, el('span', '', plot.title), number)
    legend.append(pair)
    return i => {
      const value = plot.values[i]
      number.textContent = !Number.isFinite(value) ? '—' : base === 'volume' ? volume(value) : format.format(value)
      swatch.style.backgroundColor = plot.colors?.[i] || plot.color || UP
    }
  })
  if (plots.length && !plots.some(p => p.values.some(Number.isFinite))) {
    const message = output.offset <= -candles.length ? '曲线已移出预览范围，请调整绘图偏移' : 'K 线不足，加载更早的数据后再预览'
    legend.replaceChildren(el('span', '', output.warning || message))
  }

  const svg = graph(view)
  const probe = el('div', 'ic-probe')
  const line = svgElement('line', { y1: 0, y2: height, stroke: '#a6dccb', 'stroke-dasharray': '3 3',
    'vector-effect': 'non-scaling-stroke' })
  svg.append(line)
  root.append(meta, svg, dates, legend)
  const wrap = el('div', 'ic-interactive')
  wrap.append(root, probe)
  const end = candles.length - 1
  const slots = Math.max(candles.length, 12)
  let index = end
  function show(i, active = true) {
    index = Math.max(0, Math.min(end, i))
    const x = width * (1 - (end - index + 0.5) / slots)
    line.setAttribute('x1', x)
    line.setAttribute('x2', x)
    line.setAttribute('visibility', active ? 'visible' : 'hidden')
    utc.textContent = active ? stamp(candles[index]) + ' UTC' : 'UTC'
    dates.classList.toggle('ic-inspecting', active)
    cells.forEach(write => write(index))
    probe.setAttribute('aria-valuenow', index)
    probe.setAttribute('aria-valuetext', stamp(candles[index]) + ' UTC ' + legend.textContent)
  }
  probe.tabIndex = 0
  probe.setAttribute('role', 'slider')
  probe.setAttribute('aria-label', '查看预览 K 线')
  probe.setAttribute('aria-valuemin', 0)
  probe.setAttribute('aria-valuemax', end)
  probe.title = '移动指针或用方向键逐根查看'
  function point(event) {
    const rect = svg.getBoundingClientRect()
    if (rect.width) show(candles.length - slots + Math.floor((event.clientX - rect.left) / rect.width * slots))
  }
  probe.addEventListener('pointermove', point)
  probe.addEventListener('pointerdown', point)
  probe.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'touch') show(end, false)
  })
  probe.addEventListener('blur', () => show(end, false))
  probe.addEventListener('keydown', event => {
    const next = { Home: 0, End: end, ArrowRight: index + 1, ArrowLeft: index - 1,
      ArrowDown: index - 1, ArrowUp: index + 1 }[event.key]
    if (!Number.isInteger(next)) return
    event.preventDefault()
    event.stopPropagation()
    show(next)
  })
  show(end, false)
  return wrap
}
