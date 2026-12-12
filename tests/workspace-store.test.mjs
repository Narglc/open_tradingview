import test from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceStore } from '../src/workspace-store.js'

function fixture() {
  const data = new Map()
  const storage = {
    get length() { return data.size },
    key: i => [...data.keys()][i],
    getItem: key => data.get(key) ?? null,
    setItem: (key, json) => data.set(key, json),
    removeItem: key => data.delete(key),
  }
  const initial = {
    symbol: 'BTC', interval: '5m', favorites: ['BTC', 'SOL'], mode: 'line', detailTab: 'quote',
    studies: [
      { id: 'x', kind: 'pine', name: '均线', source: 'indicator("均线")\nplot(close)', params: { n: 9 },
        plotStyles: [{ color: '#abc123', width: 3 }], visible: true, candleColor: false },
      { id: 'x', kind: 'builtin', builtin: 'volume', name: '成交量', visible: false, params: {} },
    ],
  }
  storage.setItem('openchart.workspace.v1', JSON.stringify(initial))
  storage.setItem('openchart.multichart.v1', JSON.stringify({ layout: 'grid',
    panes: [{ symbol: 'ETH', interval: '4h', average: 'ema21' }] }))
  return { storage, data, open: () => createWorkspaceStore(() => storage, []) }
}

test('legacy chart and panes stay independent from a named workspace, including reloads', () => {
  const { open } = fixture()
  const app = open()
  const ws = app.workspace
  assert.equal(ws.layout.layout, 'grid')
  assert.equal(ws.layout.panes[0].average, 'ema21')
  assert.notEqual(ws.studies[0].id, ws.studies[1].id)
  const original = structuredClone(ws)
  const copy = app.duplicate('  短线  ')
  assert.equal(copy.name, '短线')
  app.activate(copy.id)
  assert.equal(ws, app.workspace, 'existing controllers keep their live workspace reference')
  assert.notEqual(ws.studies[0].id, original.studies[0].id, 'editor drafts cannot cross workspaces')
  ws.symbol = 'SOL'
  ws.layout.layout = 'rows'
  ws.studies[0].params.n = 12
  ws.favorites.pop()
  app.save()
  assert.deepEqual(open().workspace, ws)
  app.activate('default')
  assert.deepEqual(ws, original)
  assert.deepEqual(open().workspace, original)
  assert.equal(app.list().length, 2)
})

test('rename, trash, restore and confirmed purge respect the active chart and duplicates', () => {
  const { open } = fixture()
  const app = open()
  const first = app.duplicate('观察')
  assert.throws(() => app.duplicate(' 观察 '))
  assert.throws(() => app.duplicate('   '))
  app.rename(first.id, '趋势')
  app.activate(first.id)
  assert.equal(app.current.name, '趋势')
  assert.throws(() => app.trash(first.id))
  app.activate('default')
  app.trash(first.id)
  assert.throws(() => app.activate(first.id))
  assert.equal(open().list().find(e => e.id === first.id).deleted, true)
  app.restore(first.id)
  assert.throws(() => app.purge(first.id))
  app.trash(first.id)
  app.purge(first.id)
  assert.deepEqual(app.list().map(e => e.id), ['default'])
})

test('portable JSON exports chart data only and imports copies without applying them', () => {
  const { open } = fixture()
  const app = open()
  app.workspace.previousStudies = [{ kind: 'pine', source: 'private draft' }]
  const text = app.exportCurrent()
  assert.ok(!text.includes('private draft'))
  assert.ok(!text.includes('"id"'))
  const imported = app.importCopy(text)
  assert.notEqual(imported.name, app.current.name)
  assert.equal(app.current.id, 'default')
  app.activate(imported.id)
  assert.deepEqual(app.workspace.studies[0].plotStyles, [{ color: '#abc123', width: 3 }])
  assert.equal(app.workspace.studies[0].candleColor, false)
  assert.equal(app.workspace.studies[1].visible, false)
  assert.equal(app.workspace.layout.panes[0].symbol, 'ETH')
  assert.equal(app.workspace.detailTab, 'quote')
  assert.equal(app.workspace.mode, 'line')
  assert.deepEqual(app.workspace.favorites, ['BTC', 'SOL'])
  assert.equal(app.workspace.previousStudies, null)
})

test('bad imports cannot smuggle arbitrary pane, script or study values into a live chart', () => {
  const { open, data } = fixture()
  const app = open()
  const before = new Map(data)
  assert.throws(() => app.importCopy('not-json'))
  for (const tamper of [
    file => { file.version = 999 },
    file => { file.workspace.symbol = 'not-an-asset' },
    file => { file.workspace.interval = ['1d'] },
    file => { file.workspace.layout.panes[1].symbol = '__proto__' },
    file => { file.workspace.layout.layout = 'hidden' },
    file => { file.workspace.studies[1].builtin = 'mystery' },
    file => { file.workspace.studies[0].source = [] },
    file => { file.workspace.studies[0].params = { n: {} } },
    file => { file.workspace.studies[0].plotStyles = [{ color: 123 }] },
  ]) {
    const file = JSON.parse(app.exportCurrent())
    tamper(file)
    assert.throws(() => app.importCopy(JSON.stringify(file)))
  }
  assert.deepEqual(data, before)
})

test('a second tab cannot resurrect a trashed workspace, and a failed switch preserves the active chart', () => {
  const { open, storage } = fixture()
  const app = open()
  const entry = app.duplicate('轮动')
  const other = open()
  other.activate(entry.id)
  app.trash(entry.id)
  assert.throws(() => other.save())
  assert.equal(app.list().find(e => e.id === entry.id).deleted, true)
  assert.equal(open().current.id, 'default')
  app.restore(entry.id)
  storage.setItem = () => { throw Error('Quota') }
  assert.throws(() => app.activate(entry.id))
  assert.equal(app.current.id, 'default')
  assert.throws(() => app.duplicate('测试'))
  assert.equal(app.list().length, 2)
})
