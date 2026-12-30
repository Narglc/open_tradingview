import { assets, button as action, el, icon, percentage, price } from './ui.js'
import { createComparisonSource, defaultSymbols, ranges } from './comparison-model.js'
import { drawComparison, stamp } from './comparison-chart.js'
import './comparison.css'

const colors = ['var(--mint)', '#ffb454', '#6db5ff', '#dc94ff']

function showRanking(body, data) {
  const peak = Math.max(...data.series.map(row => Math.abs(row.change)))
  for (const [i, row] of data.ranking.entries()) {
    const { symbol, startPrice, endPrice, change } = row
    const tr = el('tr')
    const name = el('th')
    name.scope = 'row'
    name.style.setProperty('--trace', row.color)
    name.append(el('small', '', i + 1), el('span', '', symbol))
    const bar = el('td', 'comparison-bar')
    const fill = el('i')
    fill.style.width = (peak ? Math.abs(change) / peak * 50 : 0) + '%'
    bar.append(fill)
    tr.className = change < 0 ? 'comparison-loss' : change > 0 ? 'comparison-gain' : ''
    tr.append(name, el('td', '', price(startPrice, symbol)), el('td', '', price(endPrice, symbol)),
      bar, el('td', '', percentage(change)))
    body.append(tr)
  }
}

