import { CandlestickSeries, ColorType, CrosshairMode, LineSeries, createChart } from 'lightweight-charts'
import { computeBuiltin, DOWN, UP } from './chart/builtins.js'
import { restoreRange } from './chart/viewport.js'
import { assets, button, coin, el, intervals, price, quotePrecision } from './ui.js'
import { averages, linkedIndex } from './multichart-model.js'

function picker(label, options, change) {
  const select = el('select')
  select.setAttribute('aria-label', label)
  for (const [id, text] of Object.entries(options)) select.add(new Option(text, id))
  select.addEventListener('change', () => change(select.value))
  return select
}

export function showReading(node, frame, time, average) {
  const index = time == null ? frame.candles.length - 1 : linkedIndex(frame, time)
  const bar = frame.candles[index]
  node.replaceChildren()
  node.dataset.linked = String(time != null)
  const stamp = el('time')
  stamp.dateTime = new Date((bar?.time ?? time) * 1000).toISOString()
  stamp.textContent = stamp.dateTime.slice(5, 16).replace('T', ' ') + ' UTC'
  node.append(stamp)
  if (!bar) {
    node.append('该时段无数据')
    return
  }
  const tone = bar.close >= bar.open ? 'up' : 'down'
  for (const [field, label] of [['open', '开'], ['high', '高'], ['low', '低'], ['close', '收']]) {
    const cell = el('span', 'mc-' + field, label)
    cell.append(el('b', tone, price(bar[field], frame.symbol)))
    node.append(cell)
  }
  const value = average?.values[index]
  if (Number.isFinite(value)) {
    const digits = quotePrecision(frame.symbol, bar.close)
    node.append(el('span', 'mc-mean', average.title + ' ' + value.toFixed(digits)))
  }
  return bar
}

