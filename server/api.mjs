import { getHistory, getMarket, MarketParameterError } from './market.mjs'

export function marketMiddleware(req, res, next, store) {
  let url
  try {
    url = new URL(req.url, 'http://localhost')
  } catch {
    res.writeHead(400)
    res.end()
    return
  }
  const history = url.pathname === '/api/history'
  if (!history && url.pathname !== '/api/market') return next()
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  const send = (status, body) => {
    res.writeHead(status)
    res.end(JSON.stringify(body))
  }
  if (req.method !== 'GET') {
    if (history) res.setHeader('Allow', 'GET')
    return send(405, { error: '请使用 GET 请求' })
  }
  const symbol = url.searchParams.get('symbol')
  const interval = url.searchParams.get('interval')
  const request = history
    ? getHistory(symbol, interval, url.searchParams.get('before'), store)
    : getMarket(symbol || 'BTC', interval || '5m', { snapshotOnly: url.searchParams.get('snapshot') === '1', store })
  return request.then(data => {
    if (history) res.setHeader('X-OpenChart-Cache', data.local ? 'HIT' : 'MISS')
    send(200, data)
  }).catch((error) => {
    if (error instanceof MarketParameterError) {
      return send(400, { error: history ? '请检查交易对、周期和 before（正整数 Unix 秒）' : '交易对或周期暂未接入' })
    }
    if (history) res.setHeader('Retry-After', String(error.retryAfter ?? 2))
    send(503, { error: history ? '暂时无法取得这个交易对的历史 K 线' : '暂时无法取得这个交易对的行情' })
  })
}
