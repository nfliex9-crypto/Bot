-- Read-only preflight for the isolated MetaQuotes-Demo gateway.
-- Does not enable admission, modify policy, or send an order.
BEGIN TRANSACTION READ ONLY;
SELECT server, enabled, legacy_retired_at, emergency_halt, peak_observed_at
FROM sentinel_gateway_v2.account_policy;
SELECT enabled, cutover_ready, account_approved, strategy_approvals,
       utc_equity_verified
FROM sentinel_gateway_v2.dashboard_readiness;
SELECT utc_day, observed_at
FROM sentinel_gateway_v2.daily_equity
WHERE utc_day = (now() AT TIME ZONE 'UTC')::date;
SELECT count(*) AS calendar_revisions FROM sentinel_history_v2.calendars;
SELECT slot, status, preflight, reconciliation
FROM sentinel_gateway_v2.dashboard_cycles ORDER BY slot DESC LIMIT 5;
SELECT status, count(*) FROM sentinel_stream.meta_lab_trials GROUP BY status;
SELECT status, count(*) FROM sentinel_stream.meta_paper_positions GROUP BY status;
SELECT symbol, count(*) AS bars, max(minute) AS last_bar
FROM sentinel_stream.meta_m1_observations GROUP BY symbol ORDER BY last_bar DESC;
-- Sample-size screen for research prioritization only, not a promotion rule.
SELECT s->>'symbol' AS symbol, s->>'candidate' AS candidate,
       (s->>'n')::int AS n, s->>'stage' AS stage,
       round((s->>'expectancy_stress_r')::numeric,4) AS expectancy_r,
       round((s->>'profit_factor_stress')::numeric,3) AS profit_factor
FROM sentinel_stream.meta_lab_summary t
CROSS JOIN LATERAL jsonb_array_elements(t.payload::jsonb->'strategies') s
WHERE (s->>'n')::int >= 30
ORDER BY (s->>'expectancy_stress_r')::numeric DESC NULLS LAST LIMIT 20;
SELECT (SELECT count(*) FROM sentinel_gateway_v2.dashboard_intents) AS intents,
       (SELECT count(*) FROM sentinel_gateway_v2.dashboard_fills) AS fills;
COMMIT;
