// Public OKX USDT spot markets. All times exposed to callers are Unix seconds.
import { readFile } from 'node:fs/promises';

const symbols = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'LINK'];
const periods = new Map([
  ['1m', ['1m', 60]], ['5m', ['5m', 300]], ['15m', ['15m', 900]],
  ['1h', ['1H', 3600]], ['4h', ['4H', 14400]], ['1d', ['1Dutc', 86400]],
]);
const base = 'https://www.okx.com/api/v5/market';
const tickerUrl = base + '/tickers?instType=SPOT';
const cacheMs = 5000;
const depth = 900;
const pageSize = 300;
const recentSize = 8;
const candleStarts = [];
const cooldowns = new Map();
const clockTolerance = 5;
const tickerMaxAge = 90;
const liveCache = new Map();
const pending = new Map();
const retryBackfillAt = new Map();
const lastGood = new Map();
const nowSeconds = () => Math.floor(Date.now() / 1000);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function decimal(value, field, allowZero = false) {
  const number = Number(value);
  check(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) &&
    Number.isFinite(number) && (allowZero || number > 0), 'Invalid OKX ' + field);
  return number;
}

function timestamp(ms) {
  const value = decimal(ms, 'timestamp');
  check(Number.isSafeInteger(value), 'Invalid OKX millisecond timestamp');
  return Math.floor(value / 1000);
}

function checkAge(time, reference, maxAge, label) {
  const age = reference - time;
  check(age >= -clockTolerance && age <= maxAge, 'Stale or future OKX ' + label);
}

function parseCandles(rows, seconds) {
  check(Array.isArray(rows) && rows.length > 0, 'Missing OKX candles');
  const candles = rows.map(row => {
    check(Array.isArray(row) && row.length >= 6, 'Incomplete OKX candle');
    const [ms, o, h, l, c, v] = row;
    const time = timestamp(ms);
    check(Number(ms) % (seconds * 1000) === 0, 'Misaligned OKX candle');
    const open = decimal(o, 'open');
    const high = decimal(h, 'high');
    const low = decimal(l, 'low');
    const close = decimal(c, 'close');
    const volume = decimal(v, 'volume', true);
    check(low <= Math.min(open, close) && high >= Math.max(open, close), 'Invalid OKX candle range');
    return { time, open, high, low, close, volume };
  }).reverse(); // OKX sends the newest bar first, including the forming bar.
  for (let i = 1; i < candles.length; i++) {
    check(candles[i].time - candles[i - 1].time === seconds, 'Missing, duplicate or unordered OKX candle');
  }
  return candles;
}

function parseQuotes(rows, fetchedAt) {
  check(Array.isArray(rows), 'Missing OKX spot tickers');
  const byId = new Map(rows.filter(row => row?.instType === 'SPOT').map(row => [row.instId, row]));
  let asOf = fetchedAt;
  const quotes = symbols.map(symbol => {
    const row = byId.get(symbol + '-USDT');
    check(row, 'Missing OKX ticker for ' + symbol);
    const time = timestamp(row.ts);
    checkAge(time, fetchedAt, tickerMaxAge, symbol + ' ticker');
    asOf = Math.min(asOf, time);
    const price = decimal(row.last, 'last');
    const open = decimal(row.open24h, 'open24h');
    const high = decimal(row.high24h, 'high24h');
    const low = decimal(row.low24h, 'low24h');
    const volume = decimal(row.vol24h, 'vol24h', true); // Base currency, like candle vol.
    check(low <= price && price <= high, 'Invalid OKX ticker range');
    return { symbol, price, changePct: (price - open) / open * 100, high, low, volume };
  });
  return { quotes, asOf };
}

// Share one in-flight refresh per market, and one ticker request for all markets.
async function loadLive(key, load) {
  const cached = liveCache.get(key);
  if (cached && Date.now() < cached.expires) return cached.value;
  if (pending.has(key)) return pending.get(key);
  const request = load(cached?.value).then(value => {
    liveCache.set(key, { value, expires: Date.now() + cacheMs });
    return value;
  });
  pending.set(key, request);
  try {
    return await request;
  } finally {
    pending.delete(key);
  }
}

async function requestRows(url, signal) {
  const endpoint = url.split('?')[0];
  const now = Date.now();
  check(now >= (cooldowns.get(endpoint) ?? 0), 'OKX rate-limit cooldown');
  if (endpoint === base + '/candles') {
    while (candleStarts.length && candleStarts[0] <= now - 2000) candleStarts.shift();
    check(candleStarts.length < 16, 'Local OKX candle request budget exhausted');
    candleStarts.push(now);
  }
  const response = await fetch(url, { signal, cache: 'no-store' });
  const body = await response.json().catch(() => null);
  if (response.status === 429 || body?.code === '50011' || body?.code === '50040') {
    const retry = response.headers.get('retry-after');
    const seconds = Number(retry);
    const until = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(retry);
    cooldowns.set(endpoint, Math.max(Date.now() + 10000, until || 0, cooldowns.get(endpoint) ?? 0));
    throw new Error('OKX rate limited');
  }
  check(response.ok, 'OKX HTTP ' + response.status);
  check(body?.code === '0', 'OKX API error ' + body?.code);
  return body.data;
}

