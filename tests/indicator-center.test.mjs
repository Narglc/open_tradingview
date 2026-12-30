import assert from 'node:assert/strict'
import test from 'node:test'
import { createIndicatorCenter } from '../src/indicator-center.js'
import { createIndicatorIndex, countOnChart } from '../src/indicator-center-model.js'
import { previewWindow, renderPreview } from '../src/indicator-center-preview.js'
import { createStudyManager } from '../src/study-manager.js'
import { notify } from '../src/ui.js'
import { catalog, workspace } from '../src/workspace.js'

const item = id => catalog.find(entry => entry.id === id)
const candles = Array.from({ length: 900 }, (_, i) => ({
  time: 1767225600 + i * 300, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 5,
}))
const history = {
  symbol: 'BTC', exchange: 'OKX', interval: '5m', historical: true, candles,
  candlesAsOf: candles.at(-1).time, asOf: candles.at(-1).time + 3600,
}

test('adding a preset snapshots its parameters on the new instance only, including persistence', async t => {
  const storage = new Map()
  const status = { lastChild: {}, classList: { add() {}, remove() {} } }
  const previous = workspace.studies
  workspace.studies = []
  t.after(() => { workspace.studies = previous })
  for (const [key, value] of Object.entries({
    localStorage: { setItem: (k, v) => storage.set(k, v) },
    document: { getElementById: () => status },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key])
  }
  t.after(() => clearTimeout(notify.timer))
  const { actions, evaluate } = createStudyManager({ redraw() {} })
  const draft = { length: 200 }
  await actions.add(item('ma'))
  await actions.add(item('ma'), draft)
  draft.length = 5
  const saved = JSON.parse(storage.get('openchart.workspace.v1'))
  assert.deepEqual(saved.studies.map(s => s.params), [{}, { length: 200 }])
  const result = await evaluate(history, 1, () => true)
  assert.deepEqual(result.studies.map(s => s.plots[0].values.at(-1)), [990.5, 900.5])
})

test('preview warms a long average on the chart frame without adding a study', async () => {
  const { actions } = createStudyManager({})
  const before = structuredClone(workspace.studies)
  const result = await actions.previewStudy(item('ma'), { length: 600 }, history, () => true)
  assert.equal(result.plots[0].values.at(-1), 700.5)
  assert.deepEqual(workspace.studies, before)
})

test('Pine preview respects historical candle confirmation and discards superseded work', async () => {
  const { actions } = createStudyManager({})
  const params = { tf: '15', length: 1 }
  const result = await actions.previewStudy(item('htf'), params, history, () => true)
  assert.equal(result.plots[0].values.at(-1), 997)
  const closed = { ...history, candlesAsOf: history.asOf }
  assert.equal((await actions.previewStudy(item('htf'), params, closed, () => true)).plots[0].values.at(-1), 1000)
  let current = true
  const stale = actions.previewStudy(item('qqe'), {}, history, () => current)
  current = false
  assert.equal(await stale, undefined)
})

test('search combines purpose, Chinese aliases, case-insensitive codes and the active category', () => {
  const index = createIndicatorIndex(catalog)
  const ids = (...args) => index.filter(...args).map(i => i.id)
  assert.deepEqual(ids('波动', ' 布林 '), ['boll'])
  assert.deepEqual(ids('动量', '超买'), ['rsi'])
  assert.deepEqual(ids('趋势', 'boll'), [])
  assert.deepEqual(ids('Pine', 'EmA'), ['htf'])
  assert.deepEqual(ids('全部', 'range filter'), ['range'])
  const studies = [
    { kind: 'builtin', builtin: 'ema' }, { kind: 'builtin', builtin: 'ema', visible: false },
    { kind: 'pine', exampleId: 'htf' }, { kind: 'pine', name: '跨周期 EMA' },
  ]
  assert.equal(countOnChart(studies, 'ema'), 2)
  assert.equal(countOnChart(studies, 'htf'), 1)
})

