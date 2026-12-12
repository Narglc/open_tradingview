import test from 'node:test'
import assert from 'node:assert/strict'
import { getHistory, MarketParameterError } from '../server/market.mjs'
import { openCandleStore } from '../server/candle-store.mjs'
import { marketMiddleware } from '../server/api.mjs'

const start = Date.UTC(2025, 4, 1) / 1000
const step = 300

test('local cursor rejects targets outside the requested page or off the chart grid before any I/O', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected request') })
  for (const at of [start - step * 300, start+step, start+1, 'oops', '', '-1']) {
    await assert.rejects(getHistory('ETH','5m',start+step,null,at), MarketParameterError)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('an explicit local target serves a short contiguous run across neither gap nor network', async t => {
  const store = openCandleStore(':memory:')
  t.after(() => store.close())
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('offline') })
  store.write('ETH', '5m', step, [0,2,3,4,7].map(i => ({
    time: start+i*step, open: 10, high: 14, low: 9, close: 11, volume: 1,
  })))
  const at = start + 3 * step
  const res = { headers: new Headers() }
  await marketMiddleware({ url: '/api/history?symbol=ETH&interval=5m&at='+at+'&before='+(at+61*step),method:'GET' }, {
    setHeader: (name, value) => res.headers.set(name, value),
    writeHead: code => {res.status = code},
    end: body => {res.body = JSON.parse(body)},
  }, () => assert.fail(), store)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('X-OpenChart-Cache'), 'HIT')
  assert.deepEqual(res.body.candles.map(b => b.time), [at-step,at,at+step])
  assert.equal(fetch.mock.callCount(), 0)
})
