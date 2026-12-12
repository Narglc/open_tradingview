import assert from 'node:assert/strict'
import { join } from 'node:path'

const midnight = 1780272000 // 2026-06-01 UTC
const btc = { symbol: 'BTC', interval: '5m', first: 1779408000, last: 1780271700, count: 2592, missing: 288 }
const eth = { symbol: 'ETH', interval: '15m', first: 1777593600, last: 1778456700, count: 960, missing: 0 }
const sol = { symbol: 'SOL', interval: '1h', first: 1779548400, last: 1780268400, count: 101, missing: 100 }
const ranges = [
  { first: 1780012800, last: btc.last, count: 864 },
  { first: btc.first, last: 1779926100, count: 1728 },
]

function candles(before, step) {
  return Array.from({ length: 300 }, (_, i) => ({
    time: before - (300 - i) * step, open: 12, high: 14, low: 10, close: 13, volume: 25,
  }))
}

export async function verifyCache(browser, base, shots) {
  const context = await browser.newContext({
    viewport: { width: 1360, height: 860 }, timezoneId: 'Asia/Singapore', locale: 'zh-CN', serviceWorkers: 'block',
  })
  let gate, detailGate
  try {
    context.setDefaultTimeout(6000)
    const page = await context.newPage()
    const errors = [], requests = []
    page.on('pageerror', err => errors.push(err.message))
    await page.clock.setFixedTime((midnight + 120) * 1000)
    const origin = new URL(base).origin
    let enabled = true, markets = [sol, eth, btc], mode = '', failOverview = false, failDetail = false
    await context.routeWebSocket('**/*', () => {})
    await context.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      if (request.method() !== 'GET') return route.abort()
      const params = Object.fromEntries(url.searchParams)
      const { symbol, interval, before } = params
      const reject = error => route.fulfill({ status: 503, json: { error } })
      if (url.pathname === '/api/cache') {
        if (!url.search) {
          if (failOverview) return reject('读取缓存失败')
          return route.fulfill({ json: { enabled, bytes: markets.length ? 1572864 : 0, markets } })
        }
        const row = markets.find(m => m.symbol === symbol && m.interval === interval)
        if (failDetail) return reject('连续段查询失败')
        if (symbol === 'ETH') await detailGate?.promise
        if (row === sol) {
          const segments = Array.from({ length: 100 }, (_, i) => {
            const first = sol.last - i * 7200
            return { first, last: first, count: 1 }
          })
          return route.fulfill({ json: { enabled, symbol, interval, segments, truncated: true } })
        }
        const segments = !row ? [] : row === btc ? ranges : [{ first: row.first, last: row.last, count: row.count }]
        return route.fulfill({ json: { enabled, symbol, interval, segments, truncated: false } })
      }
      const step = { '5m': 300, '15m': 900, '1h': 3600 }[interval]
      const market = { symbol, interval, exchange: 'OKX' }
      if (url.pathname === '/api/market') {
        return route.fulfill({ json: { ...market, mode: 'snapshot', asOf: midnight,
          candles: candles(midnight + step, step), quotes: [] } })
      }
      if (url.pathname !== '/api/history') return route.abort()
      requests.push(params)
      const bars = candles(Number(before), step)
      if (mode === 'error') return reject('历史服务繁忙')
      if (mode === 'gap') bars.splice(100, 1)
      if (mode === 'empty') return route.fulfill({ json: { ...market, candles: [], hasMore: false } })
      if (mode === 'fill') markets = [{ ...btc, count: 2880, missing: 0 }, eth, sol]
      const local = (mode === 'fill' && requests.length > 1) || !!params.at
      await gate?.promise
      const result = params.at ? bars.filter(bar => bar.time >= Number(params.at)) : bars
      return route.fulfill({ json: { ...market, candles: result, hasMore: true, ...(local && { local }) } })
    })

    const entry = page.getByRole('button', { name: '历史缓存', exact: true })
    const dialog = page.getByRole('dialog', { name: '历史缓存', exact: true })
    const button = name => dialog.getByRole('button', { name, exact: true })
    const date = dialog.getByLabel('定位与补齐时间（UTC）', { exact: true })
    const pages = dialog.getByLabel('补齐页数')
    const fill = button('向前补齐')
    const refresh = button('刷新')
    const jump = button('跳转主图')
    const see = text => dialog.getByText(text).first().waitFor()
    const ready = () => fill.and(page.locator(':enabled')).waitFor()
    const fits = async width => {
      await page.setViewportSize({ width, height: 780 })
      const fitsViewport = await dialog.evaluate(d => {
        const box = d.getBoundingClientRect()
        return box.right <= innerWidth && box.bottom <= innerHeight &&
          [d, ...d.querySelectorAll('div, section, fieldset')].every(n => n.scrollWidth <= n.clientWidth)
      })
      assert.ok(fitsViewport, 'cache dialog fits ' + width + 'px')
    }
    await page.goto(base)
    await page.locator('body[data-ready=true]').waitFor()
    await entry.click()
    assert.ok(await dialog.isVisible(), 'the shared toolbar entry opens its own cache dialog')
    await see('1.5 MiB')
    await see('2,592 根')
    await see('3,653 根')
    assert.equal(await dialog.locator('.cache-row').first().getAttribute('aria-label'), 'BTCUSDT 5m')
    await see('缺 288 根')
    await see('2026-05-27 23:55')
    assert.equal(await button('BTCUSDT 5m').getAttribute('aria-pressed'), 'true')
    assert.equal(await pages.locator('option').count(), 5)
    if (shots) await page.screenshot({ path: join(shots, 'cache-desktop.png') })
    await button('7 天前').click()
    assert.equal(await date.inputValue(), '2026-05-25T00:02')
    await button('最近收盘').click()
    assert.equal(await date.inputValue(), '2026-05-31T23:55')
    await button('2026-05-22 00:00').click()
    assert.equal(await date.inputValue(), '2026-05-22T00:00')
    await button('选择缺口末根').click()
    assert.equal(await date.inputValue(), '2026-05-28T23:55')
    await pages.selectOption('5')
    await see(/最多 1,500 根.*2026-05-23 19:00.*2026-05-28 23:55/)
    assert.deepEqual(requests, [], 'choosing dates never issues history requests')

    mode = 'fill'
    await fill.click()
    await see(/返回 1,500 根.*本地命中 4 页/)
    await see('2,880 根')
    await ready()
    assert.deepEqual(requests, [1780012800, 1779922800, 1779832800, 1779742800, 1779652800].map(before =>
      ({ symbol: 'BTC', interval: '5m', before: String(before) })))
    assert.doesNotMatch(await dialog.innerText(), /已写入|缺 288 根/)

    for (const [scenario, expected] of [['gap', '缺口'], ['error', '历史服务繁忙'], ['empty', '没有更早']]) {
      mode = scenario
      const previous = requests.length
      await fill.click()
      await dialog.getByRole('status').filter({ hasText: expected }).waitFor()
      await ready()
      assert.equal(requests.length, previous + 1, scenario + ' stops paging')
    }
    mode = ''
    gate = Promise.withResolvers()
    const count = requests.length
    const pending = page.waitForRequest('**/api/history?*')
    await fill.click()
    await pending
    assert.ok(await jump.isDisabled())
    assert.ok(await refresh.isDisabled())
    await button('取消补齐').click()
    await see('已取消')
    gate.resolve()
    await ready()
    assert.equal(requests.length, count + 1)
    await page.setViewportSize({ width: 320, height: 640 })
    await fill.scrollIntoViewIfNeeded()
    assert.ok(await fill.evaluate(b => {
      const box = b.getBoundingClientRect()
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === b
    }), 'status messages must not cover the mobile backfill button')
    await page.setViewportSize({ width: 1360, height: 860 })
    await button('SOLUSDT 1h').click()
    await see('仅显示最近 100 段')
    assert.ok(await dialog.getByRole('status').isHidden(), 'market changes clear the previous backfill result')
    assert.equal(await dialog.getByRole('button', { name: /^2026-/ }).count(), 100)
    await fits(320)
    await button('BTCUSDT 5m').click()
    await see('2026-05-31 23:55')

    markets = []
    enabled = false
    await refresh.click()
    await see('未启用')
    assert.ok(await fill.isDisabled())
    enabled = true
    await refresh.click()
    await see('暂无缓存')
    await ready()
    await date.fill('2026-06-02T00:00')
    assert.ok(await fill.isDisabled())
    assert.ok(await jump.isDisabled())
    await button('1 天前').click()
    await ready()
    await dialog.getByLabel('交易对', { exact: true }).selectOption('ETH')
    await dialog.getByLabel('缓存周期', { exact: true }).selectOption('15m')
    await pages.selectOption('1')
    await date.fill('2026-05-01T00:08')
    await fill.click()
    await see('返回 300 根')
    assert.deepEqual(requests.at(-1), { symbol: 'ETH', interval: '15m', before: '1777594500' })
    await dialog.getByLabel('交易对', { exact: true }).selectOption('BTC')
    await dialog.getByLabel('缓存周期', { exact: true }).selectOption('5m')
    failOverview = true
    await refresh.click()
    await see('读取缓存失败')
    assert.ok(await fill.isDisabled())
    failOverview = false
    failDetail = true
    markets = [btc, eth]
    await refresh.click()
    await see('连续段查询失败')
    failDetail = false
    await refresh.click()
    await see('2026-05-27 23:55')

    detailGate = Promise.withResolvers()
    const slow = page.waitForRequest(r => new URL(r.url()).pathname === '/api/cache' && r.url().includes('ETH'))
    await button('ETHUSDT 15m').click()
    await slow
    await button('BTCUSDT 5m').click()
    await see('2026-05-27 23:55')
    detailGate.resolve()
    for (const width of [720, 390, 320]) {
      await fits(width)
      if (shots && width === 390) await page.screenshot({ path: join(shots, 'cache-mobile.png') })
    }
    await see('2026-05-27 23:55')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await entry.click()
    await see('2026-05-27 23:55')
    await button('关闭').click()
    await page.setViewportSize({ width: 1360, height: 860 })
    await page.keyboard.press('c')
    await button('2026-05-22 00:00').click()
    gate = Promise.withResolvers()
    const locating = page.waitForRequest('**/api/history?*')
    await jump.click()
    const request = await locating
    assert.ok(await dialog.isVisible())
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    gate.resolve()
    assert.equal(await request.response(), null, 'closing cancels the chart lookup before the history arrives')
    assert.equal(await page.locator('.otv-chart-pin:visible').count(), 0)
    await entry.click()
    await button('ETHUSDT 15m').click()
    await button('2026-05-01 00:00').click()
    assert.equal(await date.inputValue(), '2026-05-01T00:00')
    mode = 'error'
    await jump.click()
    await see(/503|历史服务繁忙/)
    assert.ok(await dialog.isVisible())
    mode = ''
    await jump.click()
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('.otv-chart-pin time[datetime="2026-05-01T00:00:00.000Z"]').waitFor()
    await page.locator('#history-local').waitFor()
    assert.equal(requests.at(-1).symbol, 'ETH')
    assert.equal(requests.at(-1).interval, '15m')
    assert.deepEqual(errors, [])
  } finally {
    gate?.resolve()
    detailGate?.resolve()
    await context.close()
  }
}
