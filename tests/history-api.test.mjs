import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { marketMiddleware } from '../server/api.mjs';

const start = 1735689600; // 2025-01-01 00:00 UTC
const step = 300;
const row = time => [String(time * 1000), '12', '14', '10', '13.5', '2.75', '36', '36', '1'];
const ok = data => Response.json({ code: '0', data });
const history = (before, symbol = 'BTC', interval = '5m') =>
  '/api/history?' + new URLSearchParams({ symbol, interval, before });

async function request(url, method = 'GET') {
  const result = { headers: new Headers() };
  await marketMiddleware({ url, method }, {
    setHeader: (name, value) => result.headers.set(name, value),
    writeHead: status => { result.status = status; },
    end: text => { result.body = JSON.parse(text); },
  }, () => { result.status = 404; });
  return result;
}

test('history HTTP API', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

  await t.test('an unaligned cursor, two full pages, a short page and confirmed exhaustion', async t => {
    const rows = Array.from({ length: 603 }, (_, i) => row(start - i * step));
    const first = start + 17;
    const fetch = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
      assert.ok(signal instanceof AbortSignal);
      const target = new URL(url);
      assert.equal(target.origin + target.pathname, 'https://www.okx.com/api/v5/market/history-candles');
      const query = target.searchParams;
      assert.equal(query.get('instId'), 'BTC-USDT');
      assert.equal(query.get('bar'), '5m');
      assert.equal(query.get('limit'), '300');
      return ok(rows.filter(r => Number(r[0]) < Number(query.get('after'))).slice(0, 300));
    });

    let before = first;
    let count = 0;
    for (const size of [300, 300, 3, 0]) {
      const { status, headers, body } = await request(history(before));
      assert.equal(status, 200);
      assert.match(headers.get('Content-Type'), /application\/json/);
      assert.equal(headers.get('Cache-Control'), 'no-store');
      assert.equal(new URL(fetch.mock.calls.at(-1).arguments[0]).searchParams.get('after'), String(before * 1000));
      const candles = Array.from({ length: size }, (_, i) => ({
        time: start - (count + size - 1 - i) * step, open: 12, high: 14, low: 10, close: 13.5, volume: 2.75,
      }));
      assert.deepEqual(body, { symbol: 'BTC', interval: '5m', exchange: 'OKX', candles, hasMore: size > 0 });
      if (size) before = body.candles[0].time;
      count += size;
    }
    assert.equal(fetch.mock.callCount(), 4);
  });

  await t.test('validates required parameters before I/O and preserves the market route', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected fetch'); });
    for (const before of ['', '0', '-1', '1.25', '1e3', '0x20', ' 12', 'NaN', '9007199254741']) {
      assert.equal((await request(history(before))).status, 400, before);
    }
    for (const query of ['symbol=BTC&interval=5m', 'before=1&interval=5m', 'before=1&symbol=BTC',
      'symbol=BTC-USDT&interval=5m&before=1', 'symbol=BTC&interval=2m&before=1']) {
      assert.equal((await request('/api/history?' + query)).status, 400, query);
    }
    const rejected = await request(history(1), 'POST');
    assert.equal(rejected.status, 405);
    assert.equal(rejected.headers.get('Allow'), 'GET');
    assert.equal((await request('/api/history/unknown')).status, 404);
    const { status, body } = await request('/api/market?snapshot=1');
    assert.equal(status, 200);
    assert.deepEqual([body.symbol, body.interval, body.mode, body.candles.length], ['BTC', '5m', 'snapshot', 900]);
    assert.ok(Array.isArray(body.quotes));
    assert.equal(fetch.mock.callCount(), 0);
  });

  await t.test('filters boundary overlap before checking continuity and maps the daily bar to UTC', async t => {
    const day = 86400;
    const fetch = t.mock.method(globalThis, 'fetch', async () =>
      ok([start + 3 * day, start, start - day, start - 2 * day].map(row)));
    const { status, body } = await request(history(start, 'ETH', '1d'));
    assert.equal(status, 200);
    assert.deepEqual(body.candles.map(c => c.time), [start - 2 * day, start - day]);
    assert.equal(body.hasMore, true);
    const query = new URL(fetch.mock.calls[0].arguments[0]).searchParams;
    assert.equal(query.get('bar'), '1Dutc');
    assert.equal(query.get('instId'), 'ETH-USDT');
  });

  await t.test('upstream failures never become terminal pages and the same cursor can recover', async sub => {
    const path = history(start + 1, 'SOL');
    const fetch = sub.mock.method(globalThis, 'fetch');
    const failures = [
      ['HTTP error', () => Response.json({ code: '0', data: [] }, { status: 502 })],
      ['exchange error', () => Response.json({ code: '51000', data: [] })],
      ['malformed JSON', () => new Response('invalid JSON')],
      ['missing data', () => ok(null)],
      ['timeout', () => { throw new DOMException('timeout', 'TimeoutError'); }],
      ['upstream RangeError', () => { throw new RangeError('upstream failure'); }],
      ['oversized page', () => ok(Array.from({ length: 301 }, (_, i) => row(start - i * step)))],
      ['cursor did not advance', () => ok([row(start + step)])],
      ['missing boundary candle', () => ok([row(start - step)])],
      ['internal gap', () => ok([row(start), row(start - 2 * step)])],
      ['duplicate', () => ok([row(start), row(start)])],
      ['wrong order', () => ok([row(start - step), row(start)])],
      ['misaligned', () => ok([row(start - 1)])],
      ['invalid OHLC', () => ok([[String(start * 1000), '12', '11', '10', '12', '0']])],
      ['invalid volume', () => ok([[String(start * 1000), '12', '12', '10', '12', '-1']])],
    ];
    for (const [i, [label, respond]] of failures.entries()) {
      t.mock.timers.tick(2100);
      fetch.mock.mockImplementation(respond);
      const { status, body } = await request(path);
      assert.equal(status, 503, label);
      assert.deepEqual(Object.keys(body), ['error'], label);
      assert.equal(fetch.mock.callCount(), i + 1, label);
    }
    fetch.mock.mockImplementation(() => ok([row(start)]));
    assert.equal((await request(path)).body.candles[0].time, start);
    assert.equal(fetch.mock.callCount(), failures.length + 1);
  });

  await t.test('rate limits share Retry-After across history cursors and recover on demand', async sub => {
    const fetch = sub.mock.method(globalThis, 'fetch');
    for (const [status, code] of [[429, null], [200, '50011'], [200, '50040']]) {
      fetch.mock.mockImplementation(() => {
        t.mock.timers.tick(1500);
        return new Response(code ? JSON.stringify({ code }) : 'Too many requests', {
          status, headers: { 'Retry-After': '20' },
        });
      });
      const count = fetch.mock.callCount();
      const path = history(start + status, 'XRP');
      const first = await request(path);
      assert.equal(first.status, 503);
      assert.equal(first.headers.get('Retry-After'), '20');
      t.mock.timers.tick(19000);
      const other = await request(history(start, 'LINK'));
      assert.equal(other.status, 503);
      assert.equal(other.headers.get('Retry-After'), '1');
      assert.deepEqual(Object.keys(other.body), ['error']);
      assert.equal(fetch.mock.callCount(), count + 1);
      t.mock.timers.tick(1000);
    }
    fetch.mock.mockImplementation(() => ok([]));
    assert.equal((await request(history(start, 'LINK'))).body.hasMore, false);
    assert.equal(fetch.mock.callCount(), 4);
  });
});

