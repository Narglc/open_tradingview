"""Seed the local OKX spot cache from Freqtrade Feather files, without modifying them."""
import argparse
import math
import sqlite3
import time
from pathlib import Path

import pyarrow.feather as feather

ROOT = Path(__file__).resolve().parents[1]
PERIODS = {"1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400}
SYMBOLS = ("BTC", "ETH", "SOL", "XRP", "DOGE", "LINK")
FIELDS = ["date", "open", "high", "low", "close", "volume"]


def records(path, symbol, interval):
    table = feather.read_table(path, columns=FIELDS)
    step = PERIODS[interval]
    if str(table["date"].type.tz) != "UTC":
        raise ValueError(f"{path.name}: expected UTC timestamps")
    table = table.set_column(0, "date", table["date"].cast("timestamp[ms]").cast("int64"))
    now = int(time.time())
    previous = 0
    # No confirmation bit in Feather. Only use bars with a successor.
    for batch in table.slice(0, max(0, table.num_rows - 1)).to_batches(max_chunksize=8192):
        for ms, *values in zip(*(col.to_pylist() for col in batch.columns)):
            ts = ms // 1000
            if ms % (step * 1000) or ts <= previous or not all(map(math.isfinite, values)):
                raise ValueError(f"{path.name}: invalid candle at {ms}")
            previous = ts
            if ts + step <= now:
                yield symbol, interval, ts, *values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Freqtrade OKX spot data directory")
    parser.add_argument("--db", type=Path, default=ROOT / ".runtime/candles.sqlite")
    args = parser.parse_args()
    files = [(args.directory / f"{symbol}_USDT-{interval}.feather", symbol, interval)
             for symbol in SYMBOLS for interval in PERIODS]
    # Only exact spot filenames, never a futures subdirectory or a derivative suffix.
    files = [entry for entry in files if entry[0].is_file()]
    if args.directory.name.lower() != "okx" or not files:
        parser.error("select the okx directory containing OKX spot Feather files")
    args.db.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(args.db) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript((ROOT / "server/candles.sql").read_text(encoding="utf-8"))
        for path, symbol, interval in files:
            before = db.total_changes
            db.executemany("INSERT INTO okx_spot_usdt VALUES (?,?,?,?,?,?,?,?) "
                           "ON CONFLICT(symbol,interval,time) DO NOTHING",
                           records(path, symbol, interval))
            print(path.name, db.total_changes - before, flush=True)
        print("New closed candles:", db.total_changes)
    db.close()


if __name__ == "__main__":
    main()