const files = new Map();
function snapshotFile(name) {
  if (!files.has(name)) {
    const read = readFile(new URL('./snapshots/' + name + '.json', import.meta.url), 'utf8')
      .then(JSON.parse).catch(error => { files.delete(name); throw error; });
    files.set(name, read);
  }
  return files.get(name);
}

function verifyRecord(record, source) {
  check(record?.source === source && Number.isSafeInteger(record.fetchedAt) &&
    record.fetchedAt > 0 && record.fetchedAt <= nowSeconds() + clockTolerance, 'Invalid snapshot provenance');
}

async function snapshotSeries(symbol, interval, key, seconds) {
  const record = (await snapshotFile(symbol))[interval];
  // Older captures of this same public instrument used limit=200.
  const limit = record?.data?.length === 200 ? 200 : pageSize;
  verifyRecord(record, key + '&limit=' + limit);
  const candles = parseCandles(record.data, seconds);
  checkAge(candles.at(-1).time, record.fetchedAt, seconds + clockTolerance, 'snapshot candle');
  return { candles, asOf: record.fetchedAt };
}

async function refreshSeries(symbol, interval, key, seconds, cached) {
  check(Date.now() >= (retryBackfillAt.get(key) ?? 0), 'OKX history refresh cooldown');
  const seed = cached ?? await snapshotSeries(symbol, interval, key, seconds).catch(() => null);
  const previous = seed?.candles ?? [];
  const last = previous.at(-1)?.time;
  // Include the old forming candle even if the market has moved several bars.
  const elapsedBars = Math.floor(nowSeconds() / seconds) - last / seconds;
  const limit = previous.length >= depth ? Math.min(pageSize, Math.max(recentSize, elapsedBars + 2)) : pageSize;
  const signal = AbortSignal.timeout(4000); // One deadline for the entire page walk.
  const head = await requestRows(key + '&limit=' + limit, signal);
  let candles = parseCandles(head, seconds);
  const asOf = nowSeconds();
  checkAge(candles.at(-1).time, asOf, seconds + clockTolerance, 'candle');
  check(!previous.length || candles.at(-1).time >= last, 'OKX candle window moved backwards');

  while (candles.length < depth) {
    const first = candles[0].time;
    // Only reuse the prefix when the fresh window covers the old forming bar.
    if (previous.length && first <= last && first > previous[0].time) {
      const count = (first - previous[0].time) / seconds;
      candles = previous.slice(0, count).concat(candles);
      if (candles.length >= depth) break;
    }
    const needed = Math.min(pageSize, depth - candles.length);
    const cursor = candles[0].time;
    try {
      const rows = await requestRows(key + '&limit=' + needed + '&after=' + cursor * 1000, signal);
      const older = parseCandles(rows, seconds);
      check(older.length === needed && older.at(-1).time === cursor - seconds, 'Incomplete OKX page boundary');
      candles = older.concat(candles);
    } catch (error) {
      // An incomplete rebuild stays private. Allow normal polling to serve the
      // last complete snapshot without repeating a failed page walk every 8s.
      retryBackfillAt.set(key, Date.now() + 30000);
      throw error;
    }
  }
  return { candles: candles.slice(-depth), asOf };
}

// snapshotOnly serves a known-good observation immediately. A normal call refreshes
// from OKX, falling back to the last successful observation or the bundled capture.
export async function getMarket(symbol, interval, { snapshotOnly = false } = {}) {
  if (!symbols.includes(symbol)) throw new RangeError('Unsupported market symbol');
  if (!periods.has(interval)) throw new RangeError('Unsupported market interval');
  if (typeof snapshotOnly !== 'boolean') throw new TypeError('snapshotOnly must be boolean');
  const [bar, seconds] = periods.get(interval);
  const url = base + '/candles?instId=' + symbol + '-USDT&bar=' + bar;
  const market = { symbol, interval, exchange: 'OKX' };
  let liveError;
  if (!snapshotOnly) {
    try {
      const [series, tickers] = await Promise.all([
        loadLive(url, cached => refreshSeries(symbol, interval, url, seconds, cached)),
        loadLive(tickerUrl, async () => parseQuotes(await requestRows(tickerUrl, AbortSignal.timeout(4000)), nowSeconds())),
      ]);
      const result = { ...market, asOf: Math.min(series.asOf, tickers.asOf),
        candles: series.candles, quotes: tickers.quotes };
      lastGood.set(url, result);
      return structuredClone({ ...result, mode: 'live' });
    } catch (error) {
      liveError = error;
    }
  }
  const previous = lastGood.get(url);
  if (previous) return structuredClone({ ...previous, mode: 'snapshot' });
  try {
    const [series, tickers] = await Promise.all([
      snapshotSeries(symbol, interval, url, seconds), snapshotFile('quotes'),
    ]);
    verifyRecord(tickers, tickerUrl);
    const { quotes, asOf } = parseQuotes(tickers.data, tickers.fetchedAt);
    return { ...market, mode: 'snapshot', asOf: Math.min(series.asOf, asOf), candles: series.candles, quotes };
  } catch (error) {
    throw new Error('Market unavailable for ' + symbol + ' ' + interval + '. ' +
      (liveError ? 'Live: ' + liveError.message + '. ' : '') + 'Snapshot: ' + error.message, { cause: error });
  }
}
