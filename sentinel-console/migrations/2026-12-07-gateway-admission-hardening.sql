-- Isolated Gateway admission update. No policy, risk limit or approval is seeded or enabled.
ALTER TABLE sentinel_gateway_v2.account_policy ADD COLUMN emergency_halt boolean NOT NULL DEFAULT false;
ALTER TABLE sentinel_gateway_v2.strategy_approval ADD COLUMN timeframe text NOT NULL DEFAULT 'M5'
 CHECK(timeframe IN ('M1','M5','M15','H1','H4'));
ALTER TABLE sentinel_gateway_v2.intents ADD COLUMN signal_timeframe text NOT NULL DEFAULT 'M5'
 CHECK(signal_timeframe IN ('M1','M5','M15','H1','H4')), ADD COLUMN submission_fenced_at timestamptz;

CREATE OR REPLACE FUNCTION sentinel_gateway_v2.gate(
 p_stage text,p_account text,p_hash text,p_strategy text,p_symbol text,p_bar timestamptz,p_side integer,
 p_equity numeric,p_risk_pct numeric,p_risk_eur numeric,p_volume numeric,p_sl numeric,p_tp numeric,
 p_spread numeric,p_reconciled boolean,p_quote_at timestamptz
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway_v2 AS $$
DECLARE
 v_now timestamptz:=clock_timestamp(); v_day date:=(v_now AT TIME ZONE 'UTC')::date;
 pol account_policy%ROWTYPE; ap strategy_approval%ROWTYPE; existing intents%ROWTYPE;
 sp symbol_policy%ROWTYPE; account_risk numeric; baseline numeric; period_seconds integer; n integer; why text;
BEGIN
 IF p_stage IS NULL OR p_stage NOT IN ('DRY_RUN','RESERVE','ARM') THEN RETURN 'INVALID_STAGE'; END IF;
 IF p_account IS NULL OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_strategy IS NULL OR
    p_symbol IS NULL OR p_bar IS NULL OR
    p_side IS NULL OR p_side NOT IN (-1,1) OR p_volume IS NULL OR p_volume<=0 OR
    p_sl IS NULL OR p_tp IS NULL OR p_sl<=0 OR p_tp<=0 OR (p_tp-p_sl)*p_side<=0 OR
    EXISTS (SELECT 1 FROM unnest(ARRAY[p_equity,p_risk_pct,p_risk_eur,p_volume,p_sl,p_tp,p_spread]) AS x
            WHERE x::text IN ('NaN','Infinity','-Infinity')) THEN RETURN 'INVALID_REQUEST'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('sentinel_gateway_v2'),hashtext(p_account));
 SELECT a.risk_pct INTO account_risk FROM sentinel_stream.meta_demo_execution_approval a
 JOIN sentinel_stream.meta_account_binding b ON b.id=a.binding_id AND b.provider_id=a.provider_id AND b.server=a.expected_server
 WHERE b.id=1 AND b.provider_id=p_account AND b.server='MetaQuotes-Demo' AND a.scope='DEMO_TRIAL_ONLY'
 AND a.approved AND a.expires_at>v_now+interval '20 seconds' AND a.risk_pct>0 AND a.risk_pct<=0.25
 FOR SHARE OF a,b;
 SELECT * INTO pol FROM account_policy WHERE account_id=p_account FOR UPDATE;
 SELECT * INTO existing FROM intents WHERE signal_hash=p_hash FOR UPDATE;
 SELECT * INTO ap FROM strategy_approval WHERE strategy_id=p_strategy AND symbol=p_symbol AND approved_at<=v_now
 ORDER BY approved_at DESC LIMIT 1 FOR SHARE;
 period_seconds:=CASE ap.timeframe WHEN 'M1' THEN 60 WHEN 'M5' THEN 300 WHEN 'M15' THEN 900 WHEN 'H1' THEN 3600 WHEN 'H4' THEN 14400 END;
 SELECT * INTO sp FROM symbol_policy WHERE symbol=p_symbol FOR SHARE;
 SELECT start_equity INTO baseline FROM daily_equity WHERE account_id=p_account AND utc_day=v_day FOR SHARE;
 SELECT count(*) INTO n FROM intents WHERE account_id=p_account AND (coalesce(armed_at,created_at) AT TIME ZONE 'UTC')::date=v_day AND status<>'NOT_SENT' AND signal_hash<>p_hash;
 why:=CASE
 WHEN pol.emergency_halt THEN 'EMERGENCY_HALT'
 WHEN pol.enabled IS DISTINCT FROM true OR pol.server IS DISTINCT FROM 'MetaQuotes-Demo' THEN 'ACCOUNT_NOT_ENABLED'
 WHEN p_stage<>'DRY_RUN' AND (pol.legacy_retired_at IS NULL OR pol.legacy_retired_at>v_now) THEN 'LEGACY_RETIREMENT_UNVERIFIED'
 WHEN account_risk IS NULL THEN 'ACCOUNT_APPROVAL_NOT_VALID_AT_025'
 WHEN p_stage IN ('RESERVE','DRY_RUN') AND existing.signal_hash IS NOT NULL THEN 'DUPLICATE_SIGNAL'
 WHEN p_stage='ARM' AND (existing.status IS DISTINCT FROM 'RESERVED' OR existing.created_at<v_now-interval '45 seconds' OR existing.account_id IS DISTINCT FROM p_account OR existing.strategy_id IS DISTINCT FROM p_strategy OR existing.symbol IS DISTINCT FROM p_symbol OR existing.bar_time IS DISTINCT FROM p_bar OR existing.side IS DISTINCT FROM p_side OR existing.signal_timeframe IS DISTINCT FROM ap.timeframe OR existing.volume IS DISTINCT FROM p_volume OR existing.stop_loss IS DISTINCT FROM p_sl OR existing.take_profit IS DISTINCT FROM p_tp) THEN 'RESERVATION_MISMATCH'
 WHEN ap.approved_at IS NULL OR ap.revoked_at IS NOT NULL OR ap.expires_at<=v_now+interval '20 seconds' THEN 'NO_VALID_APPROVAL'
 WHEN period_seconds IS NULL OR mod(extract(epoch FROM p_bar),period_seconds)<>0 THEN 'SIGNAL_TIMEFRAME_OR_GRID'
 WHEN v_now<p_bar+make_interval(secs=>period_seconds) OR
      v_now>=p_bar+make_interval(secs=>period_seconds+least(period_seconds,300)) THEN 'SIGNAL_EXPIRED'
 WHEN p_stage='ARM' AND existing.approval_at IS DISTINCT FROM ap.approved_at THEN 'APPROVAL_CHANGED'
 WHEN p_reconciled IS DISTINCT FROM true THEN 'RECONCILIATION_MISMATCH'
 WHEN p_quote_at IS NULL OR p_quote_at>v_now OR p_quote_at<v_now-interval '10 seconds' THEN 'QUOTE_STALE'
 WHEN p_equity IS NULL OR p_equity<=0 OR p_risk_pct IS NULL OR p_risk_pct<=0 OR p_risk_pct>0.25 OR p_risk_pct>ap.risk_pct OR p_risk_pct>account_risk OR p_risk_eur IS NULL OR p_risk_eur<=0 OR p_risk_eur>p_equity*p_risk_pct/100 THEN 'RISK_LIMIT'
 WHEN baseline IS NULL THEN 'START_OF_DAY_EQUITY_MISSING'
 WHEN p_equity-p_risk_eur<=baseline*(1-pol.daily_loss_pct/100) THEN 'DAILY_LOSS_LIMIT'
 WHEN pol.peak_equity IS NULL THEN 'EQUITY_PEAK_MISSING'
 WHEN p_equity-p_risk_eur<=greatest(pol.peak_equity,p_equity)*0.92 THEN 'DRAWDOWN_LIMIT'
 WHEN n>=pol.max_trades THEN 'DAILY_TRADE_LIMIT'
 WHEN sp.symbol IS NULL OR p_spread IS NULL OR p_spread<0 OR p_spread>sp.max_spread_bps THEN 'SPREAD_POLICY'
 WHEN EXISTS(SELECT 1 FROM intents WHERE account_id=p_account AND signal_hash<>p_hash AND status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN')) THEN 'ACTIVE_OR_UNRESOLVED_INTENT'
 ELSE NULL END;
 IF why IS NULL THEN
  IF p_stage<>'DRY_RUN' AND p_equity>pol.peak_equity THEN
   UPDATE account_policy SET peak_equity=p_equity,peak_observed_at=v_now WHERE account_id=p_account;
  END IF;
  IF p_stage='DRY_RUN' THEN
   why:='DRY_RUN_APPROVED';
  ELSIF p_stage='RESERVE' THEN
   INSERT INTO intents(signal_hash,account_id,strategy_id,symbol,bar_time,side,approval_at,comment,status,equity,risk_pct,risk_eur,volume,stop_loss,take_profit,signal_timeframe)
   VALUES(p_hash,p_account,p_strategy,p_symbol,p_bar,p_side,ap.approved_at,'SG2-'||left(p_hash,24),'RESERVED',p_equity,p_risk_pct,p_risk_eur,p_volume,p_sl,p_tp,ap.timeframe)
   ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN why:='DUPLICATE_OR_ACTIVE'; ELSE why:='RESERVED'; END IF;
  ELSE
   UPDATE intents SET status='SUBMITTING',equity=p_equity,risk_pct=p_risk_pct,risk_eur=p_risk_eur,updated_at=v_now,armed_at=v_now WHERE signal_hash=p_hash AND status='RESERVED';
   why:='SUBMITTING';
  END IF;
 ELSIF p_stage='ARM' AND existing.status='RESERVED' AND existing.account_id=p_account THEN
  UPDATE intents SET status='NOT_SENT',updated_at=v_now WHERE signal_hash=p_hash AND status='RESERVED';
 END IF;
 INSERT INTO decisions(account_id,signal_hash,stage,reason) VALUES(p_account,p_hash,p_stage,why);
 RETURN why;
END $$;
-- Last database check immediately before a single outbound submission.
CREATE OR REPLACE FUNCTION sentinel_gateway_v2.pre_submit(p_account text,p_hash text,p_quote_at timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway_v2 AS $$
DECLARE
 v_now timestamptz:=clock_timestamp(); pol account_policy%ROWTYPE; i intents%ROWTYPE;
 ap strategy_approval%ROWTYPE; account_risk numeric; baseline numeric; why text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('sentinel_gateway_v2'),hashtext(p_account));
 SELECT * INTO pol FROM account_policy WHERE account_id=p_account FOR SHARE;
 SELECT * INTO i FROM intents WHERE account_id=p_account AND signal_hash=p_hash FOR SHARE;
 SELECT * INTO ap FROM strategy_approval WHERE strategy_id=i.strategy_id AND symbol=i.symbol AND approved_at<=v_now
 ORDER BY approved_at DESC LIMIT 1 FOR SHARE;
 SELECT a.risk_pct INTO account_risk FROM sentinel_stream.meta_demo_execution_approval a
 JOIN sentinel_stream.meta_account_binding b ON b.id=a.binding_id AND b.provider_id=a.provider_id AND b.server=a.expected_server
 WHERE b.id=1 AND b.provider_id=p_account AND b.server='MetaQuotes-Demo' AND a.scope='DEMO_TRIAL_ONLY'
 AND a.approved AND a.expires_at>v_now+interval '20 seconds' AND a.risk_pct>0 AND a.risk_pct<=0.25 FOR SHARE OF a,b;
 SELECT start_equity INTO baseline FROM daily_equity WHERE account_id=p_account AND utc_day=(v_now AT TIME ZONE 'UTC')::date FOR SHARE;
 why:=CASE
 WHEN i.submission_fenced_at IS NOT NULL THEN 'SUBMISSION_FENCE_ALREADY_CONSUMED'
 WHEN pol.emergency_halt THEN 'EMERGENCY_HALT'
 WHEN pol.enabled IS DISTINCT FROM true OR pol.server IS DISTINCT FROM 'MetaQuotes-Demo' THEN 'ACCOUNT_NOT_ENABLED'
 WHEN pol.legacy_retired_at IS NULL OR pol.legacy_retired_at>v_now THEN 'LEGACY_RETIREMENT_UNVERIFIED'
 WHEN i.status IS DISTINCT FROM 'SUBMITTING' OR i.armed_at IS NULL OR i.armed_at<v_now-interval '10 seconds' THEN 'ARM_STATE_NOT_CURRENT'
 WHEN account_risk IS NULL OR i.risk_pct>account_risk OR ap.approved_at IS DISTINCT FROM i.approval_at
   OR ap.timeframe IS DISTINCT FROM i.signal_timeframe OR ap.revoked_at IS NOT NULL OR ap.expires_at<=v_now+interval '20 seconds'
   OR i.risk_pct>ap.risk_pct THEN 'APPROVAL_CHANGED'
 WHEN p_quote_at IS NULL OR p_quote_at>v_now OR p_quote_at<v_now-interval '10 seconds' THEN 'QUOTE_STALE'
 WHEN baseline IS NULL THEN 'START_OF_DAY_EQUITY_MISSING'
 WHEN i.equity-i.risk_eur<=baseline*(1-pol.daily_loss_pct/100) THEN 'DAILY_LOSS_LIMIT'
 WHEN pol.peak_equity IS NULL OR i.equity-i.risk_eur<=greatest(pol.peak_equity,i.equity)*0.92 THEN 'DRAWDOWN_LIMIT'
 ELSE 'SUBMISSION_ALLOWED' END;
 IF why='SUBMISSION_ALLOWED' THEN
  UPDATE intents SET submission_fenced_at=v_now WHERE account_id=p_account AND signal_hash=p_hash;
 END IF;
 INSERT INTO decisions(account_id,signal_hash,stage,reason) VALUES(p_account,p_hash,'PRE_SUBMIT',why);
 RETURN why;
END $$;
REVOKE ALL ON FUNCTION sentinel_gateway_v2.pre_submit(text,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sentinel_gateway_v2.pre_submit(text,text,timestamptz) TO sentinel_demo_executor;

-- Operator only. Clearing the halt always leaves execution disabled for a separate authorized review.
CREATE FUNCTION sentinel_gateway_v2.set_emergency_halt(p_halt boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway_v2 AS $$
DECLARE bound_account text;
BEGIN
 IF p_halt IS NULL THEN RETURN false; END IF;
 SELECT b.provider_id INTO bound_account FROM sentinel_stream.meta_account_binding b WHERE b.id=1 AND b.server='MetaQuotes-Demo';
 IF bound_account IS NULL THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('sentinel_gateway_v2'),hashtext(bound_account));
 UPDATE account_policy SET emergency_halt=p_halt,enabled=false WHERE account_id=bound_account AND server='MetaQuotes-Demo';
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO decisions(account_id,stage,reason) VALUES(bound_account,'OPERATOR',CASE WHEN p_halt THEN 'EMERGENCY_HALT' ELSE 'EMERGENCY_HALT_CLEARED_DISABLED' END);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION sentinel_gateway_v2.set_emergency_halt(boolean) FROM PUBLIC,sentinel_demo_executor,sentinel_stream_worker;
