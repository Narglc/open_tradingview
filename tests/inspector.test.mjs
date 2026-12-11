import assert from 'node:assert/strict'
import test from 'node:test'
import { getMarket } from '../server/market.mjs'
import { computeBuiltin } from '../src/chart/builtins.js'
import { createInspector } from '../src/inspector.js'

// Only the DOM operations the component writes. EventTarget supplies real click listeners.
class Element extends EventTarget {
  constructor(tag) {
    super()
    this.tag = tag
    this.children = []
    this.dataset = {}
    this.style = {}
    this.attributes = {}
  }
  append(...children) { this.children.push(...children) }
  replaceChildren(...children) { this.children = children }
  setAttribute(key, value) { this.attributes[key] = String(value) }
  set textContent(value) { this.replaceChildren(String(value)) }
  get textContent() { return this.children.map(c => typeof c === 'string' ? c : c.textContent).join('') }
}
function elements(root) {
  return [root, ...root.children.filter(n => n instanceof Element).flatMap(elements)]
}
function mount(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else delete globalThis.document
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true, value: { createElement: tag => new Element(tag) },
  })
  const host = new Element('div')
  const api = createInspector(host)
  const [root] = host.children
  const find = predicate => elements(root).find(predicate)
  const control = label => find(n => n.tag === 'button' && n.attributes['aria-label'] === label)
  return {
    ...api, root, control,
    click(label) {
      const button = control(label)
      assert.equal(button.disabled, false, label)
      button.dispatchEvent(new Event('click'))
    },
    field: name => find(n => n.dataset.field === name)?.textContent,
    study: id => find(n => n.dataset.inspectorStudy === id),
    time: () => find(n => n.tag === 'time'),
  }
}
function readings(group) {
  return elements(group).filter(n => n.tag === 'dd').map(n => n.textContent)
}
function frame(indices, symbol = 'DOGE', interval = '1m', exchange = 'OKX') {
  const candles = indices.map(i => ({
    time: i * 60, open: 0.04691, high: 0.04733, low: 0.04623,
    close: i % 2 ? 0.04626 : 0.04712, volume: i * 12345.67,
  }))
  return { candles, symbol, interval, exchange }
}
function at(view, index, mode) {
  assert.equal(view.time().dateTime, new Date(index * 60000).toISOString())
  assert.equal(view.root.dataset.mode, mode)
}

test('snapshot candles and computed study groups expose UTC, base volume, colours and quote precision', async t => {
  const market = await getMarket('DOGE', '5m', { snapshotOnly: true })
  const data = { ...market, candles: market.candles.slice(-48) }
  const kinds = ['rsi', 'macd', 'volume']
  const studies = kinds.map(id => ({ ...computeBuiltin(id, {}, data.candles), id, visible: true }))
  const original = structuredClone([data, studies])
  const view = mount(t)
  view.setData(data, studies)
  assert.equal(view.root.attributes['aria-label'], '数据窗口')
  assert.match(view.root.textContent, /DOGE\/USDT/)
  assert.match(view.root.textContent, /OKX · 5 分钟/)
  const raw = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 })
  const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
  for (const i of [data.candles.length - 1, 0, 26]) {
    if (i !== data.candles.length - 1) view.setHover(i)
    const bar = data.candles[i]
    const iso = new Date(bar.time * 1000).toISOString()
    assert.equal(view.time().textContent, iso.slice(0, 19).replace('T', ' ') + ' UTC')
    assert.equal(view.time().dateTime, iso)
    for (const field of ['open', 'high', 'low', 'close']) assert.equal(view.field(field), bar[field].toFixed(5))
    assert.equal(view.field('volume'), raw.format(bar.volume))
    const quotes = elements(view.root).find(n => n.attributes['aria-label'] === 'K 线行情')
    assert.equal(quotes.dataset.direction, bar.close >= bar.open ? 'up' : 'down')
    for (const study of studies) {
      const group = view.study(study.id)
      assert.equal(group.attributes['aria-label'], study.title)
      const expected = study.plots.map(plot => {
        const value = plot.values[i]
        if (value === null) return '—'
        if (study.id === 'volume') return compact.format(value)
        return value.toFixed(study.id === 'macd' ? 5 : 2)
      })
      assert.deepEqual(readings(group), expected)
    }
  }
  assert.deepEqual([data, studies], original)
})

test('offset shifts both values and swatches, while markers use their final candle time', t => {
  const data = frame([0, 1, 2, 3])
  const marker = { time: 120, position: 'belowBar', text: 'Buy', color: '#00aa77' }
  const plot = {
    title: '快线', values: [null, 12.34567, 0, NaN],
    colors: [null, '#1188aa', null, null], color: '#aa8833',
  }
  const shifted = { id: 'right', title: '多曲线', precision: 3, offset: 1, plots: [plot], markers: [marker] }
  const signal = {
    id: 'signals', title: '仅标记', plots: [],
    markers: [marker, { ...marker, text: '', position: 'aboveBar', shape: 'circle' }],
  }
  const view = mount(t)
  view.setData(data, [
    shifted, { ...shifted, id: 'left', offset: -1, markers: [] }, signal,
    { ...shifted, id: 'hidden', visible: false },
  ])
  assert.equal(view.study('hidden'), undefined)
  const right = view.study('right'), left = view.study('left'), signals = view.study('signals')
  const swatch = () => elements(right).find(n => n.tag === 'i').style.backgroundColor
  const value = elements(right).find(n => n.tag === 'dd')
  const empty = elements(signals).find(n => n.tag === 'p')
  assert.deepEqual(readings(right), ['0.000'])
  assert.deepEqual(readings(left), ['—'])
  assert.equal(swatch(), plot.color)
  assert.equal(empty.hidden, false)
  view.setHover(0)
  assert.deepEqual(readings(right), ['—'])
  assert.equal(value.title, '本根无数值')
  assert.deepEqual(readings(left), ['12.346'])
  view.setHover(1)
  assert.deepEqual(readings(right), ['—'])
  view.setHover(2)
  assert.deepEqual(readings(right), ['12.346', 'Buy'])
  assert.equal(value.title, '12.34567')
  assert.deepEqual(readings(left), ['—'])
  assert.equal(swatch(), plot.colors[1])
  assert.deepEqual(readings(signals), ['Buy', '圆点'])
  assert.equal(empty.hidden, true)
  view.setHover(null)
  assert.deepEqual(readings(signals), [])
  assert.equal(empty.hidden, false)
})

