CREATE TABLE IF NOT EXISTS sentinel_stream.meta_contract_audit(symbol text NOT NULL,observed_at timestamptz NOT NULL,payload jsonb NOT NULL,PRIMARY KEY(symbol,observed_at));
GRANT SELECT,INSERT ON sentinel_stream.meta_contract_audit TO sentinel_stream_worker;
