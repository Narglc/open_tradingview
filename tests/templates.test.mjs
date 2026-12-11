import test from 'node:test'
import assert from 'node:assert/strict'
import { createTemplateLibrary, snapshotStudies } from '../src/templates.js'

test('custom templates preserve independent copies of Pine source, parameters and display settings', () => {
  const records = new Map()
  const storage = { getItem: key => records.get(key), setItem: (key, value) => records.set(key, value) }
  const defaults = [{ id: 'momentum', name: '短线动量', studies: [] }]
  const library = createTemplateLibrary(defaults, s => s?.kind === 'pine', storage)
  const script = { id: 'chart-id', kind: 'pine', name: 'EMA', source: 'plot(close)', params: { n: 12 }, visible: false, candleColor: false }
  library.save(' 我的指标 ', [script, { ...script, id: 'copy' }])
  script.params.n = 21
  const reopened = createTemplateLibrary(defaults, s => s?.kind === 'pine', storage)
  const saved = reopened.list().find(t => t.name === '我的指标')
  assert.equal(saved.studies.length, 2)
  assert.deepEqual(saved.studies[0], { kind: 'pine', name: 'EMA', source: 'plot(close)', params: { n: 12 }, visible: false, candleColor: false })
  reopened.save('我的指标', [script])
  assert.equal(library.list().find(t => t.id === saved.id).studies[0].params.n, 21)
  assert.throws(() => library.save('短线动量', [script]))
  assert.throws(() => library.save(' ', []))
  reopened.remove(saved.id)
  assert.deepEqual(library.list(), defaults)
  assert.deepEqual(snapshotStudies([]), [])
})
