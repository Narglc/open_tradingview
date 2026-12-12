import { seconds } from './periods.js'

const connections = new Map()
const topic = arg => arg?.channel + ':' + arg?.instId
const clock = () => Math.floor(Date.now() / 1000)

// One connection per OKX endpoint, irrespective of chart or listener count.
function connection(path) {
  const topics = new Map()
  let socket, heartbeat, retry, attempts = 0

  function send(op, args) {
    if (socket?.readyState === 1) socket.send(JSON.stringify({ op, args }))
  }

  function disconnected(ws) {
    if (socket !== ws) return
    clearTimeout(heartbeat)
    socket = null
    ws?.close()
    if (!topics.size) return
    retry = setTimeout(connect, Math.min(30000, 1000 * 2 ** attempts++))
    for (const { listeners } of topics.values()) {
      for (const listener of listeners) listener.offline?.()
    }
  }
  function arm(ws) {
    clearTimeout(heartbeat)
    heartbeat = setTimeout(() => {
      if (socket !== ws) return
      if (ws.readyState !== 1) return disconnected(ws)
      ws.send('ping')
      heartbeat = setTimeout(() => disconnected(ws), 8000)
    }, 15000)
  }
  function connect() {
    retry = null
    let ws
    try {
      ws = new WebSocket('wss://ws.okx.com/ws/v5/' + path)
    } catch {
      disconnected(socket)
      return
    }
    socket = ws
    arm(ws)
    ws.onopen = () => {
      if (ws === socket) send('subscribe', [...topics.values()].map(t => t.arg))
    }
    ws.onclose = ws.onerror = () => disconnected(ws)
    ws.onmessage = ({ data }) => {
      if (ws !== socket) return
      arm(ws)
      if (data === 'pong') return
      let message
      try { message = JSON.parse(data) } catch { return }
      if (message?.event === 'error') return disconnected(ws)
      const entry = topics.get(topic(message?.arg))
      if (!entry || !Array.isArray(message.data)) return
      attempts = 0
      for (const listener of entry.listeners) listener.receive(message.data)
    }
  }
  return (arg, receive, offline) => {
    const key = topic(arg)
    if (!topics.has(key)) {
      topics.set(key, { arg, listeners: new Set() })
      send('subscribe', [arg])
    }
    const entry = topics.get(key)
    const listener = { receive, offline }
    entry.listeners.add(listener)
    if (!socket && !retry) connect()
    return () => {
      if (!entry.listeners.delete(listener) || entry.listeners.size) return
      topics.delete(key)
      if (topics.size) return send('unsubscribe', [arg])
      clearTimeout(retry)
      clearTimeout(heartbeat)
      connections.delete(path)
      const ws = socket
      socket = null
      ws?.close()
    }
  }
}

export function subscribe(path, arg, receive, offline) {
  if (!connections.has(path)) connections.set(path, connection(path))
  return connections.get(path)(arg, receive, offline)
}

function decimal(value) {
  return typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN
}
export function parseTicker(symbol, row, now = clock()) {
  if (row?.instType !== 'SPOT' || row.instId !== symbol + '-USDT') return null
  const [timestamp, price, open, high, low, volume] =
    [row.ts, row.last, row.open24h, row.high24h, row.low24h, row.vol24h].map(decimal)
  if (!Number.isSafeInteger(timestamp) || timestamp / 1000 < now - 90 || timestamp / 1000 > now + 5 ||
      ![price, open, high, low, volume].every(Number.isFinite) || low <= 0 || open <= 0 ||
      low > price || price > high || volume < 0) return null
  return { symbol, timestamp, price, changePct: (price - open) / open * 100, high, low, volume }
}

// null means irrelevant/invalid. A gap requires an authoritative HTTP window,
// including the final version of any candle that was forming at disconnect.
export function mergeCandle(frame, row, now = clock()) {
  if (!frame || !Array.isArray(row) || !['0', '1'].includes(row[8])) return null
  const [ms, open, high, low, close, volume] = row.slice(0, 6).map(decimal)
  const step = seconds[frame.interval]
  const time = ms / 1000
  if (!Number.isSafeInteger(ms) || !step || time % step || time > now + 5 ||
      time + step < now - 10 || ![open, high, low, close, volume].every(Number.isFinite) ||
      low <= 0 || high < Math.max(open, close) || low > Math.min(open, close) || volume < 0) return null
  const last = frame.candles.at(-1)
  if (time < last.time) return null
  const confirm = row[8]
  if (confirm === '1' && time + step > now + 5) return null
  if (time === last.time) {
    if (last.confirm === '1' || volume < last.volume ||
        (confirm === '0' && (high < last.high || low > last.low || last.open !== open))) return null
  } else if (time !== last.time + step || last.confirm === '0') return 'gap'
  const candles = time === last.time ? frame.candles.slice(0, -1) : frame.candles.slice(1)
  candles.push({ time, open, high, low, close, volume, confirm })
  return { ...frame, candles, candlesAsOf: Math.max(now, frame.candlesAsOf ?? frame.asOf), mode: 'live', transport: 'ws' }
}
