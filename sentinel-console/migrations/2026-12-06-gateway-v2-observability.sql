-- Optional dashboard reader membership is granted by the owner after role provisioning.
ALTER TABLE sentinel_demo_exec.cycles ADD COLUMN gateway_account_id text;
CREATE VIEW sentinel_gateway_v2.dashboard_cycles WITH (security_barrier=true) AS
 SELECT c.slot,c.status,c.payload->>'reconciliation' AS reconciliation,c.payload->'history' AS history,c.payload->'preflight' AS preflight
 FROM sentinel_demo_exec.cycles c JOIN sentinel_stream.meta_account_binding b
 ON b.id=1 AND b.server='MetaQuotes-Demo' AND b.provider_id=c.gateway_account_id;
CREATE VIEW sentinel_gateway_v2.dashboard_intents WITH (security_barrier=true) AS
 SELECT i.symbol,i.side,i.strategy_id,i.status,i.broker_ticket,i.updated_at
 FROM sentinel_gateway_v2.intents i JOIN sentinel_stream.meta_account_binding b
 ON b.id=1 AND b.server='MetaQuotes-Demo' AND b.provider_id=i.account_id;
CREATE VIEW sentinel_gateway_v2.dashboard_decisions WITH (security_barrier=true) AS
 SELECT d.observed_at,d.stage,d.reason FROM sentinel_gateway_v2.decisions d
 JOIN sentinel_stream.meta_account_binding b ON b.id=1 AND b.server='MetaQuotes-Demo' AND b.provider_id=d.account_id;
CREATE VIEW sentinel_gateway_v2.dashboard_fills WITH (security_barrier=true) AS
 SELECT i.symbol,i.side,i.strategy_id,f.broker_ticket,f.closed_at,f.profit,f.swap,f.commission,f.currency,
 f.profit+f.swap+f.commission AS net
 FROM sentinel_gateway_v2.fills f JOIN sentinel_gateway_v2.intents i USING(signal_hash,account_id)
 JOIN sentinel_stream.meta_account_binding b ON b.id=1 AND b.server='MetaQuotes-Demo' AND b.provider_id=f.account_id;
CREATE VIEW sentinel_gateway_v2.dashboard_bars WITH (security_barrier=true) AS
 SELECT h.symbol,h.timeframe,h.bar_time,h.open,h.high,h.low,h.close,h.fetched_at
 FROM sentinel_history_v2.session_bars h JOIN sentinel_stream.meta_account_binding b
 ON b.id=1 AND b.server='MetaQuotes-Demo' AND b.provider_id=h.account_id AND b.server=h.server;
DO $$
BEGIN
 IF to_regrole('sentinel_gateway_dashboard_read') IS NULL THEN CREATE ROLE sentinel_gateway_dashboard_read NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA sentinel_gateway_v2 TO sentinel_gateway_dashboard_read;
GRANT SELECT ON sentinel_gateway_v2.dashboard_cycles,sentinel_gateway_v2.dashboard_intents,
 sentinel_gateway_v2.dashboard_decisions,sentinel_gateway_v2.dashboard_fills,sentinel_gateway_v2.dashboard_bars TO sentinel_gateway_dashboard_read;
