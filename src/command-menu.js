import { button, el, icon } from './ui.js'

export function findCommands(commands, query, recent = []) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  if (!words.length) {
    const list = new Set(recent.map(id => commands.find(c => c.id === id)).filter(Boolean))
    return [...new Set([...list, ...commands])]
  }
  return commands.filter(c => {
    const text = [c.label, c.keywords, c.group].join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  })
}

const savedKey = 'openchart.recentCommands.v1'
export function createCommandMenu(getCommands, report) {
  const dialog = el('dialog','terminal-dialog command-menu')
  dialog.setAttribute('aria-label','查找功能')
  const header = el('div','command-head')
  header.innerHTML = icon('search')
  const input = el('input')
  input.type = 'text'
  input.placeholder = '搜索币种、指标、工具或周期'
  input.autocomplete = 'off'
  input.setAttribute('role','combobox')
  input.setAttribute('aria-label','搜索功能')
  input.setAttribute('aria-controls','command-list')
  input.setAttribute('aria-expanded','true')
  header.append(input,button('关闭',()=>dialog.close(),'icon-button','close'))
  const list = el('div','command-list')
  list.id = 'command-list'
  list.setAttribute('role','listbox')
  list.setAttribute('aria-label','搜索结果')
  const footer = el('footer')
  footer.append('↑ ↓ 选择',el('span','','Enter 执行'),el('span','','Esc 关闭'))
  dialog.append(header,list,footer)
  document.body.append(dialog)
  let recent = [], entries, results, index
  try {
    const ids = JSON.parse(localStorage.getItem(savedKey))
    if (Array.isArray(ids)) recent = ids.filter(s => typeof s === 'string').slice(0,5)
  } catch { /* Session-only history. */ }
  function select(next,scroll) {
    if (!results.length) return
    const rows = list.children
    if (index != null) rows[index].setAttribute('aria-selected','false')
    index = (next + results.length) % results.length
    rows[index].setAttribute('aria-selected','true')
    input.setAttribute('aria-activedescendant',rows[index].id)
    if (scroll) rows[index].scrollIntoView({block:'nearest'})
  }
  async function run(i) {
    const entry = results[i]
    if (!entry) return
    dialog.close()
    try {
      await entry.action()
      recent = [entry.id,...recent.filter(id=>id!==entry.id)].slice(0,5)
      try { localStorage.setItem(savedKey,JSON.stringify(recent)) } catch { /* Optional. */ }
    } catch (e) { report(e.message) }
  }
  function render() {
    index = null
    results = findCommands(entries,input.value,recent)
    list.replaceChildren()
    input.removeAttribute('aria-activedescendant')
    if (!results.length) list.append(el('p','empty-list','找不到匹配的操作，试试 BTC、均线或画线'))
    results.forEach((entry,i)=>{
      const row = el('div','command-option')
      row.setAttribute('role','option')
      row.id = 'command-' + i
      row.innerHTML = icon(entry.glyph)
      row.append(el('span','',entry.label),el('small','',entry.group))
      if (entry.key) row.append(el('kbd','',entry.key))
      row.addEventListener('pointermove',()=>select(i,false))
      row.addEventListener('click',()=>run(i))
      list.append(row)
    })
    select(0,false)
    list.scrollTop = 0
  }
  input.addEventListener('input',render)
  dialog.addEventListener('keydown',e=>{
    e.stopPropagation()
    if (e.isComposing || e.target !== input) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      select(index + (e.key === 'ArrowUp' ? -1 : 1),true)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(index)
    }
  })
  return { open() {
    entries = getCommands()
    input.value = ''
    render()
    dialog.showModal()
    input.focus()
  } }
}

export function terminalCommands({ workspace, api, selectSymbol, selectInterval, setTool, dialogs, assets, periodName }) {
  const entries = []
  function add(id,label,group,glyph,action,key,keywords) {
    entries.push({ id,label,group,glyph,action,key,keywords })
  }
  for (const [id,label,glyph,key,keywords] of [
    ['.indicator-button','指标中心','indicator','I','添加指标'],
    ['#study-button','指标参数','sliders','','管理图层 已添加'],
    ['#settings-button','图表设置','settings','','网格 配色 对数 坐标 蜡烛 价格轴'],
    ['#focus-button','专注主图 · 收起或恢复副图','focus','F','放大 主图'],
    ['#compare-button','币种比较','compare','B','比较涨跌 走势 对比'],
    ['#alerts-button','条件提醒','bell','A','价格预警'],
    ['.template-button','指标模板','templates','T'],
    ['[data-act="pine"]','Pine 编辑器','code','P','社区 脚本'],
    ['[data-act="history-date"]','历史日期定位','calendar','G'],
    ['#cache-button','历史缓存','database','C','数据 补齐'],
    ['#layout-button','多图布局','grid','L'],
    ['#profile-button','管理工作区','layout','W','备份 导入 导出'],
    ['[data-act="reset"]','重置图表视图','fit'],
    ['[data-act="export-chart"]','导出图表 PNG','camera','','截图 保存'],
    ['[data-act="help"]','图表操作与快捷键','help','?'],
  ]) {
    const target = document.querySelector(id)
    if (target && !target.disabled) add(id,label,'功能',glyph,()=>target.click(),key,keywords)
  }
  for (const [symbol,asset] of Object.entries(assets))
    add(symbol,symbol + ' / USDT · ' + asset.name,'行情','activity',()=>selectSymbol(symbol),'',symbol+'USDT '+asset.en)
  for (const [id,label] of Object.entries(periodName))
    add(id,'切换至 ' + label,'周期','candles',()=>selectInterval(id),'',id+' '+label.replace(' ',''))
  for (const study of workspace.studies)
    add('edit-'+study.id,'设置 ' + study.name,'已添加','sliders',()=>dialogs.settings(study.id))
  api.indicatorIndex.refresh()
  for (const item of api.indicatorIndex.filter('全部'))
    add('add-'+item.id,'添加 ' + item.name,item.group,'indicator',()=>api.add(item),'',item.description)
  for (const node of document.querySelectorAll('.tool-rail [data-tool]')) {
    const tool = node.dataset.tool
    add('draw-'+tool,node.title,'画线',node.querySelector('i').dataset.icon,()=>setTool(tool),'',tool)
  }
  return entries
}
