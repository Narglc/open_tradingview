CREATE TABLE IF NOT EXISTS okx_spot_usdt (
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  time INTEGER NOT NULL CHECK(time > 0),
  open REAL NOT NULL CHECK(open > 0),
  high REAL NOT NULL CHECK(high >= max(open, close)),
  low REAL NOT NULL CHECK(low > 0 AND low <= min(open, close)),
  close REAL NOT NULL CHECK(close > 0),
  volume REAL NOT NULL CHECK(volume >= 0),
  PRIMARY KEY (symbol, interval, time)
) WITHOUT ROWID;
