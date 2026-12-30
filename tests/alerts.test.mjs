import test from 'node:test'
import assert from 'node:assert/strict'
import { createAlertBook } from '../src/alerts-engine.js'
import { computeBuiltin } from '../src/chart/builtins.js'
import { runPine } from '../src/pine/index.js'

function storage() {
  const data = new Map()
  return { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) }
}

const market = (prices, first = 0, extra = {}) => ({
  symbol: 'BTC', interval: '5m', exchange: 'OKX', mode: 'live',
  candles: prices.map((close, i) => ({
    time: (i + first) * 300, open: close, high: close, low: close, close, volume: i,
  })),
  ...extra,
})
const rule = { left: 'price', condition: 'up', right: 100, frequency: 'live' }
const line = (id, values, title = '均线') => ({ id, title, plots: [{ title: '快线', values }] })

test('real-time crossings use successive observations, not old candles, and fire once per rule per bar', () => {
  const book = createAlertBook(storage())
  book.update(market([99, 102]))
  book.add(rule)
  assert.deepEqual(book.update(market([99, 103])), [])
  book.update(market([99, 100]))
  const [event] = book.update(market([99, 101]))
  assert.equal(event.time, 300)
  assert.equal(event.direction, 'up')
  assert.deepEqual([event.left, event.right], [101, 100])
  for (const price of [101, 99, 101, 99]) assert.deepEqual(book.update(market([99, price])), [])
  assert.equal(book.update(market([99, 101], 1)).length, 1)
  assert.equal(book.history.length, 2)
  assert.equal(book.history[0].time, 600)
})

test('snapshots, market switches, gaps and out-of-order polls never replay an old crossing', () => {
  const book = createAlertBook(storage())
  book.update(market([90], 1, { mode: 'snapshot' }))
  book.add(rule)
  for (const extra of [{ mode: 'snapshot' }, { exchange: 'Other' }, { symbol: 'ETH' }, { interval: '1m' }]) {
    book.update(market([90], 1))
    assert.deepEqual(book.update(market([110], 1, extra)), [])
    assert.deepEqual(book.update(market([101], 1)), [])
  }
  book.update(market([90], 2))
  book.update(market([120], 6, { candlesAsOf: 1850 }))
  book.update(market([80], 5))
  book.update(market([85], 6, { candlesAsOf: 1849 }))
  book.update(market([110], 6, { candlesAsOf: 1851 }))
  assert.equal(book.history.length, 0)
  book.update(market([90], 6, { candlesAsOf: 1852 }))
  assert.equal(book.update(market([110], 6, { candlesAsOf: 1853 })).length, 1)
})

test('close confirmation uses final prices, exchange flags and candle observation time', () => {
  const book = createAlertBook(storage())
  book.update(market([90, 99]))
  book.add({ ...rule, frequency: 'close' })
  const open = market([90, 110], 0, { candlesAsOf: 610 })
  open.candles[1].confirm = '0'
  assert.deepEqual(book.update(open), [])
  assert.deepEqual(book.update(market([90, 95, 111])), [])
  const final = market([95, 102], 1)
  final.candles[1].confirm = '1'
  assert.equal(book.update(final)[0].time, 600)
  assert.deepEqual(book.update(market([102, 99], 2)), [])
  book.update(market([99, 111], 3, { candlesAsOf: 1250 }))
  assert.equal(book.update(market([99, 111], 3, { candlesAsOf: 1500 }))[0].time, 1200)
  assert.deepEqual(book.update(market([111, 89], 4)), [])
})

test('built-in vs Pine uses aligned values on both sides and stable study IDs', async () => {
  const store = storage()
  const book = createAlertBook(store)
  async function feed(instance, close, reverse = false) {
    const frame = market([100, 100, close])
    const ma = { ...computeBuiltin('ma', { length: 2 }, frame.candles), id: 'builtin' }
    const pine = await runPine('//@version=6\nindicator("Pine")\nplot(close, "主线")', frame.candles)
    const studies = [ma, { ...pine, id: 'pine' }]
    return instance.update(frame, reverse ? studies.reverse() : studies)
  }
  await feed(book, 103)
  const [, ma, pine] = [...book.sources.keys()]
  book.add({ left: pine, right: ma, condition: 'both', frequency: 'live' })
  const fresh = createAlertBook(store)
  assert.deepEqual(await feed(fresh, 104, true), [])
  const [event] = await feed(fresh, 96, true)
  assert.deepEqual([event.left, event.right, event.direction], [96, 98, 'down'])
  assert.match(event.description, /Pine.*主线.*MA/)
})

test('fresh default IDs can rebind uniquely after reload, never guess among duplicates or replace a missing line', () => {
  const store = storage()
  const book = createAlertBook(store)
  book.update(market([90]), [line('old', [100])])
  book.add({ ...rule, right: [...book.sources.keys()][1] })
  const fresh = createAlertBook(store)
  fresh.update(market([90]), [line('a', [100]), line('b', [100])])
  assert.equal(fresh.status(fresh.rules[0]), '曲线不可用')
  const next = createAlertBook(store)
  next.update(market([90]), [line('new', [100])])
  assert.equal(next.update(market([101]), [line('new', [99])]).length, 1)
  next.update(market([90], 1), [])
  next.update(market([101], 1), [line('another', [99])])
  assert.equal(next.status(next.rules[0]), '曲线不可用')
  assert.equal(next.history.length, 1)
})

