CREATE TABLE IF NOT EXISTS sentinel_stream.meta_account_binding(id smallint PRIMARY KEY CHECK(id=1),provider_id text NOT NULL CHECK(provider_id ~ '^[A-Za-z0-9_-]{3,128}$'),server text NOT NULL CHECK(server='MetaQuotes-Demo'),verified_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT ON sentinel_stream.meta_account_binding TO sentinel_stream_worker;
REVOKE INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON sentinel_stream.meta_account_binding FROM sentinel_stream_worker, PUBLIC;
