import assert from 'node:assert/strict'

// Feed a burst into the real chart while one computation is still in flight.
// Count real workers and chart results, independent of worker startup speed.
export async function verifyWorkers(browser, base) {
  const now = 1767225600
  const context = await browser.newContext({ viewport: { width: 1440, height: 880 } })
  try {
    context.setDefaultTimeout(9000)
    const connected = Promise.withResolvers()
    await context.routeWebSocket('wss://ws.okx.com/**', socket => {
      socket.onMessage(message => {
        if (message === 'ping') return socket.send('pong')
        const { op, args } = JSON.parse(message)
        if (op === 'subscribe' && args[0].channel === 'candle5m') connected.resolve(socket)
      })
    })
    const candles = Array.from({ length: 900 }, (_, i) => ({
      time: now - (899 - i) * 300, open: 99, high: 130, low: 90, close: 99, volume: 1,
    }))
    await context.route('**/api/market?**', route => route.fulfill({ json: {
      exchange: 'OKX', mode: 'live', symbol: 'BTC', interval: '5m', candles, asOf: now + 60, quotes: [],
    } }))
    const page = await context.newPage()
    const errors = [], workers = new Set()
    page.on('pageerror', e => errors.push(e.message))
    page.on('worker', worker => workers.add(worker))
    await page.clock.setFixedTime(new Date((now + 60) * 1000))
    await page.addInitScript(() => {
      const studies = Array.from({ length: 6 }, (_, i) => ({
        kind: 'pine', id: 'perf' + i, name: 'Line ' + i, params: {},
        source: '//@version=6\nindicator("Line ' + i + '", overlay=true)\nplot(close + ' + i + ')',
      }))
      localStorage.setItem('openchart.workspace.v1', JSON.stringify({ studies }))
      const post = Worker.prototype.postMessage
      window.posts = []
      Worker.prototype.postMessage = function (data, ...args) {
        if (!data.candles) return post.call(this, data, ...args)
        const price = data.candles.at(-1).close
        window.posts.push(price)
        if (price === 100 && data.source.includes('Line 0')) {
          window.releaseFirst = () => post.call(this, data, ...args)
        } else post.call(this, data, ...args)
      }
    })
    await page.goto(base)
    await page.locator('body[data-ready=true][data-feed=live]').waitFor()
    const socket = await Promise.race([connected.promise, page.waitForTimeout(4000)])
    assert.ok(socket)
    const push = close => socket.send(JSON.stringify({ arg: { channel: 'candle5m', instId: 'BTC-USDT' },
      data: [[String(now * 1000), '99', '130', '90', String(close), String(close), '0', '0', '0']] }))
    const last = page.locator('[data-study-id="perf5"] b').first()
    await last.filter({ hasText: '104' }).waitFor()
    push(100)
    await page.waitForFunction(() => window.releaseFirst != null)
    for (let i = 101; i <= 108; i++) push(i)
    await page.locator('#heading-price').filter({ hasText: '108.00' }).waitFor()
    await page.evaluate(() => window.releaseFirst())
    await last.filter({ hasText: '113' }).waitFor()
    push(109)
    await last.filter({ hasText: '114' }).waitFor()
    assert.deepEqual(errors, [])
    const counts = await page.evaluate(() => ({ jobs: window.posts.length, closes: [...new Set(window.posts)] }))
    console.log('Pine burst', { workers: workers.size, ...counts })
    assert.ok(workers.size <= 3, 'concurrent studies and successive frames share a bounded worker pool')
    assert.deepEqual(counts.closes, [99, 100, 108, 109], 'one in-flight evaluation and the most recent pending quote')
  } finally {
    await context.close()
  }
}
