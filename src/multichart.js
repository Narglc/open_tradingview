import { assets, button as makeButton, el, intervals, notify } from './ui.js'
import { layouts, layoutSettings, shareMarkets } from './multichart-model.js'
import { createPane, showReading } from './multichart-pane.js'
import './multichart.css'

const storageKey = 'openchart.multichart.v1'

function layoutDialog(apply) {
  const dialog = el('dialog', 'mc-dialog')
  dialog.setAttribute('aria-label', '多图布局')
  const form = el('form')
  const head = el('div', 'mc-title')
  const close = () => dialog.close()
  head.append(el('h2', '', '多图布局'), makeButton('关闭', close, 'icon-button', 'close'))
  const choices = el('div', 'mc-choices')
  for (const [id, layout] of Object.entries(layouts)) {
    const option = el('label')
    const radio = el('input')
    radio.type = 'radio'
    radio.name = 'layout'
    radio.value = id
    const diagram = el('span', 'mc-preview')
    diagram.dataset.layout = id
    for (let i = 0; i < layout.count; i++) diagram.append(el('i'))
    option.append(radio, diagram, layout.name)
    choices.append(option)
  }
  function toggle(name, title, hint) {
    const row = el('label', 'mc-toggle')
    const label = el('span', '', title)
    label.append(el('small', '', hint))
    const input = el('input')
    input.type = 'checkbox'
    input.name = name
    input.setAttribute('aria-label', title)
    row.append(label, input)
    return row
  }
  const footer = el('div', 'mc-footer')
  const submit = el('button', 'mc-apply', '应用布局')
  submit.type = 'submit'
  footer.append(makeButton('取消', close), submit)
  form.append(head, choices,
    toggle('syncInterval', '同步周期', '副图跟随主图，关闭后恢复各自周期'),
    toggle('syncCursor', '联动十字线', '按时间对齐各图的 K 线读数'),
    footer)
  dialog.append(form)
  dialog.addEventListener('keydown', event => event.stopPropagation())
  dialog.addEventListener('click', event => { if (event.target === dialog) close() })
  form.addEventListener('submit', event => {
    event.preventDefault()
    const { layout, syncInterval, syncCursor } = form.elements
    apply({ layout: layout.value, syncInterval: syncInterval.checked, syncCursor: syncCursor.checked })
    close()
  })
  document.body.append(dialog)
  return dialog
}

