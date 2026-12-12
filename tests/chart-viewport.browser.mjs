import assert from 'node:assert/strict'

// Read pixel positions and scale settings through the real library's public
// API without adding a test handle to the terminal's production interface.
export const chartProbe = {
  name: 'chart-viewport-probe',
  enforce: 'pre',
  resolveId(id, importer) {
    if (id === 'lightweight-charts' && importer?.endsWith('/src/chart/index.js')) return '\0chart-viewport-probe'
  },
  load(id) {
    if (id !== '\0chart-viewport-probe') return
    return `export * from 'lightweight-charts'
      import { createChart as createActualChart } from 'lightweight-charts'
      export function createChart(...args) {
        return window.fixtureChart = createActualChart(...args)
      }`
  },
}

function near(actual, expected, label, tolerance = 0.01) {
  assert.ok(Math.abs(actual - expected) <= tolerance, label + ': expected ' + expected + ', got ' + actual)
}
const span = range => range.to - range.from + 1

async function checkStationaryPointer(page, base) {
  const target = Date.parse('2026-11-11T00:00Z') / 1000
  const makePage = before => Array.from({ length: 300 }, (_, i) => {
    const time = before - (300 - i) * 300
    const offset = (time - target) / 300
    const close = 60000 + offset
    return { time, open: close - 1, high: close + 2, low: close - 2, close, volume: 500 + offset }
  })
  const market = { symbol: 'BTC', interval: '5m', exchange: 'OKX' }
  const live = makePage(target + 800 * 300)
  await page.clock.setFixedTime((live.at(-1).time + 300) * 1000)
  await page.route('**/api/market?**', route => route.fulfill({ json: {
    ...market, candles: live, mode: 'snapshot', asOf: live.at(-1).time, quotes: [],
  } }))
  await page.route('**/api/history?**', route => route.fulfill({ json: {
    ...market, candles: makePage(Number(new URL(route.request().url()).searchParams.get('before'))), hasMore: true,
  } }))
  await page.setViewportSize({ width: 1440, height: 940 })
  await page.goto(base)
  await page.waitForSelector('body[data-ready="true"]')
  await page.keyboard.press('g')
  const dialog = page.getByRole('dialog', { name: '定位到日期' })
  await dialog.getByLabel('日期和时间（UTC）').fill('2026-11-11T00:00')
  const locate = dialog.getByRole('button', { name: '定位', exact: true })
  const box = await locate.boundingBox()
  const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2)
  await locate.click()
  await dialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(time => {
    const scale = fixtureChart.timeScale()
    const x = scale.timeToCoordinate(time)
    return x !== null && Math.abs(x - (scale.width() / 2 - 1)) < 1
  }, target)
  const paint = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const crosshairDrawn = () => page.evaluate(() =>
    fixtureChart.takeScreenshot(true, true).toDataURL() !== fixtureChart.takeScreenshot(true, false).toDataURL())
  await paint()
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [x, y]), 'CANVAS')
  const stamp = page.locator('#inspector-panel time')
  assert.equal(await stamp.getAttribute('datetime'), new Date(target * 1000).toISOString(), 'stationary pointer preserves the selected date')
  assert.equal(Number((await page.locator('#ohlc b').last().textContent()).replaceAll(',', '')), 60000)
  assert.equal(await page.locator('.otv-chart-legend').filter({ hasText: 'VOLUME' }).locator('b').first().textContent(), '500')
  assert.equal(await crosshairDrawn(), false, 'no crosshair drawn under the dismissed date dialog')
  await page.mouse.move(x + 15, y)
  await paint()
  assert.notEqual(await stamp.getAttribute('datetime'), new Date(target * 1000).toISOString())
  assert.equal(await crosshairDrawn(), true, 'physical mouse movement resumes the native crosshair')

  await page.getByRole('button', { name: '回到实时行情' }).evaluate(button => button.click())
  await paint()
  assert.equal(await stamp.getAttribute('datetime'), new Date(live.at(-1).time * 1000).toISOString())
  assert.equal(await crosshairDrawn(), false, 'reset clears the old pointer while returning to live')
  await page.mouse.down()
  await paint()
  assert.equal(await crosshairDrawn(), true, 'a press without movement resumes the crosshair')
  await page.mouse.up()
}

