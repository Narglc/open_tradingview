import './alerts.css'
import { alertsKey, conditions, createAlertBook, describe, frequencies } from './alerts-engine.js'
import { button as action, el, periodName, price } from './ui.js'

const number = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 10 })
const reading = value => Number.isFinite(value) ? number.format(value) : '—'
const marketLabel = m => m.symbol + '/USDT · ' + periodName[m.interval] + ' · ' + m.exchange
const utc = millis => new Date(millis).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'

export function createAlerts({ button, notify, currentWorkspace }) {
  const book = createAlertBook(undefined, currentWorkspace)
  const entryTitle = button.title || '条件提醒'
  const dialog = el('dialog', 'alerts-dialog')
  dialog.id = 'alerts-dialog'
  dialog.setAttribute('aria-labelledby', 'alerts-title')
  dialog.innerHTML = `
    <header><h2 id="alerts-title">条件提醒</h2></header>
    <div class="alerts-body">
      <div class="alerts-market">
        <strong>等待行情</strong><b></b><span></span>
      </div>
      <form novalidate>
        <label>监测对象<select name="left" aria-label="监测对象"></select></label>
        <label>条件
          <span class="alerts-direction">
            <svg viewBox="0 0 32 20" aria-hidden="true">
              <path d="M1 10H31" stroke="#8394aa" stroke-dasharray="3 2"/>
              <path class="alerts-slope" d="M2 17L11 14L21 6L30 3" stroke="currentColor" stroke-width="2"/>
              <circle cx="16" cy="10" r="2.5" fill="currentColor"/>
            </svg>
            <select name="condition" aria-label="条件"></select>
          </span>
        </label>
        <label>比较对象<select name="right" aria-label="比较对象"></select></label>
        <label class="alerts-limit">阈值<input name="limit" type="number" step="any" required aria-label="阈值"></label>
        <div class="alerts-comparison" hidden>对比读数<output></output></div>
        <div class="alerts-actions">
          <fieldset>
            <legend>触发时机</legend>
            <label><input type="radio" name="frequency" value="live" checked>实时</label>
            <label><input type="radio" name="frequency" value="close">收盘确认</label>
          </fieldset>
          <button type="submit">创建提醒</button>
        </div>
      </form>
      <p class="alerts-hint">仅在本页监测当前币对和周期，每条提醒每根 K 线最多触发一次。</p>
      <p class="alerts-error" role="alert" hidden></p>
      <p class="alerts-notice" role="status" hidden></p>
      <p class="alerts-storage" hidden></p>
      <div class="alerts-switch"></div>
      <div class="alerts-list"></div>
    </div>`
  const find = selector => dialog.querySelector(selector)
  const form = find('form')
  const { left, condition, right, limit, frequency } = form.elements
  const error = find('.alerts-error')
  const notice = find('.alerts-notice')
  const list = find('.alerts-list')
  let history = false
  let optionsKey, marketKey, listKey
  for (const [key, label] of Object.entries(conditions)) condition.add(new Option(label, key))
  const rulesTab = action('提醒列表', () => showTab(false))
  const historyTab = action('触发历史', () => showTab(true))
  find('.alerts-switch').append(rulesTab, historyTab)
  find('header').append(action('关闭', () => dialog.close(), 'alerts-close', 'close'))
  document.body.append(dialog)
  button.setAttribute('aria-haspopup', 'dialog')
  button.setAttribute('aria-controls', dialog.id)
  button.addEventListener('click', open)
  dialog.addEventListener('keydown', event => event.stopPropagation())
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close()
  })
  dialog.addEventListener('close', () => button.setAttribute('aria-expanded', 'false'))

  function message(node, text) {
    node.textContent = text
    node.hidden = !text
  }
  function inputs() {
    const market = book.market
    const nextMarket = JSON.stringify([market?.symbol, market?.interval, market?.exchange])
    const sources = [...book.sources.values()]
    const key = JSON.stringify(sources.map(s => [s.key, s.signature, s.label]))
    if (nextMarket !== marketKey) {
      marketKey = nextMarket
      optionsKey = null
      form.reset()
      message(error, '')
      message(notice, '')
      limit.value = book.sources.get('price')?.live ?? ''
    }
    if (key !== optionsKey) {
      const a = left.value, b = right.value
      left.replaceChildren()
      right.replaceChildren(new Option('固定数值', 'limit'))
      for (const source of sources) {
        const option = new Option(source.label + (source.disabled ? '（负偏移）' : ''), source.key)
        option.disabled = !!source.disabled
        left.add(option)
        right.add(option.cloneNode(true))
      }
      if (a) left.value = a
      if (b) right.value = b
      optionsKey = key
    }
    const latest = book.sources.get('price')?.live
    const quote = find('.alerts-market b')
    quote.dataset.alertPrice = latest ?? ''
    quote.textContent = market ? price(latest, market.symbol) : ''
    find('.alerts-market strong').textContent = market ? marketLabel(market) : '等待行情'
    const feed = find('.alerts-market span')
    feed.dataset.live = market?.mode === 'live'
    feed.textContent = !market ? '未连接' : market.mode === 'live' ? '实时行情' : '快照 · 等待实时行情'
    const fixed = right.value === 'limit'
    find('.alerts-limit').hidden = !fixed
    limit.disabled = !fixed
    find('.alerts-comparison').hidden = fixed
    find('output').value = reading(book.sources.get(right.value)?.[frequency.value])
    find('.alerts-direction').dataset.direction = condition.value
    find('button[type=submit]').disabled = !market || !left.value || !right.value
  }
  form.addEventListener('input', event => {
    message(error, '')
    message(notice, '')
    if (event.target === left && right.value === 'limit') limit.value = book.sources.get(left.value)?.live ?? ''
    inputs()
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    try {
      book.add({
        left: left.value, right: right.value === 'limit' ? limit.valueAsNumber : right.value,
        condition: condition.value, frequency: frequency.value,
      })
      message(error, '')
      message(notice, '已创建提醒 · ' + describe(book.rules[0]))
      showTab(false)
    } catch (err) {
      message(notice, '')
      message(error, err.message)
    }
  })

  function row(item, state) {
    const element = el('div', history ? 'alerts-event' : 'alerts-rule')
    const content = el('div', 'alerts-info')
    const heading = el('strong', '', history ? item.description : describe(item))
    const meta = el('small', '', marketLabel(item) + ' · ' + frequencies[item.frequency])
    content.append(heading, meta)
    element.append(content)
    if (history) {
      const time = el('time', '', utc(item.at))
      time.dateTime = new Date(item.at).toISOString()
      time.title = 'K 线开盘时间 ' + utc(item.time * 1000)
      const comparison = reading(item.left) + (item.direction === 'up' ? ' > ' : ' < ') + reading(item.right)
      const values = el('b', '', comparison)
      values.dataset.direction = item.direction
      values.title = String(item.left) + ' / ' + String(item.right)
      content.append(time)
      element.append(values)
    } else {
      const status = el('span', '', state)
      status.dataset.running = state === '监测中'
      meta.append(status)
      const toggle = action(item.paused ? '恢复' : '暂停', () => {
        book.toggle(item.id)
        message(notice, '')
        render()
      })
      const remove = action('删除', () => {
        book.remove(item.id)
        message(notice, '')
        render()
      }, 'alerts-delete', 'trash')
      element.append(toggle, remove)
    }
    return element
  }
  function render() {
    const states = book.rules.map(book.status)
    const enabled = book.rules.filter(rule => !rule.paused).length
    const running = states.filter(state => state === '监测中').length
    button.dataset.count = enabled
    button.dataset.running = running
    button.title = entryTitle + ' · 已启用 ' + enabled + ' 条 · 监测中 ' + running + ' 条'
    if (!dialog.open) return
    inputs()
    message(find('.alerts-storage'), book.warning)
    rulesTab.dataset.count = book.rules.length
    historyTab.dataset.count = book.history.length
    rulesTab.setAttribute('aria-pressed', String(!history))
    historyTab.setAttribute('aria-pressed', String(history))
    const items = history ? book.history : book.rules
    const key = JSON.stringify(history ? [history, items[0]?.at, items.length] :
      [history, items.map((r, i) => [r.id, states[i]])])
    if (listKey === key) return
    listKey = key
    list.replaceChildren(...items.map((item, i) => row(item, states[i])))
    if (!items.length) list.append(el('p', 'alerts-empty',
      history ? '还没有触发记录，最近 100 条会保存在本机。' : '暂无提醒，选择上方条件即可创建。'))
  }
  function showTab(value) {
    history = value
    render()
  }
  function open() {
    if (dialog.open) return
    marketKey = null
    dialog.showModal()
    button.setAttribute('aria-expanded', 'true')
    showTab(false)
    dialog.scrollTop = 0
  }
  function update(frame, studies) {
    const events = book.update(frame, studies)
    if (events.length) {
      const event = events[0]
      const text = event.symbol + ' · ' + event.interval + ' ' + event.description +
        '（' + reading(event.left) + '）' + (events.length > 1 ? ' 等 ' + events.length + ' 条提醒' : '')
      message(notice, text)
      notify(text)
      listKey = null
    }
    render()
  }
  window.addEventListener('storage', event => {
    if (event.key !== alertsKey && event.key !== null) return
    book.restore()
    listKey = null
    render()
  })
  render()
  return { open, update }
}
