import assert from 'node:assert/strict'
import test from 'node:test'
import { openCandleStore } from '../server/candle-store.mjs'

const step = 300
const time = i => 1735689600 + i * step
const bar = i => ({ time: time(i), open: 1, high: 2, low: 1, close: 2, volume: i })

function fixture(t) {
  const store = openCandleStore(':memory:')
  t.after(() => store.close())
  store.write('BTC', '5m', step, [0, 2, 3, 4, 5, 6, 8].map(bar))
  return store
}

test('readAround keeps only the continuous run containing the exact target, including short tails', t => {
  const store = fixture(t)
  const read = i => store.readAround('BTC', '5m', step, time(i), time(10), 300)
  for (const i of [2, 4, 6]) assert.deepEqual(read(i), [2, 3, 4, 5, 6].map(bar))
  assert.deepEqual(read(0), [bar(0)])
  assert.deepEqual(read(8), [bar(8)])
  assert.equal(read(7), null)
  assert.equal(read(4.5), null)
  assert.equal(store.readAround('BTC', '1m', 60, time(4), time(10), 300), null)
  assert.equal(store.readAround('ETH', '5m', step, time(4), time(10), 300), null)
})

test('readAround prefers later bars, respects exclusive before and always retains the target', t => {
  const store = fixture(t)
  const read = (before, count) => store.readAround('BTC', '5m', step, time(4), before, count)
  assert.deepEqual(read(time(10), 2), [4, 5].map(bar))
  assert.deepEqual(read(time(6), 3), [3, 4, 5].map(bar))
  assert.deepEqual(read(time(4) + 1, 3), [2, 3, 4].map(bar))
  assert.deepEqual(read(time(10), 1), [bar(4)])
  assert.equal(read(time(4), 3), null)
})

test('readAround excludes bars still open at read time even when present in storage', t => {
  const store = fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: time(5) * 1000 })
  assert.deepEqual(store.readAround('BTC', '5m', step, time(3), time(10), 300), [2, 3, 4].map(bar))
  assert.equal(store.readAround('BTC', '5m', step, time(5), time(10), 300), null)
})
