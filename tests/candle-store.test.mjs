import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openCandleStore } from '../server/candle-store.mjs'
import { getHistory } from '../server/market.mjs'

const step = 300, end = 1767225600
const bars = Array.from({length: 301}, (_, i) => ({
  time: end - (300 - i) * step, open: 1, high: 2, low: 1, close: 2, volume: i,
}))

test('disk history survives reopen and isolates symbol, period, gaps and incomplete tails', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'openchart-store-'))
  const path = join(dir, 'test.sqlite')
  let store = openCandleStore(path)
  t.after(() => { store.close(); rmSync(dir, {recursive: true}) })
  store.write('BTC', '5m', step, bars.slice(1, -1).concat({ ...bars.at(-1), confirm:'0' }))
  assert.equal(store.read('BTC', '5m', step, end, 300), null)
  store.write('BTC', '5m', step, [bars.at(-1)])
  assert.equal(store.read('ETH', '5m', step, end, 300), null)
  assert.equal(store.read('BTC', '15m', 900, end, 300), null)
  store.write('SOL', '5m', step, bars.filter(b => b.volume !== 110))
  assert.equal(store.read('SOL', '5m', step, end, 300), null)
  store.close()
  store = openCandleStore(path)
  t.mock.method(globalThis, 'fetch', () => { throw Error('offline') })
  const page = await getHistory('BTC', '5m', end + 1, store)
  assert.deepEqual(page.candles, bars.slice(1))
  assert.equal(page.local, true)
  assert.equal(fetch.mock.callCount(), 0)
  const forming = Math.floor(Date.now() / 1000 / step) * step
  store.write('BTC', '5m', step, [{ ...bars[0], time: forming }])
  assert.equal(store.read('BTC', '5m', step, forming, 1), null)
})

test('a history miss writes through and can serve another cursor from local bars', async t => {
  const store = openCandleStore(':memory:')
  t.after(() => store.close())
  const request = t.mock.method(globalThis, 'fetch', () => Response.json({code:'0', data:
    bars.slice(1).reverse().map(b => [String(b.time*1000),'1','2','1','2',String(b.volume),'0','0','1'])}))
  await getHistory('SOL', '5m', end + step, store)
  store.write('SOL','5m',step,[bars[0]])
  const cached = await getHistory('SOL', '5m', end, store)
  assert.equal(cached.local, true)
  assert.equal(request.mock.callCount(), 1)
  assert.deepEqual(cached.candles, bars.slice(0, -1))
})
