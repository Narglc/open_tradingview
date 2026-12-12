import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'

export async function verifyProfiles(browser, base, shots) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  try {
    page.setDefaultTimeout(7500)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/api/market?**', route => {
      const { symbol, interval } = Object.fromEntries(new URL(route.request().url()).searchParams)
      const candles = Array.from({ length: 300 }, (_, i) => {
        const close = 2000 + 25 * Math.sin(i / 7) + i / 4
        return { open: close - 1, high: close + 3, low: close - 2, close, volume: i + 1,
          time: 1710000000 + i * (interval === '15m' ? 900 : 300) }
      })
      return route.fulfill({ json: { exchange: 'OKX', symbol, interval, mode: 'snapshot', asOf: candles.at(-1).time,
        candles, quotes: [] } })
    })
    const ready = () => page.locator('body[data-ready=true]').waitFor()
    const button = name => page.getByRole('button', { name, exact: true })
    const dialog = page.getByRole('dialog', { name: '工作区管理' })
    const open = () => button('管理工作区').click()
    const switchTo = async name => {
      await button('切换到 ' + name).click()
      await dialog.waitFor({ state: 'hidden' })
      await ready()
    }
    const field = dialog.getByRole('textbox', { name: '工作区名称' })
    await page.goto(base)
    await ready()
    assert.equal(await button('管理工作区').count(), 1)
    await page.keyboard.press('w')
    await field.fill('短线观察')
    await button('复制并切换').click()
    await dialog.waitFor({ state: 'hidden' })
    await ready()
    await button('15 分钟').click()
    await ready()
    await button('指标模板').click()
    await button('应用 短线动量').click()
    await page.locator('#modal[open]').waitFor({ state: 'hidden' })
    await button('多图布局').click()
    await page.getByText('左右双图', { exact: true }).click()
    await button('应用布局').click()
    const avg = page.getByLabel('副图均线')
    await avg.selectOption('ema9')
    await page.reload()
    await ready()
    assert.equal(await avg.inputValue(), 'ema9')
    assert.match(await page.locator('#instrument-meta').innerText(), /15 分钟/)
    assert.match(await page.locator('#chart-host').textContent(), /MACD/)
    await open()
    await button('重命名 短线观察').click()
    await field.fill('日内动量')
    await button('保存名称').click()
    const download = page.waitForEvent('download')
    await button('导出当前工作区').click()
    const data = await readFile(await (await download).path())
    assert.equal(JSON.parse(data).name, '日内动量')
    if (shots) await page.screenshot({ path: join(shots, 'profiles-desktop.png') })
    await switchTo('默认工作区')
    assert.equal(await page.locator('.mc-pane').count(), 0)
    assert.match(await page.locator('#instrument-meta').innerText(), /5 分钟/)
    assert.match(await page.locator('#chart-host').textContent(), /Range Filter/)
    await open()
    await button('移到回收站 日内动量').click()
    await button('回收站').click()
    await button('恢复 日内动量').click()
    await button('我的工作区').click()
    const upload = buffer => dialog.locator('input[type=file]').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer })
    await upload(Buffer.from('{}'))
    await dialog.getByRole('alert').waitFor()
    await upload(data)
    await button('切换到 日内动量 (2)').waitFor()
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 720 })
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth))
      if (shots && width === 390) await page.screenshot({ path: join(shots, 'profiles-mobile.png') })
    }
    await switchTo('日内动量 (2)')
    assert.equal(await avg.inputValue(), 'ema9')
    assert.match(await page.locator('#chart-host').textContent(), /MACD/)
    await open()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await open()
    await button('重命名 日内动量 (2)').click()
    await field.fill('极长工作区名称'.repeat(5))
    await button('保存名称').click()
    await page.keyboard.press('Escape')
    for (const width of [320, 366, 375, 390, 620, 621, 851, 930, 976, 1280]) {
      await page.setViewportSize({ width, height: 750 })
      const overflow = await page.locator('.topbar').evaluate(e => e.scrollWidth - e.clientWidth)
      assert.equal(overflow, 0, 'top bar at ' + width + 'px')
    }
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
