// Run directly with Playwright installed. PLAYWRIGHT_MODULE can also point to
// an existing Playwright installation, e.g. in a shared browser-test toolchain.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { chartProbe, checkViewport } from './chart-viewport.browser.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const cacheDir = await mkdtemp(join(tmpdir(), 'otv-chart-vite-'))
let vite, browser
try {
  vite = await createServer({
    configFile: false, cacheDir, logLevel: 'error', optimizeDeps: { entries: [], include: ['lightweight-charts'] },
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [chartProbe, { name: 'chart-fixture', configureServer(server) {
      server.middlewares.use('/chart-fixture', (_, res) => {
        res.setHeader('content-type', 'text/html')
        res.end('<meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0}#host{width:100vw;height:90vh}</style><div id="host"></div>')
      })
    } }],
  })
  await vite.listen()
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE })
  await checkViewport(browser, vite.resolvedUrls.local[0] + 'chart-fixture')
  const page = await browser.newPage({ viewport: { width: 980, height: 720 }, deviceScaleFactor: 1.5 })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(vite.resolvedUrls.local[0] + 'chart-fixture')
  await page.evaluate(async () => {
    const { createTerminalChart } = await import('/src/chart/index.js')
    const { computeBuiltin } = await import('/src/chart/builtins.js')
    const all = Array.from({ length: 500 }, (_, i) => {
      const close = 100 + Math.sin(i / 9) * 12 + Math.sin(i / 3) * 2
      return { time: 1700000000 + i * 60, open: close - Math.cos(i), close, low: close - 2, high: close + 2, volume: i * 20 }
    })
    window.events = []
    window.terminal = createTerminalChart(document.querySelector('#host'), {
      onCrosshair: i => {
        window.index = i
        window.crosshairCalls = (window.crosshairCalls || 0) + 1
        if (window.overrideTime !== undefined) terminal.setReadout(window.overrideTime)
      },
      onSettings: id => events.push(['settings', id]),
      onToggle: id => events.push(['toggle', id]),
      onRemove: id => events.push(['remove', id]),
    })
    window.render = ({ start = 100, custom = false, symbol = 'TEST', hidden = false, band = true, offset = 0 } = {}) => {
      const candles = all.slice(start, 450)
      window.bars = candles
      const studies = custom ? ['boll', 'rsi', 'volume'].map(id => ({
        ...computeBuiltin(id, { offset }, candles), id, visible: !(hidden && id === 'rsi'),
        markers: [{ time: candles.at(-9).time, text: 'M', color: '#ffaa77', position: 'aboveBar' }],
      })) : undefined
      if (custom && !band) studies[0].fills = []
      terminal.setData({ candles, symbol, interval: '1m', exchange: 'fixture', studies })
    }
    render()
  })
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const index = () => page.evaluate(() => window.index)
  await frame()
  assert.equal(await page.locator('.otv-chart-legends:visible').count(), 2)
  const chartStyles = await page.evaluate(() => {
    const style = { inverted:true, scale:'log', up:'#1088bb', line:'#3377ff', grid:'horizontal', magnet:true }
    terminal.setAppearance(style)
    const panes = fixtureChart.panes()
    const main = { ...panes[0].priceScale('right').options() }
    const lower = panes[1].priceScale('right').options()
    const grid = structuredClone(fixtureChart.options().grid)
    const up = panes[0].getSeries()[0].options().upColor
    terminal.setMode('area')
    const lineColor = panes[0].getSeries()[0].options().lineColor
    terminal.setMode('candles')
    terminal.setAppearance({})
    return [main.mode,main.invertScale,lower.mode,lower.invertScale,grid.vertLines.visible,grid.horzLines.visible,up,lineColor]
  })
  assert.deepEqual(chartStyles,[1,true,0,false,false,true,'#1088bb','#3377ff'])
  await frame()
  const rsi = page.locator('[data-study-id="rsi"]')
  const rsiValues = await rsi.locator('b').allTextContents()
  assert.equal(rsiValues.length, 2)
  rsiValues.forEach(value => assert.match(value, /^\d+\.\d{2}$/))
  const hideRsi = rsi.getByRole('button', { name: /^隐藏/ })
  const buttonX = (await hideRsi.boundingBox()).x
  await page.evaluate(() => terminal.setReadout(bars[0].time))
  assert.equal((await hideRsi.boundingBox()).x, buttonX, 'warm-up dashes must not move controls under the pointer')
  await page.evaluate(() => terminal.setReadout(null))
  const rsiBox = await rsi.boundingBox()
  const volumeBox = await page.locator('[data-study-id="volume"]').boundingBox()
  assert.ok(rsiBox.y > volumeBox.y && volumeBox.y > 180, 'default pane order and height')
  await page.mouse.move(600, volumeBox.y - 6)
  await page.mouse.down()
  await page.mouse.move(600, volumeBox.y - 36, { steps: 10 })
  await page.mouse.up()
  await frame()
  assert.ok((await page.locator('[data-study-id="volume"]').boundingBox()).y < volumeBox.y - 15, 'pane divider follows drag')

  await page.evaluate(() => terminal.setVisibleBars(100))
  await frame()
  await page.mouse.move(350, 130)
  const reference = await index()
  await page.mouse.move(350, rsiBox.y + 32)
  assert.equal(await index(), reference, 'identical candle in main and RSI pane')
  await page.mouse.move(460, rsiBox.y + 32)
  assert.ok(await index() > reference)
  const hoverText = await rsi.locator('b').first().textContent()
  await page.evaluate(() => { window.overrideTime = bars[140].time })
  await page.mouse.move(350, 130)
  const overridden = await rsi.locator('b').first().textContent()
  const calls = await page.evaluate(() => crosshairCalls)
  await page.evaluate(() => { delete window.overrideTime; terminal.setReadout(bars[140].time) })
  assert.equal(await rsi.locator('b').first().textContent(), overridden, 'external callback can override the native readout')
  await page.evaluate(() => terminal.setReadout(bars[window.index].time))
  assert.notEqual(await rsi.locator('b').first().textContent(), overridden)
  assert.equal(await page.evaluate(() => crosshairCalls), calls, 'setReadout does not invoke the crosshair callback')
  assert.equal(await index(), reference, 'setReadout leaves crosshair on its original candle')
  assert.notEqual(await rsi.locator('b').first().textContent(), hoverText)

  await page.mouse.move(450, 140)
  await page.mouse.down()
  await page.mouse.move(730, 140, { steps: 12 })
  await page.mouse.up()
  await page.mouse.move(350, 130)
  assert.ok(await index() < reference, 'dragging back enters history')
  const pinned = await page.evaluate(() => bars[window.index].time)
  await page.evaluate(() => render({ start: 0 }))
  await frame()
  await page.mouse.move(351, 130)
  await page.mouse.move(350, 130)
  assert.equal(await page.evaluate(() => bars[window.index].time), pinned, 'prepend preserves visible historical candle')

  const span = async () => {
    await page.mouse.move(210, 130)
    const a = await index()
    await page.mouse.move(710, 130)
    return await index() - a
  }
  const wide = await span()
  await page.mouse.wheel(0, -180)
  await frame()
  assert.ok(await span() < wide, 'wheel zoom')
  await page.evaluate(() => terminal.setVisibleBars(50))
  await frame()
  assert.ok(await span() < wide * 0.6, '50 bars')
  await page.evaluate(() => terminal.setVisibleBars('all'))
  await frame()
  assert.ok(await span() > wide * 3, 'fit full history')

  await page.evaluate(() => render({ start: 0, custom: true }))
  await frame()
  assert.equal(await page.locator('.otv-chart-legends:visible').count(), 3)
  assert.ok((await rsi.boundingBox()).y < (await page.locator('[data-study-id="volume"]').boundingBox()).y, 'reorder preserves pane ownership')
  await page.mouse.move(970, 710)
  await page.evaluate(() => terminal.setVisibleBars(100))
  await frame()
  const bandClip = { x: 150, y: 65, width: 540, height: 230 }
  const withBand = await page.screenshot({ clip: bandClip })
  await page.evaluate(() => render({ start: 0, custom: true, band: false }))
  await frame()
  const withoutBand = await page.screenshot({ clip: bandClip })
  assert.ok(!withBand.equals(withoutBand), 'BOLL fill paints between the two plots')
  for (const offset of [-5, 5]) {
    await page.evaluate(n => render({ custom: true, start: 0, offset: n }), offset)
    await frame()
    await page.mouse.move(470, 130)
    const expected = await page.evaluate(async n => {
      const { computeBuiltin } = await import('/src/chart/builtins.js')
      const unshifted = computeBuiltin('boll', {}, bars)
      return new Intl.NumberFormat('en-US', { maximumSignificantDigits: 7 }).format(unshifted.plots[0].values[window.index - n])
    }, offset)
    assert.equal(await page.locator('[data-study-id="boll"] b').first().textContent(), expected)
    await page.mouse.move(970, 710)
  }
  for (const action of ['设置', '隐藏', '移除']) await rsi.getByRole('button', { name: new RegExp(action) }).click()
  assert.deepEqual(await page.evaluate(() => events), [['settings', 'rsi'], ['toggle', 'rsi'], ['remove', 'rsi']])
  await page.evaluate(() => render({ start: 0, custom: true, hidden: true }))
  assert.equal(await rsi.locator('b').count(), 0)

  await page.evaluate(() => { terminal.setVisibleBars(100); terminal.setTool('horizontal') })
  await frame()
  await page.mouse.click(320, 105)
  await page.evaluate(() => terminal.setTool('trend'))
  await page.mouse.click(300, 120)
  await page.mouse.click(455, 160)
  await page.mouse.move(960, 710)
  await frame()
  const clip = { x: 220, y: 80, width: 400, height: 135 }
  const drawn = await page.screenshot({ clip })
  await page.evaluate(() => { terminal.setTool('cursor'); terminal.clearDrawings() })
  await frame()
  const cleared = await page.screenshot({ clip })
  assert.ok(!drawn.equals(cleared), 'drawn pixels disappear after clear')
  for (const mode of ['bars', 'line', 'area', 'candles']) {
    await page.evaluate(m => terminal.setMode(m), mode)
    await frame()
  }
  await page.evaluate(() => render({ symbol: 'OTHER' }))
  await frame()
  assert.equal(await page.locator('[data-study-id="boll"]').count(), 0)
  assert.ok(await span() > wide * 1.05, 'new symbol starts with default zoom')
  await page.setViewportSize({ width: 415, height: 760 })
  await frame()
  assert.ok((await rsi.boundingBox()).y > 200)
  await page.evaluate(() => {
    terminal.setData({ candles: [], symbol: 'EMPTY', interval: '1h', studies: [] })
    terminal.reset()
    terminal.destroy()
    terminal.destroy()
  })
  assert.equal(await page.locator('#host > *').count(), 0)
  // Exercise the application's real settings dialog against a deterministic
  // frame. A low-priced, flat instrument distinguishes RSI and price precision.
  const tiny = 0.0000042789
  const candles = Array.from({ length: 40 }, (_, i) => ({
    time: 1700000000 + i * 300, open: tiny * 1.01, high: tiny * 1.02, low: tiny * 0.98, close: tiny, volume: 10,
  }))
  await page.route('**/api/market?**', route => route.fulfill({ json: {
    symbol: 'BTC', interval: '5m', exchange: 'TEST', mode: 'snapshot', asOf: candles.at(-1).time, quotes: [], candles,
  } }))
  await page.evaluate(() => localStorage.setItem('openchart.workspace.v1', JSON.stringify({
    studies: ['rsi', 'boll', 'volume'].map(id => ({ id, builtin: id, kind: 'builtin', name: id.toUpperCase(), params: {} })),
  })))
  await page.goto(vite.resolvedUrls.local[0])
  await page.waitForSelector('body[data-ready="true"]')
  assert.deepEqual(await rsi.locator('b').allTextContents(), ['50.00', '50.00'])
  assert.deepEqual(await chartQuote(page), ['Candlestick', '0.0000042789'], 'keep extra decimals on tiny quotes')
  const basis = page.locator('[data-study-id="boll"] b').first()
  assert.equal(Number(await basis.textContent()), tiny)
  await checkStudyVisibility(page, frame)
  const edit = id => page.locator(`[data-study-id="${id}"]`).getByRole('button', { name: /^设置/ }).click()
  const apply = () => page.getByRole('button', { name: '应用参数' }).click()
  await edit('rsi')
  await page.getByLabel('RSI 平滑均线').selectOption('None')
  await page.getByLabel('超卖线').fill('85')
  await apply()
  await page.getByText('RSI 超买线必须高于超卖线', { exact: true }).waitFor()
  await page.getByLabel('超买线').fill('90')
  await apply()
  assert.deepEqual(await rsi.locator('b').allTextContents(), ['50.00'])
  await edit('boll')
  await page.getByLabel('基线类型').selectOption('VWMA')
  await page.getByLabel('绘图偏移', { exact: false }).fill('4')
  await apply()
  await edit('volume')
  await page.getByLabel('根据前收盘价着色').check()
  await apply()
  await page.reload()
  await page.waitForSelector('body[data-ready="true"]')
  assert.deepEqual(await rsi.locator('b').allTextContents(), ['50.00'])
  assert.equal(Number(await basis.textContent()), tiny)
  const settings = await page.evaluate(() => JSON.parse(localStorage.getItem('openchart.workspace.v1')).studies.map(s => s.params))
  assert.deepEqual([settings[0].smoothingType, settings[0].overbought, settings[0].oversold], ['None', 90, 85])
  assert.deepEqual([settings[1].basisType, settings[1].offset, settings[2].usePreviousClose], ['VWMA', 4, true])
  // A single uptick on a low-price instrument must remain visible in the MACD legend.
  candles.at(-1).close = tiny * 1.01
  await page.reload()
  await page.waitForSelector('body[data-ready="true"]')
  await page.getByRole('button', { name: '指标', exact: true }).click()
  await page.getByRole('button', { name: '添加 MACD', exact: true }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  const macdLegend = page.locator('.otv-chart-legend').filter({ hasText: 'MACD (' })
  const histogram = Number(await macdLegend.locator('b').first().textContent())
  assert.ok(histogram > 0 && histogram < tiny / 100, 'MACD histogram displayed ' + histogram)
  await page.keyboard.press('p')
  await page.getByRole('textbox', { name: 'Pine Script 源码' }).fill(
    '//@version=6\nindicator("微小动量")\nplot(0.00001234, "柱值", style=plot.style_histogram)',
  )
  await page.getByRole('button', { name: '添加到图表', exact: true }).click()
  const pineLegend = page.locator('.otv-chart-legend').filter({ hasText: '微小动量' })
  await pineLegend.waitFor()
  assert.equal(await pineLegend.locator('b').textContent(), '0.00001234')
  await checkQuotePrecision(page, candles)
  assert.deepEqual(errors, [])
  console.log('Chromium chart interaction checks passed')
} finally {
  await browser?.close()
  await vite?.close()
  await rm(cacheDir, { recursive: true, force: true })
}

