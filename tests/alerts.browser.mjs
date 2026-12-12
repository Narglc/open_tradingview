import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function verifyAlerts(browser, base, shots) {
  const context = await browser.newContext({ viewport: { width: 1380, height: 920 }, locale: 'zh-CN' })
  const start = Date.UTC(2026, 5, 1) / 1000
  const candle = (i, close) => ({
    time: start + 300 * i, open: 99, high: Math.max(99, close), low: 98, close, volume: 25,
  })
  let bars = Array.from({ length: 120 }, (_, i) => candle(i, 99))
  let asOf = bars.at(-1).time + 1
  try {
    context.setDefaultTimeout(9000)
    await context.routeWebSocket('**/*', () => {})
    await context.route('**/api/history?**', route => route.fulfill({ json: {
      symbol: 'BTC', exchange: 'OKX', interval: '5m', hasMore: false,
      candles: Array.from({ length: 90 }, (_, i) => candle(i - 90, 108)),
    } }))
    await context.route('**/api/market?**', route => {
      const snapshot = new URL(route.request().url()).searchParams.get('snapshot') === '1'
      const price = bars.at(-1).close
      return route.fulfill({ json: {
        symbol: 'BTC', exchange: 'OKX', interval: '5m', mode: snapshot ? 'snapshot' : 'live',
        candles: bars, candlesAsOf: asOf, asOf,
        quotes: [{ symbol: 'BTC', price, changePct: 1, high: 110, low: 90, volume: 300 }],
      } })
    })
    await context.addInitScript(origin => {
      if (location.origin !== origin) return
      const key = 'openchart.workspace.v1'
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
        symbol: 'BTC', interval: '5m', studies: [
          { id: 'ma', kind: 'builtin', builtin: 'ma', name: 'MA', visible: true, params: { length: 2 } },
          { id: 'pine', kind: 'pine', name: '试验线', params: {}, visible: true,
            source: '//@version=6\nindicator("试验线", overlay=true)\nplot(close, "收盘线")' },
        ],
      }))
    }, new URL(base).origin)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.clock.install({ time: new Date(asOf * 1000) })
    const entry = page.getByRole('button', { name: '条件提醒', exact: true })
    const dialog = page.getByRole('dialog', { name: '条件提醒', exact: true })
    const button = name => dialog.getByRole('button', { name, exact: true })
    const field = name => dialog.getByLabel(name, { exact: true })
    const ready = async () => {
      await page.waitForSelector('body[data-feed="live"]')
      await entry.click()
      await dialog.getByText('实时行情', { exact: true }).waitFor()
      await dialog.locator('select[name="left"] option').filter({ hasText: '试验线' }).waitFor({ state: 'attached' })
    }
    const tick = async (value, advance = false) => {
      if (advance) bars = [...bars.slice(1), candle(120, value)]
      else bars[bars.length - 1] = candle(119, value)
      asOf = Math.max(asOf + 1, bars.at(-1).time + 1)
      const response = page.waitForResponse(r => r.url().includes('/api/market?'))
      await page.clock.fastForward(8500)
      await response
      if (await dialog.isVisible()) await dialog.locator('[data-alert-price="' + value + '"]').waitFor()
    }
    await page.goto(base)
    await ready()
    const original = await entry.innerHTML()
    await field('阈值').fill('100')
    await button('创建提醒').click()
    await button('创建提醒').click()
    await dialog.getByRole('alert').filter({ hasText: '已存在' }).waitFor()
    await field('监测对象').selectOption({ label: '试验线 · 收盘线' })
    await field('比较对象').selectOption({ label: 'MA (2, close) · SMA' })
    await dialog.getByRole('radio', { name: '收盘确认' }).check()
    await button('创建提醒').click()
    assert.equal(await entry.getAttribute('data-count'), '2')
    assert.equal(await entry.innerHTML(), original)
    assert.equal(await dialog.locator('.alerts-rule').count(), 2)
    if (shots) await page.screenshot({ path: join(shots, 'alerts-desktop.png') })
    await button('触发历史').click()
    assert.equal(await dialog.locator('.alerts-event').count(), 0)
    await button('关闭').click()
    await page.getByRole('button', { name: '加载更早的 K 线', exact: true }).click()
    await page.locator('#history-state').filter({ hasText: '已到可用历史起点' }).waitFor()
    assert.ok(await page.locator('#quote-label').isVisible())
    await tick(101)
    await page.locator('#toast.show').filter({ hasText: '价格 上穿 100' }).waitFor()
    await page.keyboard.press('a')
    await button('触发历史').click()
    assert.equal(await dialog.locator('.alerts-event').count(), 1)
    await tick(99)
    await tick(103)
    assert.equal(await dialog.locator('.alerts-event').count(), 1)
    await page.reload()
    await ready()
    await button('触发历史').click()
    await tick(99)
    await tick(104)
    assert.equal(await dialog.locator('.alerts-event').count(), 1)
    await tick(105, true)
    const history = dialog.locator('.alerts-event')
    assert.equal(await history.count(), 2)
    assert.match(await history.first().innerText(), /试验线.*上穿.*MA/)
    await button('提醒列表').click()
    await button('暂停').first().click()
    assert.equal(await entry.getAttribute('data-count'), '1')
    await page.setViewportSize({ width: 375, height: 740 })
    assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().width <= innerWidth))
    if (shots) await page.screenshot({ path: join(shots, 'alerts-mobile.png') })
    await button('恢复').click()
    await button('删除').first().click()
    assert.equal(await entry.getAttribute('data-count'), '1')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await page.reload()
    await ready()
    assert.equal(await dialog.locator('.alerts-rule').count(), 1)
    await button('触发历史').click()
    assert.equal(await history.count(), 2)
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
