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
  function renderWatch() {
    const root = $('watch-rows')
    const rows = root.querySelectorAll('.watch-row')
    if (rows.length && rows.length === workspace.favorites.length &&
        workspace.favorites.every((symbol, i) => symbol === rows[i].dataset.symbol)) {
      rows.forEach(row => {
        const { symbol } = row.dataset
        const quote = quoteFor(symbol)
        row.classList.toggle('is-selected', workspace.symbol === symbol)
        row.setAttribute('aria-pressed', String(workspace.symbol === symbol))
        row.querySelector('.watch-num').textContent = price(quote?.price, symbol)
        const pct = row.querySelector('.watch-pct')
        pct.textContent = percentage(quote?.changePct)
        pct.className = 'watch-pct ' + tone(quote?.changePct)
      })
      return
    }
    root.replaceChildren()
    workspace.favorites.forEach((symbol) => {
      const quote = quoteFor(symbol)
      const row = el('button', 'watch-row' + (workspace.symbol === symbol ? ' is-selected' : ''))
      row.dataset.symbol = symbol
      row.setAttribute('aria-label', '查看 ' + symbol + ' 行情')
      row.setAttribute('aria-pressed', String(workspace.symbol === symbol))
      const asset = el('span', 'row-asset')
      const text = el('span')
      text.append(el('strong', '', symbol), el('small', '', assets[symbol].en))
      asset.append(coin(symbol), text)
      row.append(
        asset,
        el('span', 'watch-num', price(quote?.price, symbol)),
        el('span', 'watch-pct ' + tone(quote?.changePct), percentage(quote?.changePct)),
      )
      row.addEventListener('click', () => selectSymbol(symbol))
      root.append(row)
    })
    if (!workspace.favorites.length) root.append(el('p', 'watch-empty', '点右上角 +，用星标添加自选币种'))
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
    $('heading-change').className = tone(q?.changePct)
    $('heading-change').textContent = q ? percentage(q.changePct) + ' · 24h' : ''
    $('last-price').textContent = price(q?.price, symbol)
    $('quote-change').className = 'quote-change ' + tone(q?.changePct)
    $('quote-change').textContent = percentage(q?.changePct) + '  (24h)'
    $('day-low').textContent = price(q?.low, symbol)
    $('day-high').textContent = price(q?.high, symbol)
    $('day-volume').textContent = q ? volume(q.volume) + ' ' + symbol : '—'
    $('quote-exchange').textContent = getMarket() ? getMarket().exchange + ' · 现货' : '—'
    $('range-pin').hidden = !q
    if (q)
      $('range-pin').style.left =
        Math.max(0, Math.min(100, ((q.price - q.low) / (q.high - q.low || 1)) * 100)) + '%'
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
  return { showOHLC, renderWatch, renderInstrument, renderQuotes, feed, showDataTime, updateQuotes, quotesHealthy }
}
