import { assets, button as action, coin, el, icon, intervals, periodName } from './ui.js'
import { seconds } from './periods.js'
import { backfillPlan, maxPages, nextCursor, pageSize } from './cache-model.js'
import './cache-dialog.css'

const now = () => Math.floor(Date.now() / 1000)
const iso = time => new Date(time * 1000).toISOString().slice(0, 16)
const stamp = time => iso(time).replace('T', ' ')
const number = n => n.toLocaleString('en-US')
const bars = n => number(n) + ' 根'

function capacity(bytes) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++ }
  return number(Number(bytes.toFixed(2))) + ' ' + units[i]
}

async function read(url, signal) {
  const response = await fetch(url, {
    cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw Error(data?.error || '请求失败（HTTP ' + response.status + '）')
  if (!data) throw Error('响应格式无效')
  return data
}

const reason = error => error.name === 'TimeoutError' ? '请求超时，请重试' : error.message

export function createCacheDialog({ button, workspace, locate, cancelLocate }) {
  const dialog = el('dialog', 'cache-dialog')
  dialog.id = 'cache-dialog'
  dialog.setAttribute('aria-label', '历史缓存')
  dialog.innerHTML = `
    <header class="dialog-head">
      <h2><i>${icon('database')}</i>历史缓存</h2>
      <span class="cache-size"></span>
    </header>
    <div class="cache-scroll"><fieldset class="cache-grid">
      <section class="cache-overview">
        <h3>缓存覆盖 <span></span></h3>
        <div class="cache-markets"></div>
      </section>
      <section class="cache-detail">
        <div class="cache-market">
          <select aria-label="交易对"></select>
          <select aria-label="缓存周期"></select>
          <small>OKX 现货 · 已收盘</small>
        </div>
        <h3>连续段 <span class="cache-note"></span></h3>
        <div class="cache-track" aria-hidden="true"></div>
        <div class="cache-segments"></div>
        <div class="cache-tools">
          <label for="cache-date">定位与补齐时间（UTC）</label>
          <div class="cache-shortcuts"></div>
          <div class="cache-line">
            <input type="datetime-local" required id="cache-date">
          </div>
          <div class="cache-line">
            <select aria-label="补齐页数"></select>
          </div>
          <p class="cache-preview"></p>
        </div>
      </section>
    </fieldset></div>
    <footer><p role="status"></p></footer>`
  const find = selector => dialog.querySelector(selector)
  const grid = find('fieldset')
  const size = find('.cache-size')
  const list = find('.cache-markets')
  const segments = find('.cache-segments')
  const track = find('.cache-track')
  const note = find('.cache-note')
  const [symbol, interval, pages] = dialog.querySelectorAll('select')
  const date = find('input')
  const preview = find('.cache-preview')
  const status = find('[role=status]')
  const refresh = action('刷新', () => { report(''); reload() }, 'secondary-action')
  const jump = action('跳转主图', go, 'primary-action')
  const fill = action('向前补齐', backfill, 'secondary-action')
  const cancel = action('取消补齐', () => task?.cancel(), 'secondary-action')
  cancel.hidden = true
  find('header').append(refresh, action('关闭', close, 'icon-button', 'close'))
  date.after(jump)
  pages.after(fill)
  find('footer').append(cancel)
  const symbols = Object.keys(assets)
  for (const key of symbols) symbol.add(new Option(key + 'USDT', key))
  for (const [key, label] of Object.entries(periodName)) interval.add(new Option(label, key))
  for (let i = 1; i <= maxPages; i++) pages.add(new Option(i + ' 页 · ' + bars(i * pageSize), i))
  for (const days of [0, 1, 7, 30]) {
    find('.cache-shortcuts').append(action(days ? days + ' 天前' : '最近收盘', () => {
      choose(days ? now() - days * 86400 : latest())
    }))
  }
  document.body.append(dialog)

  let enabled = false, reading, task
  const market = () => ({ symbol: symbol.value, interval: interval.value })
  const time = () => Date.parse(date.value + 'Z') / 1000
  const plan = () => backfillPlan(interval.value, time(), Number(pages.value), now())
  const latest = () => backfillPlan(interval.value, now(), 1, now()).last

  function report(message, failed = false) {
    status.textContent = message
    status.classList.toggle('cache-error', failed)
  }

  function updatePlan() {
    date.max = iso(now())
    try {
      const { first, last, count } = plan()
      preview.textContent = '向前最多 ' + bars(count) + ' · ' + stamp(first) + ' 至 ' + stamp(last) + ' UTC'
      preview.classList.remove('cache-error')
      jump.disabled = false
      fill.disabled = !enabled || !!reading
    } catch (error) {
      preview.textContent = error.message
      preview.classList.add('cache-error')
      jump.disabled = fill.disabled = true
    }
  }

  function choose(value) {
    date.value = iso(value)
    report('')
    updatePlan()
  }

  function row({ symbol: asset, interval: period, first, last, count, missing }) {
    const item = action(asset + 'USDT ' + intervals[period], () => {
      symbol.value = asset
      interval.value = period
      changeMarket()
    }, 'cache-row')
    item.value = asset + ':' + period
    const name = el('strong', '', asset + 'USDT')
    name.append(el('span', '', intervals[period]))
    const stats = el('span', 'cache-stats', bars(count))
    stats.append(el('small', missing ? 'cache-gap' : '', missing ? '缺 ' + bars(missing) : '无缺口'))
    item.replaceChildren(coin(asset), name, stats, el('small', 'cache-span', stamp(first) + ' — ' + stamp(last)))
    return item
  }

  function showSegments({ segments: ranges, truncated }) {
    const step = seconds[interval.value]
    const pick = value => action(stamp(value), () => choose(value))
    const stripe = (count, kind) => {
      const part = el('i', kind)
      part.style.flexGrow = count
      track.prepend(part)
    }
    note.textContent = truncated ? '仅显示最近 ' + ranges.length + ' 段 · UTC' : '点击时间选择 · UTC'
    segments.replaceChildren()
    if (!ranges.length) segments.textContent = '此交易对和周期暂无缓存，可按日期补齐。'
    for (const [i, range] of ranges.entries()) {
      const { first, last, count } = range
      if (i) {
        const end = ranges[i - 1].first - step
        const missing = (end - last) / step
        const gap = action('选择缺口末根', () => choose(end), 'cache-gap cache-bridge')
        gap.textContent = '缺 ' + bars(missing) + ' · 选择缺口末根'
        gap.title = stamp(last + step) + ' 至 ' + stamp(end) + ' UTC'
        segments.append(gap)
        stripe(missing, 'cache-gap')
      }
      const line = el('div', 'cache-range')
      line.append(pick(first))
      if (first !== last) line.append('—', pick(last))
      line.append(el('span', '', bars(count)))
      segments.append(line)
      stripe(count)
    }
  }

  function clearDetail(message) {
    note.textContent = ''
    track.replaceChildren()
    segments.textContent = message
    segments.classList.remove('cache-error')
  }

  function startRead() {
    reading?.abort()
    reading = new AbortController()
    return reading.signal
  }

  function changeMarket() {
    report('')
    if (enabled) loadSegments()
    else updatePlan()
  }

  async function loadSegments() {
    const signal = startRead()
    const selected = market()
    updatePlan()
    for (const item of list.querySelectorAll('button')) {
      const active = item.value === selected.symbol + ':' + selected.interval
      item.setAttribute('aria-pressed', String(active))
      if (active) {
        // Scroll only the market list, keeping the phone's date controls in place.
        const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top
        if (top < 0 || top + item.offsetHeight > list.clientHeight)
          list.scrollTop += top - (list.clientHeight - item.offsetHeight) / 2
      }
    }
    clearDetail('正在读取连续段…')
    try {
      const data = await read('/api/cache?' + new URLSearchParams(selected), signal)
      if (signal.aborted) return
      if (data.symbol !== selected.symbol || data.interval !== selected.interval ||
          typeof data.enabled !== 'boolean' || !Array.isArray(data.segments)) throw Error('连续段响应无效')
      if (!data.enabled) {
        enabled = false
        clearDetail('历史缓存未启用')
      } else showSegments(data)
    } catch (error) {
      if (signal.aborted) return
      clearDetail(reason(error))
      segments.classList.add('cache-error')
    }
    reading = null
    updatePlan()
  }

  async function reload() {
    const signal = startRead()
    grid.disabled = refresh.disabled = true
    enabled = false
    size.textContent = '正在刷新…'
    size.title = ''
    find('.cache-overview span').textContent = ''
    list.replaceChildren()
    clearDetail('')
    try {
      const data = await read('/api/cache', signal)
      if (signal.aborted) return
      if (typeof data.enabled !== 'boolean' || !Number.isSafeInteger(data.bytes) || !Array.isArray(data.markets))
        throw Error('缓存概览响应无效')
      size.textContent = capacity(data.bytes)
      size.title = number(data.bytes) + ' 字节'
      const total = data.markets.reduce((sum, market) => sum + market.count, 0)
      find('.cache-overview span').textContent = data.markets.length + ' 组 · ' + bars(total) + ' · UTC'
      data.markets.sort((a, b) => symbols.indexOf(a.symbol) - symbols.indexOf(b.symbol) ||
        seconds[a.interval] - seconds[b.interval])
      list.replaceChildren(...data.markets.map(row))
      enabled = data.enabled
      if (!enabled) list.textContent = '历史缓存未启用'
      else if (!data.markets.length) list.textContent = '暂无缓存'
    } catch (error) {
      if (signal.aborted) return
      size.textContent = '—'
      list.replaceChildren(el('p', 'cache-error', reason(error)))
    }
    reading = null
    grid.disabled = refresh.disabled = false
    if (enabled) loadSegments()
    else updatePlan()
  }

  function beginTask(cancel) {
    grid.disabled = refresh.disabled = true
    task = { cancel }
    return task
  }

  async function go() {
    if (task || jump.disabled) return
    const current = beginTask(cancelLocate)
    report('正在定位主图…')
    try {
      await locate(symbol.value, interval.value, time())
      if (task !== current) return
      task = null
      close()
    } catch (error) {
      if (task !== current) return
      task = null
      grid.disabled = refresh.disabled = false
      report(error.message, true)
    }
  }

  async function backfill() {
    if (task || fill.disabled) return
    const request = { ...market(), before: plan().before }
    const controller = new AbortController()
    const current = beginTask(() => controller.abort())
    cancel.hidden = false
    let count = 0, hits = 0
    const total = Number(pages.value)
    let result = '请求完成', failed = false
    try {
      for (let i = 1; i <= total; i++) {
        report('正在请求第 ' + i + ' / ' + total + ' 页 · 已返回 ' + bars(count))
        const page = await read('/api/history?' + new URLSearchParams(request), controller.signal)
        controller.signal.throwIfAborted()
        request.before = nextCursor(page, request)
        count += page.candles.length
        if (page.local === true) hits++
        if (!request.before) { result = '没有更早的 K 线'; break }
      }
    } catch (error) {
      failed = !controller.signal.aborted
      result = failed ? '已停止 · ' + reason(error) : '已取消'
    }
    if (task !== current) return
    task = null
    cancel.hidden = true
    report(result + ' · 返回 ' + bars(count) + ' · 本地命中 ' + hits + ' 页', failed)
    await reload()
  }

  function stop() {
    reading?.abort()
    const pending = task
    task = null
    cancel.hidden = true
    pending?.cancel?.()
  }
  function close() {
    stop()
    dialog.close()
  }
  function open() {
    if (dialog.open) return
    symbol.value = workspace.symbol
    interval.value = workspace.interval
    pages.value = '1'
    choose(latest())
    dialog.showModal()
    reload()
  }
  for (const field of [symbol, interval]) field.addEventListener('change', changeMarket)
  for (const field of [date, pages]) field.addEventListener('input', () => { report(''); updatePlan() })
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
