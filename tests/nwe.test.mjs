import test from 'node:test'
import assert from 'node:assert/strict'
import { runPine, pineExamples } from '../src/pine/index.js'
import { createIndicatorIndex } from '../src/indicator-center-model.js'
import { catalog, workspace } from '../src/workspace.js'
import { createStudyManager } from '../src/study-manager.js'

const start = 1767225600
const bars = values => values.map((close, i) => ({
  time: start + i * 300, open: 100, high: Math.max(100, close), low: Math.min(100, close), close, volume: 3,
}))
const flat = n => Array(n).fill(100)
const example = pineExamples.find(item => item.id === 'nwe')
function run(values, params) {
  assert.ok(example, 'NWE must be available in the Pine editor')
  return runPine(example.source, bars(values), params)
}
function near(actual, expected) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-8, actual + ' vs ' + expected)
}

test('the community catalog finds the LUX and LuxAlgo names and Chinese alias', () => {
  const index = createIndicatorIndex(catalog)
  for (const query of ['Nadaraya-Watson Envelope[LUX]', 'LuxAlgo', 'NWE', '核回归']) {
    const found = index.filter('Pine', query)
    assert.deepEqual(found.map(e => e.id), ['nwe'])
    assert.equal(found[0].source, example.source)
    assert.ok(found[0].overlay)
  }
})

test('the centered smoother uses both sides, a shared absolute error and a bounded tail', async () => {
  const out = await run([3, 6, 12, 6], { bandwidth: 1, mult: 1 })
  assert.equal(out.repainting, true)
  assert.equal(out.overlay, true)
  assert.equal(out.plots[0].values[0], null)
  near(out.plots[0].values[1], 11.822900848972)
  near(out.plots[1].values[2], 4.977520289596046)
  near(out.plots[0].values[3], 11.822900848972)
  const long = await run([1e8, ...flat(500)])
  assert.equal(long.plots[0].values[0], null)
  near(long.plots[0].values[1], 100)
  assert.deepEqual(long.markers, [])
  for (const values of [[], [1], [1,2]]) {
    const short = await run(values)
    assert.ok(short.plots.every(p => p.values.every(v => v === null)))
    assert.deepEqual(short.markers, [])
  }
})

test('endpoint mode needs 500 samples plus 498 more errors, and never changes the past', async () => {
  const data = [...flat(998), 150]
  const opts = { repaint: false }
  const base = await run(data, opts)
  assert.equal(base.repainting, false)
  assert.equal(base.plots[0].values.findIndex(Number.isFinite), 997)
  near(base.plots[0].values.at(-1), 105.02195558941106)
  near(base.plots[1].values.at(-1), 104.47786634250879)
  const later = await run([...data, 50], opts)
  later.plots.forEach((p, i) => assert.deepEqual(p.values.slice(0, -1), base.plots[i].values))
  assert.deepEqual(later.markers.map(m => [m.time, m.position]), [
    [start + 998*300, 'aboveBar'], [start + 999*300, 'belowBar'],
  ])
})

test('band source, multiplier, marker switch and historical recalculation are independent', async () => {
  const data = [...flat(80), 150, 40]
  const centered = await run(data)
  assert.deepEqual(centered.markers.map(m => m.shape), ['arrowDown', 'arrowUp'])
  assert.notEqual(centered.plots[0].values[79], (await run(flat(80))).plots[0].values[79])
  const silent = await run(data, { showSignals: false })
  assert.deepEqual(silent.markers, [])
  assert.deepEqual(silent.plots, centered.plots)
  const open = await run(data, { source: 'open' })
  assert.deepEqual(open.markers, [])
  near(open.plots[0].values.at(-1), 100)
  const zero = await run(data, { mult: 0 })
  assert.deepEqual(zero.plots[0].values, zero.plots[1].values)
  await assert.rejects(run(data, { bandwidth: 0 }), /bandwidth/)
  await assert.rejects(run(data, { mult: -1 }), /mult/)
  await assert.rejects(run(data, { source: 'future' }), /source/)
})

