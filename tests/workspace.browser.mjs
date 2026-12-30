import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { verifyWorkbench } from './workbench.browser.mjs'
import { verifyStudyChanges } from './study-changes.browser.mjs'
import { verifyHistory } from './history.browser.mjs'
import { verifyIndicatorWorkflow } from './indicator-workflow.browser.mjs'
import { verifyAlerts } from './alerts.browser.mjs'
import { verifyMultichart } from './multichart.browser.mjs'
import { verifyTerminalTools } from './terminal-tools.browser.mjs'
import { verifyComparison } from './comparison.browser.mjs'
import { verifyNWE } from './nwe.browser.mjs'
import { verifyIndicatorCenter } from './indicator-center.browser.mjs'
import { verifyPersonalIndicators } from './personal-indicators.browser.mjs'
import { verifySecurity } from './pine-security.browser.mjs'
import { verifyCache } from './cache.browser.mjs'
import { verifyWorkers } from './pine-workers.browser.mjs'
import { verifyProfiles } from './profiles.browser.mjs'
import { verifyStream } from './stream.browser.mjs'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const base = process.env.APP_URL || 'http://127.0.0.1:18765'
const shots = process.env.SCREENSHOT_DIR
if (shots) await mkdir(shots, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE })
const faults = []
const workspace = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('openchart.workspace.v1')))
const ready = (page) => page.waitForSelector('body[data-ready="true"]', { timeout: 20000 })
function observe(page) {
  page.on('pageerror', (e) => {
    faults.push(e.message)
    console.error('Browser error:', e.message)
  })
}
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
  })
  const page = await context.newPage()
  observe(page)
  await page.goto(base)
  await ready(page)
  const legends = page.locator('.otv-chart-legend')
  assert.equal(await legends.count(), 4)
  assert.equal(await page.locator('.watch-row').count(), 6)
  assert.match(await page.locator('#last-price').innerText(), /[\d,]+\.\d{2}/)
  await page
    .waitForFunction(() => document.body.dataset.feed === 'live', {}, { timeout: 5500 })
    .catch(() => {})
  if (shots) await page.screenshot({ path: join(shots, 'desktop.png') })
  console.log('Desktop', await page.locator('#data-stamp').innerText(), await legends.allTextContents())
  await page.getByRole('button', { name: '管理图层', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '设置 RSI', exact: true }).click()
  await page.getByLabel('周期', { exact: true }).fill('9')
  await page.getByLabel('平滑周期', { exact: true }).fill('6')
  await page.getByLabel('超买线', { exact: true }).fill('78')
  await page.getByRole('button', { name: '应用参数' }).click()
  await page.waitForSelector('#modal:not([open])', { state: 'attached' })
  assert.ok((await legends.allTextContents()).some((s) => s.includes('RSI (9)') && s.includes('SMA 6')))
  await page.getByRole('button', { name: '管理图层', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '设置 BOLL', exact: true }).click()
  await page.getByLabel('基线类型', { exact: true }).selectOption('EMA')
  await page.getByRole('button', { name: '应用参数' }).click()
  await page.waitForSelector('#modal:not([open])', { state: 'attached' })
  assert.ok((await legends.allTextContents()).some((s) => s.includes('BOLL (EMA')))
  await page.getByRole('button', { name: '管理图层', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '设置 VOLUME', exact: true }).click()
  await page.getByLabel('根据前收盘价着色', { exact: true }).check()
  await page.getByRole('button', { name: '应用参数' }).click()
  await page.waitForSelector('#modal:not([open])', { state: 'attached' })
  assert.equal(
    (await workspace(page)).studies.find((s) => s.builtin === 'volume').params.usePreviousClose,
    true,
  )
  await page.getByRole('button', { name: '指标', exact: true }).click()
  await page.getByRole('button', { name: '添加 BOLL', exact: true }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  assert.equal((await workspace(page)).studies.filter((s) => s.builtin === 'boll').length, 2)

  const script =
    '//@version=5\nindicator("自定义 EMA 验收", overlay=true)\nn = input.int(8, "EMA 周期")\nplot(ta.ema(close,n), "EMA", color=color.orange)'
  async function paste(source) {
    await page.keyboard.press('p')
    await page.getByRole('textbox', { name: 'Pine Script 源码' }).fill(source)
    await page.getByRole('button', { name: '添加到图表', exact: true }).click()
  }
  await paste(script)
  await page.waitForSelector('#modal:not([open])', { state: 'attached' })
  const custom = (await workspace(page)).studies.find((s) => s.name === '自定义 EMA 验收')
  assert.ok(custom)
  await page.locator('[data-study-id="' + custom.id + '"]').waitFor()
  await page.getByRole('button', { name: '管理图层', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '设置 自定义 EMA 验收', exact: true }).click()
  await page.getByLabel('EMA 周期', { exact: true }).fill('21')
  await page.getByRole('button', { name: '应用参数' }).click()
  await page.waitForSelector('#modal:not([open])', { state: 'attached' })
  assert.equal((await workspace(page)).studies.find((s) => s.id === custom.id).params.n, 21)
  await page.keyboard.press('p')
  await page
    .getByRole('textbox', { name: 'Pine Script 源码' })
    .fill('//@version=5\nindicator("bad")\nplot(close + )')
  await page.getByRole('button', { name: '添加到图表', exact: true }).click()
  await page.locator('#modal .form-error:not([hidden])').waitFor()
  assert.match(await page.locator('#modal .form-error').innerText(), /Pine|语法|行/)
  await page.keyboard.press('Escape')
  assert.equal((await workspace(page)).studies.length, 6)

  await page.getByRole('button', { name: '指标', exact: true }).click()
  await page.getByRole('button', { name: '添加 QQE MOD', exact: true }).click()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('button', { name: '管理图层', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '设置 QQE MOD', exact: true }).click()
  const period = page.getByLabel('Primary RSI length', { exact: true })
  const multiplier = page.getByLabel('Band multiplier', { exact: true })
  const apply = page.getByRole('button', { name: '应用参数' })
  await period.fill('7')
  await multiplier.fill('0')
  await apply.click()
  assert.ok(await multiplier.evaluate((field) => field.validity.rangeUnderflow))
  await multiplier.fill('0.35') // QQE's actual default is between HTML's min-based step values.
  await apply.click()
  await page.waitForSelector('#modal:not([open])', { state: 'attached', timeout: 5000 })
  const qqe = (await workspace(page)).studies.find((s) => s.exampleId === 'qqe')
  assert.equal(qqe.params.firstLen, 7)
  assert.equal(qqe.params.scale, 0.35)

  const oscillators = [
    { name: 'KDJ', field: 'K 平滑周期', key: 'kLength', value: 5, lines: ['K', 'D', 'J'] },
    { name: 'MACD', field: '信号周期', key: 'signalLength', value: 7, lines: ['柱状图', 'DIF', 'DEA'] },
  ]
  const dialog = page.getByRole('dialog')
  for (const { name, field, value } of oscillators) {
    await page.getByRole('button', { name: '指标', exact: true }).click()
    await dialog.getByRole('searchbox').fill(name)
    await dialog.getByRole('button', { name: '添加 ' + name, exact: true }).click()
    await dialog.getByRole('button', { name: '关闭', exact: true }).click()
    await page.getByRole('button', { name: '管理图层', exact: true }).click()
    await dialog.getByRole('button', { name: '设置 ' + name, exact: true }).click()
    await page.getByLabel(field, { exact: true }).fill(String(value))
    await apply.click()
    await page.waitForSelector('#modal:not([open])', { state: 'attached' })
  }

  if (process.env.PINE_FIXTURE_DIR) {
    for (const id of ['range', 'ut', 'qqe']) {
      const source = await readFile(join(process.env.PINE_FIXTURE_DIR, id + '.pine'), 'utf8')
      await paste(source)
      await page.waitForSelector('#modal:not([open])', { state: 'attached' })
      const added = (await workspace(page)).studies.at(-1)
      // HTML textarea values normalize pasted CRLF documents to LF.
      assert.equal(added.source, source.replace(/\r\n?/g, '\n'))
      await page.locator('[data-study-id="' + added.id + '"]').waitFor()
      console.log('Original Pine source rendered:', id, added.name)
    }
  }
  await page.getByRole('button', { name: '查看 ETH 行情' }).click()
  await ready(page)
  await page.getByRole('button', { name: '15 分钟', exact: true }).click()
  await ready(page)
  assert.match(await page.locator('#instrument-meta').innerText(), /ETH\/USDT.*15 分钟/)
  await page.reload()
  await ready(page)
  assert.equal((await workspace(page)).symbol, 'ETH')
  assert.equal((await workspace(page)).studies.find((s) => s.builtin === 'rsi').params.length, 9)
  assert.equal(await page.locator('[data-study-id="' + custom.id + '"]').count(), 1)
  for (const { name, key, value, lines } of oscillators) {
    const study = (await workspace(page)).studies.find(s => s.kind === 'builtin' && s.name === name)
    assert.equal(study.params[key], value)
    const legend = page.locator('[data-study-id="' + study.id + '"]')
    assert.deepEqual(await legend.locator('small').allTextContents(), lines)
    assert.ok((await legend.locator('b').allTextContents()).every(v => /\d/.test(v)))
  }
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  })
  const mobile = await phone.newPage()
  observe(mobile)
  await mobile.goto(base)
  await ready(mobile)
  if (shots) await mobile.screenshot({ path: join(shots, 'mobile.png') })
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await mobile.getByRole('button', { name: '切换自选列表' }).click()
  await mobile.getByRole('button', { name: '查看 SOL 行情' }).click()
  await ready(mobile)
  assert.match(await mobile.locator('#instrument-meta').innerText(), /SOL\/USDT/)
  await mobile.getByRole('button', { name: '指标', exact: true }).click()
  await mobile.getByRole('button', { name: '打开 Pine 编辑器', exact: true }).click()
  await mobile.getByRole('textbox', { name: 'Pine Script 源码' }).waitFor()
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.deepEqual(faults, [])
  await verifyWorkbench(browser, base, shots)
  await verifyStudyChanges(browser, base)
  await verifyHistory(browser, base)
  await verifyIndicatorWorkflow(browser, base, shots)
  await verifyAlerts(browser, base, shots)
  await verifyMultichart(browser, base, shots)
  await verifyStream(browser, base)
  await verifyProfiles(browser, base, shots)
  await verifyWorkers(browser, base)
  await verifyTerminalTools(browser, base, shots)
  await verifyComparison(browser, base, shots)
  await verifyIndicatorCenter(browser, base, shots)
  await verifyPersonalIndicators(browser, base, shots)
  await verifyNWE(browser, base, shots)
  await verifySecurity(browser, base, shots)
  await verifyCache(browser, base, shots)
  console.log(
    'Workspace checks passed, including mobile, parameters, duplicates, paste, errors and persistence.',
  )
} finally {
  await browser.close()
}