test('only recorded additions enter recents, newest first, independently of favorites', () => {
  const store = new Map()
  const open = () => createIndicatorIndex(catalog, () => ({
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
  }))
  const index = open()
  index.toggleFavorite('qqe')
  index.filter('全部', 'RSI')
  assert.deepEqual(index.filter('最近使用'), [])
  for (const id of ['ema', 'ma', 'ema']) index.record(id)
  const restored = open()
  assert.deepEqual(restored.filter('最近使用').map(o => o.id), ['ema', 'ma'])
  assert.deepEqual(restored.filter('收藏').map(o => o.id), ['qqe'])
  restored.toggleFavorite('qqe')
  assert.deepEqual(open().filter('收藏'), [])
})

test('bad or blocked browser storage does not prevent filtering or adding favorites', () => {
  for (const raw of ['{', '{"favorites":2,"recent":{}}', null]) {
    const index = createIndicatorIndex(catalog, () => {
      if (raw === null) throw Error('blocked')
      return { getItem: () => raw, setItem: () => { throw Error('full') } }
    })
    assert.deepEqual(index.filter('最近使用'), [])
    index.toggleFavorite('boll')
    assert.deepEqual(index.filter('收藏').map(o => o.id), ['boll'])
  }
})

test('every built-in offers distinct usable presets with catalog defaults and correct pane', async () => {
  const { actions } = createStudyManager({})
  const items = createIndicatorIndex(catalog).filter('全部')
  assert.equal(items.length, catalog.length)
  for (const entry of items) {
    if (entry.source) {
      assert.equal(entry.presets.length, 0)
      assert.equal((await actions.previewStudy(entry, {}, history, () => true)).overlay, entry.overlay)
      continue
    }
    const [defaults, fast, slow] = entry.presets
    assert.notDeepEqual(fast, slow)
    for (const [key, value] of Object.entries(defaults)) {
      assert.equal(value, entry.inputs.find(i => i.id === key).default)
    }
    for (const params of entry.presets) {
      const study = await actions.previewStudy(entry, params, history, () => true)
      assert.equal(study.overlay, entry.overlay)
      assert.ok(study.plots.every(plot => Number.isFinite(plot.values.at(-1))), entry.name)
    }
  }
})

test('the preview aligns shifted overlays with each candle including data before the visible range', async () => {
  const { actions } = createStudyManager({})
  for (const offset of [2, -3, 80, -80]) {
    const result = await actions.previewStudy(item('boll'), { length: 12, offset }, history, () => true)
    const view = previewWindow(history, result)
    for (const [i, plot] of view.plots.entries()) {
      const start = history.candles.length - view.candles.length
      const expected = view.candles.map((_, j) => result.plots[i].values[start + j - offset] ?? null)
      assert.deepEqual(plot.values, expected)
    }
  }
})

test('the displayed window keeps warm values, per-bar colors and markers aligned to the same candles', async () => {
  const { actions } = createStudyManager({})
  const study = await actions.previewStudy(item('volume'), { maLength: 600 }, history, () => true)
  const first = candles[0].time, last = candles.at(-1).time
  study.markers = [{ time: first }, { time: last }]
  study.plots[0].colors[899] = '#abcdef'
  study.barColors = candles.map((_, i) => i === 899 ? '#123456' : null)
  const view = previewWindow(history, study)
  assert.ok(view.candles.length < 200 && view.candles.length > 30)
  assert.equal(view.candles.at(-1).time, last)
  assert.equal(view.plots[1].values.length, view.candles.length)
  assert.equal(view.plots[1].values[0], 5)
  assert.equal(view.plots[0].colors.at(-1), '#abcdef')
  assert.equal(view.barColors.at(-1), '#123456')
  assert.deepEqual(view.markers, [{ time: last }])
})


