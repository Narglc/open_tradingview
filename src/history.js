import { seconds } from './periods.js'
const pageSize = 300
const ohlcv = ['open', 'high', 'low', 'close', 'volume']
// Keep the chart inside the same input limit as the Pine interpreter. Eviction
// is at the opposite end from the gesture, so browsing can continue either way.
const maxBars = 50000
const nowSeconds = () => Math.floor(Date.now() / 1000)

export function barTime(time, interval) {
  const step = seconds[interval]
  return Math.floor(time / step) * step
}

function mayBeOpen(bar, market, observedAt) {
  if (bar.confirm === '0') return true
  if (bar.confirm === '1') return false
  // Legacy pages omit confirm. A snapshot is only as recent as its capture.
  const asOf = market.candlesAsOf ?? market.asOf ?? (market.mode === 'snapshot' ? bar.time : observedAt)
  return (bar === market.candles.at(-1) ? asOf : observedAt) < bar.time + seconds[market.interval]
}

function closedMarketBar(market, time) {
  const step = seconds[market.interval]
  const live = market.candles
  if (time + step > nowSeconds()) return
  const bar = live[(time - live[0].time) / step]
  if (bar?.time !== time || bar.confirm === '0') return
  // Without an explicit flag the last market bar needs a post-close observation.
  if (bar !== live.at(-1) || bar.confirm === '1' || (market.candlesAsOf ?? market.asOf) >= time + step) return bar
}

function correctTail(window, final) {
  const tail = window.at(-1)
  if (tail.confirm === final.confirm && ohlcv.every(field => tail[field] === final[field])) return window
  return window.slice(0, -1).concat(final)
}

async function fetchPage(market, before, signal, at) {
  const { symbol, interval } = market
  const observedAt = nowSeconds()
  const query = new URLSearchParams({ symbol, interval, before })
  if (at != null) query.set('at', at)
  const response = await fetch('/api/history?' + query, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  })
  if (!response.ok) throw Error('历史行情请求失败（HTTP ' + response.status + '）')
  const page = await response.json()
  if (page.symbol !== symbol || page.interval !== interval || page.exchange !== market.exchange ||
      typeof page.hasMore !== 'boolean' || !Array.isArray(page.candles) || page.candles.length > pageSize)
    throw Error('历史行情响应无效')
  const step = seconds[interval]
  for (const [i, bar] of page.candles.entries()) {
    if (!Number.isSafeInteger(bar.time) || bar.time >= before || bar.time % step !== 0 ||
        (i && bar.time !== page.candles[i - 1].time + step))
      throw Error('历史 K 线的时间不连续')
    if (bar.confirm === '0' && (bar.time + step <= observedAt || i !== page.candles.length - 1))
      throw Error('K 线收盘数据尚未确认，请稍后重试')
  }
  return page
}

// Read closed predecessors for a study without turning the live chart into a
// history view. Share pending pages between the preview, chart and alerts.
export function createStudyWarmup() {
  const cache = new Map()
  return async (market, requested) => {
    const { exchange, symbol, interval, candles } = market
    const size = Math.min(requested, maxBars - candles.length)
    if (exchange !== 'OKX' || !candles.length || size <= 0) return []
    const step = seconds[interval]
    const keyAt = time => [exchange, symbol, interval, time, size].join(':')
    const key = keyAt(candles[0].time)
    const hit = cache.get(key)
    if (hit && hit.until > Date.now()) return hit.job
    const entry = { until: Infinity, first: candles.length > 1 ? candles[0] : null }
    async function read() {
      // The live feed discards exactly one candle on each roll. Move that
      // closed candle into the warm-up instead of refetching four pages.
      const previous = cache.get(keyAt(candles[0].time - step))
      if (previous?.first && previous.until > Date.now() && previous.first.confirm !== '0') {
        const old = await previous.job
        entry.until = previous.until
        return old.concat(previous.first).slice(-size)
      }
      let prefix = []
      const signal = AbortSignal.timeout(10000)
      try {
        for (let pageNo = 0; pageNo < Math.ceil(size / pageSize) && prefix.length < size; pageNo++) {
          const before = (prefix[0] ?? candles[0]).time
          const page = await fetchPage(market, before, signal)
          const tail = page.candles.at(-1)
          if (!tail || tail.time + step !== before || tail.confirm === '0') break
          prefix = page.candles.concat(prefix)
          if (!page.hasMore) break
        }
      } catch {
        // Keep the contiguous portion. Retry transient failures on a later tick.
      }
      if (prefix.length < size) entry.until = Date.now() + 30000
      return prefix.slice(-size)
    }
    entry.job = read()
    cache.set(key, entry)
    if (cache.size > 3) cache.delete(cache.keys().next().value)
    return entry.job
  }
}

