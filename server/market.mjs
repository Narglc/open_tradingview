// Public OKX USDT spot markets. All times exposed to callers are Unix seconds.
import { readFile } from 'node:fs/promises';
import { periods } from '../src/periods.js';

const symbols = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'LINK'];
const base = 'https://www.okx.com/api/v5/market';
const tickerUrl = base + '/tickers?instType=SPOT';
const historyEndpoint = base + '/history-candles';
const cacheMs = 5000;
const historyCacheMs = 60000;
const maxCacheEntries = 64;
const depth = 900;
const pageSize = 300;
const recentSize = 8;
const candleStarts = new Map([[base + '/candles', []], [historyEndpoint, []]]);
const cooldowns = new Map();
const clockTolerance = 5;
const tickerMaxAge = 90;
const liveCache = new Map();
const historyCache = new Map();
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

function parseCandles(rows, seconds, before = Infinity) {
  check(Array.isArray(rows) && rows.length > 0, 'Missing OKX candles');
  const candles = [];
  // OKX sends the newest bar first, including the forming bar.
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    check(Array.isArray(row) && row.length >= 6, 'Incomplete OKX candle');
    const [ms, o, h, l, c, v] = row;
    const time = timestamp(ms);
    check(Number(ms) % (seconds * 1000) === 0, 'Misaligned OKX candle');
    if (time >= before) continue;
    const confirm = row[8];
    check(confirm === undefined || confirm === '0' || confirm === '1', 'Invalid OKX candle confirmation');
    const open = decimal(o, 'open');
    const high = decimal(h, 'high');
    const low = decimal(l, 'low');
    const close = decimal(c, 'close');
    const volume = decimal(v, 'volume', true);
    check(low <= Math.min(open, close) && high >= Math.max(open, close), 'Invalid OKX candle range');
    const previous = candles.at(-1);
    check(!previous || time - previous.time === seconds, 'Missing, duplicate or unordered OKX candle');
    check(previous?.confirm !== '0', 'Unconfirmed interior OKX candle');
    const candle = { time, open, high, low, close, volume };
    // Only an explicit open flag overrides the usual time-based close check.
    if (confirm === '0') candle.confirm = confirm;
    candles.push(candle);
  }
  return candles;
}

function spotTickers(rows) {
  check(Array.isArray(rows), 'Missing OKX spot tickers');
  return new Map(rows.filter(row => row?.instType === 'SPOT').map(row => [row.instId, row]));
}

function parseQuotes(byId, fetchedAt, selected) {
  let asOf = fetchedAt;
  const quotes = [];
  for (const symbol of symbols) {
    try {
      const row = byId.get(symbol + '-USDT');
      check(row, 'Missing OKX ticker for ' + symbol);
      const time = timestamp(row.ts);
      checkAge(time, fetchedAt, tickerMaxAge, symbol + ' ticker');
      const price = decimal(row.last, 'last');
      const open = decimal(row.open24h, 'open24h');
      const high = decimal(row.high24h, 'high24h');
      const low = decimal(row.low24h, 'low24h');
      const volume = decimal(row.vol24h, 'vol24h', true); // Base currency, like candle vol.
      check(low <= price && price <= high, 'Invalid OKX ticker range');
      asOf = Math.min(asOf, time);
      quotes.push({ symbol, price, changePct: (price - open) / open * 100, high, low, volume });
    } catch (error) {
      if (symbol === selected) throw error;
    }
  }
  return { quotes, asOf };
}

// Share in-flight requests by URL. Historical cursors have their own bounded cache.
async function loadCached(cache, key, ttl, load) {
  const cached = cache.get(key);
  if (cached && Date.now() < cached.expires) return cached.value;
  if (pending.has(key)) return pending.get(key);
  const request = load(cached?.value).then(value => {
    cache.delete(key);
    cache.set(key, { value, expires: Date.now() + ttl });
    if (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value);
    return value;
  });
  pending.set(key, request);
  try {
    return await request;
  } finally {
    pending.delete(key);
  }
}

function rateLimitError(message, until) {
  const retryAfter = Math.max(1, Math.ceil((until - Date.now()) / 1000));
  return Object.assign(new Error(message), { retryAfter });
}

