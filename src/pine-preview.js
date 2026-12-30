import { createIndicatorPreview } from './indicator-preview.js'
import { button, el } from './ui.js'

export function createPinePreview(api, dialog, source, run, study, entry) {
  const { code, chooser } = source
  const body = el('div', 'pine-workbench')
  const left = el('div', 'pine-code')
  const issue = el('div', 'ic-error pine-issue', '预览未通过，请展开预览查看错误')
  issue.setAttribute('role', 'status')
  issue.hidden = true
  left.append(source.toolbar, source.editor, source.info, issue)
  const panel = el('section', 'pine-results')
  panel.hidden = true
  const heading = el('header')
  const title = el('strong', '', '指标预览')
  let enabled = false, showPanel = false, failed = false
  const original = entry ?? study
  let previous = study ? { inputs: api.inputs(study.id), params: study.params ?? {} } : null
  const trial = createIndicatorPreview(api, dialog, {
    selectError: source.selectError,
    change(state) {
      run.disabled = enabled && state !== 'ready'
      failed = state === 'error'
      issue.hidden = !failed || !panel.hidden
      if (state === 'ready') {
        title.textContent = trial.title
        previous = { inputs: trial.lastInputs, params: trial.params }
      }
      if (state !== 'pending' && showPanel) {
        showPanel = false
        panel.scrollIntoView({ block: 'start' })
      }
    },
  })
  heading.append(title, button('刷新预览', trial.refresh, 'ic-link'))
  panel.append(heading, trial.node)
  body.append(left, panel)
  trial.save.hidden = true

  function reload(delay) {
    if (!enabled) return
    const unchanged = code.value === original?.source
    const params = unchanged ? (entry?.initialParams ?? study?.params ?? {}) : {}
    const carry = !unchanged && !chooser.value ? previous : null
    trial.load({ source: code.value, id: chooser.value || undefined }, params, delay, carry)
  }
  const toggle = button('预览调参', () => {
    const open = panel.hidden
    panel.hidden = trial.save.hidden = !open
    issue.hidden = !failed || open
    showPanel = open && matchMedia('(max-width: 800px)').matches
    dialog.classList.toggle('with-preview', open)
    toggle.setAttribute('aria-expanded', String(open))
    toggle.textContent = open ? '收起预览' : '预览调参'
    toggle.setAttribute('aria-label', toggle.textContent)
    if (!enabled) {
      enabled = true
      reload(0)
    }
    if (showPanel) {
      panel.scrollIntoView({ block: 'start' })
      if (trial.ready || failed) showPanel = false
    }
  }, 'secondary-action pine-toggle')
  toggle.setAttribute('aria-expanded', 'false')
  function changed(delay) {
    if (panel.hidden) {
      if (!enabled) return
      enabled = false
      trial.cancel()
      return
    }
    reload(delay)
  }
  code.addEventListener('input', () => changed(320))
  code.addEventListener('sourcechange', () => changed(0))
  return {
    body, toggle, save:trial.save,
    settings() {
      const preset = entry && code.value === entry.source
      return {
        params: enabled ? trial.params : preset ? entry.initialParams : undefined,
        libraryId: preset && entry.savedParams ? entry.id : undefined,
      }
    },
  }
}