// The renderer writes standard SVG and text nodes. No browser, canvas or data feed is required.
class NodeElement extends EventTarget {
  constructor(tag) {
    super()
    this.tag = tag
    this.value = ''
    this.classList = new Set()
    this.classList.toggle = (name, on) => on ? this.classList.add(name) : this.classList.delete(name)
    this.isConnected = true
    this.validity = { valid: true }
    this.style = {}
    this.children = []
    this.attributes = {}
  }
  setAttribute(key, value) { this.attributes[key] = String(value) }
  append(...nodes) { this.children.push(...nodes) }
  replaceChildren(...nodes) { this.children = nodes }
  get textContent() { return this.children.map(n => n.textContent ?? n).join('') }
  set textContent(value) { this.children = [String(value)] }
  nodes(tag) {
    return [this, ...this.children.flatMap(c => c instanceof NodeElement ? c.nodes() : [])]
      .filter(n => !tag || n.tag === tag)
  }
}

function mountDocument(t) {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: tag => new NodeElement(tag), createElementNS: (_, tag) => new NodeElement(tag),
  } })
  t.after(() => old ? Object.defineProperty(globalThis, 'document', old) : delete globalThis.document)
}

test('the preview chart draws real values, including flat markets and marker-only Pine output', async t => {
  const { actions } = createStudyManager({})
  const trading = await actions.previewStudy(item('ut'), {}, history, () => true)
  const flat = { ...history, candles: candles.slice(0, 10).map(c => ({ ...c, low: 10, high: 10, open: 10, close: 10 })) }
  const ma = await actions.previewStudy(item('ma'), { length: 200 }, history, () => true)
  const rsi = await actions.previewStudy(item('rsi'), {}, flat, () => true)
  mountDocument(t)
  const average = renderPreview(history, ma, item('ma'))
  assert.match(average.textContent, /900\.50/)
  assert.match(average.textContent, /历史/)
  for (const chart of [average, renderPreview(flat, rsi, item('rsi')), renderPreview(history, trading, item('ut'))]) {
    assert.ok(chart.nodes('svg').length)
    assert.ok(chart.nodes('path').some(p => p.attributes.d?.length > 0))
    for (const node of chart.nodes()) assert.doesNotMatch(JSON.stringify(node.attributes), /NaN|Infinity|undefined/)
  }
})

test('the visible preset drives both the chart reading and the add action, even after switching items', async t => {
  const { actions } = createStudyManager({})
  mountDocument(t)
  const field = new NodeElement('label'), input = new NodeElement('input')
  field.append(input)
  const studies = []
  const api = { ...actions, getChartFrame: () => history, workspace: { studies } }
  const { root, refresh } = createIndicatorCenter(api, { open: true }, { field, input }, async (entry, params) => {
    studies.push({ kind: 'builtin', builtin: entry.id, params })
    return true
  })
  const control = label => root.nodes('button').find(n => n.attributes['aria-label'] === label)
  const click = label => control(label).dispatchEvent(new Event('click'))
  refresh()
  click('预览 MA')
  click('长周期')
  await new Promise(resolve => setImmediate(resolve))
  assert.match(root.textContent, /970\.50/)
  click('添加到图表')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(studies[0], { kind: 'builtin', builtin: 'ma', params: { length: 60 } })
  click('预览 EMA')
  click('添加 EMA')
  assert.deepEqual(studies[1].params, {})
  input.value = 'missing indicator'
  input.dispatchEvent(new Event('input'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(root.nodes('svg').length, 0)
  assert.equal(control('添加到图表'), undefined)
})

test('a frame change during preview cannot publish a different market or history window', async t => {
  const { actions } = createStudyManager({})
  mountDocument(t)
  let frame = history
  const api = { ...actions, workspace: { studies: [] }, getChartFrame: () => frame }
  const search = { field: new NodeElement('label'), input: new NodeElement('input') }
  const { root, refresh } = createIndicatorCenter(api, { open: true }, search)
  refresh()
  const select = root.nodes('button').find(n => n.attributes['aria-label'] === '预览 MA')
  select.dispatchEvent(new Event('click'))
  frame = { ...history, symbol: 'ETH', historical: false, candles: candles.slice(0, -100) }
  await new Promise(resolve => setImmediate(resolve))
  assert.match(root.textContent, /ETH\/USDT/)
  assert.match(root.textContent, /890\.50/)
  assert.doesNotMatch(root.textContent, /BTC\/USDT|历史窗口/)
})
