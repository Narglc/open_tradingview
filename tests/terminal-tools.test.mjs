import test from 'node:test'
import assert from 'node:assert/strict'
import { appearance, visibleExtremes } from '../src/chart/appearance.js'
import { closeClock, rangePosition, orderSymbols } from '../src/quote-model.js'
import { findCommands } from '../src/command-menu.js'
import { createWorkspaceStore } from '../src/workspace-store.js'

test('new chart settings are optional, validated, and travel with a copied workspace', () => {
  const data = new Map()
  const storage = {
    get length() { return data.size }, key: i => [...data.keys()][i],
    getItem: k => data.get(k), setItem: (k,v) => data.set(k,v),
  }
  const profiles = createWorkspaceStore(() => storage, [])
  assert.deepEqual(profiles.workspace.appearance, appearance())
  assert.deepEqual(appearance({ scale: '__proto__', up: 'bad', inverted: 'false', grid: 0 }), appearance())
  profiles.workspace.appearance = appearance({ scale:'log', inverted:true, up:'#abcdef', grid:'none', extremes:false })
  profiles.save()
  const copy = profiles.importCopy(profiles.exportCurrent())
  profiles.activate(copy.id)
  assert.equal(profiles.workspace.appearance.scale, 'log')
  assert.equal(profiles.workspace.appearance.extremes, false)
  profiles.workspace.appearance.up = '#001122'
  profiles.activate('default')
  assert.equal(profiles.workspace.appearance.up,'#abcdef')
  assert.equal(createWorkspaceStore(() => storage, []).workspace.appearance.inverted, true)
})

test('price callouts respect the visible window, repeated extremes and close-only lines', () => {
  const bars = [9,3,4,4,2,1].map(close => ({ low:close-1, high:close+1, close }))
  assert.deepEqual(visibleExtremes(bars, { from:0.25,to:4.75 }, 'candles'),
    [{index:3,price:5},{index:4,price:1}])
  assert.deepEqual(visibleExtremes(bars, {from:-4,to:2}, 'area'),
    [{index:0,price:9},{index:1,price:3}])
  assert.deepEqual(visibleExtremes(bars, {from:9,to:11}, 'line'), [])
  assert.deepEqual(visibleExtremes(bars, {from:2,to:3}, 'line'), [])
  assert.deepEqual(visibleExtremes([], null, 'bars'), [])
})

test('timer never cycles into the next period on an unrefreshed, historical, closed or cached bar', () => {
  const time = Date.UTC(2026,0,1)/1000
  const frame = { interval:'5m', mode:'live', candles:[{time}] }
  assert.equal(closeClock(frame,time+121),'02:59')
  assert.equal(closeClock({...frame,interval:'4h'},time+1),'03:59:59')
  for (const now of [time-1,time+300,time+601]) assert.equal(closeClock(frame,now),null)
  for (const patch of [{mode:'snapshot'},{historical:true},{candles:[{time,confirm:'1'}]}])
    assert.equal(closeClock({...frame,...patch},time+1),null)
  assert.equal(closeClock(null,time),null)
})

test('watchlist sorts stably with unavailable quotes last and leaves favorite order untouched', () => {
  const symbols=['XRP','BTC','ETH','SOL']
  const quotes={BTC:{price:50,changePct:-2},ETH:{price:10,changePct:1},SOL:{price:1,changePct:1}}
  const sorted = (field, direction) => orderSymbols(symbols,s=>quotes[s],field,direction)
  assert.deepEqual(sorted('changePct','desc'), ['ETH','SOL','BTC','XRP'])
  assert.deepEqual(sorted('price','asc'), ['SOL','ETH','BTC','XRP'])
  assert.deepEqual(sorted('symbol','asc'), ['BTC','ETH','SOL','XRP'])
  assert.deepEqual(sorted(null), ['XRP','BTC','ETH','SOL'])
  assert.equal(rangePosition({price:9,low:7,high:11}),50)
  assert.equal(rangePosition({price:3,low:3,high:3}),50)
  assert.equal(rangePosition({price:7,low:1,high:4}),100)
  assert.equal(rangePosition({price:2,low:1}),null)
})

test('command results match Chinese, ticker aliases, and English words, with recent choices first at rest', () => {
  const cmds=[{id:'a',label:'设置 RSI',keywords:'相对强弱指数'}, {id:'b',label:'BTC / USDT',keywords:'比特币 bitcoin'}, {id:'c',label:'添加 RSI'}]
  assert.deepEqual(findCommands(cmds,'btc USDT'),[cmds[1]])
  assert.deepEqual(findCommands(cmds,'  相对强弱  '),[cmds[0]])
  assert.deepEqual(findCommands(cmds,'RSI 添加'),[cmds[2]])
  assert.deepEqual(findCommands(cmds,'', ['b','none','b']),[cmds[1],cmds[0],cmds[2]])
  assert.deepEqual(findCommands(cmds,'abc'),[])
})
