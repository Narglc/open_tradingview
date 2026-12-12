import { button, el, periodName, quotePrecision } from './ui.js'

const fields = [
  ['open', '开盘'], ['high', '最高'], ['low', '最低'], ['close', '收盘'], ['volume', '成交量'],
]
const rawNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 })
const modeLabels = { latest: '最新 K 线', hover: '十字线', manual: '手动选中' }
const markerLabels = { aboveBar: '上方标记', belowBar: '下方标记', inBar: '柱内标记' }
const shapeLabels = { arrowUp: '上箭头', arrowDown: '下箭头', circle: '圆点', square: '方块' }

function studyFormatter(study, priceDigits) {
  const format = study.format ?? (study.title === 'VOLUME' ? 'volume' : '')
  const options = {}
  if (format === 'volume') Object.assign(options, { notation: 'compact', maximumFractionDigits: 2 })
  if (format === 'percent') Object.assign(options, { style: 'unit', unit: 'percent', unitDisplay: 'narrow' })

  let digits = study.precision
  if (!Number.isInteger(digits) || digits < 0 || digits > 20) {
    if (format === 'price') digits = priceDigits
    else if (format === 'percent') digits = 2
    else digits = null
  }
  if (digits !== null) {
    options.minimumFractionDigits = digits
    options.maximumFractionDigits = digits
  } else if (format !== 'volume') {
    options.maximumSignificantDigits = 7
  }
  return new Intl.NumberFormat('en-US', options)
}

function addRow(list, label, withSwatch = false) {
  const row = el('div', 'inspector-row')
  const term = el('dt')
  const value = el('dd')
  const swatch = withSwatch ? el('i', 'inspector-swatch') : null
  if (swatch) {
    swatch.setAttribute('aria-hidden', 'true')
    term.append(swatch)
  }
  term.append(el('span', '', label))
  row.append(term, value)
  list.append(row)
  return { term, value, swatch }
}

function createStudyGroup(study, priceDigits) {
  const group = el('section', 'inspector-study')
  const title = study.title || '未命名指标'
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', title)
  group.dataset.inspectorStudy = study.id
  const plots = el('dl')
  const markers = el('dl', 'inspector-markers')
  const empty = el('p', 'inspector-empty-row', '本根无标记')
  group.append(el('h4', '', title), plots, markers, empty)
  const rows = (study.plots || []).map((plot, i) => ({
    plot, ...addRow(plots, plot.title || `曲线 ${i + 1}`, true),
  }))
  const formatter = studyFormatter(study, priceDigits)
  const markersByTime = new Map()
  for (const marker of study.markers || []) {
    if (!markersByTime.has(marker.time)) markersByTime.set(marker.time, [])
    markersByTime.get(marker.time).push(marker)
  }
  let displayedMarkers

  return {
    group,
    update(index, time) {
      const source = index - (study.offset || 0)
      for (const { plot, value, swatch } of rows) {
        const number = plot.values[source]
        if (Number.isFinite(number)) {
          value.textContent = formatter.format(number)
          value.title = String(number)
        } else {
          value.textContent = '—'
          value.title = '本根无数值'
        }
        swatch.style.backgroundColor = plot.colors?.[source] || plot.color || ''
      }
      // Pine resolves marker offsets to candle times before producing its output.
      const matches = markersByTime.get(time)
      if (matches !== displayedMarkers) {
        markers.replaceChildren()
        for (const marker of matches || []) {
          const row = addRow(markers, markerLabels[marker.position] || '标记', true)
          const shape = marker.shape || (marker.position === 'aboveBar' ? 'arrowDown' : 'arrowUp')
          row.value.textContent = marker.text || shapeLabels[shape] || '标记'
          row.swatch.style.backgroundColor = marker.color || ''
        }
        displayedMarkers = matches
      }
      empty.hidden = rows.length > 0 || Boolean(matches?.length)
    },
  }
}

