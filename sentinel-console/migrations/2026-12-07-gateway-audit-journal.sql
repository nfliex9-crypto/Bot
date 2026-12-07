-- Read-only view for the protected Nexus Preview. Every stream retains its source and mode.
CREATE VIEW sentinel_gateway_v2.dashboard_journal WITH (security_barrier=true) AS
 SELECT t.issued AS event_at,t.symbol,t.candidate AS strategy,t.status,
 'PROSPECTIVE_SIMULATION'::text AS mode,'PINNED_TICKERALL_M1'::text AS source
 FROM sentinel_stream.meta_lab_trials t WHERE t.issued>now()-interval '7 days'
 UNION ALL
 SELECT d.observed_at,i.symbol,i.strategy_id,d.reason,'GATEWAY_ADMISSION','GATEWAY_POLICY'
 FROM sentinel_gateway_v2.decisions d JOIN sentinel_stream.meta_account_binding b
 ON b.id=1 AND b.server='MetaQuotes-Demo' AND b.provider_id=d.account_id
 LEFT JOIN sentinel_gateway_v2.intents i ON i.signal_hash=d.signal_hash AND i.account_id=d.account_id
 WHERE d.observed_at>now()-interval '7 days'
 UNION ALL
 SELECT f.closed_at,f.symbol,f.strategy_id,'BROKER_CLOSED','BROKER_DEMO','MATCHED_BROKER_LEDGER'
 FROM sentinel_gateway_v2.dashboard_fills f WHERE f.closed_at>now()-interval '7 days';
GRANT SELECT ON sentinel_gateway_v2.dashboard_journal TO sentinel_gateway_dashboard_read;

CREATE VIEW sentinel_gateway_v2.dashboard_halt WITH (security_barrier=true) AS
 SELECT p.emergency_halt
 FROM sentinel_gateway_v2.account_policy p JOIN sentinel_stream.meta_account_binding b
 ON b.id=1 AND b.server='MetaQuotes-Demo' AND b.provider_id=p.account_id;
GRANT SELECT ON sentinel_gateway_v2.dashboard_halt TO sentinel_gateway_dashboard_read;
