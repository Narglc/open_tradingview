import assert from 'node:assert/strict'
import { join } from 'node:path'

const prices = { BTC: 65000, ETH: 3180, SOL: 146, XRP: 1.224, DOGE: 0.126, LINK: 16.47 }
const seconds = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }
const asOf = Date.UTC(2026, 5, 1) / 1000
function market(symbol, interval, snapshot) {
  const base = prices[symbol]
  const seed = base % 13
  const round = n => Number(n.toFixed(base > 1000 ? 2 : base > 10 ? 3 : 5))
  const price = i => round(base * (1 + Math.sin(i / 9 + seed) / 98 + Math.cos(i / 19 + seed) / 73 + Math.sin(i * i * 37) / 320))
  const candles = Array.from({ length: 300 }, (_, i) => {
    const open = price(i - 1), close = price(i)
    return { time: asOf + (i - 299) * seconds[interval], open, close, volume: 300 + i % 25,
      low: round(Math.min(open, close) - base / 800), high: round(Math.max(open, close) + base / 800) }
  })
  const quotes = Object.entries(prices).map(([symbol, price]) => ({
    symbol, price, changePct: 1.3, high: price * 1.1, low: price * 0.9, volume: 2000,
  }))
  return { symbol, interval, exchange: 'OKX', mode: snapshot ? 'snapshot' : 'live', asOf, candlesAsOf: asOf, candles, quotes }
}