/** Mount inside a dedicated container. Load inspector.css alongside this module. */
export function createInspector(container, onReadout) {
  const root = el('section', 'otv-inspector')
  root.setAttribute('aria-label', '数据窗口')
  const empty = el('p', 'inspector-empty', '暂无 K 线数据')
  const header = el('header', 'inspector-header')
  const market = el('div', 'inspector-market')
  const pair = el('h3')
  const meta = el('p')
  market.append(pair, meta)
  const controls = el('div', 'inspector-controls')
  controls.setAttribute('role', 'group')
  controls.setAttribute('aria-label', '逐根查看 K 线')
  const previous = button('前一根', () => step(-1), 'inspector-prev', 'chevron')
  const next = button('后一根', () => step(1), 'inspector-next', 'chevron')
  const latest = button('回到最新', () => {
    manualTime = hoverTime = null
    update()
  })
  latest.textContent = '最新'
  controls.append(previous, next, latest)
  header.append(market, controls)

  const stamp = el('div', 'inspector-stamp')
  stamp.title = '轻点主图中的 K 线可固定该根读数'
  const mode = el('span')
  const time = el('time')
  stamp.append(mode, time)
  const quotes = el('dl', 'inspector-quotes')
  quotes.setAttribute('aria-label', 'K 线行情')
  const unit = el('small', 'inspector-unit')
  const quotesByField = new Map()
  for (const [field, label] of fields) {
    const { term, value } = addRow(quotes, label)
    if (field === 'volume') term.append(unit)
    value.dataset.field = field
    quotesByField.set(field, value)
  }
  const studies = el('div', 'inspector-studies')
  container.append(root)

  let identity = null
  let historical = false
  let candles = []
  let indexByTime = new Map()
  let manualTime = null
  let hoverTime = null
  let priceFormat
  let studyGroups = []

  function currentIndex() {
    return indexByTime.get(hoverTime) ?? indexByTime.get(manualTime) ?? candles.length - 1
  }

  function update() {
    const index = currentIndex()
    const bar = candles[index]
    if (!bar) return
    const selection = hoverTime !== null ? 'hover' : manualTime !== null ? 'manual' : 'latest'
    root.dataset.mode = selection
    mode.textContent = historical && selection === 'latest' ? '窗口末根' : modeLabels[selection]
    const iso = new Date(bar.time * 1000).toISOString()
    time.dateTime = iso
    time.textContent = iso.slice(0, 19).replace('T', ' ') + ' UTC'
    previous.disabled = index === 0
    next.disabled = index === candles.length - 1
    latest.disabled = selection === 'latest'
    quotes.dataset.direction = bar.close >= bar.open ? 'up' : 'down'
    for (const [field, cell] of quotesByField) {
      const number = bar[field]
      const formatter = field === 'volume' ? rawNumber : priceFormat
      cell.textContent = Number.isFinite(number) ? formatter.format(number) : '—'
    }
    for (const study of studyGroups) study.update(index, bar.time)
    onReadout?.(bar)
  }

  function selectBar(index) {
    if (!Number.isInteger(index) || index < 0 || index >= candles.length) return
    manualTime = candles[index].time
    hoverTime = null
    update()
  }

  function step(delta) {
    selectBar(currentIndex() + delta)
  }

  function setHover(indexOrNull) {
    const hovered = Number.isInteger(indexOrNull) ? candles[indexOrNull]?.time ?? null : null
    if (hovered === hoverTime) {
      // The chart resets its legends on pointer leave even after a click has
      // already cleared the inspector's hover. Reapply the pinned candle.
      const selected = candles[currentIndex()]
      if (selected) onReadout?.(selected)
      return
    }
    hoverTime = hovered
    update()
  }

  function clear() {
    identity = manualTime = hoverTime = null
    candles = []
    indexByTime.clear()
    studyGroups = []
    studies.replaceChildren()
    root.dataset.mode = 'empty'
    root.replaceChildren(empty)
  }

  function setData(frame, renderedStudies = []) {
    if (!frame?.candles?.length) return clear()
    const { symbol, interval, exchange } = frame
    historical = Boolean(frame.historical)
    latest.textContent = historical ? '末根' : '最新'
    latest.title = historical ? '回到历史窗口末根' : '回到最新'
    latest.setAttribute('aria-label', latest.title)
    const key = JSON.stringify([exchange, symbol, interval])
    candles = frame.candles
    indexByTime = new Map(candles.map((bar, i) => [bar.time, i]))
    if (key !== identity || !indexByTime.has(manualTime)) manualTime = null
    if (key !== identity || !indexByTime.has(hoverTime)) hoverTime = null
    if (identity === null) root.replaceChildren(header, stamp, quotes, studies)
    identity = key
    pair.textContent = symbol + '/USDT'
    meta.textContent = [exchange, periodName[interval] || interval].filter(Boolean).join(' · ')
    unit.textContent = symbol
    const digits = quotePrecision(symbol, candles.at(-1).close)
    priceFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: 20 })
    studyGroups = renderedStudies.filter(s => s.visible !== false).map(s => createStudyGroup(s, digits))
    studies.replaceChildren(...studyGroups.map(s => s.group))
    update()
  }

  clear()
  return {
    setData, setHover, selectBar, clear,
    get selectedBar() { return candles[currentIndex()] },
    get pinnedTime() { return manualTime },
  }
}
