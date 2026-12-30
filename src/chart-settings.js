import { appearance } from './chart/appearance.js'
import { button, el } from './ui.js'

export const modes = { candles: '蜡烛图', line: '折线图', area: '面积图', bars: '美国线' }

export function createChartSettings({ workspace, apply }) {
  const dialog = el('dialog', 'terminal-dialog chart-settings')
  dialog.setAttribute('aria-label', '图表设置')
  const head = el('header', 'dialog-head')
  const close = () => dialog.close()
  head.append(el('h2', '', '图表设置'), button('关闭', close, 'icon-button', 'close'))
  const form = el('form')
  const body = el('div','preferences-body')
  function select(key, label, choices) {
    const row = el('label','setting-row')
    const control = el('select')
    control.name = key
    control.setAttribute('aria-label', label)
    for (const [value,text] of Object.entries(choices)) control.add(new Option(text, value))
    row.append(el('span','',label),control)
    body.append(row)
  }
  select('mode','图表类型',modes)
  select('scale','价格坐标',{normal:'线性',log:'对数'})
  select('grid','网格样式',{dotted:'点状网格',solid:'实线网格',horizontal:'仅水平线',none:'隐藏网格'})
  const colors = el('div','price-colors')
  for (const [key,text] of [['up','上涨色'],['down','下跌色'],['line','线图色']]) {
    const label = el('label','',text)
    const color = el('input')
    color.type = 'color'
    color.name = key
    label.append(color)
    colors.append(label)
  }
  const swap = button('交换涨跌色', () => {
    const {up,down} = form.elements
    const before = up.value
    up.value = down.value
    down.value = before
  }, 'icon-button', 'swap')
  colors.append(swap)
  body.append(colors)
  const toggles = el('div','chart-toggles')
  for (const [key,text] of [['inverted','反转价格轴'],['magnet','十字线吸附'],['extremes','标出可见高低点'],['priceLine','显示最新价线']]) {
    const control = el('input')
    control.type = 'checkbox'
    control.name = key
    const row = el('label')
    row.append(control, text)
    toggles.append(row)
  }
  body.append(toggles,el('p','settings-note','价格坐标与配色仅作用于主图。启用脚本配色的 K 线优先使用脚本颜色。'))
  const actions = el('footer','dialog-actions')
  const submit = el('button','primary-action','应用设置')
  submit.type = 'submit'
  actions.append(button('恢复默认',()=>fill('candles',appearance()),'reset-settings'),button('取消',close,'secondary-action'),submit)
  form.append(body,actions)
  dialog.append(head,form)
  document.body.append(dialog)
  function fill(mode, style) {
    form.elements.mode.value = mode
    for (const [key,value] of Object.entries(style)) {
      const control = form.elements.namedItem(key)
      if (control.type === 'checkbox') control.checked = value
      else control.value = value
    }
  }
  form.addEventListener('submit',event => {
    event.preventDefault()
    const values = {}
    for (const field of form.elements) {
      if (field.name) values[field.name] = field.type === 'checkbox' ? field.checked : field.value
    }
    apply(values.mode, appearance(values))
    close()
  })
  dialog.addEventListener('keydown', e => e.stopPropagation())
  return { open() {
    fill(workspace.mode,workspace.appearance)
    dialog.showModal()
  } }
}
