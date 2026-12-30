import { button, el } from './ui.js'

// Each tab has its own drafts, separate from the successfully applied studies.
const unsaved = new Map()
function readDraft(key) {
  if (unsaved.has(key)) return unsaved.get(key)
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

export function createSourceEditor(study, examples, error, entry) {
  const key = 'openchart.pine-draft.v1.' + (entry ? 'library.' + entry.id : study ? 'edit.' + study.id : 'new')
  let draft = readDraft(key)
  const toolbar = el('div', 'editor-toolbar')
  const chooser = el('select')
  chooser.setAttribute('aria-label', '选择示例源码')
  const placeholder = new Option('选择示例源码', '')
  chooser.append(placeholder)
  for (const example of examples) chooser.append(new Option(example.name, example.id))
  const sourceLink = el('a', 'editor-source-link', '指标出处 ↗')
  sourceLink.target = '_blank'
  sourceLink.rel = 'noopener noreferrer'
  toolbar.append(chooser, sourceLink)

  const editor = el('div', 'source-editor')
  const lines = el('pre', 'source-lines')
  lines.setAttribute('aria-hidden', 'true')
  const code = el('textarea', 'pine-source')
  code.wrap = 'off'
  code.spellcheck = false
  code.setAttribute('aria-label', 'Pine Script 源码')
  code.placeholder = '在这里粘贴 Pine Script 指标源码'
  editor.append(lines, code)
  const info = el('div', 'editor-info')
  const status = el('span')
  const position = el('span')
  const revert = button(study ? '还原已应用源码' : '撤回到草稿', () => {
    load(study ? study.source : draft, study?.exampleId)
  }, 'editor-revert')
  info.append(status, revert, position)

  function updatePosition() {
    const prefix = code.value.slice(0, code.selectionStart)
    position.textContent = '行 ' + prefix.split('\n').length + '，列 ' + (prefix.length - prefix.lastIndexOf('\n'))
  }
  let lineCount = 0
  function refresh() {
    const count = code.value.split('\n').length
    if (count !== lineCount) {
      lineCount = count
      lines.textContent = Array.from({ length: count }, (_, i) => i + 1).join('\n')
    }
    lines.scrollTop = code.scrollTop
    updatePosition()
    error.hidden = true
    placeholder.text = draft == null ? '选择示例源码' : '我的草稿'
    const example = examples.find(item => item.id === chooser.value)
    sourceLink.hidden = !example?.url
    if (example?.url) sourceLink.href = example.url
    revert.hidden = study ? code.value === study.source : draft == null || code.value === draft
    if (draft != null && draft === code.value)
      status.textContent = unsaved.has(key) ? '草稿仅保留至页面刷新' : '草稿已保存在当前标签页'
    else status.textContent = study && code.value === study.source ? '已应用的源码' : ''
  }
  function load(source, exampleId) {
    chooser.value = exampleId || ''
    code.value = source
    code.scrollTop = code.scrollLeft = 0
    code.setSelectionRange(0, 0)
    refresh()
    code.dispatchEvent(new Event('sourcechange'))
  }
  const initial = study ?? entry ?? examples[0]
  // Opening a library snapshot should never replace the separate new-script draft.
  const initialId = study ? study.exampleId : initial?.baseId ?? initial?.id
  load(entry?.source ?? draft ?? initial?.source ?? '', draft == null || entry ? initialId : '')
  chooser.addEventListener('change', () => {
    const example = examples.find(item => item.id === chooser.value)
    load(example?.source ?? draft ?? study?.source ?? '', example?.id)
  })
  code.addEventListener('input', () => {
    chooser.value = ''
    draft = code.value
    try {
      sessionStorage.setItem(key, draft)
      unsaved.delete(key)
    } catch {
      unsaved.set(key, draft)
    }
    refresh()
  })
  code.addEventListener('scroll', () => { lines.scrollTop = code.scrollTop })
  code.addEventListener('selectionchange', updatePosition)
  return {
    toolbar, editor, info, code, chooser,
    applied() {
      if (draft !== code.value && !study) return
      unsaved.delete(key)
      try {
        sessionStorage.removeItem(key)
      } catch {
        unsaved.set(key, null)
      }
    },
    selectError(message) {
      const match = /第\s*(\d+)\s*行/.exec(message)
      if (!match) return
      const line = Number(match[1])
      const rows = code.value.split('\n')
      if (line < 1 || line > rows.length) return
      const start = rows.slice(0, line - 1).reduce((n, row) => n + row.length + 1, 0)
      code.focus()
      code.setSelectionRange(start, start + rows[line - 1].length)
      code.scrollTop = (line - 1) * parseFloat(getComputedStyle(code).lineHeight) - code.clientHeight / 2
      code.scrollLeft = 0
    },
  }
}
