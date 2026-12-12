import { getHistory, getMarket, marketPeriod, MarketParameterError } from './market.mjs'

async function getCache(params, store) {
  if (!params.size) {
    const summary = await store?.cache()
    return summary ? { enabled: true, ...summary } : { enabled: false, bytes: 0, markets: [] }
  }
  const symbol = params.get('symbol')
  const interval = params.get('interval')
  if (params.size !== 2) throw new MarketParameterError('Expected symbol and interval')
  const [, step] = marketPeriod(symbol, interval)
  const detail = await store?.cache(symbol, interval, step)
  return { enabled: !!detail, symbol, interval, ...(detail ?? { segments: [], truncated: false }) }
}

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
  const cache = url.pathname === '/api/cache'
  if (!history && !cache && url.pathname !== '/api/market') return next()
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  const send = (status, body) => {
    res.writeHead(status)
    res.end(JSON.stringify(body))
  }
  if (req.method !== 'GET') {
    if (history || cache) res.setHeader('Allow', 'GET')
    return send(405, { error: '请使用 GET 请求' })
  }
  const symbol = url.searchParams.get('symbol')
  const interval = url.searchParams.get('interval')
  let request
  if (cache) request = getCache(url.searchParams, store)
  else if (history) request = getHistory(symbol, interval, url.searchParams.get('before'), store, url.searchParams.get('at'))
  else request = getMarket(symbol || 'BTC', interval || '5m', { snapshotOnly: url.searchParams.get('snapshot') === '1', store })
  return request.then(data => {
    if (history) res.setHeader('X-OpenChart-Cache', data.local ? 'HIT' : 'MISS')
    send(200, data)
  }).catch((error) => {
    if (error instanceof MarketParameterError) {
      return send(400, { error: history ? '请检查交易对、周期和 before（正整数 Unix 秒）' : '交易对或周期暂未接入' })
    }
    if (cache) return send(503, { error: '暂时无法读取历史缓存' })
    if (history) res.setHeader('Retry-After', String(error.retryAfter ?? 2))
    send(503, { error: history ? '暂时无法取得这个交易对的历史 K 线' : '暂时无法取得这个交易对的行情' })
  })
}
