import { shapeMap, withTransparency, sources } from './builtins.js'

const own = (object, key) => Object.hasOwn(object, key)
const cssColor = (value) => {
  if (typeof value !== 'string' || !/^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(value))
    throw Error('需要有效的 Pine 颜色')
  return value
}
export function inputValue(node, v, params, inputs) {
  const def = node.named.get('defval')
  if (!def) throw Error('input 缺少 defval')
  let type = node.name.split('.')[1],
    d = v.defval
  const source = def.kind === 'name' && sources.includes(def.name)
  if (!type) {
    if (source) type = 'source'
    else if (typeof d === 'number') type = def.constType === 'int' ? 'int' : 'float'
    else if (typeof d === 'boolean') type = 'bool'
    else if (typeof d === 'string') type = def.constType === 'color' ? 'color' : 'string'
  }
  if (type === 'source') {
    if (!source) throw Error('input.source 仅支持内建行情源')
    d = def.name
  }
  const meta = { id: node.id, type, title: v.title ?? node.id, default: d }
  for (const [key, from] of [
    ['min', 'minval'],
    ['max', 'maxval'],
    ['step', 'step'],
    ['options', 'options'],
  ])
    if (own(v, from)) meta[key] = v[from]
  if (type === 'source') meta.options = [...sources]
  const val = own(params, node.id) ? params[node.id] : d
  const valid =
    type === 'bool'
      ? typeof val === 'boolean'
      : type === 'int'
        ? Number.isInteger(val)
        : type === 'float'
          ? Number.isFinite(val)
          : ['string', 'color', 'source', 'timeframe'].includes(type) && typeof val === 'string'
  if (
    !valid ||
    (meta.min != null && val < meta.min) ||
    (meta.max != null && val > meta.max) ||
    (meta.options && (!Array.isArray(meta.options) || !meta.options.includes(val)))
  )
    throw Error('输入参数无效 ' + node.id)
  if (type === 'color') cssColor(val)
  inputs.push(meta)
  return { type, value: val }
}

export function draw(name, s, v, result, i, candles) {
  const color = (value, fallback) =>
    value === undefined ? fallback : value === null ? '#00000000' : cssColor(value)
  if (name === 'indicator' || name === 'study') {
    if (typeof v.title !== 'string' || (v.overlay !== undefined && typeof v.overlay !== 'boolean'))
      throw Error('指标名称或 overlay 类型无效')
    result.title = v.title
    result.overlay = v.overlay ?? false
    return null
  }
  if (name === 'alertcondition') return null // The API evaluates historical charts; it does not send notifications.
  if (name === 'barcolor') {
    result.barColors ??= Array(candles.length).fill(null)
    if (v.color != null) result.barColors[i] = cssColor(v.color)
    return null
  }
  if (name === 'plot') {
    if (!own(v, 'series') || (v.series != null && !Number.isFinite(v.series)))
      throw Error('plot 需要数值序列')
    if (![undefined, 'plot.style_line', 'plot.style_columns', 'plot.style_histogram'].includes(v.style))
      throw Error('不支持的 plot 样式')
    const c = color(v.color, '#2962FF')
    if (s.index === undefined) {
      s.index = result.plots.length
      result.plots.push({
        title: v.title ?? 'Plot',
        type: v.style && v.style !== 'plot.style_line' ? 'histogram' : 'line',
        values: [],
        color: c,
        ...(v.linewidth !== undefined ? { lineWidth: v.linewidth } : {}),
      })
    }
    const p = result.plots[s.index]
    p.values.push(v.series ?? null)
    if (c !== p.color && !p.colors) p.colors = Array(i).fill(p.color)
    if (p.colors) p.colors.push(c)
    return { plot: s.index }
  }
  if (name === 'fill') {
    if (!Number.isInteger(v.plot1?.plot) || !Number.isInteger(v.plot2?.plot))
      throw Error('fill 需要两个 plot 句柄')
    const c = color(v.color, '#2962FF')
    if (i === 0) {
      s.color = c
      result.fills.push({ from: v.plot1.plot, to: v.plot2.plot, color: c })
    } else if (c !== s.color) throw Error('当前图表接口不支持逐根变化的 fill 颜色')
    return null
  }
  if (name === 'hline') {
    if (!Number.isFinite(v.price)) throw Error('hline 需要有限数值')
    if (i === 0) {
      s.level = { value: v.price, color: color(v.color, '#787B86'), title: v.title ?? 'Level' }
      result.levels.push(s.level)
    } else if (s.level.value !== v.price || s.level.color !== color(v.color, '#787B86'))
      throw Error('hline 仅支持固定水平线')
    return null
  }
  const loc = v.location ?? 'location.abovebar',
    shape = v.style ?? 'shape.xcross'
  if (!['location.abovebar', 'location.belowbar'].includes(loc) || !shapeMap.has(shape))
    throw Error('当前图表接口不支持该 plotshape 位置或形状')
  const offset = v.offset ?? 0
  if (!Number.isInteger(offset)) throw Error('标记偏移须为整数')
  const bar = candles[i + offset]
  if (v.series && bar) {
    const c = color(v.color, '#2962FF')
    result.markers.push({
      time: bar.time,
      position: loc === 'location.abovebar' ? 'aboveBar' : 'belowBar',
      text: v.text ?? '',
      color: v.transp === undefined ? c : withTransparency(c, v.transp),
      shape: shapeMap.get(shape),
    })
  }
  return null
}
