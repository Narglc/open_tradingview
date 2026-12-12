import test from 'node:test'
import assert from 'node:assert/strict'
import { runPine, pineExamples } from '../src/pine/index.js'

const start = Date.UTC(2026, 0, 1) / 1000
const data = Array.from({ length: 12 }, (_, i) => ({
  time: start + i * 300, open: 10 + i, high: 13 + i, low: 9 + i, close: 11 + i, volume: i + 1,
}))
const chart = { symbol: 'BTC', exchange: 'OKX', interval: '5m' }
function run(code, bars = data, params = {}, meta = {}) {
  return runPine('//@version=6\nindicator("MTF")\n' + code, bars, params, { ...chart, ...meta })
}
const values = r => r.plots.map(p => p.values)

test('security publishes each completed 15m OHLCV at the last 5m close, with sparse or held alignment', async () => {
  const result = await run(
    '[o,h,l,c,v,t] = request.security(syminfo.tickerid, "15", [open,high,low,close,volume,time])\n' +
    'plot(o)\nplot(h)\nplot(l)\nplot(c)\nplot(v)\nplot(t)\n' +
    'plot(request.security(symbol="OKX:BTCUSDT", timeframe="15", expression=close, gaps=barmerge.gaps_on, lookahead=barmerge.lookahead_off))',
    data.slice(0, 7))
  assert.deepEqual(values(result), [
    [null,null,10,10,10,13,13], [null,null,15,15,15,18,18], [null,null,9,9,9,12,12],
    [null,null,13,13,13,16,16], [null,null,6,6,6,15,15],
    [null,null,start*1000,start*1000,start*1000,(start+900)*1000,(start+900)*1000],
    [null,null,13,null,null,16,null],
  ])
})

test('source, history and nested indicator expressions run in the target clock and have isolated state', async () => {
  const result = await run([
    'tf = input.timeframe("30", "周期", options=["15","30"])',
    'n = input.int(2, "长度")',
    'src = input.source(close, "源")',
    'avg = ta.sma(src,n)',
    'a = request.security("", tf, avg)',
    'b = request.security(syminfo.ticker, tf, ta.ema(src,n)[1])',
    'plot(a)', 'plot(b)', 'plot(avg)', 'plot(a[1])',
    'plot(request.security("",tf,timeframe.period == "15" ? bar_index : -1))',
  ].join('\n'), data.slice(0, 7), { tf: '15', src: 'open' })
  assert.deepEqual(values(result), [
    [null,null,null,null,null,11.5,11.5],
    [null,null,null,null,null,10,10],
    [null,10.5,11.5,12.5,13.5,14.5,15.5],
    [null,null,null,null,null,null,11.5],
    [null,null,0,0,0,1,1],
  ])
  assert.deepEqual(result.inputs.map(i => i.id), ['tf','n','src'])
  assert.equal(result.inputs[0].type, 'timeframe')
})

test('an incomplete prefix, missing child or unconfirmed tail never becomes a completed bar', async () => {
  const src = 'plot(request.security(syminfo.tickerid,"15",close))'
  const close = async (bars, meta) => (await run(src,bars,{},meta)).plots[0].values
  assert.deepEqual(await close(data.slice(1, 6)), [null,null,null,null,16])
  assert.deepEqual(await close(data.slice(0, 9).filter((_,i) => i !== 4)), [null,null,13,13,13,13,13,19])
  assert.deepEqual(await close([...data.slice(0, 5), { ...data[5], confirm: '0' }]), [null,null,13,13,13,13])
  assert.deepEqual(await close(data.slice(0, 6), { asOf: start+1760 }), [null,null,13,13,13,13])
  assert.deepEqual(await close(data.slice(0, 6), { asOf: start+1800 }), [null,null,13,13,13,16])
})

test('confirmed previous-bar lookahead is available at the following open, without reading its future', async () => {
  const code = '[a,b] = request.security(syminfo.tickerid,"15",[close[1],ta.sma(close,2)[1]],lookahead=barmerge.lookahead_on)\nplot(a)\nplot(b)'
  const expected = [[null,null,null,13,13,13,16,16,16,19,19,19],
    [null,null,null,null,null,null,14.5,14.5,14.5,17.5,17.5,17.5]]
  assert.deepEqual(values(await run(code)), expected)
  for (let len = 0; len <= data.length; len++) {
    const actual = values(await run(code,data.slice(0,len)))
    assert.deepEqual(actual, expected.map(v => v.slice(0,len)))
  }
})

test('a remote user function, DMI tuple, v4 spelling and current timeframe do not mix chart clocks', async () => {
  const result = await run('smooth(x) => ta.sma(x, 2)\nplot(request.security("", "15", smooth(close)))\n' +
    '[p,m,d] = request.security("","15",ta.dmi(1,1))\nplot(d)\n' +
    'plot(request.security("",timeframe.period,close))', data.slice(0,6))
  assert.deepEqual(values(result), [[null,null,null,null,null,14.5],[null,null,null,null,null,100],[11,12,13,14,15,16]])
  const legacy = await runPine('//@version=4\nstudy("v4")\nplot(security(syminfo.tickerid,"15",close,lookahead=false))',data.slice(0,4),{},chart)
  assert.deepEqual(values(legacy), [[null,null,13,13]])
})

test('weekly aggregation starts Monday UTC and daily boundaries are independent of local timezone', async () => {
  const week = Array.from({length: 8}, (_,i) => ({...data[i], time: start+(i+4)*86400}))
  const src = 'plot(request.security("","W",volume))'
  assert.deepEqual(values(await run(src,week,{}, {interval:'1d'})), [[null,null,null,null,null,null,28,28]])
  const days = data.map((b,i) => ({...b,time:start+i*14400}))
  assert.deepEqual(values(await run('plot(request.security("","1D",close))',days,{}, {interval:'4h'})),
    [[null,null,null,null,null,16,16,16,16,16,16,22]])
})

test('reject unsupported markets, dynamic options, future leakage and ambiguous dependencies with line diagnostics', async () => {
  for (const [args, reason] of [
    ['"ETHUSDT","15",close', /品种|币对/], ['"","1",close', /小于|低于|小周期/],
    ['"","7",close', /整数倍/], ['"","1H",close', /周期/],
    ['"","15",close,lookahead=barmerge.lookahead_on', /前视|lookahead/],
    ['"","15",[close[1],high],lookahead=barmerge.lookahead_on', /前视|lookahead/],
    ['"","15",request.security("","30",close)', /嵌套/],
    ['"","15",close,gaps="on"', /gaps/],
    ['"",bar_index==0 ? "15" : "30",close', /动态/],
  ]) await assert.rejects(run('plot(request.security(' + args + '))'), err =>
    /第 3 行/.test(err.message) && reason.test(err.message), args)
  await assert.rejects(run('x = close\nx := high\nplot(request.security("", "15", x))'), /第 5 行.*(重赋值|可变)/)
})

test('the multi-timeframe example follows chart settings and works with short histories', async () => {
  const example = pineExamples.find(e => e.id === 'htf')
  assert.ok(example)
  const result = await runPine(example.source,data,{},chart)
  assert.ok(result.overlay)
  assert.ok(result.inputs.some(s => s.type === 'timeframe'))
  assert.equal(result.plots[0].values.filter(Number.isFinite).length, 1)
  assert.equal(result.plots[0].values[11], 22)
  assert.equal((await runPine(example.source,[],{},chart)).plots[0].values.length, 0)
})
