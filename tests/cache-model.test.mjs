import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillPlan, nextCursor } from '../src/cache-model.js'

const midnight = 1780272000 // 2026-06-01 00:00 UTC
const now = midnight + 120

test('backfill includes the chosen closed bar, using an exclusive cursor and full pages', () => {
  // May 25 at 00:02 belongs to the 00:00 candle.
  assert.deepEqual(backfillPlan('5m', 1779667320, 2, now), {
    before: 1779667500, first: 1779487500, last: 1779667200, count: 600,
  })
})

test('the current candle is excluded even at a UTC day boundary', () => {
  assert.deepEqual(backfillPlan('1d', now, 1, now), {
    before: midnight, first: 1754352000, last: 1780185600, count: 300,
  })
  assert.equal(backfillPlan('5m', midnight, 5, now).last, 1780271700)
  assert.equal(backfillPlan('5m', midnight, 5, midnight + 300).count, 1500)
  assert.equal(backfillPlan('5m', midnight, 5, midnight + 300).last, midnight)
})

test('reject invalid dates, periods and attempts to exceed five pages', () => {
  for (const time of [NaN, 0, -1, now + 1, now * 1000]) {
    assert.throws(() => backfillPlan('5m', time, 1, now), /日期/)
  }
  for (const pages of [0, -1, 1.5, 6, NaN]) {
    assert.throws(() => backfillPlan('5m', midnight, pages, now), /页/)
  }
  assert.throws(() => backfillPlan('2m', midnight, 1, now), /周期/)
})

const request = { symbol: 'BTC', interval: '5m', before: midnight }
function page(times, overrides) {
  const candles = times.map(time => ({ time, open: 10, high: 12, low: 9, close: 11, volume: 50 }))
  return { symbol: 'BTC', interval: '5m', exchange: 'OKX', candles, hasMore: !!candles.length, ...overrides }
}

test('advance by the actual oldest open time even on a short or local page, stop at exhaustion', () => {
  assert.equal(nextCursor(page([1780271400, 1780271700]), request), 1780271400)
  const full = Array.from({ length: 300 }, (_, i) => 1780182000 + 300 * i)
  assert.equal(nextCursor(page(full, { local: true }), request), 1780182000)
  assert.equal(nextCursor(page([]), request), null)
  assert.equal(nextCursor(page([1780271700], { hasMore: false }), request), null)
})

test('do not page past a boundary gap, internal gap, overlap, reversal or unconfirmed bar', () => {
  for (const times of [[1780271400], [1780271100, 1780271700], [1780271700, 1780271700],
    [midnight, 1780271700], [1780271699], [midnight]]) {
    assert.throws(() => nextCursor(page(times), request), /缺口/)
  }
  const open = page([1780271700])
  open.candles[0].confirm = '0'
  assert.throws(() => nextCursor(open, request), /收盘/)
})

test('reject unrelated and malformed history responses before counting any bars', () => {
  for (const override of [{ symbol: 'ETH' }, { interval: '1h' }, { exchange: 'other' },
    { candles: null }, { hasMore: 1 }, { candles: Array(301).fill({}) }]) {
    assert.throws(() => nextCursor(page([1780271700], override), request), /响应/)
  }
})
