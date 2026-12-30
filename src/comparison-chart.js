import { el, icon, percentage } from './ui.js'

const clamp = (value, low, high) => Math.max(low, Math.min(value, high))
export const stamp = time => new Date(time * 1000).toISOString().slice(0, 16).replace('T', ' ')

export function comparisonPlot({ series }, width, height) {
  const last = series[0].values.length - 1
  const left = 7, right = width - 64, top = 13, bottom = height - 27
  const values = series.flatMap(row => row.values).filter(Number.isFinite)
  const low = Math.min(...values), high = Math.max(...values)
  const target = Math.max(0.01, (high - low) / (height < 240 ? 4 : 6))
  const unit = 10 ** Math.floor(Math.log10(target))
  const scale = ([1, 2, 2.5, 5].find(n => n * unit >= target) ?? 10) * unit
  const firstTick = Math.floor(low / scale), lastTick = Math.ceil(high / scale)
  const min = firstTick === lastTick ? -1 : firstTick
  const max = firstTick === lastTick ? 1 : lastTick
  const ticks = Array.from({ length: max - min + 1 }, (_, i) => (min + i) * scale)
  const x = i => left + (right - left) * i / last
  const y = value => bottom - (bottom - top) * (value / scale - min) / (max - min)
  const indexAt = px => clamp(Math.round((px - left) / (right - left) * last), 0, last)
  const paths = series.map(({ values }) => values.map((value, i) => {
    if (value == null) return ''
    const start = values[i - 1] == null
    const point = x(i).toFixed(2) + ',' + y(value).toFixed(2)
    // A lone observation has no neighbour to draw to. Give it a round cap.
    return (start ? 'M' : 'L') + point + (start && values[i + 1] == null ? 'h0' : '')
  }).join(''))
  return { left, right, top, bottom, x, y, ticks, paths, indexAt }
}

function grid(data, plot) {
  const { start, end, step } = data
  const { left, right, top, bottom, x, y, ticks } = plot
  const last = (end - start) / step
  const short = end - start <= 86400
  const withHour = !short && end - start < 604800
  const divisions = clamp(Math.floor((right - left) / (withHour ? 116 : 84)), 1, Math.min(7, last))
  let markup = ''
  for (let i = 0; i <= divisions; i++) {
    const index = Math.round(last * i / divisions)
    const utc = stamp(start + index * step)
    const label = short ? utc.slice(11) : utc.slice(5, withHour ? 16 : 10)
    const anchor = i === 0 ? 'start' : i === divisions ? 'end' : 'middle'
    markup += `<path d="M${x(index)} ${top}V${bottom}"/>
      <text x="${x(index)}" y="${bottom + 19}" text-anchor="${anchor}">${label}</text>`
  }
  for (const value of ticks) {
    markup += `<path class="${value === 0 ? 'comparison-zero' : ''}" d="M${left} ${y(value)}H${right}"/>
      <text x="${right + 9}" y="${y(value) + 4}">${value === 0 ? '0%' : percentage(value)}</text>`
  }
  return markup
}

export function drawComparison(root, data) {
  const { series, start, step } = data
  const last = series[0].values.length - 1
  root.innerHTML = `
    <div class="comparison-readings">
      <div class="comparison-legend"></div>
      <span><i>${icon('crosshair')}</i><time></time></span>
    </div>
    <div class="comparison-plot" tabindex="0" role="slider" aria-label="各币种收盘涨跌幅"
      aria-valuemin="0" aria-valuemax="${last}">
      <svg width="100%" height="100%" aria-hidden="true"></svg>
    </div>`
  const legend = root.querySelector('.comparison-legend')
  const clock = root.querySelector('time')
  const area = root.querySelector('.comparison-plot')
  const svg = area.querySelector('svg')
  const readings = series.map(row => {
    const label = el('span', '', row.symbol)
    label.style.setProperty('--trace', row.color)
    const value = el('b')
    label.append(value)
    legend.append(label)
    return value
  })
  let plot, crosshair, dots, index = last

  function show(i, pointerY) {
    if (!plot) return
    const { x, y, left, right, top, bottom } = plot
    index = clamp(i, 0, last)
    const px = x(index)
    const py = pointerY == null ? y(series[0].values[index] ?? 0) : clamp(pointerY, top, bottom)
    const active = pointerY != null || index !== last
    crosshair.setAttribute('d', active ? `M${px} ${top}V${bottom}M${left} ${py}H${right}` : '')
    const time = start + index * step
    clock.dateTime = new Date(time * 1000).toISOString()
    clock.textContent = stamp(time).slice(5) + ' UTC'
    const labels = series.map(({ symbol, values }, n) => {
      const value = values[index]
      dots[n].setAttribute('cx', px)
      dots[n].setAttribute('cy', y(value ?? 0))
      dots[n].setAttribute('r', value == null ? 0 : 3.5)
      readings[n].textContent = percentage(value)
      return symbol + ' ' + (value == null ? '缺失' : percentage(value))
    })
    area.setAttribute('aria-valuenow', index)
    area.setAttribute('aria-valuetext', clock.textContent + '，' + labels.join('，'))
  }

  function draw() {
    const { clientWidth: width, clientHeight: height } = area
    if (!width || !height) return
    plot = comparisonPlot(data, width, height)
    svg.innerHTML = `<g class="comparison-grid">${grid(data, plot)}</g>
      ${series.map((row, i) => `<path class="comparison-line" stroke="${row.color}" d="${plot.paths[i]}"/>`).join('')}
      <path class="comparison-crosshair"/>
      ${series.map(row => `<circle fill="${row.color}"/>`).join('')}`
    crosshair = svg.querySelector('.comparison-crosshair')
    dots = svg.querySelectorAll('circle')
    show(index)
  }

  function point(event) {
    if (!plot) return
    const rect = area.getBoundingClientRect()
    show(plot.indexAt(event.clientX - rect.left), event.clientY - rect.top)
  }
  area.addEventListener('pointerdown', point)
  area.addEventListener('pointermove', point)
  area.addEventListener('pointerleave', event => { if (event.pointerType !== 'touch') show(last) })
  area.addEventListener('blur', () => show(last))
  area.addEventListener('keydown', event => {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: last }[event.key]
    if (next == null) return
    event.preventDefault()
    show(next)
  })
  draw()
  const observer = new ResizeObserver(draw)
  observer.observe(area)
  return () => observer.disconnect()
}
