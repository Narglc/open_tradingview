import { closeClock, orderSymbols, rangePosition } from './quote-model.js'
import { $, assets, coin, el, percentage, periodName, price, volume } from './ui.js'

export function createQuotePanel({ workspace, getMarket, selectedBar, selectSymbol }) {
  let streamed = new Map()
  function updateQuotes(quotes) {
    streamed = quotes
    if (getMarket()?.mode === 'live') renderQuotes()
  }
  function quotesHealthy() {
    const now = Date.now()
    return [workspace.symbol, ...workspace.favorites].every(symbol =>
      now - streamed.get(symbol)?.timestamp <= 15000)
  }
  function quoteFor(symbol) {
    const frame = getMarket()
    const quote = streamed.get(symbol)
    if (frame?.mode === 'live' && frame.exchange === 'OKX' && quote && Date.now() - quote.timestamp <= 15000)
      return quote
    return frame?.quotes.find(q => q.symbol === symbol)
  }
  function showOHLC(bar = selectedBar()) {
    const root = $('ohlc')
    root.replaceChildren()
    const stamp = $('bar-stamp')
    const extra = $('bar-extra')
    extra.replaceChildren()
    stamp.textContent = ''
    stamp.removeAttribute('datetime')
    if (bar) {
      const iso = new Date(bar.time * 1000).toISOString()
      stamp.dateTime = iso
      stamp.textContent = iso.slice(0,16).replace('T',' ') + ' UTC'
      const pct = bar.open ? (bar.close - bar.open) / bar.open * 100 : null
      extra.append(el('span',tone(pct),percentage(pct)),el('span','','量 ' + volume(bar.volume)))
    }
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
  const filter = $('watch-query')
  const filterButton = $('filter-button')
  const sorts = document.querySelectorAll('[data-sort]')
  let sortBy, direction
  function toggleFilter() {
    const show = $('watch-search').hidden
    $('watch-search').hidden = !show
    filterButton.setAttribute('aria-expanded', String(show))
    if (show) filter.focus()
    else {
      filter.value = ''
      renderWatch()
      filterButton.focus()
    }
  }
  filterButton.addEventListener('click', toggleFilter)
  filter.addEventListener('input', renderWatch)
  filter.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      toggleFilter()
    }
  })
  for (const field of sorts) field.addEventListener('click', () => {
    const first = field.dataset.sort === 'symbol' ? 'asc' : 'desc'
    if (sortBy !== field.dataset.sort) {
      sortBy = field.dataset.sort
      direction = first
    } else if (direction === first) direction = first === 'desc' ? 'asc' : 'desc'
    else sortBy = null
    for (const btn of sorts) {
      const active = btn.dataset.sort === sortBy
      btn.dataset.order = active ? direction : ''
      btn.setAttribute('aria-pressed',String(active))
      btn.title = active ? (direction === 'asc' ? '升序' : '降序') + ' · 再次点击切换' : btn.getAttribute('aria-label')
    }
    renderWatch()
  })

  function createRow(symbol) {
    const row = el('button','watch-row')
    row.dataset.symbol = symbol
    row.setAttribute('aria-label', '查看 ' + symbol + ' 行情')
    const asset = el('span', 'row-asset')
    const text = el('span')
    text.append(el('strong', '', symbol), el('small', '', assets[symbol].en))
    asset.append(coin(symbol), text)
    const range = el('span','quote-track')
    range.append(el('i'))
    const column = el('span','watch-price')
    column.append(el('span','watch-num'),range)
    row.append(asset, column, el('span','watch-pct'))
    row.addEventListener('click', () => selectSymbol(symbol))
    return row
  }
  const rows = new Map()
  function renderWatch() {
    const root = $('watch-rows')
    const query = filter.value.toLowerCase().trim()
    const matches = workspace.favorites.filter(symbol =>
      (symbol + 'USDT ' + assets[symbol].name + ' ' + assets[symbol].en).toLowerCase().includes(query))
    const symbols = orderSymbols(matches,quoteFor,sortBy,direction)
    if (!symbols.length) {
      root.replaceChildren(el('p','watch-empty',query ? '自选中没有匹配的币种' : '点右上角 +，用星标添加自选币种'))
      return
    }
    // Keep the existing buttons (including keyboard focus) on price ticks.
    for (const [i, symbol] of symbols.entries()) {
      if (!rows.has(symbol)) rows.set(symbol,createRow(symbol))
      const row = rows.get(symbol)
      if (root.children[i] !== row) root.insertBefore(row,root.children[i] ?? null)
      const quote = quoteFor(symbol)
      row.classList.toggle('is-selected', workspace.symbol === symbol)
      row.setAttribute('aria-pressed', String(workspace.symbol === symbol))
      row.querySelector('.watch-num').textContent = price(quote?.price, symbol)
      const pct = row.querySelector('.watch-pct')
      pct.textContent = percentage(quote?.changePct)
      pct.className = 'watch-pct ' + tone(quote?.changePct)
      const track = row.querySelector('.quote-track')
      const at = rangePosition(quote)
      track.hidden = at == null
      if (at != null) {
        track.firstChild.style.left = at + '%'
        track.title = '24h 区间 ' + price(quote.low,symbol) + ' – ' + price(quote.high,symbol)
      }
    }
    while (root.children.length > symbols.length) root.lastChild.remove()
  }
  function tickClock(historical) {
    const frame = getMarket()
    const time = !historical && closeClock(frame, Date.now()/1000)
    $('candle-label').textContent = time ? '距收盘' : 'K 线状态'
    $('candle-clock').textContent = time || (historical ? '历史' : !frame ? '—' :
      frame.mode === 'snapshot' ? '快照' : '待更新')
  }
  function tone(change) {
    return Number.isFinite(change) ? (change >= 0 ? 'up' : 'down') : ''
  }
  function renderInstrument() {
    const symbol = workspace.symbol
    $('symbol-button-name').textContent = symbol + 'USDT'
    $('instrument-title').textContent = assets[symbol].name + ' / 泰达币'
    $('instrument-meta').textContent =
      symbol + '/USDT  ·  ' + periodName[workspace.interval] + (getMarket() ? '  ·  ' + getMarket().exchange : '')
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
    const values = getMarket()?.candles.slice(-48).map((c) => c.close) || []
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
    const q = quoteFor(symbol)
    $('heading-price').textContent = price(q?.price ?? getMarket()?.candles.at(-1)?.close, symbol)
    $('heading-price').className = tone(q?.changePct)
    $('band-low').textContent = price(q?.low,symbol)
    $('band-high').textContent = price(q?.high,symbol)
    $('band-volume').textContent = q ? volume(q.volume) + ' ' + symbol : '—'
    const at = rangePosition(q)
    $('band-marker').hidden = at == null
    if (at != null) $('band-marker').style.left = at + '%'
    $('heading-change').className = tone(q?.changePct)
    $('heading-change').textContent = q ? percentage(q.changePct) + ' · 24h' : ''
    $('last-price').textContent = price(q?.price, symbol)
    $('quote-change').className = 'quote-change ' + tone(q?.changePct)
    $('quote-change').textContent = percentage(q?.changePct) + '  (24h)'
    $('day-low').textContent = price(q?.low, symbol)
    $('day-high').textContent = price(q?.high, symbol)
    $('day-volume').textContent = q ? volume(q.volume) + ' ' + symbol : '—'
    $('quote-exchange').textContent = getMarket() ? getMarket().exchange + ' · 现货' : '—'
    $('range-pin').hidden = at == null
    if (at != null) $('range-pin').style.left = at + '%'
    document.title = symbol + ' ' + price(q?.price, symbol) + ' · OpenChart'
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
  new ResizeObserver(drawSpark).observe($('spark').parentElement)
  return { tickClock, showOHLC, renderWatch, renderInstrument, renderQuotes, feed, showDataTime, updateQuotes, quotesHealthy }
}