test('positive plot offsets, gaps and missing data do not leak future or null values into comparisons', () => {
  const book = createAlertBook(storage())
  const feed = value => book.update(market([100, 100]), [{ ...line('p', [value, 500]), offset: 1 }])
  feed(120)
  book.add({ ...rule, condition: 'down', left: [...book.sources.keys()][1] })
  feed(null)
  feed(80)
  assert.equal(book.history.length, 0)
  feed(120)
  assert.equal(feed(90)[0].left, 90)
})

test('pause, resume, refresh and deletion persist without retroactive notifications', () => {
  const store = storage()
  const book = createAlertBook(store)
  book.update(market([90]))
  book.add(rule)
  const id = book.rules[0].id
  book.toggle(id)
  book.update(market([110]))
  const resumed = createAlertBook(store)
  assert.ok(resumed.rules[0].paused)
  resumed.update(market([120]))
  resumed.toggle(id)
  assert.deepEqual(resumed.update(market([121])), [])
  resumed.update(market([90]))
  assert.equal(resumed.update(market([110])).length, 1)
  const fresh = createAlertBook(store)
  fresh.update(market([95]))
  assert.deepEqual(fresh.update(market([120])), [])
  fresh.remove(id)
  assert.equal(createAlertBook(store).rules.length, 0)
  assert.equal(createAlertBook(store).history.length, 1)
})

test('rejects invalid or duplicate conditions and survives unreadable or unwritable storage', () => {
  const book = createAlertBook({ getItem: () => '{', setItem() { throw Error('quota') } })
  book.update(market([90]))
  for (const right of [NaN, Infinity, '', 'price', 'missing']) assert.throws(() => book.add({ ...rule, right }))
  book.add(rule)
  assert.throws(() => book.add(rule), /已有|已存在/)
  assert.ok(book.warning)
  assert.equal(book.update(market([101])).length, 1)
})

test('a historical view cannot trigger or disturb the current live comparison', () => {
  const book = createAlertBook(storage())
  book.update(market([90]))
  book.add(rule)
  assert.deepEqual(book.update(market([110], 0, { historical: true })), [])
  assert.equal(book.update(market([102]))[0].left, 102)
})

test('identical plot titles remain distinguishable and only the selected position can trigger', () => {
  const book = createAlertBook(storage())
  const feed = (x, y) => book.update(market([90]), [{
    id: 'pine', title: 'Pine', plots: [{ title: 'Plot', values: [x] }, { title: 'Plot', values: [y] }],
  }])
  feed(80, 80)
  const [, first, second] = [...book.sources.values()]
  assert.notEqual(first.label, second.label)
  book.add({ ...rule, left: second.key })
  assert.deepEqual(feed(110, 80), [])
  assert.equal(feed(110, 101)[0].left, 101)
})

test('two tabs with different temporary IDs do not rewrite each other on every poll', () => {
  const store = storage()
  const book = createAlertBook(store)
  book.update(market([90]), [line('original', [95])])
  book.add({ ...rule, right: [...book.sources.keys()][1] })
  const tab = createAlertBook({ ...store, setItem: () => { throw Error('unexpected storage write') } })
  tab.update(market([90]), [line('temporary', [95])])
  assert.equal(tab.warning, '')
  assert.equal(tab.status(tab.rules[0]), '监测中')
})

test('a price-only initial draw before the Pine worker finishes does not consume the reload binding', () => {
  const store = storage()
  const original = createAlertBook(store)
  original.update(market([99]), [line('old', [99])])
  original.add({ ...rule, left: [...original.sources.keys()][1] })
  const fresh = createAlertBook(store)
  fresh.update(market([99]), [])
  assert.deepEqual(fresh.update(market([99]), [line('new', [99])]), [])
  assert.equal(fresh.status(fresh.rules[0]), '监测中')
  assert.equal(fresh.update(market([102]), [line('new', [101])]).length, 1)
})

test('only the most recent 100 triggers are retained across reloads', () => {
  const store = storage()
  const book = createAlertBook(store)
  book.update(market([90]))
  book.add({ ...rule, condition: 'both' })
  for (let i = 1; i <= 110; i++) book.update(market([i % 2 ? 101 : 99], i))
  const restored = createAlertBook(store)
  assert.equal(restored.history.length, 100)
  assert.equal(restored.history.at(-1).time, 11 * 300)
  assert.equal(restored.history[0].time, 110 * 300)
})
test('same-named plots in another workspace never inherit a rule on reload, price rules remain shared', () => {
  const store = storage()
  let active = 'default'
  const before = createAlertBook(store, () => active)
  before.update(market([95]), [line('one', [102])])
  before.add({ ...rule, right: [...before.sources.keys()][1] })
  before.add(rule)
  active = 'another'
  const after = createAlertBook(store, () => active)
  after.update(market([95]), [line('two', [96])])
  const fired = after.update(market([105]), [line('two', [96])])
  assert.deepEqual(fired.map(e => e.right), [100])
  const indicator = after.rules.find(r => typeof r.right === 'object')
  assert.equal(after.status(indicator), '等待切回工作区')
  active = 'default'
  after.update(null)
  after.update(market([101], 1), [line('one', [102])])
  assert.deepEqual(after.update(market([103], 1), [line('one', [102])]).map(e => e.right), [102])
})

test('a band alert cannot switch to a repainting series without the user selecting it', () => {
  const book = createAlertBook(storage())
  const band = { ...line('nwe', [101, 101], 'NWE'), repainting: false }
  book.update(market([100, 100]), [band])
  book.add({ ...rule, right: JSON.stringify(['nwe', 0]) })
  assert.match(book.rules[0].right.label, /非重绘/)
  const events = book.update(market([100, 105]), [{ ...band, repainting: true }])
  assert.deepEqual(events, [])
  assert.match(book.sources.get(JSON.stringify(['nwe', 0])).label, /· 重绘/)
})