async function finalBar(market, time, signal) {
  const live = closedMarketBar(market, time)
  if (live) return live
  const page = await fetchPage(market, time + seconds[market.interval], signal)
  const final = page.candles.at(-1)
  if (final?.time !== time || final.confirm === '0') throw Error('K 线收盘数据尚未确认，请稍后重试')
  return final
}

export function createHistoryView(getMarket, onChange, onState, lookback = () => 1) {
  let bars = null
  let tailMayBeOpen = false
  let hasEarlier = true
  let localPage = false
  let pending = null
  let error = ''
  let retryDirection = null

  const current = () => bars ?? getMarket()?.candles ?? []
  function setWindow({ next, earlier, local }, market, observedAt, fresh = false) {
    const tail = next.at(-1)
    if (fresh || tail !== bars?.at(-1)) tailMayBeOpen = mayBeOpen(tail, market, observedAt)
    hasEarlier = earlier
    if (fresh || local !== undefined) localPage = local === true
    bars = next
  }
  async function mergePage(existing, page, market, observedAt, signal, fresh = false) {
    const added = page.candles
    const step = seconds[market.interval]
    let next = added
    if (added[0].time <= existing.at(-1).time + step && existing[0].time <= added.at(-1).time + step) {
      // On overlap use the window with the later end. Its predecessor bars are closed.
      let [left, right] = added.at(-1).time > existing.at(-1).time ? [existing, added] : [added, existing]
      const tail = left.at(-1)
      // Exactly adjacent pages have no overlap to replace a then-forming candle.
      if (tail.time + step === right[0].time &&
          (!fresh && left === bars ? tailMayBeOpen : mayBeOpen(tail, market, observedAt)))
        left = correctTail(left, await finalBar(market, tail.time, signal))
      const prefix = Math.max(0, (right[0].time - left[0].time) / step)
      next = left.slice(0, prefix).concat(right)
    }
    if (next.length > maxBars) next = added[0].time < existing[0].time ? next.slice(0, maxBars) : next.slice(-maxBars)
    const first = next[0].time
    // A known beginning applies only while that same first candle is retained.
    const earlier = (fresh || first !== existing[0].time || hasEarlier) && (first !== added[0].time || page.hasMore !== false)
    return { next, earlier, local: page.local === true }
  }
  function refreshClosed() {
    const market = getMarket()
    if (pending || !bars || !market) return false
    const final = closedMarketBar(market, bars.at(-1).time)
    if (!final) return false
    const previous = bars
    bars = correctTail(previous, final)
    tailMayBeOpen = false
    return bars !== previous
  }
  function publish() {
    onState({ bars, hasEarlier, localPage, busy: pending?.action, error, retryDirection })
  }
  function cancel(keepRetry = false) {
    pending?.controller.abort()
    pending = null
    if (keepRetry) return
    error = ''
    retryDirection = null
  }
  function reset() {
    cancel()
    bars = null
    tailMayBeOpen = false
    hasEarlier = true
    localPage = false
    publish()
  }
  async function run(action, operation, keepRetry = false) {
    cancel(keepRetry)
    const controller = new AbortController()
    const { signal } = controller
    pending = { action, controller }
    publish()
    try {
      return await operation(signal)
    } catch (e) {
      if (signal.aborted) return
      const message = e.name === 'TimeoutError' ? '历史行情请求超时' : (e.message || '历史行情暂不可用')
      if (action === 'locate') throw Error(message)
      error = message
      retryDirection = action
    } finally {
      if (pending?.controller === controller) {
        pending = null
        publish()
      }
    }
  }
  async function extend(direction, manual = false) {
    const market = getMarket()
    const existing = current()
    if (pending || !market || !existing.length || (direction === 'older' && !hasEarlier)) return
    const step = seconds[market.interval]
    const first = existing[0].time
    const last = existing.at(-1).time
    const live = market.candles
    const observedAt = nowSeconds()
    const currentBar = barTime(observedAt, market.interval)
    if (direction === 'newer' && (!bars || last >= currentBar)) return
    return run(direction, async signal => {
      let page
      if (direction === 'newer' && last + step >= live[0].time && last < live.at(-1).time) {
        page = { candles: live }
      } else {
        // Bridge to a later live window, or continue past an outdated quote snapshot.
        let before = first
        if (direction === 'newer') {
          before = Math.min(last + pageSize * step, currentBar + step)
          if (live[0].time > last + step) before = Math.min(before, live[0].time)
        }
        page = await fetchPage(market, before, signal)
      }
      if (signal.aborted) return
      if (direction === 'older') {
        if (!page.candles.length) { hasEarlier = false; return }
        if (page.candles.at(-1).time !== first - step) throw Error('更早的 K 线与当前窗口之间有缺口')
      } else {
        const next = page.candles.find(bar => bar.time > last)
        if (!next) throw Error('暂时没有更新的 K 线')
        if (next.time !== last + step) throw Error('后续 K 线与当前窗口之间有缺口')
      }
      const selection = await mergePage(existing, page, market, observedAt, signal)
      if (signal.aborted) return
      setWindow(selection, market, observedAt)
      publish()
      await onChange(manual ? (direction === 'older' ? first : last) : null)
      return !signal.aborted
    })
  }
  async function locate(time, onLocated, loadInterval, cacheTarget) {
    const original = getMarket()
    if (!original && !loadInterval) throw Error('行情尚在加载')
    if (!Number.isSafeInteger(time) || time <= 0 || time * 1000 > Date.now())
      throw Error('请选择已经过去的日期和时间')
    const fresh = !!loadInterval
    const location = await run('locate', async signal => {
      const market = fresh ? await loadInterval(signal) : original
      if (signal.aborted) return
      if (!Array.isArray(market?.candles) || !market.candles.length || !Object.hasOwn(seconds, market.interval) ||
          (cacheTarget ? market.symbol !== cacheTarget.symbol || market.interval !== cacheTarget.interval || market.exchange !== 'OKX'
            : original && (market.symbol !== original.symbol || market.exchange !== original.exchange)))
        throw Error('行情响应无效')
      const step = seconds[market.interval]
      const target = barTime(time, market.interval)
      const existing = fresh ? market.candles : current()
      const observedAt = nowSeconds()
      const last = existing.at(-1).time
      let selection = { next: existing, earlier: fresh || hasEarlier }
      if (cacheTarget) {
        const before = Math.min(target + 61 * step, barTime(observedAt, market.interval) + step)
        const page = await fetchPage(market, before, signal, target)
        if (signal.aborted) return
        if (!page.candles.some(bar => bar.time === target)) throw Error('所选时间没有可用的 K 线')
        selection = { next: page.candles, earlier: page.hasMore, local: page.local === true }
      } else if (target < existing[0].time || target > last) {
        const live = market.candles
        let page
        if (target >= live[0].time && target <= live.at(-1).time) {
          page = { candles: live }
        } else {
          // Leave room after the target so the selected candle can be centered.
          const before = Math.min(target + 61 * step, barTime(observedAt, market.interval) + step)
          page = await fetchPage(market, before, signal)
          if (signal.aborted) return
        }
        if (!page.candles.some(bar => bar.time === target)) throw Error('OKX 在所选时间没有这根 K 线')
        selection = await mergePage(existing, page, market, observedAt, signal, fresh)
      } else if (fresh && existing[(target - existing[0].time) / step]?.time !== target) {
        throw Error('OKX 在所选时间没有这根 K 线')
      } else if (target === last && target + step <= observedAt) {
        const open = !fresh && bars ? tailMayBeOpen : mayBeOpen(existing.at(-1), market, observedAt)
        const final = open ? await finalBar(market, target, signal) : closedMarketBar(market, target)
        if (final) selection.next = correctTail(existing, final)
      }
      if (signal.aborted) return
      setWindow(selection, market, observedAt, fresh)
      if (!cacheTarget && target === last && target + step <= observedAt) tailMayBeOpen = false
      error = ''
      retryDirection = null
      publish()
      onLocated?.(market)
      await onChange(target)
      if (!signal.aborted) return { target, step }
    }, fresh)
    // Paint the requested candle first. Reuse normal paging for extra history
    // so a failed or cancelled warm-up cannot roll back the successful jump.
    if (!location || cacheTarget) return
    for (let i = 0; i < 3 && bars && hasEarlier; i++) {
      const available = 1 + (location.target - bars[0].time) / location.step
      if (available >= lookback() || !await extend('older')) break
    }
  }
  async function goLive() {
    reset()
    await onChange('latest')
  }
  function cancelLocate() {
    if (pending?.action === 'locate') {
      cancel(true)
      publish()
    }
  }
  return {
    get bars() { return bars },
    // An offline page can be newer than its bundled quote snapshot.
    get confirmedThrough() {
      if (!bars) return
      return bars.at(-1).time + (tailMayBeOpen ? 0 : seconds[getMarket().interval])
    },
    extend, locate, goLive, reset, cancelLocate, refreshClosed, updateControls: publish,
  }
}