export function createComparison({ button, workspace }) {
  const source = createComparisonSource()
  const dialog = el('dialog', 'comparison-dialog')
  dialog.id = 'comparison-dialog'
  dialog.setAttribute('aria-label', '币种比较')
  dialog.innerHTML = `
    <header class="dialog-head">
      <h2><i>${icon('compare')}</i>币种比较</h2>
      <span>OKX 现货 · USDT</span>
    </header>
    <div class="comparison-scroll">
      <div class="comparison-select">
        <div class="comparison-assets" role="group" aria-label="比较币种"></div>
        <span class="comparison-count"></span>
      </div>
      <div class="comparison-tools">
        <h3>近期涨跌幅</h3>
        <span class="comparison-interval"></span>
        <span class="comparison-snapshot" hidden>快照</span>
        <div class="comparison-period" role="group" aria-label="近期区间"></div>
      </div>
      <p class="comparison-notice" role="status" hidden></p>
      <div class="comparison-message" role="status"></div>
      <div class="comparison-results" hidden>
        <div class="comparison-chart"></div>
        <section class="comparison-ranking">
          <div><h3>区间排名</h3><span class="comparison-range"></span></div>
          <table aria-label="区间表现排名">
            <thead><tr><th>币种</th><th>起点价</th><th>终点价</th><th class="comparison-bar"></th><th>涨跌幅</th></tr></thead>
            <tbody></tbody>
          </table>
        </section>
      </div>
      <p class="comparison-basis">仅比较已收盘 K 线，以各币种同一时刻的起点收盘价为 0%。手动刷新行情。</p>
    </div>`
  const find = selector => dialog.querySelector(selector)
  const choices = find('.comparison-assets')
  const periods = find('.comparison-period')
  const notice = find('.comparison-notice')
  const snapshot = find('.comparison-snapshot')
  const message = find('.comparison-message')
  const results = find('.comparison-results')
  const chart = find('.comparison-chart')
  const rows = find('tbody')
  const refresh = action('刷新', () => load(true), 'secondary-action')
  find('header').append(refresh, action('关闭', close, 'icon-button', 'close'))
  document.body.append(dialog)

  const selected = new Map()
  let primary, range, timer, disconnect
  for (const label of Object.keys(ranges)) {
    const choice = action(label, () => {
      if (range === label) return
      range = label
      load()
    })
    periods.append(choice)
  }

  function toggle(symbol) {
    if (symbol === primary) return
    if (selected.has(symbol)) selected.delete(symbol)
    else if (selected.size < colors.length) {
      const used = [...selected.values()]
      selected.set(symbol, colors.find(color => !used.includes(color)))
    }
    load()
  }

  function controls() {
    for (const item of choices.children) {
      const symbol = item.value
      const active = selected.has(symbol)
      item.disabled = symbol === primary || (!active && selected.size === colors.length)
      item.setAttribute('aria-pressed', active)
      item.style.setProperty('--trace', selected.get(symbol) ?? 'var(--soft)')
      item.innerHTML = symbol === primary ? symbol + '<small>主币</small>' : icon(active ? 'check' : 'plus') + symbol
    }
    for (const item of periods.children) item.setAttribute('aria-pressed', item.textContent === range)
    find('.comparison-count').textContent = selected.size + ' / ' + colors.length
    find('.comparison-interval').textContent = ranges[range].interval
  }

  function status(state, text, control) {
    dialog.dataset.state = state
    message.hidden = state === 'ready'
    results.hidden = !message.hidden
    refresh.disabled = state === 'loading' || selected.size < 2
    message.replaceChildren()
    if (text) message.append(el('p', '', text))
    if (control) message.append(control)
  }

  function clear() {
    disconnect?.()
    disconnect = null
    chart.replaceChildren()
    rows.replaceChildren()
    snapshot.hidden = notice.hidden = true
    notice.textContent = ''
  }

  function show(data) {
    if (data.failed) {
      status('error', data.failed.join('、') + ' 行情加载失败，请重试或调整币种。', action('重试', () => load(), 'secondary-action'))
      return
    }
    snapshot.hidden = !data.snapshots.length
    const notes = []
    if (data.snapshots.length && data.snapshots.length < selected.size)
      notes.push(data.snapshots.join('、') + ' 使用快照')
    if (data.partial) notes.push('共同区间不足 ' + range + '，按实际区间计算')
    if (data.lagging) notes.push('末根时间不同，已对齐到最后一次共同收盘')
    const gaps = data.series.filter(row => row.missing).map(row => row.symbol + ' 缺 ' + row.missing + ' 根')
    if (gaps.length) notes.push(gaps.join('、') + '，缺口处断线')
    notice.textContent = notes.join(' · ')
    notice.hidden = !notes.length
    if (!data.series.length) {
      status('empty', '共同收盘数据不足，请切换区间或调整币种。')
      return
    }
    for (const row of data.series) row.color = selected.get(row.symbol)
    find('.comparison-range').textContent = stamp(data.start) + ' → ' + stamp(data.end) + ' UTC'
    showRanking(rows, data)
    status('ready')
    disconnect = drawComparison(chart, data)
  }

  function stop() {
    clearTimeout(timer)
    source.cancel()
    clear()
  }

  function cancel() {
    stop()
    status('cancelled', '已取消加载', action('重新加载', () => load(), 'secondary-action'))
  }

  function load(force = false) {
    clearTimeout(timer)
    clear()
    controls()
    if (selected.size < 2) {
      source.cancel()
      status('empty', '再选一个币种，与 ' + primary + ' 比较。')
      return
    }
    status('loading', '正在读取 ' + ranges[range].interval + ' K 线…', action('取消加载', cancel, 'secondary-action'))
    // Coalesce rapid toggles. The source keeps pending reads for retained
    // symbols and discards results from earlier periods and closed dialogs.
    timer = setTimeout(async () => {
      timer = null
      const data = await source.load([...selected.keys()], range, force)
      if (data && !timer && dialog.open) show(data)
    }, 140)
  }

  function open() {
    if (dialog.open) return
    primary = workspace.symbol
    range = '24h'
    selected.clear()
    defaultSymbols(primary).forEach((symbol, i) => selected.set(symbol, colors[i]))
    choices.replaceChildren()
    for (const symbol of [primary, ...Object.keys(assets).filter(key => key !== primary)]) {
      const item = action(symbol, () => toggle(symbol))
      item.value = symbol
      item.title = assets[symbol].name + ' · ' + symbol + '/USDT' + (symbol === primary ? ' · 主币' : '')
      choices.append(item)
    }
    load()
    dialog.showModal()
    find('.comparison-scroll').scrollTop = 0
  }

  function close() {
    stop()
    dialog.close()
  }
  dialog.addEventListener('keydown', event => event.stopPropagation())
  dialog.addEventListener('cancel', stop)
  dialog.addEventListener('close', () => { if (!dialog.open) stop() })
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const r = dialog.getBoundingClientRect()
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close()
  })
  button.setAttribute('aria-haspopup', 'dialog')
  button.setAttribute('aria-controls', dialog.id)
  button.addEventListener('click', open)
  return { open }
}
