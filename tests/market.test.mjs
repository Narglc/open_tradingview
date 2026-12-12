import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const symbols = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'LINK'];
const periods = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const fixture = async name => JSON.parse(await readFile(
  new URL('../server/snapshots/' + name + '.json', import.meta.url), 'utf8'));
const btc = await fixture('BTC');
const tickers = await fixture('quotes');
let instance = 0;
const freshMarket = async () => (await import('../server/market.mjs?test=' + ++instance)).getMarket;

// Replay the captured responses against their own observation time.
async function replay(t, mutate = () => {}) {
  const getMarket = await freshMarket();
  t.mock.timers.enable({ apis: ['Date'], now: tickers.fetchedAt * 1000 });
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    const target = new URL(url);
    const isTicker = target.pathname.endsWith('/tickers');
    const rows = isTicker ? tickers.data : (await fixture(target.searchParams.get('instId').split('-')[0]))['5m'].data;
    const data = structuredClone(isTicker ? rows : rows.slice(0, Number(target.searchParams.get('limit'))));
    mutate(data, isTicker);
    return Response.json({ code: '0', data });
  });
  return { getMarket, fetch };
}

test('every offline selection returns 900 contiguous candles and six matching spot quotes', async t => {
  const getMarket = await freshMarket();
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network'); });
  for (const symbol of symbols) {
    const records = await fixture(symbol);
    for (const [interval, seconds] of Object.entries(periods)) {
      const result = await getMarket(symbol, interval, { snapshotOnly: true });
      assert.equal(result.mode, 'snapshot');
      assert.equal(result.exchange, 'OKX');
      assert.equal(result.symbol, symbol);
      assert.equal(result.interval, interval);
      const record = records[interval];
      assert.deepEqual(record.pages.map(p => p.count), [300, 300, 300]);
      for (const [i, page] of record.pages.entries()) {
        const expectedSource = i ? record.source + '&after=' + record.data[i * 300 - 1][0] : record.source;
        assert.equal(page.source, expectedSource);
        assert.ok(page.fetchedAt >= record.fetchedAt);
      }
      const times = tickers.data.map(row => Math.floor(Number(row.ts) / 1000));
      assert.equal(result.asOf, Math.min(record.fetchedAt, tickers.fetchedAt, ...times));
      assert.equal(result.candlesAsOf, record.fetchedAt);
      assert.equal(result.candles.length, 900);
      for (const [i, candle] of result.candles.entries()) {
        const [ms, open, high, low, close, volume] = record.data.at(-1 - i).map(Number);
        const { confirm, ...ohlcv } = candle;
        assert.deepEqual(ohlcv, { time: ms / 1000, open, high, low, close, volume });
        if (i === 899) assert.equal(confirm, '0');
        if (i) assert.equal(candle.time - result.candles[i - 1].time, seconds);
      }
      assert.deepEqual(result.quotes.map(q => q.symbol), symbols);
      for (const q of result.quotes) {
        const row = tickers.data.find(r => r.instId === q.symbol + '-USDT');
        assert.deepEqual(q, { symbol: q.symbol, price: +row.last,
          changePct: (row.last - row.open24h) / row.open24h * 100,
          high: +row.high24h, low: +row.low24h, volume: +row.vol24h });
      }
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('invalid arguments fail before I/O', async t => {
  const getMarket = await freshMarket();
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const args of [['BTC-USDT', '5m'], ['../BTC', '5m'], ['BTC', 'toString'], ['BTC', 5]]) {
    await assert.rejects(getMarket(...args), RangeError);
  }
  await assert.rejects(getMarket('BTC', '5m', { snapshotOnly: 'false' }), TypeError);
  assert.equal(fetch.mock.callCount(), 0);
});

test('parallel requests share candles by market and tickers across markets', async t => {
  const { getMarket, fetch } = await replay(t);
  const [first, second, other] = await Promise.all(['BTC', 'BTC', 'ETH'].map(s => getMarket(s, '5m')));
  for (const result of [first, second, other]) assert.equal(result.mode, 'live');
  assert.equal(fetch.mock.callCount(), 3);
  first.candles.length = 0;
  first.quotes.length = 0;
  assert.deepEqual(await getMarket('BTC', '5m'), second);
  assert.equal(fetch.mock.callCount(), 3);
  t.mock.timers.tick(5100);
  assert.equal((await getMarket('BTC', '5m')).mode, 'live');
  assert.equal(fetch.mock.callCount(), 5);
});

test('failed refresh preserves the last complete observation and recovers', async t => {
  const { getMarket, fetch } = await replay(t);
  const live = await getMarket('BTC', '5m');
  t.mock.timers.tick(5100);
  fetch.mock.mockImplementation(async () => { throw new DOMException('Timed out', 'TimeoutError'); });
  assert.deepEqual(await getMarket('BTC', '5m'), { ...live, mode: 'snapshot' });
  // Reinstall a successful response now that the exchange is reachable again.
  fetch.mock.mockImplementation(async url => Response.json({
    code: '0', data: url.includes('/tickers') ? tickers.data : btc['5m'].data.slice(0, 8),
  }));
  assert.equal((await getMarket('BTC', '5m')).mode, 'live');
});

const badCandles = {
  'empty series': rows => { rows.length = 0; },
  'duplicate time': rows => { rows[1][0] = rows[0][0]; },
  'reverse order': rows => rows.reverse(),
  'missing bar': rows => rows.splice(5, 1),
  'invalid OHLC range': rows => { rows[0][2] = '1'; },
  'missing volume': rows => { rows[0][5] = ''; },
  'negative volume': rows => { rows[0][5] = '-12'; },
  'stale series': rows => rows.splice(0, 3),
};
const badTickers = {
  'missing market': row => { row.instId = 'OTHER-USDT'; },
  'wrong product': row => { row.instType = 'SWAP'; },
  'stale ticker': row => { row.ts = String(Number(row.ts) - 180000); },
  'future ticker': row => { row.ts = String(Number(row.ts) + 180000); },
  'missing 24h open': row => { row.open24h = ''; },
};

for (const [group, cases] of Object.entries({ candles: badCandles, tickers: badTickers })) {
  for (const [label, mutate] of Object.entries(cases)) {
    test(group + ' with ' + label + ' falls back to the dated startup snapshot', async t => {
      const { getMarket } = await replay(t, (rows, isTicker) => {
        if (isTicker === (group === 'tickers')) mutate(isTicker ? rows.find(r => r.instId === 'BTC-USDT') : rows);
      });
      const offline = await getMarket('BTC', '5m', { snapshotOnly: true });
      assert.deepEqual(await getMarket('BTC', '5m'), offline);
    });
  }
}

test('invalid watchlist rows are isolated even when the affected market shares the ticker request', async t => {
  const { getMarket, fetch } = await replay(t, (rows, isTicker) => {
    if (!isTicker) return;
    Object.values(badTickers).forEach((mutate, i) => mutate(rows.find(r => r.instId === symbols[i + 1] + '-USDT')));
  });
  const [eth, live] = await Promise.all([getMarket('ETH', '5m'), getMarket('BTC', '5m')]);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(eth.mode, 'snapshot');
  assert.equal(live.mode, 'live');
  assert.deepEqual(live.quotes.map(q => q.symbol), ['BTC']);
});

test('candle observation time advances independently of LINK and survives BTC fallback', async t => {
  let lag = 0;
  let staleBTC = false;
  const { getMarket } = await replay(t, (rows, isTicker) => {
    if (isTicker) for (const row of rows) row.ts = String(Date.now() - (row.instId === 'LINK-USDT' ? lag : 0));
    if (isTicker && staleBTC) badTickers['stale ticker'](rows.find(r => r.instId === 'BTC-USDT'));
  });
  const first = await getMarket('BTC', '5m');
  t.mock.timers.tick(8000);
  lag = 30000;
  const second = await getMarket('BTC', '5m');
  assert.ok(second.asOf < first.asOf);
  assert.equal(second.candlesAsOf, first.candlesAsOf + 8);
  t.mock.timers.tick(8000);
  lag = 91000;
  const third = await getMarket('BTC', '5m');
  assert.equal(third.mode, 'live');
  assert.equal(third.candlesAsOf, second.candlesAsOf + 8);
  assert.equal(third.quotes.length, 5);
  assert.ok(!third.quotes.some(q => q.symbol === 'LINK'));
  assert.deepEqual(await getMarket('BTC', '5m', { snapshotOnly: true }), { ...third, mode: 'snapshot' });
  staleBTC = true;
  t.mock.timers.tick(8000);
  assert.deepEqual(await getMarket('BTC', '5m'), { ...third, mode: 'snapshot' });
});

test('a stalled cold-start request times out and returns the offline capture', async t => {
  const getMarket = await freshMarket();
  const fetch = t.mock.method(globalThis, 'fetch', (_url, { signal }) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(Response.error()), 10000);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      }, { once: true });
    })
  );
  const expected = await getMarket('BTC', '5m', { snapshotOnly: true });
  assert.deepEqual(await getMarket('BTC', '5m'), expected);
  assert.equal(fetch.mock.callCount(), 2);
  await Promise.allSettled(fetch.mock.calls.map(call => call.result));
  for (const call of fetch.mock.calls) assert.equal(call.arguments[1].signal.reason.name, 'TimeoutError');
});

