-- Isolated, bounded LSE preview store. No privileges on broker or strategy tables.
DO $$
BEGIN
 IF to_regrole('sentinel_lse_research') IS NULL THEN CREATE ROLE sentinel_lse_research NOLOGIN; END IF;
END $$;
CREATE SCHEMA sentinel_lse_research;
REVOKE ALL ON SCHEMA sentinel_lse_research FROM PUBLIC;
CREATE TABLE sentinel_lse_research.snapshot (
 singleton boolean PRIMARY KEY CHECK(singleton),
 attempted_at timestamptz NOT NULL,
 observed_at timestamptz,
 payload jsonb CHECK(payload IS NULL OR (payload->>'source' IS NOT DISTINCT FROM 'LONDON_STRATEGIC_EDGE_V3'
   AND payload->>'execution_enabled' IS NOT DISTINCT FROM 'false' AND octet_length(payload::text)<=65536)),
 CHECK((observed_at IS NULL)=(payload IS NULL))
);
GRANT USAGE ON SCHEMA sentinel_lse_research TO sentinel_lse_research;
GRANT SELECT,INSERT,UPDATE ON sentinel_lse_research.snapshot TO sentinel_lse_research;
