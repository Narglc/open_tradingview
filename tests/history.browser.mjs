import assert from 'node:assert/strict'

const step = 300
const pageSize = 300
const start = Date.parse('2026-06-01T00:00:00Z') / 1000
const iso = time => new Date(time * 1000).toISOString()
const query = request => new URL(request.url()).searchParams

function candles(basePrice) {
  return Array.from({ length: 2401 }, (_, i) => {
    const close = basePrice + i
    return { time: start + i * step, open: close - 1, high: close + 2, low: close - 2, close, volume: 50 + i }
  })
}

export async function verifyHistory(browser, base) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 940 }, locale: 'zh-CN', timezoneId: 'Asia/Singapore', serviceWorkers: 'block',
  })
  const tick = Promise.withResolvers()
  let historyGate
  let failNextPage = false
  try {
    context.setDefaultTimeout(6000)
    const origin = new URL(base).origin
    const data = { BTC: candles(60000), ETH: candles(2000) }
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.clock.setFixedTime((data.BTC.at(-1).time + 60) * 1000)
    await context.routeWebSocket('**/*', () => {})
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const { symbol, interval, snapshot, before } = Object.fromEntries(url.searchParams)
      if (request.method() !== 'GET' || !Object.hasOwn(data, symbol) || !['5m', '15m'].includes(interval)) return route.abort()
      const series = interval === '15m' ? data[symbol].filter(bar => bar.time % 900 === 0) : data[symbol]
      const market = { symbol, interval, exchange: 'OKX' }
      if (url.pathname === '/api/market' && ['0', '1'].includes(snapshot)) {
        if (symbol === 'BTC' && snapshot === '0') await tick.promise
        const end = series.length - Number(snapshot)
        const bars = series.slice(end - pageSize, end)
        const last = bars.at(-1)
        const quotes = [{ symbol, price: last.close, changePct: 1, low: last.low, high: last.high, volume: last.volume }]
        const mode = snapshot === '1' ? 'snapshot' : 'live'
        return route.fulfill({ json: { ...market, mode, asOf: last.time, quotes, candles: bars } })
      }
      if (url.pathname === '/api/history' && /^\d+$/.test(before) && Number.isSafeInteger(Number(before))) {
        if (failNextPage) {
          failNextPage = false
          return route.fulfill({ status: 503, json: { error: '历史行情暂不可用' } })
        }
        await historyGate?.promise
        const older = series.filter(bar => bar.time < Number(before))
        return route.fulfill({ json: { ...market, candles: older.slice(-pageSize), hasMore: older.length > pageSize } })
      }
      return route.abort()
    })

    const button = name => page.getByRole('button', { name, exact: true })
    const older = button('加载更早的 K 线')
    const panel = page.getByRole('tabpanel', { name: '数据窗口' })
    const plot = page.locator('#chart-host canvas:visible').first()
    async function checkBar(symbol, bar, mode) {
      await page.getByRole('tab', { name: '数据窗口' }).hover()
      await panel.getByRole('heading', { name: symbol + '/USDT', exact: true }).waitFor()
      await panel.locator(`[data-mode="${mode}"] time[datetime="${iso(bar.time)}"]`).waitFor()
      const number = async cell => {
        await cell.waitFor()
        return Number((await cell.textContent()).replaceAll(',', ''))
      }
      assert.equal(await number(panel.locator('[data-field="close"]')), bar.close, 'inspected close')
      assert.equal(await number(page.locator('#ohlc b').last()), bar.close, 'main chart close after leaving the plot')
      const basis = panel.getByRole('group', { name: /^BOLL\b/ }).locator('dd').first()
      const legend = page.locator('.otv-chart-legend').filter({ hasText: /^BOLL\b/ })
      assert.equal(await number(basis), bar.close - 9.5, '20-bar SMA of the fixture closes')
      assert.equal(await number(legend.locator('b').first()), bar.close - 9.5, 'BOLL legend after leaving the plot')
    }
    async function move(fraction, steps = 1) {
      const { x, y, width, height } = await plot.boundingBox()
      await page.mouse.move(x + width * fraction, y + height * 0.55, { steps })
      // Let the canvas apply the range and publish this pointer's crosshair reading.
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    }
    async function timeAt(fraction) {
      await move(fraction)
      return Date.parse(await panel.locator('[data-mode="hover"] time').getAttribute('datetime')) / 1000
    }
    async function span() {
      const left = await timeAt(0.3)
      return await timeAt(0.7) - left
    }
    const historyURL = url => url.origin === origin && url.pathname === '/api/history'
    async function requestBy(action) {
      const [request] = await Promise.all([page.waitForRequest(r => historyURL(new URL(r.url()))), action()])
      return request
    }
    function holdRequest(action) {
      historyGate = Promise.withResolvers()
      return requestBy(action)
    }
    async function releaseHistory(request) {
      historyGate.resolve()
      const response = await request.response()
      if (response) await response.finished() // Esc or a market switch can abort the fetch.
    }
    async function pageAtEdge(preset, from, to) {
      await button(preset).click()
      const request = await holdRequest(async () => {
        await move(from)
        await page.mouse.down()
        await move(to, 8)
        await page.mouse.up()
      })
      const anchor = await timeAt(0.5)
      await older.hover()
      await releaseHistory(request)
      await older.and(page.locator(':enabled')).waitFor()
      assert.equal(await timeAt(0.5), anchor, 'paging at the edge preserves the visible candle')
      return request
    }

    await page.goto(base)
    await checkBar('BTC', data.BTC.at(-2), 'latest')
    const targetIndex = 800
    const target = data.BTC[targetIndex]
    const dialog = page.getByRole('dialog', { name: '定位到日期' })
    async function submitDate(time) {
      await button('定位到日期').click()
      const field = dialog.getByLabel('日期和时间（UTC）', { exact: true })
      assert.equal(await field.getAttribute('type'), 'datetime-local')
      await field.fill(iso(time).slice(0, 16))
      await dialog.getByRole('button', { name: '定位', exact: true }).click()
    }
    const jump = await requestBy(() => submitDate(target.time))
    await dialog.waitFor({ state: 'hidden' })
    await checkBar('BTC', target, 'manual')
    const pin = page.locator('.otv-chart-pin')
    await pin.locator('time[datetime="' + iso(target.time) + '"]').waitFor()
    const pinCenter = async () => (await pin.boundingBox()).x
    const box = await plot.boundingBox()
    assert.ok(Math.abs(await pinCenter() - (box.x + box.width / 2)) < 10, 'guide marks the selected candle')
    const historicalCenter = await timeAt(0.5)
    await older.hover()
    tick.resolve()
    const latest = data.BTC.at(-1)
    const price = latest.close.toLocaleString('en-US', { minimumFractionDigits: 2 })
    await page.locator('#heading-price').filter({ hasText: price }).waitFor()
    await checkBar('BTC', target, 'manual')
    assert.equal(await timeAt(0.5), historicalCenter, 'live quote update preserves the historical viewport')

    failNextPage = true
    const unavailable = await requestBy(() => button('15 分钟').click())
    assert.equal((await unavailable.response()).status(), 503)
    await older.and(page.locator(':enabled')).waitFor()
    assert.equal(await button('5 分钟').getAttribute('aria-pressed'), 'true')
    await checkBar('BTC', target, 'manual')
    await button('15 分钟').click()
    const quarter = Math.floor(target.time / 900) * 900
    await panel.locator(`[data-mode="manual"] time[datetime="${iso(quarter)}"]`).waitFor()
    assert.equal(await button('15 分钟').getAttribute('aria-pressed'), 'true')
    assert.ok(Math.abs(await timeAt(0.5) - quarter) <= 900, 'new timeframe centers the chosen candle')
    await button('5 分钟').click()
    await checkBar('BTC', target, 'manual')
    assert.equal(await button('5 分钟').getAttribute('aria-pressed'), 'true')

    const cancelled = await holdRequest(() => submitDate(data.BTC[1500].time))
    assert.ok(await dialog.isVisible(), 'the date dialog stays open while history is pending')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await checkBar('BTC', target, 'manual')
    const previousX = await pinCenter()
    await panel.getByRole('button', { name: '前一根', exact: true }).click()
    const pinned = data.BTC[targetIndex - 1]
    await checkBar('BTC', pinned, 'manual')
    await pin.locator('time[datetime="' + iso(pinned.time) + '"]').waitFor()
    assert.ok(await pinCenter() < previousX, 'guide follows the inspector one bar left')
    const pinnedCenter = await timeAt(0.5)
    await older.hover()
    await releaseHistory(cancelled)
    await older.and(page.locator(':enabled')).waitFor()
    assert.equal(await timeAt(0.5), pinnedCenter, 'a cancelled date jump preserves the viewport')
    await checkBar('BTC', pinned, 'manual')

    const original = await span()
    await button('放大时间轴').click()
    const zoomed = await span()
    assert.ok(zoomed > 0 && zoomed < original, `zoom in changed the sampled span from ${original} to ${zoomed}s`)
    await button('缩小时间轴').click()
    const expanded = await span()
    assert.ok(expanded > zoomed, `zoom out changed the sampled span from ${zoomed} to ${expanded}s`)

    const initialPage = await (await jump.response()).json()
    const forward = await pageAtEdge('100 根', 0.65, 0.42)
    const nextPage = await (await forward.response()).json()
    const nextTime = initialPage.candles.at(-1).time + step
    assert.ok(nextPage.candles.some(bar => bar.time === nextTime),
      `forward page before ${query(forward).get('before')} must contain ${iso(nextTime)}`)
    await panel.getByRole('button', { name: '回到历史窗口末根', exact: true }).click()
    await checkBar('BTC', nextPage.candles.at(-1), 'latest')
    const activePresets = page.locator('.range-presets button.active')
    await button('全部').click()
    assert.deepEqual(await activePresets.allTextContents(), ['全部'])
    await button('回到实时行情').click()
    await checkBar('BTC', latest, 'latest')
    assert.ok(await pin.isHidden(), 'no guide when following live candles')
    assert.equal(await activePresets.count(), 0, 'returning live clears the selected bar count')
    const firstLive = data.BTC.at(-pageSize)
    assert.ok(await timeAt(0.5) >= firstLive.time, 'main plot returned to the live window')

    failNextPage = true
    const failed = await requestBy(() => older.click())
    assert.equal((await failed.response()).status(), 503)
    await button('重试').waitFor()
    await checkBar('BTC', latest, 'latest')
    const retry = await requestBy(() => button('重试').click())
    assert.equal(query(failed).get('before'), String(firstLive.time))
    assert.equal(query(retry).get('before'), query(failed).get('before'))
    await checkBar('BTC', firstLive, 'manual')
    assert.ok(Math.abs(await timeAt(0.5) - firstLive.time) <= step, 'manual prepend centers the old first candle')
    const backward = await pageAtEdge('全部', 0.35, 0.58)
    assert.equal(query(backward).get('before'), String(firstLive.time - pageSize * step))

    const late = await holdRequest(() => older.click())
    assert.equal(query(late).get('symbol'), 'BTC')
    await button('查看 ETH 行情').click()
    await checkBar('ETH', data.ETH.at(-1), 'latest')
    await releaseHistory(late)
    await checkBar('ETH', data.ETH.at(-1), 'latest')
    const eth = await requestBy(() => older.click())
    const firstEth = data.ETH.at(-pageSize)
    assert.equal(query(eth).get('symbol'), 'ETH')
    assert.equal(query(eth).get('before'), String(firstEth.time), 'late BTC page did not change the ETH cursor')
    await checkBar('ETH', firstEth, 'manual')
    const selected = await timeAt(0.35)
    await page.mouse.down()
    await page.mouse.up()
    await checkBar('ETH', data.ETH.find(bar => bar.time === selected), 'manual')
    await button('管理图层').click()
    await page.getByRole('dialog').getByRole('button', { name: '设置 BOLL', exact: true }).click()
    await page.getByLabel('周期', { exact: true }).fill('300')
    await button('应用参数').click()
    const longTarget = data.ETH[targetIndex]
    await submitDate(longTarget.time)
    await panel.locator(`[data-mode="manual"] time[datetime="${iso(longTarget.time)}"]`).waitFor()
    const mean = longTarget.close - 149.5
    await panel.getByRole('group', { name: /^BOLL/ }).locator(`dd[title="${mean}"]`).waitFor()
    assert.ok(Math.abs(await timeAt(0.5) - longTarget.time) <= step, 'warm-up keeps the date centered')
    assert.deepEqual(errors, [])
  } finally {
    tick.resolve()
    historyGate?.resolve()
    await context.close()
  }
}