test('the endpoint preview supplements a 900 bar chart without moving or overwriting the visible window', async t => {
  const all = bars([...flat(1499), 150])
  const frame = { interval: '5m', symbol: 'BTC', exchange: 'OKX', candles: all.slice(-900) }
  const original = structuredClone(frame)
  const before = []
  t.mock.method(globalThis, 'fetch', async url => {
    const end = Number(new URL(url, 'http://localhost').searchParams.get('before'))
    before.push(end)
    return Response.json({ ...frame, hasMore: true, candles: all.filter(b => b.time < end).slice(-300) })
  })
  const { actions } = createStudyManager({})
  const item = catalog.find(c => c.id === 'nwe')
  assert.ok(item)
  const preview = params => actions.previewStudy(item, params, frame, () => true)
  await preview({})
  assert.equal(before.length, 0)
  const first = await preview({ repaint: false })
  assert.equal(first.plots[0].values.length, 900)
  near(first.plots[0].values.at(-1), 105.02195558941106)
  assert.equal(first.markers[0].time, all.at(-1).time)
  const count = before.length
  await preview({ repaint: false, bandwidth: 3 })
  assert.ok(count > 0 && count <= 4)
  assert.equal(before.length, count)
  assert.deepEqual(frame, original)
  const next = { ...frame, candles: [...frame.candles.slice(1), { ...all.at(-1), time: all.at(-1).time + 300 }] }
  const shifted = await actions.previewStudy(item, { repaint: false }, next, () => true)
  assert.equal(before.length, count)
  near(shifted.plots[0].values.at(-2), 105.02195558941106)
})

test('an unconnected page cannot fill missing warm-up bars or fabricate bands', async t => {
  const all = bars(flat(1201))
  const frame = { interval: '5m', symbol: 'BTC', exchange: 'OKX', candles: all.slice(-900) }
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ ...frame, hasMore: true, candles: all.slice(0, 300) }))
  const { actions } = createStudyManager({})
  const item = catalog.find(c => c.id === 'nwe')
  const out = await actions.previewStudy(item, { repaint: false }, frame, () => true)
  assert.equal(out.plots[0].values.length, 900)
  assert.ok(out.plots[0].values.every(v => v == null))
  assert.match(out.warning, /998/)
})

test('reject cross-period and changing window parameters instead of silently leaking future bars', async () => {
  await assert.rejects(runPine('//@version=6\nindicator("x")\n[a, b, c] = oc.nw("close", bar_index+1, true)\nplot(a)',bars(flat(3))), /固定/)
  await assert.rejects(runPine('//@version=6\nindicator("x")\n[a,b,c]=request.security(syminfo.tickerid,"5",oc.nw("close",8,true))\nplot(a)',bars(flat(4))), /当前图表周期/)
})

test('live NWE markers stay on their original candle without contaminating history, symbols or parameters', async t => {
  const original = workspace.studies
  t.after(() => { workspace.studies = original })
  const spec = { id: 'nwe-1', kind: 'pine', source: example.source, params: {}, visible: true }
  workspace.studies = [spec]
  const manager = createStudyManager({})
  const frame = { symbol: 'BTC', interval: '5m', exchange: 'OKX', mode: 'live' }
  let revision = 0
  const live = async (prices, options = {}) => {
    const result = await manager.evaluate({ ...frame, ...options, candles: bars(prices) }, ++revision, () => true)
    return result.studies[0].markers.map(m => [m.time, m.shape])
  }
  const signal = [[start + 80*300, 'arrowDown']]
  const spike = [...flat(80), 150]
  assert.deepEqual(await live(spike), signal)
  assert.deepEqual(await live(spike), signal)
  assert.deepEqual(await live(flat(82)), signal)
  assert.deepEqual(await live(flat(82), {historical:true}), [])
  assert.deepEqual(await live(flat(82), {symbol:'ETH'}), [])
  assert.deepEqual(await live(spike), signal)
  spec.params = { showSignals: false }
  assert.deepEqual(await live(flat(82)), [])
})
