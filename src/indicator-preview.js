import { button, el } from './ui.js'
import { createInput, readInput, writeField } from './indicator-fields.js'
import { renderPreview } from './indicator-center-preview.js'

const presetNames = ['默认', '短周期', '长周期']

function sameWindow(frame, next) {
  return next?.candles?.length && frame.symbol === next.symbol && frame.interval === next.interval &&
    frame.exchange === next.exchange && !!frame.historical === !!next.historical &&
    frame.candles[0].time === next.candles[0].time && frame.candles.at(-1).time === next.candles.at(-1).time &&
    (!frame.historical || frame.candlesAsOf === next.candlesAsOf)
}

function parameterControls(item, defs, initial, update) {
  const controls = el('section', 'ic-controls')
  if (!defs.length) return controls
  const options = el('div', 'ic-presets')
  const fields = el('div', 'ic-fields')
  const toggles = el('div', 'ic-switches')
  const pine = item.source != null
  const presets = pine ? [] : item.presets
  const inputs = defs.map(def => {
    const label = el('label')
    const field = createInput(def, initial[def.id] ?? def.default, item.baseId ?? item.id, pine)
    if (def.type === 'bool') {
      label.append(field, def.title)
      toggles.append(label)
    } else {
      label.append(el('span', '', def.title), field)
      fields.append(label)
    }
    field.addEventListener('input', () => {
      const params = {}
      for (const [i, control] of inputs.entries()) {
        if (!control.validity.valid) {
          mark(null)
          update(null)
          return
        }
        const value = readInput(defs[i], control)
        if (value !== defs[i].default) params[defs[i].id] = value
      }
      mark(params)
      update(params, pine ? 130 : 0)
    })
    return field
  })
  function fill(params) {
    inputs.forEach((input, i) => writeField(defs[i], input, params[defs[i].id] ?? defs[i].default))
    mark(params)
    update({ ...params })
  }
  const choices = presets.map((params, i) => {
    const option = button(presetNames[i], () => fill(params))
    option.title = defs.map(def => def.title + ' ' + (params[def.id] ?? def.default)).join(' · ')
    return option
  })
  function mark(params) {
    choices.forEach((option, i) => {
      const matches = !!params && defs.every(def =>
        (presets[i][def.id] ?? def.default) === (params[def.id] ?? def.default))
      option.setAttribute('aria-pressed', String(matches))
    })
  }
  mark(initial)
  options.append(el('strong', '', '参数'), ...choices)
  if (pine) options.append(button('恢复默认', () => fill({})))
  if (item.savedParams) options.append(button('还原已保存', () => fill(item.savedParams)))
  controls.append(options)
  if (defs.some(d => d.type !== 'bool')) controls.append(fields)
  if (defs.some(d => d.type === 'bool')) controls.append(toggles)
  return controls
}

export function createIndicatorPreview(api, dialog, { change, saved, selectError }) {
  const node = el('div', 'ic-trial')
  const chart = el('div', 'ic-chart')
  const notice = el('div', 'ic-notice')
  notice.setAttribute('role', 'status')
  const controls = el('div', 'ic-parameters')
  const message = el('div', 'ic-saved')
  message.setAttribute('role', 'status')
  const form = el('form', 'ic-save-form')
  const name = el('input')
  name.placeholder = '为这组参数取名'
  name.setAttribute('aria-label', '个人指标名称')
  name.maxLength = 60
  const confirm = el('button', 'primary-action', '确认保存')
  confirm.type = 'submit'
  const save = button('存为我的指标', () => {
    message.textContent = ''
    form.hidden = false
    name.value = (item.name || output.title).slice(0, 54) + ' · 自选'
    name.focus()
    name.select()
  }, 'secondary-action ic-store')
  form.append(name, button('取消保存', () => { form.hidden = true; save.focus() }, 'secondary-action'), confirm)
  form.hidden = true
  node.append(notice, chart, controls, form, message)
  let item, params, output, shownFrame, timer, carry, version = 0, initialized = false, canApply = false
  function state(value) {
    node.setAttribute('data-state', value)
    save.disabled = confirm.disabled = value !== 'ready'
    // A plain built-in can be quick-added immediately. Custom settings must pass calculation.
    canApply = value === 'ready' || (value === 'pending' && item.source == null && !Object.keys(params).length)
    change(value)
  }
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (confirm.disabled || !output) return
    try {
      const entry = api.indicatorIndex.savePreset(name.value, item, params)
      form.hidden = true
      message.textContent = '已保存到我的指标'
      message.className = 'ic-saved'
      saved?.(entry)
      save.focus()
    } catch (error) {
      message.className = 'ic-saved ic-error'
      message.textContent = error.message
      name.focus()
    }
  })
  function controlsFor(defs) {
    if (initialized || !defs) return
    controls.replaceChildren(parameterControls(item, defs, params ?? {}, update))
    initialized = true
  }
  function error(text, frame) {
    const retained = shownFrame && sameWindow(shownFrame, frame)
    if (!retained) {
      chart.replaceChildren(el('p', 'ic-placeholder', '调整后将自动重新计算'))
      shownFrame = null
    }
    notice.textContent = text + (retained ? ' · 下方为上次有效预览' : '')
    if (selectError && /第\s*\d+\s*行/.test(text))
      notice.append(button('定位错误行', () => selectError(text)))
    state('error')
  }
  function update(next, delay = 0) {
    clearTimeout(timer)
    const request = ++version
    const current = () => request === version && dialog.open && node.isConnected
    params = next
    message.textContent = ''
    if (!params) return error('请填写有效的指标参数', api.getChartFrame())
    if (!shownFrame) chart.replaceChildren(el('p', 'ic-placeholder', '正在计算…'))
    notice.textContent = shownFrame ? '正在更新预览…' : ''
    state('pending')
    async function calculate() {
      if (!current()) return
      const frame = api.getChartFrame()
      if (!frame?.candles?.length) {
        error('行情尚在加载', frame)
        notice.append(button('重新预览', () => update(params)))
        return
      }
      try {
        const result = await api.previewStudy(item, params, frame, current)
        if (!current() || !result) return
        if (!sameWindow(frame, api.getChartFrame())) return update(params)
        if (carry) {
          const kept = api.compatibleInputs(carry.inputs, result.inputs, carry.params)
          carry = null
          if (Object.keys(kept).length) return update(kept)
        }
        if (item.source != null && !item.name)
          item = { ...item, name: result.title || '自定义 Pine', overlay: result.overlay }
        controlsFor(result.inputs)
        chart.replaceChildren(renderPreview(frame, result, item))
        output = result
        shownFrame = frame
        notice.textContent = ''
        state('ready')
      } catch (err) {
        if (!current()) return
        if (!sameWindow(frame, api.getChartFrame())) return update(params)
        controlsFor(err.inputs)
        error('预览失败 · ' + err.message, frame)
      }
    }
    if (delay) timer = setTimeout(calculate, delay)
    else calculate()
  }
  return {
    node, save,
    load(entry, initial = entry.savedParams ?? {}, delay = 0, previous) {
      carry = previous
      item = entry
      initialized = false
      form.hidden = true
      controls.replaceChildren()
      if (item.source == null) {
        shownFrame = null
        params = initial
        controlsFor(item.fields)
      }
      update({ ...initial }, delay)
    },
    refresh() { update(params) },
    cancel() {
      clearTimeout(timer)
      version++
      state('idle')
    },
    get params() { return params && { ...params } },
    get title() { return output?.title },
    get lastInputs() { return output?.inputs },
    get ready() { return !save.disabled },
    get canApply() { return canApply },
  }
}
