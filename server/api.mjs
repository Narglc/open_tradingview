import { getMarket } from './market.mjs'

export function marketMiddleware(req, res, next) {
  let url
  try {
    url = new URL(req.url, 'http://localhost')
  } catch {
    res.writeHead(400)
    res.end()
    return
  }
  if (url.pathname !== '/api/market') return next()
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  const send = (status, body) => {
    res.writeHead(status)
    res.end(JSON.stringify(body))
  }
  if (req.method !== 'GET') return send(405, { error: '请使用 GET 请求' })
  const symbol = url.searchParams.get('symbol') || 'BTC'
  const interval = url.searchParams.get('interval') || '5m'
  getMarket(symbol, interval, { snapshotOnly: url.searchParams.get('snapshot') === '1' })
    .then((data) => send(200, data))
    .catch((error) => {
      if (error instanceof RangeError) send(400, { error: '交易对或周期暂未接入' })
      else send(503, { error: '暂时无法取得这个交易对的行情' })
    })
}
