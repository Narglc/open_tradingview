import { $, assets, button, coin, el, icon, notify } from './ui.js'
import { snapshotStudies } from './templates.js'

export function createDialogs(api) {
  const dialog = $('modal')
  const content = $('dialog-content')
  const ws = api.workspace
  const close = () => dialog.close()
  function open(title, mode = '') {
    dialog.className = mode
    content.replaceChildren()
    const header = el('header', 'dialog-head')
    const heading = el('h2', '', title)
    heading.id = 'modal-title'
    header.append(heading, button('关闭', close, 'icon-button', 'close'))
    content.append(header)
    if (!dialog.open) dialog.showModal()
  }
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return
    const r = dialog.getBoundingClientRect()
    if (
      event.clientX < r.left ||
      event.clientX > r.right ||
      event.clientY < r.top ||
      event.clientY > r.bottom
    )
      close()
  })
  function searchBox(placeholder) {
    const field = el('label', 'search-field')
    field.innerHTML = icon('search')
    const input = el('input')
    input.type = 'search'
    input.placeholder = placeholder
    input.setAttribute('aria-label', placeholder)
    field.append(input)
    return { field, input }
  }
  function errorLine() {
    const node = el('div', 'form-error')
    node.setAttribute('role', 'alert')
    node.hidden = true
    return node
  }
  function showError(node, err) {
    node.textContent = err?.message || String(err)
    node.hidden = false
  }
  function actionBar(...items) {
    const bar = el('div', 'dialog-actions')
    bar.append(...items)
    return bar
  }
  function symbols() {
    open('选择交易对')
    const { field, input } = searchBox('搜索币种或交易对')
    const list = el('div', 'catalog-list')
    const draw = () => {
      list.replaceChildren()
      const query = input.value.trim().toLowerCase()
      for (const [symbol, asset] of Object.entries(assets)) {
        if (!(symbol + 'USDT ' + asset.name + ' ' + asset.en).toLowerCase().includes(query)) continue
        const row = el('div', 'catalog-row')
        const select = el('button', 'catalog-name symbol-choice')
        select.type = 'button'
        select.append(coin(symbol), el('strong', '', symbol + ' / USDT'), el('small', '', asset.name))
        select.addEventListener('click', () => {
          close()
          api.selectSymbol(symbol)
        })
        const isFavorite = ws.favorites.includes(symbol)
        const star = button(
          (isFavorite ? '移出自选 ' : '加入自选 ') + symbol,
          () => {
            api.favorite(symbol)
            draw()
          },
          'icon-button favorite' + (isFavorite ? ' is-on' : ''),
          'star',
        )
        star.setAttribute('aria-pressed', String(isFavorite))
        row.append(select, star)
        list.append(row)
      }
      if (!list.children.length) list.append(el('p', 'empty-list', '没有找到匹配的交易对'))
    }
    input.addEventListener('input', draw)
    content.append(field, list)
    draw()
    input.focus()
  }
  function library(initial = 'catalog') {
    open('指标')
    let tab = initial
    const tabs = el('div', 'dialog-tabs')
    const catBtn = button('指标库', () => {
      tab = 'catalog'
      draw()
    })
    const activeBtn = button('已添加', () => {
      tab = 'active'
      draw()
    })
    tabs.append(catBtn, activeBtn)
    const { field, input } = searchBox('搜索指标，如 RSI、布林带、Range Filter')
    const list = el('div', 'catalog-list')
    const error = errorLine()
    const draw = () => {
      catBtn.classList.toggle('active', tab === 'catalog')
      activeBtn.classList.toggle('active', tab === 'active')
      activeBtn.textContent = '已添加 (' + ws.studies.length + ')'
      field.hidden = tab === 'active'
      list.replaceChildren()
      const query = input.value.trim().toLowerCase()
      if (tab === 'catalog') {
        const items = api.catalog.filter((item) =>
          (item.name + ' ' + item.description + ' ' + item.id).toLowerCase().includes(query),
        )
        for (const group of ['内置指标', 'Pine 指标']) {
          const members = items.filter((item) => item.group === group)
          if (!members.length) continue
          list.append(el('h3', 'catalog-category', group))
          members.forEach((item) => {
            const row = el('div', 'catalog-row')
            const label = el('div', 'catalog-name')
            label.append(el('strong', '', item.name), el('small', '', item.description))
            const add = button(
              '添加 ' + item.name,
              async () => {
                add.disabled = true
                error.hidden = true
                try {
                  await api.add(item)
                  add.innerHTML = icon('check')
                  activeBtn.textContent = '已添加 (' + ws.studies.length + ')'
                } catch (err) {
                  showError(error, err)
                } finally {
                  add.disabled = false
                }
              },
              'icon-button add-study',
              'plus',
            )
            row.append(label, add)
            list.append(row)
          })
        }
        if (!list.children.length) list.append(el('p', 'empty-list', '没有找到匹配的指标'))
      } else {
        ws.studies.forEach((study) => {
          const row = el('div', 'catalog-row applied-row')
          const label = el('div', 'catalog-name')
          label.append(
            el('strong', '', study.name),
            el('small', '', api.studyError(study.id) || (study.kind === 'pine' ? 'Pine Script' : '内置指标')),
          )
          const visibility = button(
            (study.visible ? '隐藏 ' : '显示 ') + study.name,
            () => {
              api.toggle(study.id)
              draw()
            },
            'icon-button',
            study.visible ? 'eye' : 'eyeoff',
          )
          const edit = button('设置 ' + study.name, () => settings(study.id), 'icon-button', 'sliders')
          const remove = button(
            '移除 ' + study.name,
            () => {
              api.remove(study.id)
              draw()
            },
            'icon-button',
            'trash',
          )
          row.append(label, visibility, edit, remove)
          list.append(row)
        })
        if (!list.children.length) list.append(el('p', 'empty-list', '图表上还没有指标'))
      }
    }
    input.addEventListener('input', draw)
    const paste = button('打开 Pine 编辑器', () => pine(), 'secondary-action')
    content.append(tabs, field, list, error, actionBar(button('指标模板', templates, 'secondary-action'), paste))
    draw()
    if (initial === 'catalog') input.focus()
  }
  function settings(id) {
    const study = ws.studies.find((entry) => entry.id === id)
    if (!study) return
    open(study.name + ' · 指标设置')
    const form = el('form', 'settings-form')
    form.noValidate = study.kind === 'pine'
    const inputs = api.inputs(id)
    const fields = []
    const error = errorLine()
    for (const def of inputs) {
      const label = el('label', 'setting-row')
      label.append(el('span', '', def.title || def.id))
      const value = study.params?.[def.id] ?? def.default
      let field
      if (def.options?.length || def.type === 'source') {
        field = el('select')
        const choices = def.options?.length
          ? def.options
          : ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4']
        for (const option of choices) {
          const opt = el('option', '', String(option))
          opt.value = String(option)
          field.append(opt)
        }
        field.value = String(value)
      } else {
        field = el('input')
        if (def.type === 'bool') {
          field.type = 'checkbox'
          field.checked = value === true
        } else if (['float', 'int'].includes(def.type)) {
          field.type = 'number'
          field.required = true
          field.step = String(def.step ?? (def.type === 'int' ? 1 : 'any'))
          if (def.min != null) field.min = String(def.min)
          if (def.max != null) field.max = String(def.max)
          field.value = String(value)
        } else {
          field.type = def.type === 'color' ? 'color' : 'text'
          field.value = String(value ?? '')
        }
      }
      field.name = def.id
      field.setAttribute('aria-label', def.title || def.id)
      label.append(field)
      fields.push([def, field])
      form.append(label)
    }
    let candleColor
    if (api.hasBarColors(id)) {
      const label = el('label', 'setting-row')
      candleColor = el('input')
      candleColor.type = 'checkbox'
      candleColor.checked = study.candleColor !== false
      label.append(el('span', '', '使用脚本的 K 线配色'), candleColor)
      form.append(label)
    }
    if (!fields.length && !candleColor) form.append(el('p', 'empty-list', '此指标未声明可调参数'))
    const save = el('button', 'primary-action', '应用参数')
    save.type = 'submit'
    const back = button('管理指标', () => library('active'), 'secondary-action')
    const actions = [back]
    if (study.kind === 'pine') actions.push(button('编辑源码', () => pine(id), 'secondary-action'))
    actions.push(save)
    form.append(error, actionBar(...actions))
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      const params = {}
      for (const [def, field] of fields) {
        if (form.noValidate && field.type === 'number') {
          // A Pine step controls the spinner. Even the script's default can fall
          // between its ticks. Validate the type and range before restoring it.
          const spinnerStep = field.step
          field.step = def.type === 'int' ? '1' : 'any'
          const valid = field.reportValidity()
          field.step = spinnerStep
          if (!valid) return
        }
        params[def.id] =
          def.type === 'bool'
            ? field.checked
            : ['float', 'int'].includes(def.type)
              ? Number(field.value)
              : field.value
      }
      save.disabled = true
      error.hidden = true
      try {
        await api.setParams(id, params, { candleColor: candleColor?.checked })
        if (content.contains(form)) close()
        notify('已应用指标参数')
      } catch (err) {
        showError(error, err)
      } finally {
        save.disabled = false
      }
    })
    content.append(form)
  }
  let draft = ''
  let draftExample = ''
  function pine(id) {
    const study = ws.studies.find((item) => item.id === id)
    open('Pine 编辑器', 'pine-dialog')
    const toolbar = el('div', 'editor-toolbar')
    const chooser = el('select')
    chooser.setAttribute('aria-label', '选择示例源码')
    const placeholder = el('option', '', '选择示例源码')
    placeholder.value = ''
    chooser.append(placeholder)
    for (const example of api.examples) {
      const option = el('option', '', example.name)
      option.value = example.id
      chooser.append(option)
    }
    const sourceLink = el('a', 'editor-source-link', '指标出处 ↗')
    sourceLink.target = '_blank'
    sourceLink.rel = 'noopener noreferrer'
    toolbar.append(chooser, sourceLink)
    const code = el('textarea', 'pine-source')
    code.spellcheck = false
    code.setAttribute('aria-label', 'Pine Script 源码')
    code.placeholder = '在这里粘贴 Pine Script 指标源码'
    const initialId = study ? study.exampleId : draft ? draftExample : api.examples[0]?.id
    const initial = api.examples.find((item) => item.id === initialId)
    code.value = study?.source ?? (draft || initial?.source || '')
    chooser.value = initial?.id || ''
    const pointTo = (example) => {
      sourceLink.hidden = !example?.url
      if (example?.url) sourceLink.href = example.url
    }
    pointTo(initial)
    chooser.addEventListener('change', () => {
      const example = api.examples.find((item) => item.id === chooser.value)
      if (example) code.value = example.source
      pointTo(example)
      if (!study) {
        draft = code.value
        draftExample = chooser.value
      }
    })
    code.addEventListener('input', () => {
      chooser.value = ''
      pointTo(null)
      if (!study) {
        draft = code.value
        draftExample = ''
      }
    })
    const error = errorLine()
    const run = button(study ? '应用到图表' : '添加到图表', submit, 'primary-action')
    const hint = el('span', 'keyboard-hint', 'Pine 指标语法子集 · Ctrl / ⌘ + Enter')
    async function submit() {
      if (run.disabled) return
      run.disabled = true
      error.hidden = true
      run.textContent = '计算中…'
      try {
        await api.savePine(code.value, id, chooser.value)
        if (content.contains(code)) close()
        notify(study ? '已更新 Pine 指标' : '已将 Pine 指标添加到图表')
      } catch (err) {
        showError(error, err)
      } finally {
        run.disabled = false
        run.textContent = study ? '应用到图表' : '添加到图表'
      }
    }
    code.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault()
        submit()
      }
      if (
        event.key === 'Tab' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        code.selectionStart !== code.selectionEnd
      ) {
        event.preventDefault()
        code.setRangeText(
          '    ' + code.value.slice(code.selectionStart, code.selectionEnd).replaceAll('\n', '\n    '),
          code.selectionStart,
          code.selectionEnd,
          'select',
        )
        code.dispatchEvent(new Event('input'))
      }
    })
    content.append(toolbar, code, error, actionBar(hint, run))
  }
  function templates() {
    open('指标模板', 'templates-dialog')
    const list = el('div', 'template-list')
    const error = errorLine()
    const form = el('form', 'template-save')
    const name = el('input')
    name.placeholder = '输入模板名称'
    name.setAttribute('aria-label', '模板名称')
    name.required = true
    const save = el('button', 'secondary-action', '保存模板')
    save.type = 'submit'
    const message = el('p', 'template-status')
    message.setAttribute('role', 'status')
    const describe = studies => studies.map(s => s.name || s.builtin).join(' · ') || '纯 K 线'
    const current = el('div', 'template-current')
    current.append(el('strong', '', '当前指标'), el('span', '', describe(ws.studies)))
    const inputs = el('div', 'template-fields')
    inputs.append(name, save)
    form.append(current, inputs, message)
    let entries = []
    let busy = false
    function updateSaveLabel() {
      save.textContent = entries.some(t => t.custom && t.name === name.value.trim()) ? '更新同名模板' : '保存模板'
    }
    async function apply(action, label) {
      if (busy) return
      busy = true
      list.inert = true
      form.inert = true
      error.hidden = true
      try {
        await action()
        if (dialog.open && content.contains(list)) close()
        notify(label)
      } catch (err) {
        showError(error, err)
      } finally {
        busy = false
        list.inert = form.inert = false
      }
    }
    function draw() {
      entries = api.templates.list()
      const currentSet = JSON.stringify(snapshotStudies(ws.studies))
      list.replaceChildren()
      for (const custom of [false, true]) {
        const group = entries.filter(t => Boolean(t.custom) === custom)
        if (!group.length) continue
        list.append(el('h3', 'catalog-category', custom ? '我的模板' : '内置模板'))
        for (const template of group) {
          const row = el('div', 'template-row')
          const info = el('div', 'catalog-name')
          info.append(el('strong', '', template.name), el('small', '', describe(template.studies)))
          const use = button('应用 ' + template.name, () =>
            apply(() => api.applyTemplate(template), '已应用「' + template.name + '」'), 'template-apply')
          use.textContent = '应用'
          if (JSON.stringify(snapshotStudies(template.studies)) === currentSet) {
            use.textContent = '当前组合'
            use.setAttribute('aria-label', '当前组合 ' + template.name)
            use.disabled = true
          }
          row.append(info, use)
          if (custom) {
            const remove = button('删除 ' + template.name, () => {
              const confirm = button('确认删除 ' + template.name, () => {
                try {
                  api.templates.remove(template.id)
                  draw()
                } catch (err) { showError(error, err) }
              }, 'template-delete')
              confirm.textContent = '确认删除'
              remove.replaceWith(confirm, button('取消', draw, 'template-apply'))
              confirm.focus()
            }, 'icon-button', 'trash')
            row.append(remove)
          }
          list.append(row)
        }
      }
      updateSaveLabel()
    }
    name.addEventListener('input', updateSaveLabel)
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (busy) return
      error.hidden = true
      try {
        const entry = api.templates.save(name.value, ws.studies)
        name.value = ''
        message.textContent = '已保存「' + entry.name + '」'
        draw()
      } catch (err) { showError(error, err) }
    })
    const footer = el('div', 'template-footer')
    footer.append(el('span', '', '应用模板会替换当前图表的指标。'))
    if (ws.previousStudies) {
      footer.append(button('恢复切换前的指标', () => apply(api.undoTemplate, '已恢复切换前的指标'), 'template-undo'))
    }
    content.append(form, error, list, footer)
    draw()
  }
  function drawingTools() {
    open('画线工具')
    const tools = el('div', 'drawing-tools')
    for (const [tool, label, glyph] of [
      ['crosshair', '十字光标', 'crosshair'], ['trend', '趋势线', 'trend'],
      ['horizontal', '水平线', 'horizontal'], ['measure', '区间测量', 'ruler'],
    ]) {
      const choose = button(label, () => { close(); api.selectTool(tool) }, 'drawing-choice', glyph)
      choose.append(el('span', '', label))
      tools.append(choose)
    }
    const state = api.getDrawingState()
    const undo = button('撤销画线', () => { close(); api.undoDrawing() }, 'secondary-action')
    const clear = button('清除画线', () => { close(); api.clearDrawings() }, 'secondary-action')
    undo.disabled = !state.canUndo
    clear.disabled = !state.canClear
    content.append(tools, actionBar(undo, clear))
  }
  function help() {
    open('图表操作与快捷键')
    const items = el('dl', 'shortcut-list')
    for (const [command, key] of [
      ['选择交易对', '/'],
      ['添加指标', 'I'],
      ['指标模板', 'T'],
      ['打开 Pine 编辑器', 'P'],
      ['关闭窗口', 'Esc'],
      ['固定这根 K 线的读数', '单击主图'],
      ['水平缩放', '滚轮 / 双指'],
      ['平移', '拖动图表'],
      ['调整价格轴', '拖动右侧刻度'],
    ]) {
      const row = el('div')
      row.append(el('dt', '', command), el('dd', '', key))
      items.append(row)
    }
    const attribution = el('p', 'attribution')
    attribution.append('图表使用 Lightweight Charts™ · ')
    const link = el('a', '', 'TradingView')
    link.href = 'https://www.tradingview.com/'
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    const notice = el('a', '', '开源许可')
    notice.href = '/NOTICE.txt'
    notice.target = '_blank'
    notice.rel = 'noopener noreferrer'
    attribution.append(link, ' · ', notice)
    content.append(items, attribution)
  }
  return { symbols, library, settings, pine, templates, drawingTools, help, close }
}
