import { button, el, icon } from './ui.js'
import { countOnChart } from './indicator-center-model.js'
import { createIndicatorPreview } from './indicator-preview.js'

const categories = ['全部', '我的指标', '收藏', '最近使用', '趋势', '动量', '波动', '成交量', 'Pine']
const compact = () => globalThis.matchMedia?.('(max-width: 760px)').matches

export function createIndicatorCenter(api, dialog, { field, input }, add, editSource) {
  const index = api.indicatorIndex
  index.refresh()
  const root = el('div', 'ic-browser')
  const tools = el('div', 'ic-tools')
  const filters = el('div', 'ic-filters')
  const columns = el('div', 'ic-columns')
  const list = el('div', 'catalog-list ic-list')
  const detail = el('section', 'ic-detail')
  const pending = new Set()
  const rows = new Map()
  let category = '全部', selected, trial, apply, quantity
  const count = item => countOnChart(api.workspace.studies, item.id)
  const filterButtons = categories.map(name => button(name, () => {
    category = name
    list.scrollTop = 0
    root.classList.toggle('ic-open', false)
    refresh()
  }))
  filters.setAttribute('role', 'group')
  filters.setAttribute('aria-label', '筛选指标')
  filters.append(...filterButtons)
  input.placeholder = '搜索指标、名称或用途'
  input.addEventListener('input', () => {
    list.scrollTop = 0
    refresh()
  })
  tools.append(field, filters)
  columns.append(list, detail)
  root.append(tools, columns)

  function syncButtons() {
    const blocked = trial && !trial.canApply
    for (const [item, row] of rows) {
      const active = selected === item
      const total = count(item)
      row.select.setAttribute('aria-pressed', String(active))
      row.node.classList.toggle('ic-selected', active)
      row.amount.textContent = total ? '图上 ×' + total : ''
      row.plus.disabled = pending.has(item) || (active && blocked)
    }
    if (!selected) return
    apply.disabled = pending.has(selected) || !!blocked
    const total = count(selected)
    quantity.textContent = total ? '图上已有 ' + total + ' 个' : ''
  }

  async function insert(item) {
    if (pending.has(item) || (item === selected && apply.disabled)) return
    pending.add(item)
    syncButtons()
    try {
      const params = item === selected ? trial.params : item.savedParams ?? {}
      if (!await add(item, params)) return
      if (category === '最近使用') drawList()
      const row = rows.get(item)
      if (row) row.plus.innerHTML = icon('check')
    } finally {
      pending.delete(item)
      syncButtons()
    }
  }

  function select(item) {
    selected = item
    detail.scrollTop = 0
    const back = button('返回指标列表', () => {
      root.classList.toggle('ic-open', false)
      rows.get(item).select.focus()
    }, 'ic-back', 'chevron')
    back.append('指标列表')
    const intro = el('div', 'ic-intro')
    const heading = el('h3')
    heading.append(el('strong', '', item.name), el('span', '', item.label))
    const tags = el('div', 'ic-tags')
    const group = item.savedParams ? '我的指标' : item.group
    tags.append(el('span', '', group + ' · ' + item.category), el('b', '', item.overlay ? '主图' : '副图'))
    intro.append(tags, heading, el('p', '', item.purpose))
    const actions = el('div', 'ic-item-actions')
    if (item.source) {
      const code = button('查看源码', () => editSource(item, trial.params), 'ic-link', 'code')
      code.append('源码')
      actions.append(code)
    }
    const remove = el('div', 'ic-remove')
    remove.hidden = true
    if (item.savedParams) {
      const prompt = el('span', '', '只删除预设，保留图上指标。')
      const confirm = button('确认删除', () => {
        try {
          index.removePreset(item.id)
          root.classList.toggle('ic-open', false)
          refresh()
        } catch (err) { prompt.textContent = err.message }
      }, 'ic-danger')
      remove.append(prompt, button('取消删除', () => { remove.hidden = true }), confirm)
      actions.append(button('删除个人指标', () => { remove.hidden = false; confirm.focus() }, 'ic-link', 'trash'))
    }
    if (item.source || item.savedParams) tags.append(actions)
    trial = createIndicatorPreview(api, dialog, {
      change: syncButtons,
      saved() { drawList(); syncButtons() },
    })
    const footer = el('div', 'ic-apply')
    quantity = el('span')
    apply = button('添加到图表', () => insert(item), 'primary-action', 'plus')
    apply.append('添加到图表')
    footer.append(quantity, trial.save, apply)
    detail.replaceChildren(back, intro, remove, trial.node, footer)
    trial.load(item)
  }

  function drawList() {
    rows.clear()
    list.replaceChildren()
    for (const item of index.filter(category, input.value)) {
      const node = el('div', 'catalog-row')
      const selectButton = button('预览 ' + item.name, () => {
        if (selected !== item) select(item)
        else trial.refresh()
        if (compact()) {
          root.classList.toggle('ic-open', true)
          detail.firstElementChild.focus()
        }
      }, 'catalog-name')
      selectButton.replaceChildren(el('strong', '', item.name), el('small', '', item.label + (item.savedParams ? ' · 我的指标' : item.source ? ' · Pine' : '')))
      const amount = el('span', 'ic-amount')
      const favorite = index.isFavorite(item.id)
      const star = button((favorite ? '取消收藏 ' : '收藏 ') + item.name, () => {
        index.toggleFavorite(item.id)
        refresh()
        const target = rows.get(item)?.star || rows.values().next().value?.star || input
        target.focus()
      }, 'icon-button favorite' + (favorite ? ' is-on' : ''), 'star')
      star.setAttribute('aria-pressed', String(favorite))
      const plus = button('添加 ' + item.name, () => insert(item), 'icon-button add-study', 'plus')
      node.append(selectButton, amount, star, plus)
      rows.set(item, { node, select: selectButton, amount, plus, star })
      list.append(node)
    }
  }

  function refresh(reopened = false) {
    if (reopened) root.classList.toggle('ic-open', false)
    filterButtons.forEach((btn, i) => btn.setAttribute('aria-pressed', String(category === categories[i])))
    drawList()
    if (!rows.size) {
      trial = null
      selected = null
      const message = input.value.trim() ? '没有找到匹配的指标' : category === '我的指标'
        ? '在指标预览中选择「存为我的指标」，或打开 Pine 编辑器粘贴源码。'
        : category === '收藏'
        ? '点击指标旁的星标即可收藏' : '添加指标后，会在这里显示最近使用的指标'
      list.append(el('p', 'empty-list', message))
      detail.replaceChildren()
      return
    }
    if (!rows.has(selected)) select(rows.keys().next().value)
    else if (reopened) trial.refresh()
    else syncButtons()
  }
  return { root, refresh }
}