export async function verifyMultichart(browser, base, shots) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', serviceWorkers: 'block' })
  let fail = false
  try {
    context.setDefaultTimeout(8000)
    await context.routeWebSocket('**/*', () => {})
    await context.route('**/api/market?**', route => {
      const { symbol, interval, snapshot } = Object.fromEntries(new URL(route.request().url()).searchParams)
      if (fail && symbol === 'DOGE') return route.fulfill({ status: 503, json: { error: '行情暂不可用' } })
      return route.fulfill({ json: market(symbol, interval, snapshot === '1') })
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const entry = page.getByRole('button', { name: '多图布局', exact: true })
    const dialog = page.getByRole('dialog', { name: '多图布局' })
    const pane = page.getByRole('region', { name: '副图 1' })
    const field = name => pane.getByLabel(name, { exact: true })
    const host = page.locator('#chart-host')
    const panes = page.locator('.mc-pane')
    const ready = () => page.locator('body[data-ready="true"]').waitFor()
    const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    async function layout(name, sync = false, cursor = true) {
      await entry.click()
      await dialog.getByText(name, { exact: true }).click()
      await dialog.getByLabel('同步周期').setChecked(sync)
      await dialog.getByLabel('联动十字线').setChecked(cursor)
      if (shots && name === '四图' && !sync) await page.screenshot({ path: join(shots, 'multichart-layout.png') })
      await dialog.getByRole('button', { name: '应用布局' }).click()
      await dialog.waitFor({ state: 'hidden' })
      await settle()
    }
    async function hover(plot, x) {
      const rect = await plot.boundingBox()
      await page.mouse.move(rect.x + rect.width * x, rect.y + rect.height * 0.38, { steps: 5 })
      await settle()
    }

    await page.goto(base)
    await ready()
    const mainChart = await host.locator('.otv-chart').elementHandle()
    assert.equal(await panes.count(), 0)
    await layout('左右双图')
    await page.locator('.mc-pane[data-state="ready"]').waitFor()
    const left = await host.boundingBox(), right = await pane.boundingBox()
    assert.ok(right.x >= left.x + left.width && right.y === left.y)
    await field('副图周期').selectOption('15m')
    await field('副图均线').selectOption('ema9')
    await pane.locator('.mc-mean').waitFor({ state: 'attached' })
    assert.match(await pane.locator('.mc-mean').textContent(), /EMA [\d.]+/)
    await layout('上下双图')
    const top = await host.boundingBox(), bottom = await pane.boundingBox()
    assert.ok(bottom.y >= top.y + top.height && top.x === bottom.x)
    assert.equal(await field('副图周期').inputValue(), '15m')
    await layout('四图')
    await page.locator('.mc-pane[data-state="ready"]').nth(2).waitFor()
    assert.equal(await panes.count(), 3)
    assert.ok(await mainChart.evaluate(node => node === document.querySelector('#chart-host .otv-chart')))
    await hover(host, 0.61)
    const inspector = page.locator('#inspector-panel [data-mode="hover"] time')
    await inspector.waitFor({ state: 'attached' })
    const time = Date.parse(await inspector.getAttribute('datetime')) / 1000
    const stamp = pane.locator('.mc-reading[data-linked="true"] time')
    assert.equal(Date.parse(await stamp.getAttribute('datetime')) / 1000, Math.floor(time / 900) * 900)
    await hover(pane.locator('.mc-plot'), 0.78)
    await page.locator('.mc-primary').waitFor()
    const peer = panes.nth(1).locator('.mc-reading[data-linked="true"] time')
    assert.equal(await peer.getAttribute('datetime'), await stamp.getAttribute('datetime'))
    assert.equal(await page.locator('.mc-primary time').getAttribute('datetime'), await stamp.getAttribute('datetime'))
    if (shots) await page.screenshot({ path: join(shots, 'multichart.png') })

    await layout('四图', true, false)
    assert.ok(await field('副图周期').isDisabled())
    await page.locator('#intervals [data-interval="1h"]').click()
    await ready()
    assert.deepEqual(await panes.getByLabel('副图周期').evaluateAll(nodes => nodes.map(n => n.value)), ['1h', '1h', '1h'])
    await hover(pane.locator('.mc-plot'), 0.7)
    assert.equal(await page.locator('.mc-primary').isVisible(), false)
    assert.equal(await panes.nth(1).locator('.mc-reading').getAttribute('data-linked'), 'false')
    await layout('左右双图')
    assert.equal(await field('副图周期').inputValue(), '15m')
    fail = true
    await field('副图交易对').selectOption('DOGE')
    await pane.getByText('行情加载失败', { exact: true }).waitFor()
    assert.equal(await pane.locator('.mc-reading time').count(), 0)
    fail = false
    await pane.getByRole('button', { name: '重新加载副图' }).click()
    await pane.locator('.mc-reading time').waitFor()
    await pane.locator('.coin-DOGE').waitFor()
    await pane.getByRole('button', { name: '与主图交换' }).click()
    await ready()
    await page.locator('#symbol-button-name').filter({ hasText: 'DOGE' }).waitFor()
    assert.equal(await field('副图交易对').inputValue(), 'BTC')
    assert.equal(await field('副图周期').inputValue(), '1h')
    assert.equal(await page.locator('#intervals [aria-pressed="true"]').getAttribute('data-interval'), '15m')

    await page.reload()
    await ready()
    await pane.locator('.mc-reading time').waitFor()
    assert.equal(await field('副图交易对').inputValue(), 'BTC')
    assert.equal(await field('副图均线').inputValue(), 'ema9')
    await page.setViewportSize({ width: 375, height: 812 })
    await layout('四图', true)
    await page.locator('.mc-pane[data-state="ready"]').nth(2).waitFor()
    const mobile = await host.boundingBox()
    assert.ok((await pane.boundingBox()).y >= mobile.y + mobile.height)
    assert.ok(await panes.evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth)))
    await panes.last().scrollIntoViewIfNeeded()
    assert.ok((await panes.last().boundingBox()).y < 812)
    const wrap = page.locator('.chart-canvas-wrap')
    const header = pane.locator('.mc-header')
    const second = panes.nth(1).locator('.mc-header')
    const edge = async () => (await wrap.boundingBox()).y
    assert.ok((await pane.boundingBox()).y < await edge())
    assert.equal((await header.boundingBox()).y, await edge())
    assert.equal(await field('副图交易对').inputValue(), 'BTC')
    if (shots) await page.screenshot({ path: join(shots, 'multichart-mobile.png') })

    // Scroll across a pane boundary on a shorter screen. The old sticky title
    // must leave with its plot before the next title takes its place.
    await page.setViewportSize({ width: 375, height: 565 })
    await settle()
    await panes.nth(1).evaluate(node => { node.parentElement.scrollTop = node.offsetTop - 18 })
    await settle()
    const outgoing = await header.boundingBox()
    assert.ok(outgoing.y + outgoing.height <= (await second.boundingBox()).y)
    await panes.nth(1).evaluate(node => { node.parentElement.scrollTop = node.offsetTop + 24 })
    await settle()
    assert.equal((await second.boundingBox()).y, await edge())
    await second.getByRole('button', { name: '与主图交换' }).click()
    await ready()
    await page.locator('#symbol-button-name').filter({ hasText: 'SOL' }).waitFor()
    assert.equal((await host.boundingBox()).y, await edge())
    await panes.last().scrollIntoViewIfNeeded()
    assert.ok(await wrap.evaluate(node => node.scrollTop > 0))
    await layout('单图')
    assert.equal(await panes.count(), 0)
    assert.equal((await host.boundingBox()).y, await edge())
    assert.equal(await host.evaluate(node => node.clientWidth === node.parentElement.clientWidth), true)
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
