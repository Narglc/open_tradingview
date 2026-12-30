import test from 'node:test'
import assert from 'node:assert/strict'
import { catalog, workspace } from '../src/workspace.js'
import { createIndicatorIndex, countOnChart } from '../src/indicator-center-model.js'
import { createStudyManager } from '../src/study-manager.js'

const store = () => {
  const db = new Map()
  return { getItem: key => db.get(key), setItem: (key, value) => db.set(key, value) }
}
const open = storage => createIndicatorIndex(catalog, () => storage)
const userScript = {
  source: '//@version=6\nindicator("我的均线", overlay=true)\nn=input.int(10,"长度")\nplot(ta.sma(close,n))',
  name: '我的均线', overlay: true,
}
const frame = {
  symbol: 'BTC', interval: '5m', exchange: 'OKX', historical: true,
  candles: Array.from({length: 40}, (_, i) => ({
    time: 1767225600 + 300*i, open: 100, high: 150, low: 90, close: 100+i, volume: 1,
  })),
}

test('a personal Pine snapshot keeps source, pane, inputs and favorites when reopened', async () => {
  const storage = store()
  const index = open(storage)
  const draft = { ...userScript }, params = { n: 7 }
  const saved = index.savePreset('  快线甲  ', draft, params)
  draft.source = 'changed'
  params.n = 10
  index.record(saved.id)
  index.toggleFavorite(saved.id)
  const restored = open(storage)
  for (const category of ['我的指标', '全部', 'Pine', '收藏', '最近使用']) {
    const [found] = restored.filter(category, '快线')
    assert.equal(found.name, '快线甲')
    assert.equal(found.source, userScript.source)
    assert.equal(found.overlay, true)
    assert.deepEqual(found.savedParams, { n: 7 })
  }
  assert.deepEqual(restored.filter('我的指标', saved.id), [])
  const [entry] = restored.filter('我的指标', '我的均线')
  const result = await createStudyManager({}).actions.previewStudy(entry, entry.savedParams, frame, () => true)
  assert.equal(result.plots[0].values.at(-1), 136)
  restored.removePreset(saved.id)
  const fresh = open(storage)
  for (const category of ['全部', '最近使用', '收藏', '我的指标']) assert.deepEqual(fresh.filter(category, '快线'), [])
})

test('named built-ins reuse their own inputs when quick-added and survive deletion of the preset', async t => {
  const initial = workspace.studies
  workspace.studies = []
  t.after(() => { workspace.studies = initial })
  const status = { lastChild: {}, classList: { add() {}, remove() {} } }
  const storage = store()
  for (const [key, value] of Object.entries({localStorage:storage, document:{ getElementById: () => status }})) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable:true })
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key])
  }
  const { actions } = createStudyManager({ redraw: async () => {}, chartFrame: () => frame,
    getRevision: () => 1, getMarketVersion: () => 1 })
  const index = actions.indicatorIndex
  const [ma] = index.filter('趋势', '简单移动')
  const preset = index.savePreset('回看均线', ma, {length: 13})
  const copy = open(storage).filter('我的指标')[0]
  assert.equal(copy.baseId, 'ma')
  assert.deepEqual(copy.fields, ma.fields)
  const output = await actions.previewStudy(copy, copy.savedParams, frame, () => true)
  assert.equal(output.plots[0].values.at(-1), 133)
  await actions.add(copy)
  assert.equal(workspace.studies[0].builtin, 'ma')
  assert.equal(countOnChart(workspace.studies, 'ma'), 1)
  assert.equal(countOnChart(workspace.studies, preset.id), 1)
  await actions.add(copy, { length: 8 })
  index.removePreset(preset.id)
  assert.deepEqual(workspace.studies.map(s => s.params.length), [13,8])
  assert.deepEqual(index.filter('最近使用'), [])
  assert.throws(() => index.removePreset('ma'))
  assert.deepEqual(index.filter('趋势', '简单移动').map(s => s.id), ['ma'])
})

test('a second tab cannot wipe other saves or replace a duplicate name, even after storage fails', () => {
  const storage = store()
  const first = open(storage), second = open(storage)
  first.savePreset('A', userScript, {})
  second.savePreset('B', userScript, {})
  assert.throws(() => first.savePreset(' b ', userScript, {}), /同名|已存在|已使用/)
  assert.throws(() => second.savePreset(' ', userScript, {}))
  assert.throws(() => first.savePreset('RSI', userScript, {}))
  assert.throws(() => first.savePreset('bad', userScript, { n: NaN }))
  assert.deepEqual(open(storage).filter('我的指标').map(e => e.name).sort(), ['A','B'])
  storage.setItem = () => { throw Error('Quota') }
  assert.throws(() => first.savePreset('C', userScript, {}), /存储/)
  assert.deepEqual(first.filter('全部','C').filter(e => e.name === 'C'), [])
  assert.throws(() => first.removePreset(first.filter('我的指标')[0].id), /存储/)
  assert.equal(open(storage).filter('我的指标').length, 2)
})

test('Pine presets retain the source and settings, including default-off switches and a renamed copy', () => {
  const storage = store()
  const index = open(storage)
  const [nwe] = index.filter('Pine','nwe')
  const first = index.savePreset('慢通道', nwe, {repaint:false,bandwidth:12})
  const next = index.savePreset('快通道', first, {repaint:false,bandwidth:4})
  index.removePreset(first.id)
  const [copy] = open(storage).filter('我的指标')
  assert.equal(copy.source, nwe.source)
  assert.equal(copy.baseId, nwe.id)
  assert.equal(copy.id, next.id)
  assert.deepEqual(copy.savedParams, {repaint:false,bandwidth:4})
})
