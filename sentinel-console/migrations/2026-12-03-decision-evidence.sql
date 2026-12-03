CREATE OR REPLACE VIEW sentinel_stream.demo_decision_evidence WITH (security_barrier=true) AS
SELECT c.observed_at,x->>'symbol' AS symbol,x->>'side' AS side,x->>'strategy' AS family,x->>'timeframe' AS timeframe,x->>'status' AS decision_status
FROM public.sentinel_cloud_trader_cycles c
JOIN public.sentinel_cloud_trader_authorizations a ON a.account_id=c.account_id AND a.expected_server='FusionMarkets-Demo'
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.observations)='array' THEN c.observations ELSE '[]'::jsonb END) x
WHERE c.mode IN ('UNVERIFIED_DEMO_TRIAL','DEMO_EXECUTION','VERIFIED_DEMO') AND c.observed_at>=now()-interval '7 days' AND x->>'side' IN ('LONG','SHORT') AND x->>'symbol' ~ '^[A-Z0-9._#-]{2,24}$';
REVOKE ALL ON sentinel_stream.demo_decision_evidence FROM PUBLIC;
GRANT SELECT ON sentinel_stream.demo_decision_evidence TO sentinel_stream_worker;
