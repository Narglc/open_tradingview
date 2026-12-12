import { barTime } from './history.js'
import { seconds } from './periods.js'

export const pageSize = 300
export const maxPages = 5

export function backfillPlan(interval, time, pages, now) {
  if (!Object.hasOwn(seconds, interval)) throw Error('请选择有效周期')
  if (!Number.isSafeInteger(time) || time <= 0 || time > now) throw Error('请选择已经过去的日期和时间')
  if (!Number.isInteger(pages) || pages < 1 || pages > maxPages) throw Error('每次可补齐 1 至 5 页')
  const step = seconds[interval]
  const before = Math.min(barTime(time, interval) + step, barTime(now, interval))
  const count = pages * pageSize
  return { before, first: before - count * step, last: before - step, count }
}

export function nextCursor(page, { symbol, interval, before }) {
  if (page?.symbol !== symbol || page.interval !== interval || page.exchange !== 'OKX' ||
      !Array.isArray(page.candles) || page.candles.length > pageSize || typeof page.hasMore !== 'boolean')
    throw Error('历史行情响应无效')
  // Check the join with the previous page as well as the interior of this one.
  let cursor = before
  for (let i = page.candles.length - 1; i >= 0; i--) {
    const bar = page.candles[i]
    cursor -= seconds[interval]
    if (bar?.time !== cursor) throw Error('历史 K 线存在缺口或时间异常')
    if (bar.confirm === '0') throw Error('K 线收盘数据尚未确认')
  }
  return page.candles.length && page.hasMore ? cursor : null
}
