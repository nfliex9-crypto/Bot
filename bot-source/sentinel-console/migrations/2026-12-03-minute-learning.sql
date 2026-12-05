CREATE TABLE IF NOT EXISTS sentinel_stream.m1_cycles(slot timestamptz PRIMARY KEY,status text NOT NULL,payload jsonb,finished_at timestamptz);
CREATE TABLE IF NOT EXISTS sentinel_stream.m1_state(symbol text PRIMARY KEY,bar_time timestamptz NOT NULL,model jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS sentinel_stream.m1_observations(symbol text NOT NULL,minute timestamptz NOT NULL,payload jsonb NOT NULL,PRIMARY KEY(symbol,minute));
GRANT SELECT,INSERT,UPDATE,DELETE ON sentinel_stream.m1_cycles,sentinel_stream.m1_state,sentinel_stream.m1_observations TO sentinel_stream_worker;