async function checkStudyVisibility(page, paint) {
  const heights = () => page.evaluate(() => fixtureChart.panes().map(p => p.getHTMLElement().getBoundingClientRect().height))
  const legend = id => page.locator(`[data-study-id="${id}"]`)
  const toggle = async (id, action) => {
    await legend(id).getByRole('button', { name: new RegExp('^' + action) }).click()
    await paint()
  }
  await paint()
  const initial = await heights()
  const divider = (await legend('rsi').boundingBox()).y - 6
  await page.mouse.move(200, divider)
  await page.mouse.down()
  await page.mouse.move(200, divider - 30, { steps: 10 })
  await page.mouse.up()
  await paint()
  const resized = await heights()
  assert.ok(resized[1] > initial[1] + 15)

  await toggle('rsi', '隐藏')
  const hidden = await heights()
  assert.equal(hidden[1], 0, 'hidden RSI releases its pane')
  assert.ok(hidden[0] > resized[0] && hidden[2] > resized[2])
  assert.equal(await page.locator('[data-inspector-study="rsi"]').count(), 0)
  assert.equal(await legend('rsi').locator('b').count(), 0)
  await toggle('volume', '隐藏')
  assert.deepEqual((await heights()).slice(1), [0, 0])
  await toggle('boll', '隐藏')
  assert.ok((await heights())[0] > hidden[0], 'hiding an overlay keeps the main plot')
  await toggle('boll', '显示')
  await toggle('volume', '显示')
  await toggle('rsi', '显示')
  assert.deepEqual(await heights(), resized, 'restoring in reverse order retains resized heights')
  assert.ok((await legend('rsi').boundingBox()).y < (await legend('volume').boundingBox()).y)
  assert.deepEqual(await legend('rsi').locator('b').allTextContents(), ['50.00', '50.00'])

  await toggle('rsi', '隐藏')
  await page.reload()
  await page.waitForSelector('body[data-ready="true"]')
  await paint()
  assert.equal((await heights())[1], 0, 'a saved hidden pane starts collapsed')
  await page.getByRole('button', { name: '指标', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '已添加', exact: true }).click()
  await dialog.getByRole('button', { name: '显示 RSI', exact: true }).click()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await paint()
  assert.deepEqual(await heights(), initial, 'restoring from the indicator list uses the original pane order')
  assert.equal(await page.locator('[data-inspector-study="rsi"]').count(), 1)
}

