import assert from 'node:assert/strict'

// Drive a real worker and release its input at a known point in the UI flow.
function installWorkerGate() {
  const post = Worker.prototype.postMessage
  Worker.prototype.postMessage = function (payload, ...args) {
    const gate = window.pendingStudy
    if (!gate?.title || !payload.source.includes(gate.title)) return post.call(this, payload, ...args)
    gate.title = null
    this.addEventListener('message', () => { gate.finished = true }, { once: true })
    gate.resume = () => post.call(this, payload, ...args)
  }
}

export async function verifyStudyChanges(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 920 } })
  const live = Promise.withResolvers()
  const candles = Array.from({ length: 120 }, (_, i) => ({
    time: 1700000000 + i * 300, open: 100, high: 101, low: 99, close: 100, volume: 50,
  }))
  const frame = { symbol: 'BTC', exchange: 'TEST', interval: '5m', mode: 'snapshot',
    asOf: candles.at(-1).time, quotes: [], candles }
  const next = { ...candles.at(-1), time: frame.asOf + 300, high: 105, close: 104 }
  const newFrame = { ...frame, asOf: next.time, candles: [...candles.slice(1), next] }
  try {
    await context.addInitScript(installWorkerGate)
    await context.route('**/api/market?**', async route => {
      const q = new URL(route.request().url()).searchParams
      if (q.get('interval') === '15m') {
        const quarterHours = candles.filter((_, i) => i % 3 === 0)
        return route.fulfill({ json: { ...frame, interval: '15m', asOf: quarterHours.at(-1).time, candles: quarterHours } })
      }
      await route.fulfill({ json: q.get('snapshot') === '1' ? frame : await live.promise })
    })
    const page = await context.newPage()
    const button = name => page.getByRole('button', { name, exact: true })
    const ready = () => page.waitForSelector('body[data-ready="true"]')
    const closed = () => page.waitForSelector('#modal:not([open])', { state: 'attached' })
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('openchart.workspace.v1')).studies)
    const hold = title => page.evaluate(t => { window.pendingStudy = { title: t } }, title)
    const held = () => page.waitForFunction(() => !!window.pendingStudy.resume)
    const resume = () => page.evaluate(() => window.pendingStudy.resume())
    async function paste(source) {
      await page.keyboard.press('p')
      await page.getByRole('textbox', { name: 'Pine Script 源码' }).fill(source)
      await button('添加到图表').click()
    }
    const slowSource = '//@version=6\nindicator("延迟副图")\nplot(close)'
    await page.goto(base)
    await ready()
    await hold('延迟副图')
    await paste(slowSource)
    await held()
    await page.keyboard.press('Escape')
    await button('指标模板').click()
    await button('应用 短线动量').click()
    await closed()
    await resume()
    await page.waitForFunction(() => window.pendingStudy.finished)
    const active = await saved()
    assert.deepEqual(active.map(s => s.builtin), ['volume', 'kdj', 'macd'])

    // On the new bar this script needs a dynamic length that Pine cannot evaluate.
    const source = '//@version=6\nindicator("变长窗口")\nn = close > 102 ? 2 : 3\nplot(ta.sma(close,n))'
    await page.evaluate(src => {
      localStorage.setItem('openchart.indicator-templates.v1', JSON.stringify([{
        id: 'user:变长窗口', name: '变长窗口', custom: true, studies: [{ kind: 'pine', source: src, name: '变长窗口' }],
      }]))
    }, source)
    await hold('变长窗口')
    await button('指标模板').click()
    await button('应用 变长窗口').click()
    await held()
    live.resolve(newFrame)
    await page.waitForFunction(t => document.querySelector('.inspector-stamp time').dateTime === t,
      new Date(next.time * 1000).toISOString())
    await resume()
    await page.getByRole('dialog').getByRole('alert').waitFor()
    assert.deepEqual(await saved(), active)
    await page.keyboard.press('Escape')

    await paste(slowSource)
    await closed()
    await hold('延迟副图')
    await button('15 分钟').click()
    await held()
    const camera = button('导出图表 PNG')
    assert.ok(await camera.isDisabled(), 'the partial frame must not be exported')
    await resume()
    await ready()
    await page.locator('.otv-chart-legend strong').filter({ hasText: '延迟副图' }).waitFor()
    assert.ok(await camera.isEnabled())
  } finally {
    live.resolve(newFrame)
    await context.close()
  }
}
