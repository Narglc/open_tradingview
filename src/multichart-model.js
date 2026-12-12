import { assets, intervals } from './ui.js'
import { barTime } from './history.js'
import { candleAtTime } from './chart/viewport.js'

export const layouts = {
  single: { name: '单图', count: 1 },
  columns: { name: '左右双图', count: 2 },
  rows: { name: '上下双图', count: 2 },
  grid: { name: '四图', count: 4 },
}
export const averages = { off: '均线', ma20: 'MA 20', ma50: 'MA 50', ema9: 'EMA 9', ema21: 'EMA 21' }

export function layoutSettings(value, primary) {
  const defaults = Object.keys(assets).filter(symbol => symbol !== (primary?.symbol ?? 'BTC'))
  return {
    layout: Object.hasOwn(layouts, value?.layout) ? value.layout : 'single',
    syncInterval: value?.syncInterval === true,
    syncCursor: value?.syncCursor !== false,
    panes: defaults.slice(0, 3).map((symbol, index) => {
      const pane = value?.panes?.[index]
      return {
        symbol: Object.hasOwn(assets, pane?.symbol) ? pane.symbol : symbol,
        interval: Object.hasOwn(intervals, pane?.interval) ? pane.interval : primary?.interval ?? '5m',
        average: Object.hasOwn(averages, pane?.average) ? pane.average : 'off',
      }
    }),
  }
}

// Match a UTC candle open, never the nearest bar across a gap or outside the window.
export function linkedIndex(frame, time) {
  if (!frame?.candles.length || !Number.isFinite(time)) return -1
  const open = barTime(time, frame.interval)
  const index = candleAtTime(frame.candles, open)
  return frame.candles[index]?.time === open ? index : -1
}

// A symbol and interval can be shown in several panes with different studies.
// Subscribe once, even if watchMarket delivers its first observation synchronously.
export function shareMarkets(watchMarket) {
  const feeds = new Map()
  return function watch({ symbol, interval, onFrame, onError }) {
    const key = symbol + ':' + interval
    let feed = feeds.get(key)
    const listener = { onFrame, onError }
    if (!feed) {
      feed = { listeners: new Set([listener]) }
      feeds.set(key, feed)
      function error() {
        if (feeds.get(key) !== feed) return
        feed.failed = true
        for (const item of feed.listeners) item.onError()
      }
      function receive(frame) {
        if (feeds.get(key) !== feed) return
        if (frame?.symbol !== symbol || frame.interval !== interval || !frame.candles?.length) return error()
        const previous = feed.frame
        if (previous && ((frame.candlesAsOf ?? frame.asOf) < (previous.candlesAsOf ?? previous.asOf) ||
            frame.candles.at(-1).time < previous.candles.at(-1).time)) return error()
        feed.frame = frame
        feed.failed = false
        for (const item of feed.listeners) item.onFrame(frame)
      }
      try {
        feed.stop = watchMarket({ symbol, interval, onFrame: receive, onError: error })
      } catch {
        error()
      }
    } else {
      feed.listeners.add(listener)
      if (feed.frame) onFrame(feed.frame)
      if (feed.failed) onError()
    }
    return () => {
      if (!feed.listeners.delete(listener) || feed.listeners.size) return
      feeds.delete(key)
      feed.stop?.()
    }
  }
}