export async function checkViewport(browser, url) {
  const context = await browser.newContext({ viewport: { width: 980, height: 720 }, hasTouch: true })
  try {
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(url)
    await page.evaluate(async () => {
      const { createTerminalChart } = await import('/src/chart/index.js')
      window.atBar = i => 1700000040 + i * 60
      window.data = Array.from({ length: 800 }, (_, i) => {
        const close = (i < 80 ? 1234567890 : i < 320 ? 50 : 2000) + i / 60 + Math.sin(i / 6) * 3
        return { time: atBar(i), open: close - 1, close, high: close + 2, low: close - 2, volume: 200 + i }
      })
      window.edges = []
      let touching = false
      document.addEventListener('touchstart', () => { touching = true }, true)
      document.addEventListener('touchend', e => {
        touching = e.touches.length > 0
        window.rangeAtLift = fixtureChart.timeScale().getVisibleLogicalRange()
      }, true)
      window.view = createTerminalChart(document.querySelector('#host'), {
        onHistoryEdge(direction) { edges.push({ direction, touching }) },
      })
      window.showPage = (first = 100, end = 500, followLatest) => view.setData({
        candles: data.slice(first, end), symbol: 'TEST', interval: '1m', exchange: 'fixture', followLatest,
      })
      window.focusBar = n => {
        view.setVisibleBars(80)
        return view.focusTime(atBar(n))
      }
      window.xAt = n => fixtureChart.timeScale().timeToCoordinate(atBar(n))
      window.inspectView = () => {
        const scale = fixtureChart.timeScale()
        return {
          range: scale.getVisibleLogicalRange(), width: scale.width(), timeHeight: scale.height(),
          panes: fixtureChart.panes().map(pane => ({
            height: pane.getHeight(), auto: pane.priceScale('right').options().autoScale,
            range: pane.priceScale('right').getVisibleRange(),
          })),
        }
      }
    })
    const paint = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    const state = () => page.evaluate(() => inspectView())
    const xAt = n => page.evaluate(i => xAt(i), n)
    const edges = () => page.evaluate(() => edges.map(e => e.direction))
    const clearEdges = () => page.evaluate(() => { edges.length = 0 })
    const drag = async (x, y, dx, dy) => {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 12 })
      await page.mouse.up()
      await paint()
    }
    const focus = async n => {
      assert.equal(await page.evaluate(i => focusBar(i), n), true)
      await paint()
    }
    const emptyFocus = await page.evaluate(() => { view.zoom(2); return view.focusTime(atBar(200)) })
    assert.equal(emptyFocus, false)
    assert.equal(await page.evaluate(() => view.getViewTime(atBar(200))), null)
    await page.evaluate(() => { showPage(); view.setVisibleBars(80) })
    await paint()
    const initial = await state()
    const timeY = initial.panes.reduce((sum, p) => sum + p.height, initial.panes.length - 1) + initial.timeHeight / 2
    const priceX = initial.width + 20
    const volumeValue = page.locator('[data-study-id="volume"] b').first()
    await page.mouse.move(await xAt(475), 140)
    assert.equal(await volumeValue.textContent(), '675', 'native hover drives legends without an external callback')
    await page.evaluate(() => view.setReadout(atBar(208)))
    assert.equal(await volumeValue.textContent(), '408', 'readout can show an offscreen candle')
    await page.evaluate(() => view.setReadout(null))
    assert.equal(await volumeValue.textContent(), '699', 'empty readout uses the last candle')
    assert.deepEqual((await state()).range, initial.range)

    await page.mouse.move(380, 130)
    await page.mouse.wheel(0, -120)
    await paint()
    assert.ok(span((await state()).range) < span(initial.range), 'wheel up zooms in')
    await page.mouse.wheel(0, 120)
    await paint()
    const beforeAxis = await state()
    assert.ok(span(beforeAxis.range) >= span(initial.range), 'wheel down zooms out')
    await drag(480, timeY, -130, 0)
    const timeIn = await state()
    assert.ok(span(timeIn.range) < span(beforeAxis.range) * 0.85, 'time-axis drag left zooms in')
    near(timeIn.range.to, beforeAxis.range.to, 'time-axis right anchor')
    await drag(350, timeY, 150, 0)
    assert.ok(span((await state()).range) > span(timeIn.range) * 1.15, 'time-axis drag right zooms out')

    await clearEdges()
    const beforePrice = await state()
    await drag(priceX, 170, 0, -75)
    const priceIn = await state()
    assert.equal(priceIn.panes[0].auto, false)
    const priceSpan = p => p.range.to - p.range.from
    assert.ok(priceSpan(priceIn.panes[0]) < priceSpan(beforePrice.panes[0]), 'drag price axis up expands candles')
    await drag(priceX, 140, 0, 86)
    const priceOut = await state()
    assert.ok(priceSpan(priceOut.panes[0]) > priceSpan(priceIn.panes[0]), 'drag price axis down compresses candles')
    near(priceOut.range.from, beforePrice.range.from, 'price drag preserves time range')
    const divider = priceOut.panes[0].height
    await drag(540, divider, 0, -40)
    const resized = await state()
    near(resized.panes[0].height, divider - 40, 'main pane shrinks', 2)
    near(resized.panes[1].height, priceOut.panes[1].height + 40, 'adjacent pane grows', 2)
    await drag(priceX, resized.panes[0].height + 55, 0, -25)
    const manual = await state()
    assert.equal(manual.panes[1].auto, false)
    await page.evaluate(() => { showPage(80, 501); view.setMode('line'); view.setMode('candles') })
    await paint()
    const refreshed = await state()
    assert.deepEqual(refreshed.panes.map(p => p.height), manual.panes.map(p => p.height), 'refresh preserves pane heights')
    assert.deepEqual(refreshed.panes.slice(0, 2), manual.panes.slice(0, 2), 'refresh and series replacement preserve manual axes')
    assert.deepEqual(await edges(), [], 'vertical controls and refresh do not request history')

    const yAt = i => page.evaluate(n => fixtureChart.panes()[0].getSeries()[0].priceToCoordinate(data[n].close), i)
    assert.ok(await yAt(216) > manual.panes[0].height, 'old price is outside the manual scale')
    assert.equal(await page.evaluate(() => view.focusTime(atBar(216) + 37)), true)
    await paint()
    const focused = await state()
    near(await xAt(216), focused.width / 2 - 1, 'intrabar instant centered')
    assert.deepEqual(await page.evaluate(() => [
      view.getViewTime(atBar(201)), view.getViewTime(atBar(480)), view.getViewTime(),
    ]), [201, 216, 216].map(i => 1700000040 + i * 60), 'prefer a visible selection, otherwise use the center')
    assert.deepEqual(await state(), focused, 'reading the view time leaves both axes untouched')
    assert.ok(await yAt(216) > 0 && await yAt(216) < focused.panes[0].height, 'old candle is visible')
    assert.equal(focused.panes[0].auto, true)
    assert.deepEqual(focused.panes[1], manual.panes[1], 'focus preserves the study price scale')
    for (const factor of [2, 0.5]) {
      const before = await state()
      await page.evaluate(f => view.zoom(f), factor)
      await paint()
      const after = await state()
      near(span(after.range), span(before.range) / factor, 'button zoom ratio')
      near(await xAt(216), after.width / 2 - 1, 'historical zoom center')
    }
    await page.evaluate(() => { view.zoom(2); view.zoom(0.5); showPage(80, 510, false) })
    await paint()
    near(await xAt(216), focused.width / 2 - 1, 'zoom and refresh before paint')

    assert.equal(await page.evaluate(() => { focusBar(83); return view.getViewTime(atBar(216)) }),
      1700000040 + 83 * 60, 'read the pending range before paint, including its blank margin')
    await paint()
    const beforePrepend = await state()
    assert.ok(beforePrepend.range.from < 0, 'left edge is in negative logical space')
    const anchorPixels = await Promise.all([80, 83, 101].map(xAt))
    await page.evaluate(() => { showPage(55, 510, false); showPage(0, 560, false) })
    // The price labels can resize a frame after setData. The resize callback
    // then schedules the corrected logical range for the following paint.
    await page.waitForFunction(width => fixtureChart.timeScale().width() < width, beforePrepend.width, { timeout: 3000 })
    await paint()
    assert.ok((await state()).width < beforePrepend.width, 'older prices widen the right scale')
    for (const [i, n] of [80, 83, 101].entries()) near(await xAt(n), anchorPixels[i], 'prepend pixel ' + n)
    await page.evaluate(() => view.setVisibleBars(60))
    await paint()
    const oldRight = await xAt(559)
    await page.evaluate(() => showPage(0, 620, false))
    await paint()
    near(await xAt(559), oldRight, 'historical next page anchors a flush-right viewport')
    await page.evaluate(() => view.setVisibleBars(60))
    await paint()
    const last = await xAt(619)
    await page.evaluate(() => showPage(0, 630))
    await paint()
    near(await xAt(629), last, 'live append follows latest by default')
    assert.deepEqual(await edges(), [], 'programmatic ranges are silent')

    await page.evaluate(() => { showPage(100, 500, false); view.setVisibleBars(80) })
    await paint()
    await page.mouse.move(630, 125)
    await page.mouse.down()
    await page.mouse.move(540, 125, { steps: 8 })
    const held = await xAt(489)
    await page.evaluate(() => showPage(100, 580, false))
    await paint()
    near(await xAt(489), held, 'next page keeps the time under a held drag')
    await page.mouse.move(524, 125)
    await paint()
    near(await xAt(489), held - 16, 'continuing the same drag uses the paged time scale')
    await page.mouse.up()
    await page.evaluate(() => showPage())
    await clearEdges()
    await focus(310)
    // The programmatic fit wins this frame even if an input arrives before
    // the library has painted it. Neither newly visible edge was user-driven.
    await page.evaluate(() => window.addEventListener('wheel', () => view.fit(), { capture: true, once: true }))
    await page.mouse.wheel(0, -120)
    await paint()
    assert.deepEqual(await edges(), [], 'programmatic fit and wheel in the same frame')
    await focus(149)
    await drag(220, 170, 520, 0)
    assert.deepEqual(await edges(), ['older'], 'drag right reaches older once')
    await page.mouse.move(450, 150)
    await page.mouse.wheel(-20000, 0)
    await paint()
    const hardLeft = (await state()).range
    assert.ok(hardLeft.to < 2, 'at the hard left scroll limit')
    assert.equal(await page.evaluate(() => view.getViewTime()), 1700000040 + 100 * 60, 'clamp a blank center to loaded history')
    await clearEdges()
    await drag(240, 150, 200, 0)
    assert.deepEqual(await edges(), ['older'], 'a fresh outward drag retries even at the hard limit')
    near((await state()).range.from, hardLeft.from, 'retry at the same range')
    await focus(450)
    await drag(660, 160, -530, 0)
    assert.deepEqual(await edges(), ['older', 'newer'], 'drag left reaches newer')
    await clearEdges()
    await focus(144)
    await drag(400, timeY, 180, 0)
    assert.deepEqual(await edges(), ['older'], 'stretching the time axis can reach the older edge')
    await clearEdges()
    await focus(144)
    await page.mouse.move(520, 150)
    for (let n = 0; n < 5; n++) await page.mouse.wheel(0, 120)
    await paint()
    assert.deepEqual(await edges(), ['older'], 'wheel zoom-out burst reaches older once')
    await page.evaluate(() => { view.fit(); showPage(); view.reset(); showPage() })
    await paint()
    await page.waitForTimeout(250)
    assert.deepEqual(await edges(), ['older'], 'rest, fit, reset and refresh remain silent')
    await clearEdges()
    await focus(452)
    await page.mouse.wheel(18000, 0)
    await paint()
    assert.deepEqual(await edges(), ['newer'], 'positive horizontal wheel reaches newer')
    await page.waitForTimeout(250)
    await page.mouse.wheel(200, 0)
    await paint()
    assert.deepEqual(await edges(), ['newer', 'newer'], 'separate wheel burst retries')

    const cdp = await context.newCDPSession(page)
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([id, x, y]) => ({ id, x, y })),
    })
    await clearEdges()
    await focus(144)
    const beforePinch = await state()
    await touch('touchStart', [[1, 200, 160], [2, 700, 160]])
    for (let i = 1; i <= 6; i++) await touch('touchMove', [[1, 200 + i * 30, 160], [2, 700 - i * 30, 160]])
    await touch('touchEnd', [])
    await paint()
    assert.ok(span((await state()).range) > span(beforePinch.range) * 1.25, 'pinch fingers together zooms out')
    assert.deepEqual(await edges(), ['older'], 'pinch zoom reaches older once')
    await clearEdges()
    await focus(163)
    await touch('touchStart', [[1, 260, 160]])
    for (let i = 1; i <= 7; i++) await touch('touchMove', [[1, 260 + i * 25, 160]])
    await touch('touchEnd', [])
    assert.ok(await page.evaluate(() => rangeAtLift.from > 0.5), 'flick releases before reaching the edge')
    await page.waitForFunction(() => edges.length > 0, undefined, { timeout: 3000 })
    assert.deepEqual(await page.evaluate(() => edges), [{ direction: 'older', touching: false }], 'native inertia reaches older after lift')

    await clearEdges()
    await page.evaluate(() => { showPage(215, 216, false); view.focusTime(atBar(215)) })
    await paint()
    const short = await state()
    assert.equal(await page.evaluate(() => view.getViewTime(atBar(214))), 1700000040 + 215 * 60, 'ignore an unloaded selection')
    near(await xAt(215), short.width / 2 - 1, 'a single candle centers')
    const spacing = short.width / span(short.range)
    assert.ok(spacing > 5 && spacing < 50, 'short history has a readable candle width')
    assert.deepEqual(await page.evaluate(() => [atBar(214), atBar(216), NaN].map(t => view.focusTime(t))), [false, false, false])
    await page.evaluate(() => { view.zoom(0); view.zoom(-1); view.zoom(Infinity); view.zoom(NaN) })
    await paint()
    assert.deepEqual((await state()).range, short.range, 'invalid focus/zoom preserve the view')
    await page.evaluate(() => { showPage(0, 0); view.destroy() })
    assert.equal(await page.evaluate(() => view.getViewTime()), null)
    await paint()
    assert.deepEqual(await edges(), [])
    await checkStationaryPointer(page, new URL('/', url).href)
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
