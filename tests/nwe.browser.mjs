import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function verifyNWE(browser, base, shots) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 920 }, locale: 'zh-CN' })
  p.setDefaultTimeout(6000)
  const errors = []
  p.on('pageerror', e => errors.push(e.message))
  const label = 'Nadaraya-Watson Envelope [LUX]'
  const dialog = p.getByRole('dialog')
  const button = name => dialog.getByRole('button', { name, exact: true })
  const shot = name => shots && p.screenshot({ path: join(shots, 'nwe-' + name + '.png') })
  const saved = () => p.evaluate(() => JSON.parse(localStorage.getItem('openchart.workspace.v1')).studies.at(-1))
  const legend = p.locator('.otv-chart-legend').filter({ hasText: 'Nadaraya' })
  const frame = { exchange: 'OKX', symbol: 'BTC', interval: '5m' }
  const candles = Array.from({length: 2100}, (_, i) => {
    const price = 100 + 3 * Math.sin(i / 6)
    return { time: 1767225600 + i * 300, open: price, close: price + 1, high: price + 1, low: price, volume: 3 }
  })
  try {
    await p.routeWebSocket('**/*', () => {})
    await p.route('**/api/market?*', route => route.fulfill({ json: {
      ...frame, candles: candles.slice(-900), asOf: candles.at(-1).time, mode: 'snapshot', quotes: [],
    } }))
    await p.route('**/api/history?*', route => {
      const end = Number(new URL(route.request().url()).searchParams.get('before'))
      return route.fulfill({ json: { ...frame, hasMore: true, candles: candles.filter(c => c.time < end).slice(-300) } })
    })
    await p.goto(base)
    await p.locator('body[data-ready=true]').waitFor()
    await p.keyboard.press('i')
    await dialog.getByRole('searchbox').fill('NWE')
    await button('预览 ' + label).click()
    const preview = dialog.getByRole('img', { name: label + ' 指标预览', exact: true })
    await preview.waitFor()
    const toggle = dialog.getByRole('checkbox', { name: /重绘平滑/ })
    assert.ok(await toggle.isChecked())
    await shot('preview')
    await dialog.getByLabel('带宽 Bandwidth').fill('5.5')
    await dialog.getByLabel('数据源 Source').selectOption('hl2')
    await toggle.uncheck()
    await preview.getByText('非重绘', { exact: true }).waitFor()
    const expected = await preview.locator('.ic-legend b').allTextContents()
    assert.ok(expected.length === 2 && !expected.includes('—'))
    await button('添加到图表').click()
    await button('已添加').filter({ hasText: '5' }).waitFor()
    await button('关闭').click()
    await legend.getByText('非重绘', { exact: true }).waitFor()
    assert.equal((await saved()).params.bandwidth, 5.5)
    assert.equal((await saved()).params.source, 'hl2')
    assert.equal((await saved()).params.repaint, false)
    await p.reload()
    await legend.getByText('非重绘', { exact: true }).waitFor()
    // The compact quote preview rounds BTC to cents, the legend uses significant digits.
    const actual = await legend.locator('.otv-chart-values b').allTextContents()
    assert.deepEqual(actual.map(x => Number(x).toFixed(2)), expected)
    await legend.getByRole('button', { name: '设置 ' + label }).click()
    await toggle.check()
    await button('应用参数').click()
    await legend.getByText('重绘', { exact: true }).waitFor()
    assert.equal((await saved()).params.repaint, true)
    await shot('chart')
    await p.setViewportSize({ width: 320, height: 680 })
    await p.keyboard.press('i')
    await dialog.getByRole('searchbox').fill('LuxAlgo')
    await button('预览 ' + label).click()
    await preview.waitFor()
    assert.ok(await dialog.locator('.ic-detail').evaluate(d => d.scrollWidth <= d.clientWidth + 1))
    await shot('phone')
    assert.deepEqual(errors, [])
  } finally {
    await p.close()
  }
}
