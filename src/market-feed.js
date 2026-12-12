import { mergeCandle, parseTicker, subscribe } from './okx-stream.js'
import { periods } from './periods.js'
import { assets } from './ui.js'

export async function readMarket(symbol, interval, snapshot, signal) {
  const qs = new URLSearchParams({ symbol, interval, snapshot: snapshot ? '1' : '0' })
  const response = await fetch('/api/market?' + qs, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    cache: 'no-store',
  })
  if (!response.ok) throw Error('行情请求失败，HTTP ' + response.status)
  const frame = await response.json()
  if (frame.symbol !== symbol || frame.interval !== interval || !frame.candles?.length || !Array.isArray(frame.quotes))
    throw Error('行情数据与所选币对或周期不符')
  return frame
}

// Tickers are faster than candles. Batch DOM updates independently of Pine
// computations, preserving each ticker's exchange timestamp.
export function watchQuotes(onQuotes) {
  const quotes = new Map()
  let timer
  function publish() {
    timer = null
    for (const [symbol, quote] of quotes) {
      if (Date.now() - quote.timestamp > 90000) quotes.delete(symbol)
    }
    onQuotes(quotes)
  }
  const stops = Object.keys(assets).map(symbol =>
    subscribe('public', { channel: 'tickers', instId: symbol + '-USDT' }, rows => {
      for (const row of rows) {
        const quote = parseTicker(symbol, row)
        if (quote && !(quotes.get(symbol)?.timestamp > quote.timestamp)) quotes.set(symbol, quote)
      }
      timer ??= setTimeout(publish, 250)
    }))
  return () => {
    clearTimeout(timer)
    stops.forEach(stop => stop())
  }
}

// One lifecycle for the main chart and every comparison pane.
export function watchMarket({ symbol, interval, onFrame, onError, initial, quotesHealthy }) {
  const controller = new AbortController()
  const { signal } = controller
  let timer, unsubscribe, current, polling = false
  let lastPush = 0, lastPoll = 0

  function accept(frame) {
    current = frame
    onFrame(frame)
  }
  function fallback() {
    if (signal.aborted) return
    lastPush = 0
    if (current?.transport === 'ws') accept({ ...current, transport: 'http' })
    if (!polling) refresh()
  }
  function receive(rows) {
    if (signal.aborted) return
    for (const row of rows) {
      const next = mergeCandle(current, row)
      if (next === 'gap') {
        // Multiple pushes for the same missing interval must not flood REST.
        if (lastPush || Date.now() - lastPoll > 5000) fallback()
        return
      }
      if (!next) continue
      lastPush = Date.now()
      accept(next)
    }
  }
  function useHttp(frame) {
    const tail = current?.candles.at(-1)
    const fresh = frame.candles.at(-1)
    const pushing = lastPush && Date.now() - lastPush < 12000
    // HTTP requests may have started before a newer WS update. Do not let
    // cached quotes or a smaller cumulative volume undo an accepted tick.
    if (tail && (fresh.time < tail.time || (fresh.time === tail.time &&
        (fresh.volume < tail.volume || (tail.confirm === '1' && fresh.confirm === '0'))) ||
        (frame.candlesAsOf ?? frame.asOf) < (current.candlesAsOf ?? current.asOf))) {
      if (pushing && frame.mode === 'live') accept({ ...current, quotes: frame.quotes })
      if (!pushing && frame.mode === 'snapshot') onError(Error('行情快照已过期'))
      return
    }
    if (pushing && frame.mode === 'snapshot') return
    accept({ ...frame, transport: pushing ? 'ws' : 'http' })
    if (!unsubscribe && frame.exchange === 'OKX' && frame.mode === 'live' && !signal.aborted) {
      const channel = 'candle' + periods[interval][0]
      unsubscribe = subscribe('business', { channel, instId: symbol + '-USDT' }, receive, fallback)
    }
  }

  async function refresh(snapshot = false) {
    if (signal.aborted || polling) return
    clearTimeout(timer)
    polling = true
    let frame
    try {
      frame = await readMarket(symbol, interval, snapshot, signal)
    } catch (error) {
      if (!snapshot && !signal.aborted && Date.now() - lastPush >= 12000) onError(error)
    }
    if (signal.aborted) return
    if (!snapshot) lastPoll = Date.now()
    if (frame) useHttp(frame)
    polling = false
    if (snapshot) refresh()
    else schedule()
  }

  function schedule() {
    if (signal.aborted) return
    timer = setTimeout(() => {
      if (lastPush && Date.now() - lastPush < 12000 && Date.now() - lastPoll < 60000 &&
          (!quotesHealthy || quotesHealthy())) schedule()
      else if (lastPush && Date.now() - lastPush >= 12000) fallback()
      else refresh()
    }, globalThis.document?.hidden ? 30000 : 8000)
  }
  if (initial) {
    lastPoll = Date.now()
    useHttp(initial)
    if (initial.mode === 'snapshot') refresh()
    else schedule()
  } else refresh(true)
  return () => {
    controller.abort()
    clearTimeout(timer)
    unsubscribe?.()
  }
}