test('explicit precision, percentage points and ordinary non-volume histograms retain their units', t => {
  const view = mount(t)
  const data = frame([0])
  const study = (id, value, extra) => ({
    id, title: id, plots: [{ title: '值', type: 'histogram', values: [value] }], ...extra,
  })
  view.setData(data, [
    study('精度', 1.239, { format: 'price', precision: 0 }),
    study('百分比', 12.34, { format: 'percent', precision: 1 }),
    study('数量', 12345.6, { format: 'volume' }),
    study('振荡', 0.00001234),
  ])
  assert.deepEqual(readings(view.study('精度')), ['1'])
  assert.deepEqual(readings(view.study('百分比')), ['12.3%'])
  assert.deepEqual(readings(view.study('数量')), ['12.35K'])
  assert.deepEqual(readings(view.study('振荡')), ['0.00001234'])
  assert.equal(view.field('volume'), '0')
  assert.ok(view.control('前一根').disabled && view.control('后一根').disabled)
})

test('manual and temporary crosshair selections follow candle times through rolling polls', t => {
  const view = mount(t)
  view.setData(frame([1, 2, 3]), [])
  at(view, 3, 'latest')
  view.setHover(0)
  at(view, 1, 'hover')
  assert.equal(view.control('前一根').disabled, true)
  view.setHover(null)
  at(view, 3, 'latest')
  view.click('前一根')
  at(view, 2, 'manual')
  view.setHover(0)
  const poll = frame([0, 1, 2, 3, 4])
  poll.candles[2].close = 0.04651
  view.setData(poll, [])
  at(view, 1, 'hover')
  view.setHover(null)
  at(view, 2, 'manual')
  assert.equal(view.field('close'), '0.04651')
  view.setData(frame([2, 3, 4]), [])
  at(view, 2, 'manual')
  assert.equal(view.control('前一根').disabled, true)
  view.click('后一根')
  view.click('后一根')
  at(view, 4, 'manual')
  view.setData(frame([2, 3, 4, 5]), [])
  at(view, 4, 'manual')
  view.click('回到最新')
  at(view, 5, 'latest')
  view.setData(frame([3, 4, 5, 6]), [])
  at(view, 6, 'latest')
  assert.ok(view.control('回到最新').disabled && view.control('后一根').disabled)
})

test('selectBar pins the hovered candle by time and the arrows continue from it', t => {
  const view = mount(t)
  view.setData(frame([1, 2, 3]), [])
  view.setHover(0)
  view.selectBar(0)
  at(view, 1, 'manual')
  view.setHover(2)
  view.setHover(null)
  at(view, 1, 'manual')

  const poll = frame([0, 1, 2, 3, 4])
  poll.candles[1].close = 0.04658
  view.setData(poll, [])
  at(view, 1, 'manual')
  assert.equal(view.field('close'), '0.04658')
  view.click('后一根')
  at(view, 2, 'manual')
  view.click('回到最新')
  view.selectBar(4)
  view.setData(frame([1, 2, 3, 4, 5]), [])
  at(view, 4, 'manual')
})

test('selectBar ignores invalid indices without disturbing the hover or the pinned candle', t => {
  const view = mount(t)
  view.selectBar(0)
  assert.equal(view.root.dataset.mode, 'empty')
  view.setData(frame([0, 1, 2]), [])
  view.selectBar(-1)
  at(view, 2, 'latest')
  view.setHover(1)
  view.selectBar(0)
  at(view, 0, 'manual')
  view.setHover(2)
  for (const index of [-1, 3, 0.5, '1', null, undefined, NaN, Infinity]) {
    view.selectBar(index)
    at(view, 2, 'hover')
  }
  view.setHover(null)
  at(view, 0, 'manual')
})

test('switching market identity, eviction and clearing release stale selections and studies', t => {
  const view = mount(t)
  const data = frame([0, 1, 2])
  for (const next of [frame([0, 1, 2], 'BTC'), frame([0, 1, 2], 'DOGE', '5m'), frame([0, 1, 2], 'DOGE', '1m', 'other')]) {
    view.setData(data, [])
    view.click('前一根')
    view.setHover(0)
    view.setData(next, [])
    at(view, 2, 'latest')
  }
  view.setData(data, [])
  view.setHover(1)
  view.click('前一根')
  at(view, 0, 'manual')
  view.setData(frame([1, 2, 3]), [])
  at(view, 3, 'latest')
  for (const clear of [() => view.clear(), () => view.setData(null, []), () => view.setData(frame([]), [])]) {
    view.setData(data, [{ id: 'script', title: 'Pine', plots: [] }])
    view.click('前一根')
    for (const invalid of [-1, 3, 0.5, NaN, null]) view.setHover(invalid)
    at(view, 1, 'manual')
    clear()
    view.setHover(0)
    assert.equal(view.root.dataset.mode, 'empty')
    assert.equal(view.root.textContent, '暂无 K 线数据')
    assert.equal(view.study('script'), undefined)
    view.setData(data, [])
    at(view, 2, 'latest')
  }
})
