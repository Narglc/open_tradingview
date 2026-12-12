import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const cacheDir = await mkdtemp(join(tmpdir(), 'openchart-drawings-vite-'))
let vite, browser
try {
  vite = await createServer({
    configFile: false, cacheDir, logLevel: 'error', optimizeDeps: { entries: [], include: ['lightweight-charts'] },
    server: { host: '127.0.0.1', port: 0, hmr: false },
  })
  await vite.listen()
  // Set the physical backing scale as well as Playwright's emulated device scale.
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args: ['--force-device-scale-factor=2'],
  })
  const context = await browser.newContext({ viewport: { width: 820, height: 640 }, deviceScaleFactor: 2, hasTouch: true })
  await context.route('**/*', route => new URL(route.request().url()).origin === new URL(vite.resolvedUrls.local[0]).origin
    ? route.continue() : route.abort())
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await context.route('**/drawing-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<meta charset="utf-8"><style>body{margin:0}#host{width:100vw;height:600px}</style><div id="host"></div>',
  }))
  await page.goto(vite.resolvedUrls.local[0] + 'drawing-fixture')
  const mount = (target = page) => target.evaluate(async () => {
    const { createTerminalChart } = await import('/src/chart/index.js')
    const { computeBuiltin } = await import('/src/chart/builtins.js')
    const all = Array.from({ length: 210 }, (_, i) => {
      const close = 100 + 9 * Math.sin(i / 8) + 2 * Math.cos(i / 3)
      return { time: 1700000000 + (i + (i > 160 ? 5 : 0)) * 300,
        open: close - Math.cos(i), high: close + 2, low: close - 2, close, volume: 50 + i % 17 * 10 }
    })
    const host = document.getElementById('host')
    window.inspected = []
    window.terminal = createTerminalChart(host, {
      onDrawingState: s => { window.state = s }, onSettings() {},
      onCrosshair: i => { window.hover = i }, onInspectBar: i => inspected.push(i),
    })
    window.render = ({ symbol = 'BTC', interval = '5m', exchange = 'OKX', first = 0, renamed = false, plain = false } = {}) => {
      const candles = all.slice(first)
      const studies = ['boll', 'volume', 'rsi'].map(id => {
        const s = computeBuiltin(id, {}, candles)
        return { ...s, id, title: renamed ? 'Other ' + id : s.title }
      })
      terminal.setData({ candles, studies: plain ? [] : studies, symbol, interval, exchange })
    }
    window.stored = () => Object.keys(localStorage)
      .filter(key => key.startsWith('openchart.drawings.v2.["OKX","BTC","5m"].'))
      .map(key => JSON.parse(localStorage.getItem(key))).filter(Boolean)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    window.decode = async blob => {
      const image = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image, 0, 0)
      image.close()
      return ctx.getImageData(0, 0, canvas.width, canvas.height)
    }
    // Compare crops in CSS pixels. An exported image has a header above the chart.
    window.compare = (a, b, rect, offsetA = 0, offsetB = 0, threshold = 10) => {
      const scale = a.width / host.clientWidth
      const { x, y, width, height } = rect
      let total = 0, changed = 0, ink = 0, matchingInk = 0
      for (let j = Math.round(y * scale); j < Math.round((y + height) * scale); j++) {
        for (let i = Math.round(x * scale); i < Math.round((x + width) * scale); i++) {
          const ai = 4 * ((j + offsetA) * a.width + i)
          const bi = 4 * ((j + offsetB) * b.width + i)
          const diff = Math.max(...[0, 1, 2].map(k => Math.abs(a.data[ai + k] - b.data[bi + k])))
          total++
          if (diff > threshold) changed++
          if (Math.max(a.data[ai], a.data[ai + 1], a.data[ai + 2]) > 95) {
            ink++
            if (diff <= 20) matchingInk++
          }
        }
      }
      return { total, changed, ink, matchingInk }
    }
    render()
    terminal.setVisibleBars(80)
  })
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const tool = name => page.evaluate(t => terminal.setTool(t), name)
  await mount()
  await frame()
  const volumeRow = page.locator('[data-study-id="volume"]')
  const volumeBox = await volumeRow.boundingBox()
  const overlayTitle = await page.locator('[data-study-id="boll"] strong').boundingBox()
  await page.mouse.click(overlayTitle.x + 4, overlayTitle.y + 5)
  await page.mouse.click(350, volumeBox.y + 35)
  await page.mouse.click(802, 110)
  await volumeRow.getByRole('button').click()
  await page.mouse.move(230, 150)
  await page.mouse.down()
  await page.mouse.move(280, 150, { steps: 5 })
  await page.mouse.move(230, 150, { steps: 5 })
  await page.mouse.up()
  await page.mouse.move(230, 150)
  await page.mouse.down()
  await page.mouse.move(233, 152)
  await page.mouse.up()
  assert.deepEqual(await page.evaluate(() => state), { canUndo: false, canClear: false })
  assert.deepEqual(await page.evaluate(() => window.inspected), [])
  await page.evaluate(() => terminal.setVisibleBars(80))
  await frame()
  await page.mouse.click(305, 160)
  const inspected = await page.evaluate(() => {
    if (window.inspected.length !== 1 || window.inspected[0] !== hover || !Number.isInteger(hover)) throw Error('Wrong inspected candle')
    return [...window.inspected]
  })
  await tool('horizontal')
  await page.mouse.click(overlayTitle.x + 4, overlayTitle.y + 5)
  await page.mouse.click(150, 110)
  await tool('trend')
  await page.mouse.click(150, 240)
  await page.mouse.click(320, 120)
  await tool('measure')
  await page.mouse.click(530, 95)
  await page.mouse.click(280, 185)
  const saved = await page.evaluate(() => stored())
  assert.deepEqual(await page.evaluate(() => window.inspected), inspected)
  assert.deepEqual(saved.map(s => s.type), ['horizontal', 'trend', 'measure'])
  assert.ok(saved[2].bars < 0 && saved[2].end.price < saved[2].start.price)
  assert.notEqual(saved[2].bars, (saved[2].end.time - saved[2].start.time) / 300, 'actual bars across the gap')
  await tool('crosshair')
  await page.mouse.move(810, 630)
  await page.reload()
  await mount()
  await frame()
  assert.deepEqual(await page.evaluate(() => stored()), saved)
  assert.deepEqual(await page.evaluate(() => state), { canUndo: true, canClear: true })

  const file = await page.evaluate(async () => {
    const blob = await terminal.exportPng()
    window.original = await decode(blob)
    return { type: blob.type, signature: [...new Uint8Array(await blob.slice(0, 8).arrayBuffer())],
      width: original.width, height: original.height }
  })
  assert.deepEqual(file, { type: 'image/png', signature: [137, 80, 78, 71, 13, 10, 26, 10], width: 1640, height: 1272 })
  const screenshot = await page.locator('#host').screenshot()
  const regions = await page.evaluate(async base64 => {
    const screen = await decode(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: 'image/png' }))
    window.header = original.height - screen.height
    const y = id => document.querySelector('[data-study-id="' + id + '"]').getBoundingClientRect().top
    const volume = y('volume'), rsi = y('rsi')
    const boxes = {
      main: { x: 45, y: 40, width: 660, height: volume - 52 },
      volume: { x: 45, y: volume + 24, width: 660, height: rsi - volume - 35 },
      rsi: { x: 45, y: rsi + 24, width: 660, height: 564 - rsi - 24 },
      priceAxis: { x: 756, y: 0, width: 62, height: 570 },
      timeAxis: { x: 5, y: 576, width: 740, height: 24 },
      watermark: document.querySelector('#tv-attr-logo svg').getBoundingClientRect(),
    }
    return Object.fromEntries(Object.entries(boxes).map(([name, box]) => [name, compare(screen, original, box, 0, header)]))
  }, screenshot.toString('base64'))
  for (const [name, { ink, matchingInk }] of Object.entries(regions)) {
    assert.ok(ink > 100 && matchingInk / ink > 0.88, name + ' screen/PNG foreground ' + matchingInk + '/' + ink)
  }
  console.log('Decoded PNG matches the live main pane, volume, RSI, both axes and attribution:', file.width, '×', file.height)

  const diffs = await page.evaluate(async () => {
    // Export directly after a study redraw, before the scheduled DOM legend layout.
    render({ renamed: true })
    const renamed = await decode(await terminal.exportPng())
    const legends = [...document.querySelectorAll('.otv-chart-legends')].map(group => {
      const y = group.getBoundingClientRect().top
      return compare(original, renamed, { x: 10, y, width: 100, height: 23 }, header, header).changed
    })
    render()
    const inFlight = terminal.exportPng()
    const title = { x: 8, y: 3, width: 290, height: 30 }
    const metadata = []
    for (const market of [{ exchange: 'OTHER' }, { symbol: 'ETH' }, { interval: '1h' }]) {
      render(market)
      if (state.canUndo || state.canClear) throw Error('Unexpected drawings in ' + JSON.stringify(market))
      metadata.push(compare(original, await decode(await terminal.exportPng()), title).changed)
    }
    const beforeSwitch = compare(original, await decode(await inFlight), title).changed
    render({ first: 170 }) // only one endpoint remains in this rolling window
    const clipped = await decode(await terminal.exportPng())
    terminal.undoDrawing()
    const rolled = compare(clipped, await decode(await terminal.exportPng()),
      { x: 15, y: 45, width: 310, height: 240 }, header, header).changed
    render()
    terminal.setVisibleBars(80)
    const withoutMeasure = await decode(await terminal.exportPng())
    const fill = compare(original, withoutMeasure, { x: 330, y: 123, width: 55, height: 28 }, header, header)
    return { legends, metadata, beforeSwitch, fill, rolled }
  })
  for (const changed of [...diffs.legends, ...diffs.metadata]) assert.ok(changed > 100, 'exported label changed pixels: ' + changed)
  assert.equal(diffs.beforeSwitch, 0, 'in-flight export belongs to the captured market')
  assert.ok(diffs.rolled > 1000, 'the visible part of a measurement survives endpoint eviction')
  assert.ok(diffs.fill.changed / diffs.fill.total > 0.9, 'undo removed the shaded measurement region')
  assert.deepEqual(await page.evaluate(() => stored().map(s => s.type)), ['horizontal', 'trend'])

  await page.evaluate(() => { terminal.setMode('line'); render({ first: 15 }); terminal.setTool('measure') })
  await frame()
  await page.touchscreen.tap(255, 110)
  await page.touchscreen.tap(255, 185)
  await page.touchscreen.tap(440, 150)
  await page.touchscreen.tap(260, 150)
  const touches = await page.evaluate(() => stored().slice(2))
  assert.equal(touches.length, 2)
  assert.ok(touches[0].bars === 0 && touches[0].start.price > touches[0].end.price)
  assert.ok(touches[1].bars < 0 && touches[1].start.price === touches[1].end.price)
  await page.evaluate(() => terminal.clearDrawings())
  await page.reload()
  await mount()
  assert.deepEqual(await page.evaluate(() => state), { canUndo: false, canClear: false })
  const peer = await context.newPage()
  peer.on('pageerror', e => errors.push(e.message))
  await peer.goto(page.url())
  await mount(peer)
  await tool('horizontal')
  await peer.evaluate(() => terminal.setTool('horizontal'))
  await page.mouse.click(240, 130)
  await peer.waitForFunction(() => state.canUndo)
  await peer.evaluate(() => terminal.undoDrawing())
  await page.waitForFunction(() => !state.canUndo)
  await Promise.all([page.mouse.click(180, 100), peer.mouse.click(370, 160)])
  await page.waitForFunction(() => stored().length === 2)
  await page.reload()
  await mount()
  assert.equal(await page.evaluate(() => new Set(stored().map(s => s.id)).size), 2)
  await page.evaluate(() => terminal.clearDrawings())
  await peer.waitForFunction(() => !state.canClear)
  await checkEditing(page, peer, frame, tool)
  await peer.close()
  await checkTouchEditing(page, frame, tool)
  await page.reload()
  await mount()
  await checkShapes(page, mount, frame, tool)
  await page.evaluate(() => terminal.destroy())
  assert.deepEqual(errors, [])
  console.log('Rapid mouse/touch placement, inspection, rolling history, simultaneous tabs, undo and clear passed')
} finally {
  await browser?.close()
  await vite?.close()
  await rm(cacheDir, { recursive: true, force: true })
}