export function createMultichart({ button, watchMarket, selectMarket }) {
  const wrap = document.querySelector('#chart-host').closest('.chart-canvas-wrap')
  const inspector = document.getElementById('inspector-panel')
  const mainReading = el('div', 'mc-reading mc-primary')
  mainReading.hidden = true
  const panes = []
  const watch = shareMarkets(watchMarket)
  let primary, pending, hover, saved
  let disposed = false
  try {
    saved = JSON.parse(localStorage.getItem(storageKey))
  } catch { /* Use defaults when storage is unavailable. */ }
  let settings = layoutSettings(saved)
  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(settings))
    } catch {
      if (document.getElementById('toast')) notify('多图布局仅在本次会话中保留')
    }
  }

  // The main chart owns its crosshair and pinned selection. Observe the same UTC
  // reading as the inspector, without dispatching gestures or moving its viewport.
  function syncCursor() {
    mainReading.hidden = true
    if (!panes.length) return
    let time = hover?.time ?? null
    if (settings.syncCursor && !hover) {
      const stamp = inspector?.querySelector('[data-mode="hover"] time, [data-mode="manual"] time')
      if (stamp) time = Date.parse(stamp.dateTime) / 1000
    }
    if (hover && settings.syncCursor && primary) {
      showReading(mainReading, primary, time)
      mainReading.hidden = false
    }
    panes.forEach((pane, i) => {
      const own = hover?.index === i
      pane.cursor(own || settings.syncCursor ? time : null, own)
    })
  }
  const observer = new MutationObserver(() => { if (!hover) syncCursor() })
  function setHover(index, time) {
    if (time == null && hover?.index !== index) return
    if (hover?.index === index && hover.time === time) return
    hover = Number.isFinite(time) ? { index, time } : null
    syncCursor()
  }

  function change(index, values) {
    if (!values.average) hover = null
    Object.assign(settings.panes[index], values)
    save()
    render()
  }
  function retry(index) {
    const source = panes[index].source
    for (const pane of panes) if (pane.source === source) pane.release()
    render()
  }
  function clearSwap() {
    clearTimeout(pending?.timer)
    pending = null
  }
  function swap(index) {
    if (!primary || pending) return
    const chosen = settings.panes[index]
    const symbol = chosen.symbol
    const interval = settings.syncInterval ? primary.interval : chosen.interval
    const request = { index, symbol, interval, previous: primary }
    function failed() {
      if (pending !== request) return
      clearSwap()
      render()
      if (document.getElementById('toast')) notify('主图切换失败，已保留副图')
    }
    pending = request
    request.timer = setTimeout(failed, 15000)
    render()
    try {
      Promise.resolve(selectMarket(symbol, interval)).then(ok => { if (ok === false) failed() }, failed)
    } catch {
      failed()
    }
  }
  function render() {
    if (!primary || disposed) return
    const count = layouts[settings.layout].count - 1
    if (count) {
      wrap.dataset.multichart = settings.layout
      if (!mainReading.isConnected) wrap.append(mainReading)
    } else {
      wrap.scrollTop = 0
      delete wrap.dataset.multichart
      mainReading.remove()
    }
    if (hover?.index >= count) hover = null
    while (panes.length > count) panes.pop().destroy()
    while (panes.length < count) panes.push(createPane(wrap, panes.length, { watch, change, retry, swap, hover: setHover }))
    panes.forEach((pane, i) => pane.configure(settings.panes[i], primary, settings.syncInterval, pending))
    observer.disconnect()
    if (count && settings.syncCursor && inspector)
      observer.observe(inspector, { subtree: true, attributes: true, attributeFilter: ['datetime', 'data-mode'] })
    syncCursor()
  }
  function update(frame) {
    if (disposed || !frame?.candles?.length || !Object.hasOwn(assets, frame.symbol) ||
        !Object.hasOwn(intervals, frame.interval)) return
    if (!primary) settings = layoutSettings({ ...settings, panes: saved?.panes }, frame)
    // Do not replace the secondary selection until the main market really changes.
    if (pending) {
      const { index, symbol, interval, previous } = pending
      if (frame.symbol === symbol && frame.interval === interval) {
        Object.assign(settings.panes[index], { symbol: previous.symbol, interval: previous.interval })
        clearSwap()
        wrap.scrollTop = 0
        save()
      } else if (frame.symbol !== previous.symbol || frame.interval !== previous.interval) clearSwap()
    }
    primary = frame
    render()
  }
  const dialog = layoutDialog(values => {
    clearSwap()
    Object.assign(settings, values)
    save()
    render()
  })
  function open() {
    if (disposed || dialog.open) return
    const { layout, syncInterval, syncCursor } = dialog.querySelector('form').elements
    layout.value = settings.layout
    syncInterval.checked = settings.syncInterval
    syncCursor.checked = settings.syncCursor
    dialog.showModal()
    dialog.querySelector('input:checked').focus()
  }
  button.setAttribute('aria-haspopup', 'dialog')
  button.addEventListener('click', open)
  function destroy() {
    if (disposed) return
    disposed = true
    clearSwap()
    observer.disconnect()
    button.removeEventListener('click', open)
    button.removeAttribute('aria-haspopup')
    dialog.close()
    dialog.remove()
    while (panes.length) panes.pop().destroy()
    mainReading.remove()
    delete wrap.dataset.multichart
    primary = hover = null
  }
  return { open, update, destroy }
}