test('a close invalidates forming history, including requests still in flight', async t => {
  const { getHistory } = await import('../server/market.mjs?history-close');
  t.mock.timers.enable({ apis: ['Date'], now: (start - 1) * 1000 });
  const forming = row(start - step);
  forming[4] = '11';
  forming[8] = '0';
  const gate = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (Date.now() >= start * 1000) return ok([row(start - step)]);
    return url.includes('ETH-') ? gate.promise : ok([forming]);
  });
  const page = symbol => getHistory(symbol, '5m', start);
  assert.equal((await page('BTC')).candles[0].confirm, '0');
  const pending = page('ETH');
  t.mock.timers.tick(2000);
  const final = Promise.all([page('BTC'), page('ETH')]);
  gate.resolve(ok([forming]));
  await pending;
  for (const result of await final) assert.equal(result.candles[0].close, 13.5);
  assert.equal((await page('ETH')).candles[0].close, 13.5);
  assert.equal(fetch.mock.callCount(), 4);
});

test('closed history retries unconfirmed data and supports legacy rows with no confirmation field', async t => {
  const { getHistory } = await import('../server/market.mjs?history-confirm');
  t.mock.timers.enable({ apis: ['Date'], now: (start + 1) * 1000 });
  const data = row(start - step);
  const fetch = t.mock.method(globalThis, 'fetch', async () => ok([data]));
  for (const flag of ['0', 'invalid']) {
    data[8] = flag;
    await assert.rejects(getHistory('BTC', '5m', start));
  }
  data.length = 6;
  assert.equal((await getHistory('BTC', '5m', start)).candles[0].close, 13.5);
  assert.equal(fetch.mock.callCount(), 3);
});

