-- Read-only dashboard cache, isolated from trading strategy candle input.
CREATE TABLE IF NOT EXISTS sentinel_nexus_market_candles (
 account_id text NOT NULL,
 symbol text NOT NULL CHECK (symbol ~ '^[A-Za-z0-9._#-]{2,24}$'),
 native_symbol text NOT NULL CHECK (native_symbol ~ '^[A-Za-z0-9._#-]{2,24}$'),
 timeframe text NOT NULL CHECK (timeframe = 'H1'),
 bar_time timestamptz NOT NULL,
 open numeric NOT NULL CHECK (open>0),
 high numeric NOT NULL CHECK (high>0),
 low numeric NOT NULL CHECK (low>0),
 close numeric NOT NULL CHECK (close>0),
 fetched_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(account_id,symbol,native_symbol,timeframe,bar_time),
 CHECK (high>=greatest(open,close) AND low<=least(open,close)),
 CHECK (date_trunc('minute',bar_time)=bar_time)
);