async function checkEditing(page, peer, frame, tool) {
  const toolbar = page.getByRole('toolbar', { name: '画线编辑' })
  const button = name => toolbar.getByRole('button', { name, exact: true })
  const saved = () => page.evaluate(() => stored())
  const center = () => page.evaluate(() => terminal.getViewTime())
  const drag = async (x, y, toX, toY) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(toX, toY, { steps: 8 })
    await page.mouse.up()
    await frame()
  }
  await frame()
  await tool('trend')
  await page.mouse.click(150, 240)
  await page.mouse.click(450, 120)
  await tool('horizontal')
  await page.mouse.click(220, 90)
  await tool('cursor')
  const initial = await saved()
  const time = await center()
  await page.mouse.click(300, 180)
  await frame()
  assert.deepEqual(await page.evaluate(() => inspected), [], 'selecting a line must not inspect a candle')
  assert.ok(await toolbar.isVisible())
  await page.mouse.move(450, 120)
  await page.mouse.down()
  await page.mouse.move(530, 205, { steps: 6 })
  assert.deepEqual(await saved(), initial, 'drag previews never reach other tabs')
  await page.mouse.up()
  await frame()
  const moved = await saved()
  assert.equal(await center(), time, 'dragging a handle must not pan the chart')
  assert.deepEqual(moved[1], initial[1])
  assert.deepEqual(moved[0].start, initial[0].start)
  assert.ok(moved[0].end.price < initial[0].end.price && moved[0].bars > initial[0].bars)
  assert.equal(moved[0].id, initial[0].id)
  await button('撤销').click()
  assert.deepEqual(await saved(), initial)
  await button('重做').click()
  assert.deepEqual(await saved(), moved)
  await page.evaluate(async () => { window.uncolored = await decode(await terminal.exportPng()) })
  await toolbar.getByLabel('画线颜色').fill('#deadbe')
  assert.equal((await saved())[0].color, '#deadbe')
  assert.ok(await page.evaluate(async () => {
    const colored = await decode(await terminal.exportPng())
    const header = colored.height - document.getElementById('host').clientHeight * devicePixelRatio
    return compare(uncolored, colored, { x: 160, y: 200, width: 360, height: 50 }, header, header).changed > 500
  }), 'color changes the exported stroke')
  await button('恢复默认颜色').click()
  assert.deepEqual(await saved(), moved)
  await button('删除选中画线').click()
  assert.deepEqual(await saved(), [initial[1]])
  await page.evaluate(() => terminal.undoDrawing())
  assert.deepEqual(await saved(), moved)
  await button('重做').click()
  assert.deepEqual(await saved(), [initial[1]])
  await page.mouse.click(420, 90)
  await frame()
  await drag(320, 90, 465, 120)
  assert.notEqual(await center(), time, 'panning on a stroke outside its handles still works')
  await page.evaluate(() => terminal.setVisibleBars(80))
  await frame()
  await page.mouse.click(300, 230)
  assert.equal(await toolbar.isVisible(), false)
  assert.equal(await page.evaluate(() => inspected.length), 1)
  await peer.evaluate(() => terminal.setTool('cursor'))
  await peer.mouse.click(350, 90)
  const peerBar = peer.getByRole('toolbar', { name: '画线编辑' })
  await peerBar.waitFor()
  await page.touchscreen.tap(350, 90)
  await toolbar.waitFor()
  await page.keyboard.press('Delete')
  assert.deepEqual(await saved(), [])
  await peerBar.waitFor({ state: 'hidden' })
  await page.evaluate(() => terminal.clearDrawings())
  console.log('Selection, drag, color, undo/redo, pan, inspection and single deletion across tabs passed')
}

