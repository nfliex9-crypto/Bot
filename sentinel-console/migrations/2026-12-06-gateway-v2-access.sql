-- Apply only after the Gateway V2 and scoped history migrations and role provisioning.
GRANT USAGE ON SCHEMA sentinel_gateway_v2,sentinel_history_v2 TO sentinel_demo_executor;
GRANT SELECT ON sentinel_gateway_v2.symbol_policy,sentinel_gateway_v2.strategy_approval,sentinel_gateway_v2.intents TO sentinel_demo_executor;
GRANT INSERT ON sentinel_gateway_v2.decisions TO sentinel_demo_executor;
GRANT EXECUTE ON FUNCTION
 sentinel_gateway_v2.gate(text,text,text,text,text,timestamptz,integer,numeric,numeric,numeric,numeric,numeric,numeric,numeric,boolean,timestamptz),
 sentinel_gateway_v2.transition(text,text,text,text),
 sentinel_gateway_v2.expire_reservations(text),
 sentinel_gateway_v2.record_close(text,text,text,timestamptz,numeric,numeric,numeric),
 sentinel_gateway_v2.observe_equity_peak(text,numeric),
 sentinel_gateway_v2.legacy_intent_count(text) TO sentinel_demo_executor;
-- Preserve the legacy ledger as audit evidence and remove executor write access.
REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON sentinel_demo_exec.lease,sentinel_demo_exec.intents,sentinel_demo_exec.actions FROM sentinel_demo_executor;
GRANT SELECT ON sentinel_history_v2.calendars,sentinel_history_v2.session_bars TO sentinel_demo_executor;
GRANT EXECUTE ON FUNCTION sentinel_history_v2.record_session_page(text,text,text,text,jsonb) TO sentinel_demo_executor;
GRANT UPDATE(status,payload) ON sentinel_demo_exec.cycles TO sentinel_demo_executor;