test('in-flight sharing, independently owned results and bounded, expiring history cache', async t => {
  const { getHistory } = await import('../server/market.mjs?history-cache');
  t.mock.timers.enable({ apis: ['Date'], now: start * 1000 + 86400000 });
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    const cursor = Number(new URL(url).searchParams.get('after')) / 1000;
    return ok([row(Math.floor((cursor - 1) / step) * step)]);
  });
  const page = before => getHistory('BTC', '5m', before);
  const [a, b] = await Promise.all([page(start), page(String(start))]);
  assert.equal(fetch.mock.callCount(), 1);
  a.candles[0].close = 0;
  assert.equal(b.candles[0].close, 13.5);
  assert.deepEqual(await page(start), b);
  for (let i = 1; i <= 64; i++) {
    if (i % 16 === 0) t.mock.timers.tick(2000);
    await page(start - i * step);
  }
  assert.equal(fetch.mock.callCount(), 65);
  await page(start - 64 * step);
  assert.equal(fetch.mock.callCount(), 65);
  await page(start);
  assert.equal(fetch.mock.callCount(), 66);
  t.mock.timers.tick(60000);
  await page(start);
  assert.equal(fetch.mock.callCount(), 67);
});

test('a burst of distinct history cursors has a separate request budget and makes no background retries', async t => {
  const { getHistory, getMarket } = await import('../server/market.mjs?history-budget');
  async function fixture(name) {
    const file = new URL('../server/snapshots/' + name + '.json', import.meta.url);
    return JSON.parse(await readFile(file, 'utf8'));
  }
  const [quotes, btc] = await Promise.all([fixture('quotes'), fixture('BTC')]);
  t.mock.timers.enable({ apis: ['Date'], now: quotes.fetchedAt * 1000 });
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/history-candles')) return ok([]);
    if (pathname.endsWith('/tickers')) return ok(quotes.data);
    assert.equal(pathname, '/api/v5/market/candles');
    return ok(btc['5m'].data.slice(0, Number(searchParams.get('limit'))));
  });
  const results = await Promise.allSettled(Array.from({ length: 24 }, (_, i) => getHistory('BTC', '5m', i + 1)));
  assert.equal(fetch.mock.callCount(), 16);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 16);
  const errors = results.filter(r => r.status === 'rejected');
  assert.ok(errors.every(r => r.reason.retryAfter === 2));
  const market = await getMarket('BTC', '5m');
  assert.equal(market.mode, 'live');
  assert.equal(market.candles.length, 900);
  assert.equal(fetch.mock.callCount(), 18);
  t.mock.timers.tick(2000);
  assert.equal(fetch.mock.callCount(), 18);
  assert.deepEqual((await getHistory('BTC', '5m', 24)).candles, []);
  assert.equal(fetch.mock.callCount(), 19);
});
