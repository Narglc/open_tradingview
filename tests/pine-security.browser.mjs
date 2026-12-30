import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function verifySecurity(browser, base, shots) {
  const page = await browser.newPage({ viewport: { width: 1370, height: 870 }, locale: 'zh-CN' })
  page.setDefaultTimeout(8000)
  const start = 1767225600
  const bars = Array.from({ length: 900 }, (_, i) => ({
    time: start + i * 300, open: 100 + i, high: 102 + i, low: 99 + i,
    close: 101 + i, volume: 3, confirm: i === 899 ? '0' : '1',
  }))
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const btn = name => page.getByRole('button', { name, exact: true })
  const modal = page.getByRole('dialog')
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('openchart.workspace.v1')).studies)
  const readout = id => page.locator('[data-study-id="' + id + '"] b').first()
  try {
    await page.routeWebSocket('**/*', () => {})
    await page.route('**/api/market?*', route => route.fulfill({ json: {
      symbol: 'BTC', interval: '5m', exchange: 'OKX', mode: 'snapshot',
      candles: bars, asOf: bars.at(-1).time + 5, quotes: [],
    } }))
    await page.goto(base)
    await page.locator('body[data-ready=true]').waitFor()
    await page.keyboard.press('i')
    await btn('添加 跨周期 EMA').click()
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('openchart.workspace.v1'))
      ?.studies.some(s => s.exampleId === 'htf'))
    await btn('关闭').click()
    const htf = (await saved()).find(s => s.exampleId === 'htf')
    await btn('管理图层').click()
    await modal.getByRole('button', { name: '设置 跨周期 EMA', exact: true }).click()
    const tf = page.getByLabel('参考周期', { exact: true })
    assert.equal(await tf.locator('option:checked').innerText(), '自动')
    await tf.selectOption({ label: '15 分钟' })
    await page.getByLabel('EMA 周期', { exact: true }).fill('1')
    if (shots) await page.screenshot({ path: join(shots, 'htf-settings.png') })
    await btn('应用参数').click()
    await modal.waitFor({ state: 'hidden' })
    // At 02:55, the final 5m bar is still open. The last 15m close is 997, not 1000.
    await readout(htf.id).filter({ hasText: '997' }).waitFor()
    await page.reload()
    await page.locator('body[data-ready=true]').waitFor()
    assert.deepEqual((await saved()).find(s => s.id === htf.id).params, { tf: '15', length: 1 })
    await readout(htf.id).filter({ hasText: '997' }).waitFor()

    await page.keyboard.press('p')
    const code = page.getByLabel('Pine Script 源码', { exact: true })
    const src = '//@version=6\nindicator("上小时收盘", overlay=true)\nplot(request.security(syminfo.tickerid, "60", close[1], lookahead=barmerge.lookahead_on))'
    await code.fill(src.replace('close[1]', 'close'))
    await btn('添加到图表').click()
    await modal.getByRole('alert').filter({ hasText: 'lookahead_on' }).waitFor()
    assert.equal((await saved()).at(-1).id, htf.id)
    await code.fill(src)
    await page.keyboard.press('Control+Enter')
    await modal.waitFor({ state: 'hidden' })
    const study = (await saved()).at(-1)
    assert.equal(study.name, '上小时收盘')
    await readout(study.id).filter({ hasText: '988' }).waitFor()
    // Simulate reopening a workspace on a larger chart than the saved reference.
    await page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem('openchart.workspace.v1'))
      state.interval = '1h'
      localStorage.setItem('openchart.workspace.v1', JSON.stringify(state))
    })
    await page.route('**/api/market?*', route => route.fulfill({ json: {
      symbol: 'BTC', interval: '1h', exchange: 'OKX', mode: 'snapshot',
      candles: bars.map((b,i) => ({ ...b, time: start + i * 3600 })), asOf: start + 899 * 3600 + 5, quotes: [],
    } }))
    await page.reload()
    await page.locator('body[data-ready=true]').waitFor()
    await btn('管理图层').click()
    await modal.getByText(/请求周期不能小于/).waitFor()
    await modal.getByRole('button', { name: '设置 跨周期 EMA', exact: true }).click()
    assert.equal(await tf.inputValue(), '15')
    await tf.selectOption('')
    await btn('应用参数').click()
    await modal.waitFor({ state: 'hidden' })
    await readout(htf.id).filter({ hasText: '996' }).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
