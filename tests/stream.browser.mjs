import assert from 'node:assert/strict'

export async function verifyStream(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1380, height: 880 } })
  const now = 1767225600
  const target = now - 300 * 1000
  const bars = (end, close) => Array.from({ length: 300 }, (_, i) => ({
    time: end + (i - 299) * 300, open: close, close, low: close - 1, high: close + 1, volume: 1,
  }))
  const frame = { exchange: 'OKX', symbol: 'BTC', interval: '5m' }
  const live = bars(now, 99)
  live.at(-1).confirm = '0'
  let polls = 0
  const channels = []
  let publicSocket
  try {
    context.setDefaultTimeout(7000)
    await context.routeWebSocket('wss://ws.okx.com/**', socket => {
      socket.onMessage(raw => {
        if (raw === 'ping') return socket.send('pong')
        const { op, args } = JSON.parse(raw)
        if (op !== 'subscribe') return
        if (args[0].channel === 'tickers') publicSocket = socket
        else {
          assert.deepEqual(args, [{ channel:'candle5m', instId:'BTC-USDT' }])
          channels.push(socket)
        }
      })
    })
    await context.route('**/api/market?**', route => {
      const snapshot = new URL(route.request().url()).searchParams.get('snapshot') === '1'
      if (!snapshot) polls++
      return route.fulfill({ json: { ...frame, mode: snapshot ? 'snapshot' : 'live', asOf: now + 60,
        candles: live, quotes: [{ symbol:'BTC',price:99,changePct:1,high:102,low:98,volume:2 }] } })
    })
    await context.route('**/api/history?**', route => route.fulfill({ json: {
      ...frame, candles: bars(target + 60 * 300, 150), hasMore: true,
    } }))
    const page = await context.newPage()
    await page.clock.setFixedTime(new Date((now + 60) * 1000))
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const button = name => page.getByRole('button', {name, exact:true})
    const push = (close, volume) => channels.at(-1).send(JSON.stringify({
      arg: { channel: 'candle5m', instId: 'BTC-USDT' },
      data: [[String(now * 1000),'99','110','95',String(close),String(volume),'0','0','0']],
    }))
    const attached = async n => {
      for (let i = 0; i < 120 && (channels.length < n || !publicSocket); i++) await page.waitForTimeout(30)
      assert.equal(channels.length, n)
      assert.ok(publicSocket)
    }
    await page.goto(base)
    await page.locator('body[data-ready=true][data-feed=live]').waitFor()
    await attached(1)
    push(98, 2)
    await page.locator('body[data-transport=ws] #ohlc b').last().filter({hasText: '98.00'}).waitFor()
    publicSocket.send(JSON.stringify({arg:{channel:'tickers',instId:'BTC-USDT'},data:[{
      instType:'SPOT', instId:'BTC-USDT', ts:String((now+60)*1000), last:'98.75',
      low24h:'95', high24h:'110', open24h:'100', vol24h:'20',
    }]}))
    await page.locator('#heading-price').filter({hasText:'98.75'}).waitFor()
    await page.keyboard.press('a')
    await page.getByLabel('阈值').fill('100')
    await button('创建提醒').click()
    await button('关闭').click()
    await page.keyboard.press('g')
    await page.getByLabel('日期和时间（UTC）').fill(new Date(target * 1000).toISOString().slice(0, 16))
    await button('定位').click()
    const pinned = page.locator('.inspector-stamp time[datetime="' + new Date(target*1000).toISOString() + '"]')
    await pinned.waitFor()
    await page.locator('#ohlc b').last().filter({hasText:'150.00'}).waitFor()
    await page.keyboard.press('a')
    await button('触发历史').click()
    assert.equal(await page.locator('.alerts-event').count(), 0, 'a historical close must not trigger live alerts')
    push(101, 3)
    await page.locator('.alerts-event').waitFor()
    assert.equal(await page.locator('.alerts-event').count(), 1)
    await button('关闭').click()
    assert.ok(await pinned.isVisible())
    await button('回到实时行情').click()
    await page.locator('#ohlc b').last().filter({hasText:'101.00'}).waitFor()
    await channels[0].close()
    await page.locator('body[data-transport=http]').waitFor()
    await attached(2)
    assert.ok(polls >= 2, 'disconnect starts an HTTP refresh')
    assert.equal(await page.locator('#ohlc b').last().textContent(), '101.00', 'old HTTP snapshot cannot rewind live bars')
    push(104, 4)
    await page.locator('body[data-transport=ws] #ohlc b').last().filter({hasText:'104.00'}).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}