export function createPane(wrap, index, actions) {
  const root = el('section', 'mc-pane')
  root.setAttribute('aria-label', '副图 ' + (index + 1))
  const header = el('div', 'mc-header')
  const symbols = Object.fromEntries(Object.keys(assets).map(id => [id, id + '/USDT']))
  const symbol = picker('副图交易对', symbols, value => actions.change(index, { symbol: value }))
  const interval = picker('副图周期', intervals, value => actions.change(index, { interval: value }))
  const average = picker('副图均线', averages, value => actions.change(index, { average: value }))
  const badge = el('span', 'mc-badge')
  const swap = button('与主图交换', () => actions.swap(index), 'mc-swap')
  swap.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h17l-4-4M21 16H4l4 4"/></svg><span>换主图</span>'
  const status = el('span', 'mc-status')
  status.setAttribute('role', 'status')
  const retry = button('重新加载副图', () => actions.retry(index), 'mc-retry')
  retry.textContent = '重试'
  retry.hidden = true
  const reading = el('div', 'mc-reading')
  const plot = el('div', 'mc-plot')
  const message = el('div', 'mc-message')
  message.append(status, retry)
  header.append(badge, symbol, interval, average, swap)
  root.append(header, reading, plot, message)
  wrap.append(root)

  const chart = createChart(plot, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: '#10141c' },
      textColor: '#8896ac', fontFamily: 'Inter, system-ui, sans-serif', fontSize: 11,
    },
    grid: { vertLines: { color: '#1d2430' }, horzLines: { color: '#1d2430' } },
    timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 3, borderColor: '#2a3240', barSpacing: 7 },
    rightPriceScale: { borderColor: '#2a3240', scaleMargins: { top: 0.1, bottom: 0.1 } },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: { color: '#8694aa', labelBackgroundColor: '#39445a' },
      horzLine: { color: '#8694aa', labelBackgroundColor: '#39445a' },
    },
    handleScroll: { vertTouchDrag: false },
  })
  const series = chart.addSeries(CandlestickSeries, {
    upColor: UP, downColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, borderVisible: false,
  })
  const scale = chart.timeScale()
  let frame, line, mean, source, stop, averageId, cursorTime = null
  let linked = false, nativeCursor = false

  function cursor(time, native = false) {
    cursorTime = time
    nativeCursor = native
    if (!frame) return
    const bar = showReading(reading, frame, time, mean)
    if (native) {
      linked = false
      return
    }
    const x = time != null && bar ? scale.timeToCoordinate(bar.time) : null
    if (x != null && x >= 0 && x < scale.width()) {
      chart.setCrosshairPosition(bar.close, bar.time, series)
      linked = true
    } else if (linked) {
      chart.clearCrosshairPosition()
      linked = false
    }
  }
  function move(event) {
    // Programmatic moves on peers must never feed back into the source.
    if (event.sourceEvent) actions.hover(index, event.time ?? null)
  }
  chart.subscribeCrosshairMove(move)
  plot.addEventListener('pointerleave', () => actions.hover(index, null))

  function drawMean() {
    if (averageId === 'off') {
      if (line) chart.removeSeries(line)
      line = mean = null
      return
    }
    const [kind, length] = averages[averageId].split(' ')
    mean = computeBuiltin(kind.toLowerCase(), { length: Number(length) }, frame.candles).plots[0]
    line ??= chart.addSeries(LineSeries, { priceLineVisible: false, lastValueVisible: false, lineWidth: 1 })
    line.applyOptions({ color: mean.color })
    line.setData(frame.candles.map(({ time }, i) => {
      const value = mean.values[i]
      return Number.isFinite(value) ? { time, value } : { time }
    }))
  }
  function showStatus(text, failed = false) {
    status.textContent = text
    retry.hidden = !failed
    message.hidden = !text
    message.classList.toggle('mc-notice', !!frame)
    root.dataset.state = failed ? 'error' : frame ? 'ready' : 'loading'
  }
  function render(next) {
    const bars = next.candles
    const previous = frame?.candles
    const range = previous && restoreRange(scale.getVisibleLogicalRange(), previous, bars,
      new Map(bars.map((bar, i) => [bar.time, i])))
    const precision = quotePrecision(next.symbol, bars.at(-1).close, true)
    series.applyOptions({ priceFormat: { type: 'price', precision, minMove: 10 ** -precision } })
    series.setData(bars)
    frame = next
    drawMean()
    if (range) scale.setVisibleLogicalRange(range)
    else {
      chart.priceScale('right').setAutoScale(true)
      scale.scrollToPosition(3, false)
    }
    cursor(cursorTime, nativeCursor)
    const timestamp = next.candlesAsOf ?? next.asOf ?? bars.at(-1).time
    showStatus(next.mode === 'snapshot' ? '快照 · ' + new Date(timestamp * 1000).toISOString().slice(5, 16).replace('T', ' ') + ' UTC' : '')
  }
  function release() {
    stop?.()
    stop = source = null
  }
  function configure(settings, primary, syncInterval, swapping) {
    const period = syncInterval ? primary.interval : settings.interval
    const mirror = settings.symbol === primary.symbol && period === primary.interval
    const nextSource = mirror && !primary.historical ? 'main' : settings.symbol + ':' + period
    if (!badge.firstChild?.classList.contains('coin-' + settings.symbol)) badge.replaceChildren(coin(settings.symbol))
    symbol.value = settings.symbol
    interval.value = period
    symbol.disabled = average.disabled = !!swapping
    interval.disabled = syncInterval || !!swapping
    interval.title = syncInterval ? '跟随主图周期' : '副图周期'
    swap.disabled = mirror || !!swapping
    swap.title = mirror ? '与主图相同' : '与主图交换'
    const changedMean = averageId !== settings.average
    average.value = averageId = settings.average
    if (nextSource !== source || (mirror && source === 'main' &&
        (frame?.symbol !== primary.symbol || frame.interval !== primary.interval))) {
      release()
      source = nextSource
      frame = mean = null
      series.setData([])
      line?.setData([])
      reading.replaceChildren()
      chart.clearCrosshairPosition()
      showStatus('正在加载行情…')
      if (source !== 'main') {
        stop = actions.watch({
          symbol: settings.symbol, interval: period, onFrame: render,
          onError: () => showStatus(frame ? '更新失败 · 保留上次行情' : '行情加载失败', true),
        })
      }
    }
    if (source === 'main' && frame !== primary) render(primary)
    else if (changedMean && frame) {
      drawMean()
      cursor(cursorTime, nativeCursor)
    }
  }
  function destroy() {
    release()
    chart.unsubscribeCrosshairMove(move)
    chart.remove()
    root.remove()
  }
  return { configure, cursor, release, destroy, get source() { return source } }
}
