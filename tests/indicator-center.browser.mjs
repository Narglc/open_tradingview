import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function verifyIndicatorCenter(browser, base, shots) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', hasTouch: true })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const dialog = page.getByRole('dialog')
  const button = name => dialog.getByRole('button', { name, exact: true })
  const open = () => page.getByRole('button', { name: '指标', exact: true }).click()
  const search = dialog.getByRole('searchbox')
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('openchart.workspace.v1')).studies)
  const preview = name => dialog.getByRole('img', { name: name + ' 指标预览', exact: true })
  const shot = name => shots && page.screenshot({ path: join(shots, name + '.png') })
  const start = 1767225600
  const candles = Array.from({ length: 900 }, (_, i) => {
    const close = 82000 + 180 * Math.sin(i / 8) + 62 * Math.cos(i / 3) + 35 * Math.sin(i * 2) + i
    const open = close + 40 * Math.cos(i * 1.2)
    return { time: start + i * 300, open, high: Math.max(open, close) + 20,
      low: Math.min(open, close) - 15, close, volume: 40 + i % 27 }
  })
  const market = { symbol: 'BTC', interval: '5m', exchange: 'OKX' }
  try {
    await page.routeWebSocket('**/*', () => {})
    await page.route('**/api/market?*', route => route.fulfill({ json: {
      ...market, mode: 'snapshot', candles, asOf: candles.at(-1).time + 5, quotes: [],
    } }))
    await page.route('**/api/history?*', route => {
      const before = Number(new URL(route.request().url()).searchParams.get('before'))
      const older = candles.slice(0, 300).map((bar, i) => ({
        ...bar, time: before - (300 - i) * 300, open: 40000 + i, close: 40001 + i, low: 39999 + i, high: 40002 + i,
      }))
      return route.fulfill({ json: { ...market, hasMore: false, candles: older } })
    })
    await page.goto(base)
    await page.locator('body[data-ready=true]').waitFor()
    await open()
    await button('预览 BOLL').click()
    await preview('BOLL').waitFor()
    await shot('indicator-center')
    await button('动量').click()
    assert.equal(await button('添加 BOLL').count(), 0)
    await search.fill('超买')
    await button('收藏 RSI').click()
    await preview('RSI').waitFor()
    await button('长周期').click()
    const period = dialog.getByLabel('周期', { exact: true })
    assert.equal(await period.inputValue(), '21')
    await period.fill('0')
    assert.ok(await button('添加到图表').isDisabled())
    await period.fill('18')
    await button('添加到图表').click()
    await button('已添加').filter({ hasText: '5' }).waitFor()
    const instances = (await saved()).filter(s => s.builtin === 'rsi')
    assert.deepEqual(instances.map(s => s.params.length), [undefined, 18])
    await button('已添加').click()
    await dialog.locator('.applied-row').filter({ hasText: 'RSI (18)' }).waitFor()
    await button('指标库').click()
    await search.fill('')
    await button('Pine').click()
    await button('预览 QQE MOD').click()
    await preview('QQE MOD').waitFor()
    await shot('indicator-center-pine')
    await button('关闭').click()

    await page.reload()
    await page.locator('body[data-ready=true]').waitFor()
    await open()
    await button('收藏').click()
    await button('取消收藏 RSI').waitFor()
    await button('最近使用').click()
    assert.equal(await button('添加 QQE MOD').count(), 0)
    await button('添加 RSI').waitFor()
    await button('关闭').click()

    await page.keyboard.press('g')
    await dialog.getByLabel('日期和时间（UTC）').fill('2025-10-06T00:00')
    await button('定位').click()
    await dialog.waitFor({ state: 'hidden' })
    await open()
    await button('预览 MA').click()
    await period.fill('200')
    await preview('MA').waitFor()
    // The last 200 historical closes are 40101..40300. No live candle belongs here.
    await dialog.getByText('40,200.50', { exact: true }).waitFor()
    await shot('indicator-center-history')
    await button('关闭').click()
    await page.getByRole('button', { name: '回到实时行情', exact: true }).click()

    await page.setViewportSize({ width: 320, height: 620 })
    await open()
    await shot('indicator-center-mobile-list')
    await button('预览 MACD').tap()
    await preview('MACD').waitFor()
    await shot('indicator-center-mobile')
    assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth && d.getBoundingClientRect().right <= innerWidth))
    await button('短周期').tap()
    await button('添加到图表').tap()
    await button('已添加').filter({ hasText: '6' }).waitFor()
    assert.deepEqual((await saved()).at(-1).params, { fastLength: 6, slowLength: 13, signalLength: 5 })
    await button('返回指标列表').tap()
    await button('添加 EMA').tap()
    await button('已添加').filter({ hasText: '7' }).waitFor()
    assert.equal((await saved()).at(-1).builtin, 'ema')
    await button('打开 Pine 编辑器').tap()
    await page.getByLabel('Pine Script 源码', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