function chartQuote(page) {
  return page.evaluate(() => {
    const [price] = fixtureChart.panes()[0].getSeries()
    const last = price.data().at(-1)
    return [price.seriesType(), price.priceFormatter().format(last.close ?? last.value)]
  })
}

async function checkQuotePrecision(page, candles) {
  await page.setViewportSize({ width: 1440, height: 900 })
  const quotes = { SOL: '56.987', XRP: '2.1234', DOGE: '0.12345', LINK: '11.230' }
  await page.route('**/api/market?**', route => {
    const symbol = new URL(route.request().url()).searchParams.get('symbol')
    if (!quotes[symbol]) return route.fallback()
    const close = Number(quotes[symbol])
    return route.fulfill({ json: {
      symbol, interval: '5m', exchange: 'TEST', mode: 'snapshot', asOf: candles.at(-1).time, quotes: [],
      candles: candles.map(({ time, volume }) => ({ time, volume, open: close, high: close, low: close, close })),
    } })
  })
  for (const [symbol, expected] of Object.entries(quotes)) {
    await page.getByRole('button', { name: '查看 ' + symbol + ' 行情' }).click()
    await page.waitForSelector('body[data-ready="true"]')
    assert.equal(await page.locator('#inspector-panel [data-field="close"]').textContent(), expected)
    for (const type of ['Candlestick', 'Line', 'Area', 'Bar']) {
      assert.deepEqual(await chartQuote(page), [type, expected], symbol + ' chart and inspector quote precision')
      await page.locator('#chart-mode').click()
    }
  }
}
