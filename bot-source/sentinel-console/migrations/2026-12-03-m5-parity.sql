CREATE TABLE IF NOT EXISTS sentinel_stream.m5_parity(symbol text NOT NULL,minute timestamptz NOT NULL,max_bps double precision NOT NULL,within_tolerance boolean NOT NULL,observed_at timestamptz NOT NULL,PRIMARY KEY(symbol,minute));
GRANT SELECT,INSERT,DELETE ON sentinel_stream.m5_parity TO sentinel_stream_worker;