async function checkTouchEditing(page, frame, tool) {
  await page.evaluate(() => { render({ plain: true }); terminal.setVisibleBars(80) })
  await frame()
  const saved = () => page.evaluate(() => stored())
  await tool('horizontal')
  await page.touchscreen.tap(410, 540)
  await tool('crosshair')
  const initial = await saved()
  await page.evaluate(async () => { window.clean = await decode(await terminal.exportPng()) })
  await page.touchscreen.tap(230, 540)
  await frame()
  assert.ok(await page.getByRole('toolbar', { name: '画线编辑' }).isVisible())
  assert.equal(await page.evaluate(async () => compare(clean, await decode(await terminal.exportPng()),
    { x: 180, y: 40, width: 460, height: 555 }).changed), 0, 'selection UI stays out of PNG')
  const session = await page.context().newCDPSession(page)
  const touch = (type, ...touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints })
  await touch('touchStart', { x: 410, y: 540 })
  await touch('touchMove', { x: 422, y: 430 })
  await touch('touchEnd')
  await session.detach()
  await frame()
  assert.ok((await saved())[0].start.price > initial[0].start.price, 'floating toolbar must leave the handle draggable')
  await page.evaluate(() => terminal.clearDrawings())
  await tool('measure')
  await page.mouse.click(140, 240)
  await page.mouse.click(490, 140)
  await tool('cursor')
  await page.mouse.click(320, 240)
  await frame()
  const anchor = page.locator('[data-anchor="start"]')
  const before = await anchor.boundingBox()
  await page.mouse.move(500, 200)
  await page.mouse.wheel(0, -140)
  await page.waitForFunction(x => Math.abs(document.querySelector('[data-anchor="start"]').getBoundingClientRect().x - x) > 5, before.x)
  await frame()
  const box = await anchor.boundingBox()
  const [measure] = await saved()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(275, 210, { steps: 4 })
  await page.mouse.up()
  const [updated] = await saved()
  assert.ok(updated.start.time > measure.start.time && updated.bars < measure.bars)
  assert.deepEqual(updated.end, measure.end)
  await page.evaluate(() => terminal.clearDrawings())
  console.log('Touch drag, wheel zoom, measurement editing and clean exports passed')
}

