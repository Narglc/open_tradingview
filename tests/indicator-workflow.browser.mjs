import assert from 'node:assert/strict'
import { join } from 'node:path'

export async function verifyIndicatorWorkflow(browser, base, shots) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  page.setDefaultTimeout(9000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const button = name => page.getByRole('button', { name, exact: true })
  const field = name => page.getByLabel(name, { exact: true })
  const dialog = page.getByRole('dialog')
  const ready = () => page.waitForSelector('body[data-ready=true]')
  const code = field('Pine Script 源码')
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('openchart.workspace.v1')).studies)
  const openSettings = async name => {
    await button('管理图层').click()
    await dialog.getByRole('button', { name: '设置 ' + name, exact: true }).click()
  }
  const apply = async () => {
    await button('应用参数').click()
    await dialog.waitFor({ state: 'hidden' })
  }
  try {
    await page.goto(base)
    await ready()
    await button('指标').click()
    await button('添加 MA').click()
    await button('添加 EMA').click()
    await button('关闭').click()
    await openSettings('EMA')
    await field('周期').fill('26')
    await page.getByText('线条与颜色', { exact: true }).click()
    await field('EMA 颜色').fill('#ea73da')
    await field('EMA 线宽').selectOption('3')
    if (shots) await page.screenshot({ path: join(shots, 'ema-settings.png') })
    await apply()
    await page.reload()
    await ready()
    const ema = (await saved()).find(s => s.builtin === 'ema')
    assert.equal(ema.params.length, 26)
    assert.deepEqual(ema.plotStyles, [{ color: '#ea73da', width: 3 }])
    const legend = page.locator(`[data-study-id="${ema.id}"] b`)
    assert.equal(await legend.evaluate(n => n.style.color), 'rgb(234, 115, 218)')
    await button('管理图层').click()
    const row = dialog.locator('.applied-row').filter({ hasText: 'EMA (26, close)' })
    await row.getByRole('button', { name: '设置 EMA', exact: true }).click()
    await button('恢复默认').click()
    await apply()
    assert.equal((await saved()).find(s => s.id === ema.id).plotStyles, undefined)
    assert.notEqual(await legend.evaluate(n => n.style.color), 'rgb(234, 115, 218)')

    const script = [
      '//@version=6', 'indicator("通道验收", overlay=true)', 'n = input.int(20, "长度")',
      'tone = input.color(#00bbcc80, "轨道颜色")', '[_, up, down] = ta.bb(close, n, 2)',
      'plot(up, "上轨", color=tone)', 'plot(down, "下轨", color=tone)',
      'plot(ta.highest(n)[1], "前高")',
    ].join('\n')
    const bad = script + '\nplot(close + )'
    await page.keyboard.press('p')
    await code.fill(bad)
    await page.reload()
    await ready()
    await page.keyboard.press('p')
    assert.equal(await code.inputValue(), bad)
    await button('添加到图表').click()
    await dialog.getByRole('alert').waitFor()
    assert.equal(await code.evaluate(c => c.value.slice(c.selectionStart, c.selectionEnd)), 'plot(close + )')
    if (shots) await page.screenshot({ path: join(shots, 'pine-editor.png') })
    await code.fill(script)
    await page.keyboard.press('Control+Enter')
    await dialog.waitFor({ state: 'hidden' })
    await openSettings('通道验收')
    assert.equal(await field('轨道颜色').inputValue(), '#00bbcc')
    await field('长度').fill('31')
    await apply()
    assert.equal((await saved()).at(-1).params.tone, '#00bbcc80')
    await openSettings('通道验收')
    await button('编辑源码').click()
    const changed = script + '\nplot(ta.lowest(n)[1], "前低")'
    await code.fill(changed)
    await page.keyboard.press('Escape')
    await page.reload()
    await ready()
    await openSettings('通道验收')
    await button('编辑源码').click()
    assert.equal(await code.inputValue(), changed)
    await button('应用到图表').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal((await saved()).at(-1).params.n, 31)
    assert.equal((await saved()).at(-1).source, changed)

    await page.evaluate(() => {
      const key = 'openchart.workspace.v1'
      const workspace = JSON.parse(localStorage.getItem(key))
      workspace.studies.find(s => s.builtin === 'rsi').params = { oversold: 80, overbought: 30 }
      localStorage.setItem(key, JSON.stringify(workspace))
    })
    await page.reload()
    await ready()
    assert.ok(await button('导出图表 PNG').isDisabled())
    await button('1 个指标异常 · 查看').click()
    await dialog.getByRole('button', { name: '设置 RSI', exact: true }).click()
    await button('恢复默认').click()
    await apply()
    assert.ok(await button('导出图表 PNG').isEnabled())
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}
