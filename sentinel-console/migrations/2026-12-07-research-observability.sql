-- Read-only dashboard access to independent provider outcomes and pinned gateway readiness.
GRANT SELECT ON sentinel_stream.datahub_daily_cycles,sentinel_stream.meta_lab_cycles,
 sentinel_stream.meta_contract_audit TO sentinel_lse_research;

CREATE VIEW sentinel_gateway_v2.dashboard_readiness WITH (security_barrier=true) AS
 SELECT coalesce(p.enabled,false) AS enabled,p.daily_loss_pct,p.max_trades,p.peak_equity,
  (p.legacy_retired_at IS NOT NULL AND p.legacy_retired_at<=now()) AS cutover_ready,
  coalesce(a.approved AND a.expires_at>now() AND a.risk_pct BETWEEN 0.00001 AND 0.25
    AND a.scope='DEMO_TRIAL_ONLY',false) AS account_approved,a.risk_pct,
  EXISTS (SELECT 1 FROM sentinel_gateway_v2.daily_equity d WHERE d.account_id=b.provider_id
    AND d.utc_day=(now() AT TIME ZONE 'UTC')::date) AS utc_equity_verified,
  (SELECT count(DISTINCT c.symbol)::int FROM sentinel_history_v2.calendars c WHERE c.account_id=b.provider_id
    AND c.server=b.server AND c.symbol IN ('XAUUSD','EURUSD') AND c.issued_at<=now() AND c.ends_at>=now()) AS current_calendar_revisions,
  (SELECT count(*)::int FROM sentinel_gateway_v2.symbol_policy s WHERE s.symbol IN ('XAUUSD','EURUSD')) AS cost_policies,
  (SELECT count(*)::int FROM sentinel_gateway_v2.strategy_approval s WHERE s.revoked_at IS NULL
    AND s.expires_at>now() AND s.symbol IN ('XAUUSD','EURUSD')) AS strategy_approvals
 FROM sentinel_stream.meta_account_binding b LEFT JOIN sentinel_gateway_v2.account_policy p ON p.account_id=b.provider_id
 LEFT JOIN sentinel_stream.meta_demo_execution_approval a ON a.binding_id=b.id AND a.provider_id=b.provider_id AND a.expected_server=b.server
 WHERE b.id=1 AND b.server='MetaQuotes-Demo';
GRANT SELECT ON sentinel_gateway_v2.dashboard_readiness TO sentinel_gateway_dashboard_read;
