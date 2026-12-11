import assert from 'node:assert/strict'
import test from 'node:test'
import { createDrawings, measurementLabels } from '../src/chart/drawings.js'

const first = { time: 60, price: 100 }
const last = { time: 900, price: 125 }
const market = JSON.stringify(['OKX', 'BTC', '5m'])
const other = JSON.stringify(['OKX', 'BTC', '1m'])

function fixture() {
  const disk = new Map()
  const storage = {
    get length() { return disk.size },
    key: i => [...disk.keys()][i] ?? null,
    getItem: key => disk.get(key) ?? null,
    setItem: (key, value) => disk.set(key, value),
    removeItem: key => disk.delete(key),
  }
  const indices = new Map([[60, 0], [180, 1], [900, 2]])
  const states = []
  const errors = []
  const open = () => createDrawings({
    getStorage: () => storage, indexOf: time => indices.get(time),
    repaint() {}, onState: state => states.push(state), onStorageError: () => errors.push('unavailable'),
  })
  return { disk, storage, indices, states, errors, open }
}

test('measurement follows both price and bar direction and handles flat, zero and sub-cent prices', () => {
  assert.deepEqual(measurementLabels(100, 125, -2), ['+25 (+25.00%)', '-2 根 K 线'])
  assert.deepEqual(measurementLabels(125, 100, 2), ['-25 (-20.00%)', '+2 根 K 线'])
  assert.deepEqual(measurementLabels(0, 5, 0), ['+5 (—)', '0 根 K 线'])
  assert.deepEqual(measurementLabels(2, 2, -1), ['0 (0.00%)', '-1 根 K 线'])
  assert.deepEqual(measurementLabels(1e-6, 1.25e-6, 0), ['+0.00000025 (+25.00%)', '0 根 K 线'])
  assert.match(measurementLabels(1000, 1000.001, 1)[0], /\+0\.0001%/)
})

test('anchors use timestamps and count real candles across gaps and prepends; only finished strokes persist', () => {
  const { open, states, disk, indices } = fixture()
  const book = open()
  book.select(market)
  book.setTool('horizontal')
  book.click(first)
  book.setTool('trend')
  book.click(first)
  book.click(last)
  book.setTool('measure')
  book.click(last)
  book.move(first)
  assert.equal(disk.size, 2)
  for (const [time, i] of indices) indices.set(time, i + 20)
  book.reconcile()
  book.click(first)
  const { id, order, ...measurement } = book.items.at(-1)
  assert.ok(id && Number.isSafeInteger(order))
  assert.deepEqual(measurement, { type: 'measure', start: last, end: first, bars: -2 })
  const restored = open()
  restored.select(market)
  assert.deepEqual(restored.items, book.items)
  restored.click(first) // starts in crosshair mode
  assert.equal(restored.items.length, 3)
  restored.undo()
  assert.deepEqual(restored.items.map(s => s.type), ['horizontal', 'trend'])
  restored.select(other)
  assert.deepEqual(states.at(-1), { canUndo: false, canClear: false })
  restored.select(market)
  assert.equal(restored.items.length, 2)
  restored.clear()
  assert.equal(disk.size, 0)
  assert.deepEqual(states.at(-1), { canUndo: false, canClear: false })
})

test('undo cancels the pending endpoint first; tool and market changes discard previews', () => {
  const { open, states, indices } = fixture()
  const book = open()
  book.select(market)
  book.setTool('horizontal')
  book.click(first)
  book.setTool('measure')
  book.click(last)
  book.undo()
  assert.deepEqual(book.items.map(s => s.type), ['horizontal'])
  book.click(last)
  book.setTool('crosshair')
  assert.equal(book.pending, false)
  book.setTool('trend')
  book.click(last)
  book.select(other)
  book.click(first)
  assert.equal(book.items[0].end, undefined)
  book.select(market)
  assert.equal(book.items.length, 1)
  book.click(last)
  indices.delete(last.time)
  book.reconcile()
  assert.equal(book.pending, false)
  book.undo()
  assert.deepEqual(states.at(-1), { canUndo: false, canClear: false })
})

test('v1 duplicates get stable distinct IDs, malformed entries are skipped, repeated stale undo targets the same stroke', () => {
  const { open, disk } = fixture()
  const old = { type: 'horizontal', start: first }
  disk.set('openchart.drawings.v1.' + market, JSON.stringify([null, {}, { type: 'measure', start: first }, old, old]))
  const book = open()
  const second = open()
  book.select(market)
  second.select(market)
  const ids = book.items.map(s => s.id)
  assert.deepEqual(second.items.map(s => s.id), ids)
  assert.equal(new Set(ids).size, 2)
  book.undo()
  second.undo()
  assert.deepEqual(second.items.map(s => s.id), ids.slice(0, 1))
  second.clear()
  book.select(market)
  assert.deepEqual(book.items, [])
  disk.set('openchart.drawings.v1.' + market, '{')
  book.select(market)
  assert.deepEqual(book.items, [])
})

test('interleaved tabs merge additions; stale undo and clear preserve additions the user has not seen', () => {
  const { open, disk } = fixture()
  const a = open(), b = open()
  for (const tab of [a, b]) { tab.select(market); tab.setTool('horizontal') }
  a.click(first)
  const firstId = a.items[0].id
  b.click(last)
  const secondId = b.items[1].id
  assert.deepEqual(b.items.map(s => s.id), [firstId, secondId])
  a.undo()
  assert.deepEqual(a.items.map(s => s.id), [secondId])
  a.click(first)
  const thirdId = a.items[1].id
  b.clear() // last saw the first and second IDs
  assert.deepEqual(b.items.map(s => s.id), [thirdId])
  a.storageChanged([...disk.keys()][0])
  assert.deepEqual(a.items, b.items)
  const reopened = open()
  reopened.select(market)
  assert.deepEqual(reopened.items, b.items)
  b.clear()
  a.storageChanged(null)
  assert.deepEqual(a.items, [])
})

test('failed writes notify once and pending additions and removals merge with newer disk contents on recovery', () => {
  const { open, storage, errors } = fixture()
  const book = open(), otherTab = open()
  const put = storage.setItem, remove = storage.removeItem, get = storage.getItem
  const denied = () => { throw Error('Storage unavailable') }
  book.select(market)
  book.setTool('horizontal')
  storage.setItem = denied
  book.click(last)
  const pendingId = book.items[0].id
  book.select(other)
  assert.deepEqual(book.items, [])
  book.select(market)
  assert.deepEqual(book.items.map(s => s.id), [pendingId])
  assert.equal(errors.length, 1)
  storage.setItem = put
  otherTab.select(market)
  otherTab.setTool('horizontal')
  otherTab.click(first)
  const remoteId = otherTab.items[0].id
  book.storageChanged(null)
  assert.deepEqual(new Set(book.items.map(s => s.id)), new Set([pendingId, remoteId]))
  storage.removeItem = denied
  book.clear() // both deletes fail
  storage.getItem = denied
  book.select(other)
  book.select(market)
  assert.deepEqual(book.items, [])
  assert.equal(errors.length, 1)
  storage.getItem = get
  storage.removeItem = remove
  otherTab.click(last)
  const survivor = otherTab.items.at(-1).id
  book.storageChanged(null)
  const reopened = open()
  reopened.select(market)
  assert.deepEqual(reopened.items.map(s => s.id), [survivor])
  assert.deepEqual(book.items, reopened.items)
})
