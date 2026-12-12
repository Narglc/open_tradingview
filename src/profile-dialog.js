import { button, el, icon, intervals, notify } from './ui.js'
import { layouts } from './multichart-model.js'
import './profiles.css'

function download(profiles) {
  const link = el('a')
  link.href = URL.createObjectURL(new Blob([profiles.exportCurrent()], { type: 'application/json' }))
  link.download = 'OpenChart-' + profiles.current.name.replace(/[^\p{L}\p{N}._-]+/gu, '-') + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

function summary(ws) {
  return [ws.symbol + 'USDT', intervals[ws.interval], layouts[ws.layout.layout].name,
    ws.studies.length + ' 个指标'].join(' · ')
}

export function createProfileDialog(trigger, profiles, onChange) {
  const dialog = el('dialog', 'profile-dialog')
  dialog.setAttribute('aria-label', '工作区管理')
  const close = () => dialog.close()
  const head = el('header', 'dialog-head')
  head.append(el('h2', '', '工作区管理'), button('关闭', close, 'icon-button', 'close'))
  const tabs = el('div', 'dialog-tabs')
  const mine = button('我的工作区', () => display(false))
  const bin = button('回收站', () => display(true))
  tabs.append(mine, bin)
  const form = el('form', 'profile-form')
  const input = el('input')
  input.type = 'text'
  input.maxLength = 40
  input.autocomplete = 'off'
  input.setAttribute('aria-label', '工作区名称')
  const submit = el('button', 'primary-action')
  submit.type = 'submit'
  const cancel = button('取消', () => edit(null))
  form.append(input, submit, cancel)
  const error = el('p', 'profile-error')
  error.setAttribute('role', 'alert')
  const list = el('div', 'profile-list')
  const footer = el('footer')
  const picker = el('input')
  picker.type = 'file'
  picker.accept = 'application/json,.json'
  picker.hidden = true
  const backup = button('导出当前工作区', () => run(() => download(profiles)))
  const upload = button('导入备份', () => picker.click())
  const info = el('p', '', '自动保存图表、指标和自选。导出包含已应用的 Pine 源码。画线和提醒仅保留在本机。')
  footer.append(upload, backup, picker, info)
  dialog.append(head, tabs, form, error, list, footer)
  document.body.append(dialog)

  let renaming, trash
  function title() {
    trigger.querySelector('span').textContent = profiles.current.id === 'default' ? '工作区' : profiles.current.name
    trigger.title = profiles.current.name + ' · 管理工作区 (W)'
  }
  function run(action) {
    error.hidden = true
    try { action() } catch (err) {
      error.textContent = err.message
      error.hidden = false
    }
  }
  function edit(item) {
    renaming = item
    error.hidden = true
    input.value = item?.name || ''
    input.placeholder = item ? '输入新名称' : '为当前图表创建副本'
    submit.textContent = item ? '保存名称' : '复制并切换'
    cancel.hidden = !item
    if (item) input.select()
  }
  function apply(entry) {
    profiles.activate(entry.id)
    title()
    close()
    onChange()
    notify('已切换到「' + entry.name + '」')
  }
  function row(entry) {
    const { id, name, workspace } = entry
    const current = id === profiles.current.id
    const line = el('div', 'profile-row')
    const badge = el('span', 'profile-symbol')
    badge.innerHTML = icon(workspace.layout.layout === 'single' ? 'layout' : 'grid')
    const label = el('div', 'profile-title')
    const nameRow = el('div')
    nameRow.append(el('strong', '', name))
    if (current) nameRow.append(el('span', '', '当前'))
    label.append(nameRow, el('small', '', summary(current ? profiles.workspace : workspace)))
    line.append(badge, label)
    const actions = el('div', 'profile-actions')
    line.append(actions)
    function action(label, handler, glyph = '') {
      const item = button(label + ' ' + name, () => run(handler), glyph ? 'icon-button' : 'profile-action', glyph)
      if (!glyph) item.textContent = label
      actions.append(item)
      return item
    }
    if (trash) {
      action('恢复', () => { profiles.restore(id); display(true) })
      action('彻底删除', () => {
        actions.replaceChildren()
        action('取消', () => display(true))
        const confirm = action('确认永久删除', () => { profiles.purge(id); display(true) })
        confirm.classList.add('profile-danger')
        confirm.focus()
      }, 'trash')
    } else {
      if (id !== 'default') action('重命名', () => edit(entry), 'edit')
      if (!current) {
        if (id !== 'default') action('移到回收站', () => { profiles.trash(id); display(false) }, 'trash')
        action('切换到', () => apply(entry)).textContent = '切换'
      }
    }
    return line
  }
  function display(deleted) {
    title()
    trash = deleted
    edit(null)
    form.hidden = footer.hidden = trash
    mine.classList.toggle('active', !trash)
    bin.classList.toggle('active', trash)
    for (const item of [mine, bin]) item.setAttribute('aria-pressed', String(item.classList.contains('active')))
    list.replaceChildren()
    run(() => {
      const entries = profiles.list().filter(e => !!e.deleted === trash)
      const active = profiles.current.id
      entries.sort((a, b) => Number(b.id === active) - Number(a.id === active) || a.name.localeCompare(b.name, 'zh'))
      list.append(...entries.map(row))
      if (!entries.length) list.append(el('p', 'empty-list', '回收站为空'))
    })
  }
  form.addEventListener('submit', event => {
    event.preventDefault()
    run(() => {
      if (!renaming) return apply(profiles.duplicate(input.value))
      profiles.rename(renaming.id, input.value)
      display(false)
    })
  })
  picker.addEventListener('change', async () => {
    const file = picker.files[0]
    if (!file) return
    picker.value = ''
    upload.disabled = true
    try {
      if (file.size > 8 * 1024 * 1024) throw Error('备份文件超过 8 MB')
      const text = await file.text()
      if (!dialog.open) return
      const saved = profiles.importCopy(text)
      display(false)
      const target = [...list.querySelectorAll('button')].find(b => b.title === '切换到 ' + saved.name)
      target?.focus()
    } catch (err) {
      error.textContent = err.message
      error.hidden = false
    } finally { upload.disabled = false }
  })
  function open() {
    display(false)
    dialog.showModal()
    if (!matchMedia('(pointer: coarse)').matches) input.focus()
  }
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const r = dialog.getBoundingClientRect()
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close()
  })
  title()
  trigger.addEventListener('click', open)
  return { open }
}