async function requestRows(url, signal) {
  const endpoint = url.split('?')[0];
  const now = Date.now();
  const cooldown = cooldowns.get(endpoint) ?? 0;
  if (now < cooldown) throw rateLimitError('OKX rate-limit cooldown', cooldown);
  const starts = candleStarts.get(endpoint);
  if (starts) {
    while (starts.length && starts[0] <= now - 2000) starts.shift();
    if (starts.length >= 16) throw rateLimitError('Local OKX candle request budget exhausted', starts[0] + 2000);
    starts.push(now);
  }
  const response = await fetch(url, { signal, cache: 'no-store' });
  const body = await response.json().catch(() => null);
  if (response.status === 429 || body?.code === '50011' || body?.code === '50040') {
    const retry = response.headers.get('retry-after');
    const seconds = Number(retry);
    const receivedAt = Date.now();
    const until = Number.isFinite(seconds) ? receivedAt + seconds * 1000 : Date.parse(retry);
    const retryAt = Math.max(receivedAt + 10000, until || 0, cooldowns.get(endpoint) ?? 0);
    cooldowns.set(endpoint, retryAt);
    throw rateLimitError('OKX rate limited', retryAt);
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
      check(older.length === needed && older.at(-1).time === cursor - seconds &&
        older.at(-1).confirm !== '0', 'Incomplete OKX page boundary');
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

export class MarketParameterError extends RangeError {}

export function marketPeriod(symbol, interval) {
  if (!symbols.includes(symbol)) throw new MarketParameterError('Unsupported market symbol');
  if (!Object.hasOwn(periods, interval)) throw new MarketParameterError('Unsupported market interval');
  return periods[interval];
}

export async function getHistory(symbol, interval, before, store, at = null) {
  const [bar, seconds] = marketPeriod(symbol, interval);
  if (typeof before === 'string' && /^\d+$/.test(before)) before = Number(before);
  if (!Number.isSafeInteger(before) || before <= 0 || !Number.isSafeInteger(before * 1000)) {
    throw new MarketParameterError('Invalid history cursor');
  }
  const query = new URLSearchParams({ instId: symbol + '-USDT', bar, limit: pageSize, after: before * 1000 });
  const url = historyEndpoint + '?' + query;
  const latest = Math.floor((before - 1) / seconds) * seconds;
  const current = Math.floor(nowSeconds() / seconds) * seconds;
  const closed = latest < current;
  // An explicit cache jump can use a shorter local segment. Ordinary paging
  // and backfill require a complete page and retain the exchange cursor.
  let local;
  if (at !== null) {
    if (typeof at === 'string' && /^\d+$/.test(at)) at = Number(at);
    if (!Number.isSafeInteger(at) || at <= 0 || at % seconds !== 0 || at > latest ||
        at <= latest - pageSize * seconds) throw new MarketParameterError('Invalid cache target');
    if (at < current) local = store?.readAround(symbol, interval, seconds, at, Math.min(before, current), pageSize);
  } else if (closed) {
    local = store?.read(symbol, interval, seconds, latest, pageSize);
  }
  if (local) return { symbol, interval, exchange: 'OKX', candles: local, hasMore: true, local: true };
  // Never share a forming page (even in flight) with a post-close reader.
  const key = closed ? url : url + '#' + current;
  const candles = await loadCached(historyCache, key, closed ? historyCacheMs : cacheMs, async () => {
    const rows = await requestRows(url, AbortSignal.timeout(4000));
    check(Array.isArray(rows) && rows.length <= pageSize, 'Invalid OKX history page');
    if (!rows.length) return [];
    const older = parseCandles(rows, seconds, before);
    check(older.length > 0, 'OKX history cursor did not advance');
    if (closed) check(older.at(-1).time === latest, 'Incomplete OKX history page boundary');
    check(older.at(-1).time >= current || older.at(-1).confirm !== '0', 'OKX candle not yet confirmed');
    store?.write(symbol, interval, seconds, older.filter(c => c.time < current));
    return older;
  });
  // A short page still advances the cursor. Only a successful empty page confirms exhaustion.
  return { symbol, interval, exchange: 'OKX', candles: structuredClone(candles), hasMore: candles.length > 0 };
}

// snapshotOnly serves a known-good observation immediately. A normal call refreshes
// from OKX, falling back to the last successful observation or the bundled capture.
export async function getMarket(symbol, interval, { snapshotOnly = false, store } = {}) {
  const [bar, seconds] = marketPeriod(symbol, interval);
  if (typeof snapshotOnly !== 'boolean') throw new TypeError('snapshotOnly must be boolean');
  const url = base + '/candles?instId=' + symbol + '-USDT&bar=' + bar;
  const market = { symbol, interval, exchange: 'OKX' };
  let liveError;
  if (!snapshotOnly) {
    try {
      const [series, tickers] = await Promise.all([
        loadCached(liveCache, url, cacheMs, cached => refreshSeries(symbol, interval, url, seconds, cached)),
        loadCached(liveCache, tickerUrl, cacheMs, async () => spotTickers(await requestRows(tickerUrl, AbortSignal.timeout(4000)))),
      ]);
      const { quotes, asOf } = parseQuotes(tickers, nowSeconds(), symbol);
      store?.write(symbol, interval, seconds, series.candles, series.asOf);
      const result = { ...market, asOf: Math.min(series.asOf, asOf), candlesAsOf: series.asOf,
        candles: series.candles, quotes };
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
    const { quotes, asOf } = parseQuotes(spotTickers(tickers.data), tickers.fetchedAt, symbol);
    return { ...market, mode: 'snapshot', asOf: Math.min(series.asOf, asOf), candlesAsOf: series.asOf,
      candles: series.candles, quotes };
  } catch (error) {
    throw new Error('Market unavailable for ' + symbol + ' ' + interval + '. ' +
      (liveError ? 'Live: ' + liveError.message + '. ' : '') + 'Snapshot: ' + error.message, { cause: error });
  }
}