async function checkShapes(page, mount, frame, tool) {
  const cases = [
    { type: 'rectangle', points: [[540, 245], [190, 80]], levels: [80, 245] },
    { type: 'fib', points: [[155, 270], [585, 70]], levels: [70, 117, 146, 170, 194, 227, 270] },
    { type: 'channel', points: [[160, 245], [560, 145], [360, 95]], levels: [195, 95] },
  ]
  // All coordinates below are inside the price pane, excluding its dynamic legend.
  const clip = { x: 90, y: 45, width: 540, height: 245 }
  const capture = () => page.evaluate(async () => { window.before = await decode(await terminal.exportPng()) })
  const diff = levels => page.evaluate(async ({ levels, clip }) => {
    const after = await decode(await terminal.exportPng())
    const header = after.height - document.getElementById('host').clientHeight * devicePixelRatio
    // Check the strokes themselves, not just the translucent fill between them.
    const changed = rect => compare(before, after, rect, header, header, levels ? 45 : 10).changed
    return levels ? levels.map(y => changed({ x: 345, y: y - 6, width: 30, height: 12 }))
      : changed(clip)
  }, { levels, clip })
  const saved = () => page.evaluate(() => stored())
  await page.mouse.move(810, 630)
  await frame()
  for (const { type, points, levels } of cases) {
    await capture()
    await tool(type)
    for (const [x, y] of points.slice(0, -1)) await page.mouse.click(x, y)
    await page.mouse.move(...points.at(-1))
    await frame()
    assert.deepEqual(await saved(), [], type + ' preview is not committed')
    assert.ok((await diff(levels)).every(n => n > 80), type + ' preview draws each expected edge')
    await tool('crosshair')
    await page.mouse.move(810, 630)
    await frame()
    assert.equal(await diff(), 0, type + ' cancel clears the whole preview')

    await tool(type)
    for (const [x, y] of points) await page.mouse.click(x, y)
    await tool('crosshair')
    await page.mouse.move(810, 630)
    await frame()
    const strokes = await saved()
    assert.deepEqual(strokes.map(s => s.type), [type])
    assert.ok((await diff(levels)).every(n => n > 80), type + ' PNG contains every level')
    const pixels = await page.screenshot({ clip })
    await page.reload()
    await mount()
    await frame()
    assert.deepEqual(await saved(), strokes)
    assert.ok(pixels.equals(await page.screenshot({ clip })), type + ' restores at the original coordinates')
    // Hit an edge or interior level, away from the anchors and the diagonal.
    const toolbar = page.getByRole('toolbar', { name: '画线编辑' })
    const hit = { rectangle: [190, 160], fib: [440, 146], channel: [440, 75] }[type]
    await page.mouse.click(...hit)
    await frame()
    assert.ok(await toolbar.isVisible(), type + ' selects by its visible stroke')
    const anchors = page.locator('.otv-drawing-anchor:visible')
    assert.equal(await anchors.count(), points.length)
    const [x, y] = points.at(-1)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 32, y + 36, { steps: 4 })
    await page.mouse.up()
    const key = type === 'channel' ? 'third' : 'end'
    assert.ok((await saved())[0][key].price < strokes[0][key].price)
    await page.keyboard.press('Control+z')
    assert.deepEqual(await saved(), strokes)
    await page.keyboard.press('Escape')
    assert.equal(await toolbar.isVisible(), false)
    await page.mouse.move(810, 630)
    await page.evaluate(() => terminal.zoom(1.3))
    await frame()
    await capture()
    await page.evaluate(() => terminal.undoDrawing())
    await frame()
    assert.ok(await diff() > 1000, type + ' survives zoom and disappears on undo')
    assert.deepEqual(await saved(), [])
    await page.evaluate(() => terminal.setVisibleBars(80))
    await frame()
  }

  for (const { type, points } of cases) {
    await tool(type)
    for (const [x, y] of points) await page.touchscreen.tap(x, y)
  }
  const touches = await saved()
  assert.deepEqual(touches.map(s => s.type), ['rectangle', 'fib', 'channel'])
  assert.ok(touches[0].bars < 0 && touches[1].bars > 0)
  assert.ok(touches[2].thirdBars > 0 && touches[2].thirdBars < touches[2].bars)
  assert.deepEqual(await page.evaluate(() => window.inspected), [])
  await page.evaluate(() => terminal.clearDrawings())
  assert.deepEqual(await saved(), [])

  // Two points on the same candle define a vertical channel. Roll both out of
  // the loaded window, leaving just the third anchor available for projection.
  await tool('channel')
  await page.touchscreen.tap(180, 80)
  await page.touchscreen.tap(180, 265)
  await page.touchscreen.tap(520, 195)
  const [vertical] = await saved()
  assert.equal(vertical.bars, 0)
  await page.evaluate(() => render({ first: 165 }))
  await frame()
  await capture()
  await page.evaluate(() => terminal.undoDrawing())
  await frame()
  assert.ok(await diff() > 1000, 'a lone third anchor still positions the channel across a time gap')
  console.log('Rectangle, Fibonacci and parallel channel previews, PNG, reload, zoom, undo and touch passed')
}