// Advance only timestamps in the mock exchange. Prices/volumes are captured OKX
// rows. Using different row offsets for the overlap exercises forming-bar replacement.
for (const bars of [1, 350, 1440]) {
  test('recovers a 1m snapshot after ' + bars + ' bars, then polls only the tail', async t => {
    const getMarket = await freshMarket();
    const raw = btc['1m'].data;
    const rows = raw.map(([ms, ...values]) => [String(Number(ms) + bars * 60000), ...values]);
    const head = Number(rows[0][0]);
    const time = Math.max(head + 2000, tickers.fetchedAt * 1000);
    t.mock.timers.enable({ apis: ['Date'], now: time });
    const pages = [];
    t.mock.method(globalThis, 'fetch', async url => {
      const query = new URL(url).searchParams;
      if (!query.has('bar')) {
        return Response.json({ code: '0', data: tickers.data.map(r => ({ ...r, ts: String(Date.now()) })) });
      }
      const limit = Number(query.get('limit'));
      const cursor = Number(query.get('after')) || Infinity;
      pages.push({ limit, cursor });
      return Response.json({ code: '0', data: rows.filter(r => Number(r[0]) < cursor).slice(0, limit) });
    });
    const live = await getMarket('BTC', '1m');
    assert.equal(live.mode, 'live');
    assert.equal(live.candles.length, 900);
    assert.equal(live.candles.at(-1).time, head / 1000);
    assert.equal(live.candles.at(-900).time, head / 1000 - 899 * 60);
    for (const [i, candle] of live.candles.entries()) {
      assert.equal(candle.time, live.candles[0].time + i * 60);
    }
    const overlap = live.candles.find(c => c.time === Number(raw[0][0]) / 1000);
    if (bars < 900) assert.equal(overlap.close, Number(rows[bars][4]));
    assert.equal(pages.length, bars === 1 ? 1 : bars === 350 ? 2 : 3);
    const count = pages.length;
    t.mock.timers.tick(8000);
    const next = await getMarket('BTC', '1m');
    assert.deepEqual(next.candles, live.candles);
    assert.deepEqual(pages.slice(count), [{ limit: 8, cursor: Infinity }]);
  });
}

