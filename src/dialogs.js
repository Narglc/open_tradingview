import { $, assets, button, coin, el, icon, notify } from './ui.js'
import { snapshotStudies } from './templates.js'
import { styleControls } from './study-style.js'
import { createSourceEditor } from './pine-editor.js'

function timeframeLabel(value, study) {
  if (value === '') return study.exampleId === 'htf' ? '自动' : '图表周期'
  if (/^1?D$/.test(value)) return '1 天'
  if (/^1?W$/.test(value)) return '1 周'
  if (/^[1-9]\d*$/.test(value)) return value % 60 ? value + ' 分钟' : value / 60 + ' 小时'
  return String(value)
}

export function createDialogs(api) {
  const dialog = $('modal')
  const content = $('dialog-content')
  const ws = api.workspace
  function cancelDateRequest() {
    if (dialog.classList.contains('history-date')) api.cancelLocate()
  }
  function close() {
    cancelDateRequest()
    dialog.close()
  }
  dialog.addEventListener('cancel', cancelDateRequest)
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
          const fault = api.studyError(study.id)
          label.append(
            el('strong', '', (!fault && api.studyTitle(study.id)) || study.name),
            el('small', fault ? 'study-fault' : '', fault || (study.kind === 'pine' ? 'Pine Script' : '内置指标')),
          )
          const visibility = button(
            (study.visible === false ? '显示 ' : '隐藏 ') + study.name,
            () => {
              api.toggle(study.id)
              draw()
            },
            'icon-button',
            study.visible === false ? 'eyeoff' : 'eye',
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
    function writeField(def, field, value) {
      if (field.type === 'checkbox') field.checked = value === true
      else if (field.type === 'color') {
        if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) value = def.default
        field.value = value.slice(0, 7)
        field.dataset.alpha = value.slice(7)
      } else field.value = String(value ?? '')
    }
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
          const label = def.type === 'timeframe' ? timeframeLabel(option, study) : String(option)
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
          field.step = String(def.step ?? (def.type === 'int' ? 1 : 'any'))
          if (def.min != null) field.min = String(def.min)
          if (def.max != null) field.max = String(def.max)
        } else {
          field.type = def.type === 'color' ? 'color' : 'text'
        }
      }
      writeField(def, field, value)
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
    const plots = api.plots(id)
    const styles = styleControls(form, plots, study.plotStyles)
    if (!fields.length && !candleColor && !plots.length) form.append(el('p', 'empty-list', '此指标未声明可调参数'))
    if (api.studyError(id)) showError(error, api.studyError(id))
    const save = el('button', 'primary-action', '应用参数')
    save.type = 'submit'
    const back = button('管理指标', () => library('active'), 'secondary-action')
    const reset = button('恢复默认', () => {
      for (const [def, field] of fields) writeField(def, field, def.default)
      if (candleColor) candleColor.checked = true
      styles.reset()
      error.hidden = true
    }, 'reset-settings')
    const actions = [reset, back]
    if (study.kind === 'pine') actions.push(button('编辑源码', () => pine(id), 'secondary-action'))
    actions.push(save)
    form.append(error, actionBar(...actions))
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (save.disabled) return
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
        if (def.type === 'bool') params[def.id] = field.checked
        else if (['float', 'int'].includes(def.type)) params[def.id] = Number(field.value)
        else if (field.type === 'color') params[def.id] = field.value + field.dataset.alpha
        else params[def.id] = field.value
      }
      save.disabled = true
      form.inert = true
      error.hidden = true
      const current = () => dialog.open && content.contains(form)
      try {
        await api.setParams(id, params, { candleColor: candleColor?.checked, plotStyles: styles.read() }, current)
        if (!current()) return
        close()
        notify('已应用指标参数')
      } catch (err) {
        showError(error, err)
      } finally {
        form.inert = false
        save.disabled = false
      }
    })
    content.append(form)
  }
  function pine(id) {
    const study = ws.studies.find((item) => item.id === id)
    open('Pine 编辑器', 'pine-dialog')
    const error = errorLine()
    const source = createSourceEditor(study, api.examples, error)
    const { code, chooser } = source
    const run = button(study ? '应用到图表' : '添加到图表', submit, 'primary-action')
    const hint = el('span', 'keyboard-hint', 'Pine 指标语法子集 · Ctrl / ⌘ + Enter')
    async function submit() {
      if (run.disabled) return
      const current = () => dialog.open && content.contains(code)
      run.disabled = true
      code.readOnly = chooser.disabled = true
      source.info.inert = true
      error.hidden = true
      run.textContent = '计算中…'
      try {
        await api.savePine(code.value, id, chooser.value, current)
        if (!current()) return
        source.applied()
        close()
        notify(study ? '已更新 Pine 指标' : '已将 Pine 指标添加到图表')
      } catch (err) {
        if (!current()) return
        showError(error, err)
        source.selectError(err.message)
      } finally {
        code.readOnly = chooser.disabled = false
        source.info.inert = false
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
        !code.readOnly && event.key === 'Tab' &&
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
    content.append(source.toolbar, source.editor, source.info, error, actionBar(hint, run))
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
      ['rectangle', '矩形', 'rectangle'], ['fib', '斐波那契回撤', 'fib'], ['channel', '平行通道', 'channel'],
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
  function historyDate() {
    open('定位到日期', 'history-date')
    const form = el('form', 'history-date-form')
    const label = el('label')
    label.append(el('span', '', '日期和时间（UTC）'))
    const field = el('input')
    field.type = 'datetime-local'
    field.required = true
    field.max = new Date().toISOString().slice(0, 16)
    field.value = (api.viewTime() || new Date().toISOString()).slice(0, 16)
    label.append(field)
    const error = errorLine()
    const save = el('button', 'primary-action', '定位')
    save.type = 'submit'
    form.append(label, error, actionBar(save))
    content.append(form)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (save.disabled || !form.reportValidity()) return
      save.disabled = true
      save.textContent = '正在定位…'
      error.hidden = true
      try {
        await api.locate(Math.floor(Date.parse(field.value + 'Z') / 1000), () => {
          // The candles are available. Indicator rendering continues on the chart.
          if (dialog.open && content.contains(form)) dialog.close()
        })
      } catch (err) {
        showError(error, err)
      } finally {
        save.disabled = false
        save.textContent = '定位'
      }
    })
    field.focus()
  }
  function help() {
    open('图表操作与快捷键')
    const items = el('dl', 'shortcut-list')
    for (const [command, key] of [
      ['选择交易对', '/'],
      ['添加指标', 'I'],
      ['指标模板', 'T'],
      ['打开 Pine 编辑器', 'P'],
      ['条件提醒', 'A'],
      ['多图布局', 'L'],
      ['管理工作区', 'W'],
      ['历史缓存', 'C'],
      ['关闭窗口', 'Esc'],
      ['固定这根 K 线的读数', '单击主图'],
      ['定位到历史日期（UTC）', 'G'],
      ['水平缩放', '滚轮 / 双指 / 底部 − ＋'],
      ['拉伸时间轴', '左右拖动底部刻度'],
      ['平移', '拖动图表'],
      ['查看更早的 K 线', '向右拖动至历史起点'],
      ['拉伸价格轴', '上下拖动右侧价格刻度'],
      ['调整主图高度', '上下拖动副图分隔线'],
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
  return { symbols, library, settings, pine, templates, drawingTools, historyDate, help, close }
}
