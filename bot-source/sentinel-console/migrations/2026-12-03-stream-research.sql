-- Additive, isolated research-only tables. No execution table changes.
CREATE SCHEMA IF NOT EXISTS sentinel_stream;
CREATE TABLE IF NOT EXISTS sentinel_stream.provider_config(id integer PRIMARY KEY CHECK(id=1),cipher_value text NOT NULL);
CREATE TABLE IF NOT EXISTS sentinel_stream.minute_features(symbol text NOT NULL,minute timestamptz NOT NULL,payload jsonb NOT NULL,PRIMARY KEY(symbol,minute));
CREATE TABLE IF NOT EXISTS sentinel_stream.model_state(symbol text PRIMARY KEY,minute timestamptz NOT NULL,model jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS sentinel_stream.status(id integer PRIMARY KEY CHECK(id=1),observed_at timestamptz NOT NULL,payload jsonb NOT NULL);