for (const [status, code] of [[429, null], [200, '50011']]) {
  test('rate limit ' + status + '/' + code + ' shares a cooldown and respects Retry-After', async t => {
    const { getMarket, fetch } = await replay(t);
    const captured = await getMarket('BTC', '5m', { snapshotOnly: true });
    let candleRequests = 0;
    fetch.mock.mockImplementation(async url => {
      if (url.includes('/tickers')) return Response.json({ code: '0', data: tickers.data });
      candleRequests++;
      if (candleRequests === 1) {
        return new Response(code ? JSON.stringify({ code }) : 'Too many requests', {
          status, headers: { 'retry-after': '20' },
        });
      }
      return Response.json({ code: '0', data: btc['5m'].data.slice(0, 8) });
    });
    assert.deepEqual(await getMarket('BTC', '5m'), captured);
    for (let n = 0; n < 2; n++) {
      t.mock.timers.tick(8000);
      assert.equal((await getMarket('ETH', '5m')).mode, 'snapshot');
      assert.equal(candleRequests, 1);
    }
    t.mock.timers.tick(4100);
    assert.equal((await getMarket('BTC', '5m')).mode, 'live');
    assert.equal(candleRequests, 2);
  });
}

test('a failed page boundary returns the dated snapshot and backs off the whole rebuild', async t => {
  const getMarket = await freshMarket();
  const day = 86400000;
  const raw = btc['1m'].data;
  const time = Number(raw[0][0]) + day + 1000;
  t.mock.timers.enable({ apis: ['Date'], now: time });
  let count = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('/tickers')) {
      return Response.json({ code: '0', data: tickers.data.map(r => ({ ...r, ts: String(Date.now()) })) });
    }
    count++;
    // Repeating the head page violates the historical cursor.
    const data = raw.slice(0, 300).map(([ms, ...fields]) => [String(Number(ms) + day), ...fields]);
    return Response.json({ code: '0', data });
  });
  const snapshot = await getMarket('BTC', '1m', { snapshotOnly: true });
  assert.deepEqual(await getMarket('BTC', '1m'), snapshot);
  assert.equal(count, 2);
  t.mock.timers.tick(8000);
  assert.deepEqual(await getMarket('BTC', '1m'), snapshot);
  assert.equal(count, 2);
});

test('a burst across markets shares tickers and stays within the candle request budget', async t => {
  const getMarket = await freshMarket();
  t.mock.timers.enable({ apis: ['Date'], now: tickers.fetchedAt * 1000 });
  let candleRequests = 0;
  let tickerRequests = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const q = new URL(url).searchParams;
    if (!q.has('bar')) {
      tickerRequests++;
      return Response.json({ code: '0', data: tickers.data });
    }
    candleRequests++;
    const interval = q.get('bar').toLowerCase().replace('utc', '');
    const series = (await fixture(q.get('instId').split('-')[0]))[interval].data;
    return Response.json({ code: '0', data: series.slice(0, Number(q.get('limit'))) });
  });
  const requests = symbols.flatMap(s => Object.keys(periods).map(i => [s, i]));
  const results = await Promise.all(requests.map(args => getMarket(...args)));
  assert.equal(candleRequests, 16);
  assert.equal(tickerRequests, 1);
  assert.ok(results.every(r => r.candles.length === 900));
  const fallback = results.find(r => r.mode === 'snapshot' && r.interval !== '1m');
  assert.ok(fallback);
  t.mock.timers.tick(2100);
  assert.equal((await getMarket(fallback.symbol, fallback.interval)).mode, 'live');
});
