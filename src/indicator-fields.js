import { el } from './ui.js'

function timeframeLabel(value, exampleId) {
  if (value === '') return exampleId === 'htf' ? '自动' : '图表周期'
  if (/^1?D$/.test(value)) return '1 天'
  if (/^1?W$/.test(value)) return '1 周'
  if (/^[1-9]\d*$/.test(value)) return value % 60 ? value + ' 分钟' : value / 60 + ' 小时'
  return String(value)
}

export function writeField(def, field, value) {
  if (field.type === 'checkbox') field.checked = value === true
  else if (field.type === 'color') {
    if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) value = def.default
    field.value = value.slice(0, 7)
    field.dataset.alpha = value.slice(7)
  } else field.value = String(value ?? '')
}

export function createInput(def, value, exampleId, looseStep = false) {
  let field
  if (def.options?.length || def.type === 'source') {
    field = el('select')
    const choices = def.options?.length
      ? def.options
      : ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4']
    for (const option of choices) {
      const label = def.type === 'timeframe' ? timeframeLabel(option, exampleId) : String(option)
      const opt = el('option', '', label)
      opt.value = String(option)
      field.append(opt)
    }
  } else {
    field = el('input')
    if (def.type === 'bool') {
      field.type = 'checkbox'
    } else if (['float', 'int'].includes(def.type)) {
      field.type = 'number'
      field.required = true
      field.step = looseStep ? (def.type === 'int' ? '1' : 'any') : String(def.step ?? (def.type === 'int' ? 1 : 'any'))
      if (def.min != null) field.min = String(def.min)
      if (def.max != null) field.max = String(def.max)
    } else {
      field.type = def.type === 'color' ? 'color' : 'text'
    }
  }
  writeField(def, field, value)
  field.name = def.id
  field.setAttribute('aria-label', def.title || def.id)
  return field
}

export function readInput(def, field) {
  if (def.type === 'bool') return field.checked
  if (def.type === 'int' || def.type === 'float') return Number(field.value)
  if (field.type === 'color') return field.value + field.dataset.alpha
  return field.value
}
