import { computeBuiltin } from './chart/builtins.js'
import { pineExamples, runPine } from './pine/index.js'
import { styledPlots } from './study-style.js'
import { snapshotStudies } from './templates.js'
import { notify } from './ui.js'
import { workspace, persist, templates, catalog, builtins, uid, makeBuiltin } from './workspace.js'

// The visible chart and historical browsing share one revisioned result cache.
// Live alerts during history browsing are computed independently of that cache.
export function createStudyManager({ chartFrame, getRevision, getMarketVersion, redraw }) {
  let studyGeneration = 0
  const results = new Map()
  const errors = new Map()
  const pendingEdits = new WeakMap()

  function studyInputId(study) {
    return study.kind === 'pine' ? study.source : study.builtin
  }
  async function calculate(study, frame, revision, current) {
    const saved = results.get(study.id)
    const params = JSON.stringify(study.params || {})
    const input = studyInputId(study)
    if (saved && saved.revision === revision && saved.input === input && saved.params === params)
      return saved.output
    if (study.kind === 'pine') {
      return runPine(study.source, frame.candles, study.params || {}, {
        symbol: frame.symbol, interval: frame.interval, exchange: frame.exchange, asOf: frame.candlesAsOf ?? frame.asOf,
      }, current)
    }
    return computeBuiltin(study.builtin, study.params || {}, frame.candles)
  }
  function remember(study, revision, output) {
    results.set(study.id, {
      input: studyInputId(study), params: JSON.stringify(study.params || {}), revision, output,
    })
  }
  function forChart(study, output) {
    return {
      ...output,
      plots: styledPlots(output.plots, study.plotStyles),
      id: study.id,
      visible: study.visible !== false,
      barColors: study.candleColor === false ? undefined : output.barColors,
    }
  }

  async function evaluate(frame, revision, current, preview) {
    const specs = [...workspace.studies]
    const jobs = specs.map(s => calculate(s, frame, revision, current))
    const complete = Promise.allSettled(jobs)
    if (preview && specs.some(s => s.kind === 'pine')) {
      // Draw candles while the workers run. A bad saved study must not block the chart.
      const initial = await Promise.allSettled(jobs.map((job, i) => specs[i].kind === 'builtin' ? job : null))
      if (!current()) return
      const immediate = initial.flatMap((entry, i) =>
        entry.status === 'fulfilled' && entry.value ? [forChart(specs[i], entry.value)] : [])
      preview(immediate)
    }
    const output = await complete
    if (!current()) return
    const studies = []
    for (const [index, entry] of output.entries()) {
      const spec = specs[index]
      if (entry.status === 'fulfilled') {
        errors.delete(spec.id)
        remember(spec, revision, entry.value)
        studies.push(forChart(spec, entry.value))
      } else {
        const message = entry.reason?.message || '指标计算失败'
        if (errors.get(spec.id)?.message !== message) notify(spec.name + ' · ' + message)
        errors.set(spec.id, { message, inputs: entry.reason?.inputs })
      }
    }
    const failed = specs.filter(s => s.visible !== false && errors.has(s.id))
    return { studies, failed }
  }
  async function liveReadings(frame) {
    const specs = [...workspace.studies]
    const outputs = await Promise.allSettled(specs.map(s => calculate(s, frame)))
    return outputs.flatMap((entry, i) =>
      entry.status === 'fulfilled' ? [forChart(specs[i], entry.value)] : [])
  }

  function requireMarket() {
    const frame = chartFrame()
    if (!frame) throw Error('行情尚在加载，请稍后重试')
    return frame
  }
  // An edit can outlive its dialog, and a fresh set of candles can arrive while
  // Pine is running. Only commit results for the still-current action and frame.
  async function commitStudies(specs, commit, isCurrent = () => true) {
    const generation = studyGeneration
    const selectedMarket = getMarketVersion()
    for (let attempt = 0; attempt < 3; attempt++) {
      const frame = requireMarket()
      const revision = getRevision()
      const checks = await Promise.allSettled(specs.map(s => calculate(s, frame, revision)))
      if (generation !== studyGeneration || selectedMarket !== getMarketVersion() || !isCurrent())
        throw Error('图表已更改，请重新选择指标')
      if (revision !== getRevision()) continue
      for (const [i, check] of checks.entries()) {
        if (check.status === 'rejected') {
          const message = check.reason?.message || '指标计算失败'
          throw Error(specs.length === 1 ? message : (specs[i].name || 'Pine') + ' · ' + message)
        }
      }
      const outputs = checks.map(check => check.value)
      commit(outputs)
      specs.forEach((s, i) => remember(s, revision, outputs[i]))
      persist()
      await redraw()
      return
    }
    throw Error('计算期间行情已多次更新，请重试')
  }
  function beginEdit(study) {
    if (!study) return
    const token = Symbol()
    pendingEdits.set(study, token)
    return () => pendingEdits.get(study) === token && workspace.studies.includes(study)
  }
  async function add(item) {
    if (item.group === 'Pine 指标') return savePine(item.source, null, item.id)
    const study = makeBuiltin(item.id)
    workspace.studies.push(study)
    persist()
    await redraw()
    notify('已添加 ' + study.name)
  }
  function compatibleInputs(previous, next, params) {
    const saved = new Map(previous.map(def => [def.id, def]))
    const kept = {}
    for (const def of next) {
      const old = saved.get(def.id)
      if (!old || old.type !== def.type || !Object.hasOwn(params, def.id)) continue
      const value = params[def.id]
      // Let edited defaults take effect on inputs the user hasn't customized.
      if (value === old.default || (def.options && !def.options.includes(value))) continue
      if ((def.min != null && value < def.min) || (def.max != null && value > def.max)) continue
      kept[def.id] = value
    }
    return kept
  }
  async function savePine(source, id, exampleId, isOpen = () => true) {
    if (!source.trim()) throw Error('请先粘贴 Pine Script 源码')
    const old = workspace.studies.find((item) => item.id === id)
    if (id && !old) throw Error('指标已移除，请重新选择')
    const study = {
      ...old,
      id: old?.id || uid(),
      kind: 'pine',
      source,
      visible: old?.visible ?? true,
      exampleId: exampleId || '',
      params: old?.source === source ? old.params : {},
    }
    const isCurrentEdit = beginEdit(old)
    const previous = results.get(id)?.output
    if (old && previous && old.source !== source && !exampleId && Object.keys(old.params ?? {}).length) {
      // Read the new input declarations in the same bounded worker as the chart.
      const frame = requireMarket()
      const next = await runPine(source, frame.candles.slice(0, 1), {}, {
        symbol: frame.symbol, interval: frame.interval, exchange: frame.exchange, asOf: frame.candlesAsOf ?? frame.asOf,
      })
      if (!isOpen() || !isCurrentEdit()) return
      study.params = compatibleInputs(previous.inputs, next.inputs, old.params)
    }
    await commitStudies([study], ([result]) => {
      study.name = result.title
      if (old) {
        const samePlots = previous?.plots.length === result.plots.length && previous.plots.every((p, i) =>
          p.type === result.plots[i].type && p.title === result.plots[i].title)
        if (!samePlots) delete old.plotStyles
        Object.assign(old, { name: study.name, source, exampleId: study.exampleId, params: study.params })
      } else workspace.studies.push(study)
    }, () => isOpen() && (!old || isCurrentEdit()))
  }
  async function setParams(id, params, style, isOpen) {
    const study = workspace.studies.find((item) => item.id === id)
    if (!study) throw Error('指标已移除，请重新选择')
    const currentEdit = beginEdit(study)
    await commitStudies([{ ...study, params }], () => {
      study.params = params
      if (typeof style.candleColor === 'boolean') study.candleColor = style.candleColor
      if (style.plotStyles) study.plotStyles = style.plotStyles
      else delete study.plotStyles
    }, () => isOpen() && currentEdit())
  }
  function toggle(id) {
    const study = workspace.studies.find((item) => item.id === id)
    if (study) {
      study.visible = study.visible === false
      persist()
      redraw()
    }
  }
  function remove(id) {
    workspace.studies = workspace.studies.filter((item) => item.id !== id)
    results.delete(id)
    errors.delete(id)
    persist()
    redraw()
  }
  async function applyStudies(specs, restore = false) {
    studyGeneration++
    const before = JSON.stringify(workspace.studies)
    const next = snapshotStudies(specs).map(s => ({ ...s, id: uid() }))
    await commitStudies(next, () => {
      workspace.previousStudies = restore ? null : snapshotStudies(workspace.studies)
      for (const study of workspace.studies) {
        results.delete(study.id)
        errors.delete(study.id)
      }
      workspace.studies = next
    }, () => JSON.stringify(workspace.studies) === before)
  }

  const actions = {
    catalog,
    examples: pineExamples,
    add,
    savePine,
    setParams,
    toggle,
    remove,
    inputs(id) {
      const spec = workspace.studies.find((s) => s.id === id)
      return spec?.kind === 'builtin' ? builtins.get(spec.builtin).inputs : results.get(id)?.output.inputs ?? errors.get(id)?.inputs ?? []
    },
    hasBarColors: (id) => !!results.get(id)?.output.barColors?.length,
    plots: id => results.get(id)?.output.plots ?? [],
    studyTitle: id => results.get(id)?.output.title,
    studyError: (id) => errors.get(id)?.message,
    templates,
    applyTemplate: t => applyStudies(t.studies),
    undoTemplate: () => workspace.previousStudies && applyStudies(workspace.previousStudies, true),
  }
  function reset() {
    studyGeneration++
    results.clear()
    errors.clear()
  }
  return { evaluate, liveReadings, actions, reset }
}
