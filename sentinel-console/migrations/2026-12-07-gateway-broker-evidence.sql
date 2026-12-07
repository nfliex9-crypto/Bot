-- Add safe account and quote evidence to the already pinned read-only cycle view.
CREATE OR REPLACE VIEW sentinel_gateway_v2.dashboard_cycles WITH (security_barrier=true) AS
 SELECT c.slot,c.status,c.payload->>'reconciliation' AS reconciliation,c.payload->'history' AS history,
 c.payload->'preflight' AS preflight,c.payload->'broker' AS broker,c.payload->'markets' AS markets
 FROM sentinel_demo_exec.cycles c JOIN sentinel_stream.meta_account_binding b
 ON b.id=1 AND b.server='MetaQuotes-Demo' AND b.provider_id=c.gateway_account_id;
