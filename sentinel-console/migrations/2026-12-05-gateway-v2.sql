-- Additive, isolated schema. No approvals or enabled accounts are seeded.
CREATE SCHEMA sentinel_gateway_v2;
CREATE TABLE sentinel_gateway_v2.account_policy(
 account_id text PRIMARY KEY, server text NOT NULL CHECK(server='MetaQuotes-Demo'),
 enabled boolean NOT NULL DEFAULT false, daily_loss_pct numeric NOT NULL DEFAULT 1 CHECK(daily_loss_pct>0 AND daily_loss_pct<=1),
 max_trades integer NOT NULL DEFAULT 2 CHECK(max_trades BETWEEN 1 AND 2),
 peak_equity numeric CHECK(peak_equity>0 AND peak_equity::text NOT IN ('NaN','Infinity','-Infinity')),
 peak_observed_at timestamptz,legacy_retired_at timestamptz
);
CREATE TABLE sentinel_gateway_v2.strategy_approval(
 strategy_id text NOT NULL,symbol text NOT NULL,approved_by text NOT NULL CHECK(length(trim(approved_by))>0),
 approved_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,
 risk_pct numeric NOT NULL CHECK(risk_pct>0 AND risk_pct<=0.25),revoked_at timestamptz,
 exploration boolean NOT NULL DEFAULT false CHECK(NOT exploration OR risk_pct<=0.10),
 PRIMARY KEY(strategy_id,symbol,approved_at),
 CHECK(expires_at>approved_at AND expires_at<=approved_at+interval '30 days')
);
CREATE TABLE sentinel_gateway_v2.symbol_policy(
 symbol text PRIMARY KEY,max_spread_bps numeric NOT NULL CHECK(max_spread_bps>0 AND max_spread_bps<=25),
 cost_buffer_eur_per_lot numeric NOT NULL CHECK(cost_buffer_eur_per_lot>=0)
);
CREATE TABLE sentinel_gateway_v2.daily_equity(
 account_id text REFERENCES sentinel_gateway_v2.account_policy,utc_day date,
 start_equity numeric NOT NULL CHECK(start_equity>0),observed_at timestamptz NOT NULL,
 PRIMARY KEY(account_id,utc_day),
 CHECK(observed_at >= (utc_day::timestamp AT TIME ZONE 'UTC') AND observed_at < (utc_day::timestamp AT TIME ZONE 'UTC')+interval '5 minutes')
);
CREATE TABLE sentinel_gateway_v2.intents(
 signal_hash text PRIMARY KEY CHECK(signal_hash ~ '^[a-f0-9]{64}$'),
 account_id text NOT NULL REFERENCES sentinel_gateway_v2.account_policy,
 strategy_id text NOT NULL,symbol text NOT NULL,bar_time timestamptz NOT NULL,side smallint NOT NULL CHECK(side IN (-1,1)),
 approval_at timestamptz NOT NULL,comment text NOT NULL UNIQUE,
 status text NOT NULL CHECK(status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN','CLOSED','NOT_SENT')),
 equity numeric NOT NULL CHECK(equity>0),risk_pct numeric NOT NULL CHECK(risk_pct>0 AND risk_pct<=0.25),
 risk_eur numeric NOT NULL CHECK(risk_eur>0 AND risk_eur<=equity*risk_pct/100),
 volume numeric NOT NULL CHECK(volume>0),stop_loss numeric NOT NULL CHECK(stop_loss>0),take_profit numeric NOT NULL CHECK(take_profit>0),
 broker_ticket text CHECK(broker_ticket ~ '^[0-9]{1,20}$'),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),armed_at timestamptz,
 FOREIGN KEY(strategy_id,symbol,approval_at) REFERENCES sentinel_gateway_v2.strategy_approval(strategy_id,symbol,approved_at),
 UNIQUE(strategy_id,symbol,bar_time,side)
);
CREATE UNIQUE INDEX meta_demo_one_active_v2 ON sentinel_gateway_v2.intents(account_id) WHERE status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN');
CREATE TABLE sentinel_gateway_v2.fills(
 signal_hash text PRIMARY KEY REFERENCES sentinel_gateway_v2.intents,
 account_id text NOT NULL REFERENCES sentinel_gateway_v2.account_policy,
 broker_ticket text NOT NULL CHECK(broker_ticket ~ '^[0-9]{1,20}$'),
 closed_at timestamptz NOT NULL, verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 profit numeric NOT NULL, swap numeric NOT NULL, commission numeric NOT NULL,
 currency text NOT NULL CHECK(currency='EUR'), UNIQUE(account_id,broker_ticket)
);
CREATE TABLE sentinel_gateway_v2.decisions(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 account_id text NOT NULL,signal_hash text,stage text NOT NULL,reason text NOT NULL
);
CREATE FUNCTION sentinel_gateway_v2.gate(
 p_stage text,p_account text,p_hash text,p_strategy text,p_symbol text,p_bar timestamptz,p_side integer,
 p_equity numeric,p_risk_pct numeric,p_risk_eur numeric,p_volume numeric,p_sl numeric,p_tp numeric,
 p_spread numeric,p_reconciled boolean,p_quote_at timestamptz
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway_v2 AS $$
DECLARE
 v_now timestamptz:=clock_timestamp(); v_day date:=(v_now AT TIME ZONE 'UTC')::date;
 pol account_policy%ROWTYPE; ap strategy_approval%ROWTYPE; existing intents%ROWTYPE;
 sp symbol_policy%ROWTYPE; account_risk numeric; baseline numeric; n integer; why text;
BEGIN
 IF p_stage IS NULL OR p_stage NOT IN ('DRY_RUN','RESERVE','ARM') THEN RETURN 'INVALID_STAGE'; END IF;
 IF p_account IS NULL OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_strategy IS NULL OR
    p_symbol IS NULL OR p_bar IS NULL OR p_bar>v_now-interval '5 minutes' OR p_bar<=v_now-interval '10 minutes' OR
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
 SELECT * INTO sp FROM symbol_policy WHERE symbol=p_symbol FOR SHARE;
 SELECT start_equity INTO baseline FROM daily_equity WHERE account_id=p_account AND utc_day=v_day FOR SHARE;
 SELECT count(*) INTO n FROM intents WHERE account_id=p_account AND (coalesce(armed_at,created_at) AT TIME ZONE 'UTC')::date=v_day AND status<>'NOT_SENT' AND signal_hash<>p_hash;
 why:=CASE
 WHEN pol.enabled IS DISTINCT FROM true OR pol.server IS DISTINCT FROM 'MetaQuotes-Demo' THEN 'ACCOUNT_NOT_ENABLED'
 WHEN p_stage<>'DRY_RUN' AND (pol.legacy_retired_at IS NULL OR pol.legacy_retired_at>v_now) THEN 'LEGACY_RETIREMENT_UNVERIFIED'
 WHEN account_risk IS NULL THEN 'ACCOUNT_APPROVAL_NOT_VALID_AT_025'
 WHEN p_stage IN ('RESERVE','DRY_RUN') AND existing.signal_hash IS NOT NULL THEN 'DUPLICATE_SIGNAL'
 WHEN p_stage='ARM' AND (existing.status IS DISTINCT FROM 'RESERVED' OR existing.created_at<v_now-interval '45 seconds' OR existing.account_id IS DISTINCT FROM p_account OR existing.strategy_id IS DISTINCT FROM p_strategy OR existing.symbol IS DISTINCT FROM p_symbol OR existing.bar_time IS DISTINCT FROM p_bar OR existing.side IS DISTINCT FROM p_side OR existing.volume IS DISTINCT FROM p_volume OR existing.stop_loss IS DISTINCT FROM p_sl OR existing.take_profit IS DISTINCT FROM p_tp) THEN 'RESERVATION_MISMATCH'
 WHEN ap.approved_at IS NULL OR ap.revoked_at IS NOT NULL OR ap.expires_at<=v_now+interval '20 seconds' THEN 'NO_VALID_APPROVAL'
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
   INSERT INTO intents(signal_hash,account_id,strategy_id,symbol,bar_time,side,approval_at,comment,status,equity,risk_pct,risk_eur,volume,stop_loss,take_profit)
   VALUES(p_hash,p_account,p_strategy,p_symbol,p_bar,p_side,ap.approved_at,'SG2-'||left(p_hash,24),'RESERVED',p_equity,p_risk_pct,p_risk_eur,p_volume,p_sl,p_tp)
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
-- Only the gateway role can read intent evidence and call these state transitions.
CREATE FUNCTION sentinel_gateway_v2.transition(p_account text,p_hash text,p_status text,p_ticket text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway_v2 AS $$
BEGIN
 UPDATE intents SET status=p_status,broker_ticket=coalesce(p_ticket,broker_ticket),updated_at=clock_timestamp()
 WHERE account_id=p_account AND signal_hash=p_hash
   AND (broker_ticket IS NULL OR p_ticket IS NULL OR broker_ticket=p_ticket)
   AND (
    (p_status='NOT_SENT' AND status IN ('RESERVED','SUBMITTING') AND p_ticket IS NULL) OR
    (p_status='UNKNOWN' AND status='SUBMITTING' AND p_ticket IS NULL) OR
    (p_status='ACK' AND status='SUBMITTING' AND p_ticket ~ '^[0-9]{1,20}$') OR
    (p_status='OPEN' AND status IN ('SUBMITTING','UNKNOWN','ACK','OPEN') AND p_ticket ~ '^[0-9]{1,20}$')
   );
 RETURN FOUND;
END $$;
CREATE FUNCTION sentinel_gateway_v2.record_close(p_account text,p_hash text,p_ticket text,p_close timestamptz,
 p_profit numeric,p_swap numeric,p_commission numeric)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway_v2 AS $$
DECLARE i intents%ROWTYPE;
BEGIN
 SELECT * INTO i FROM intents WHERE account_id=p_account AND signal_hash=p_hash FOR UPDATE;
 IF NOT FOUND OR i.status NOT IN ('SUBMITTING','UNKNOWN','ACK','OPEN') OR
    p_ticket IS NULL OR p_ticket !~ '^[0-9]{1,20}$' OR (i.broker_ticket IS NOT NULL AND i.broker_ticket<>p_ticket) OR
    p_close IS NULL OR p_close<i.created_at OR p_close>clock_timestamp() OR
    p_profit IS NULL OR p_swap IS NULL OR p_commission IS NULL OR
    EXISTS(SELECT 1 FROM unnest(ARRAY[p_profit,p_swap,p_commission]) AS x
           WHERE x::text IN ('NaN','Infinity','-Infinity'))
 THEN RETURN false; END IF;
 INSERT INTO fills(signal_hash,account_id,broker_ticket,closed_at,profit,swap,commission,currency)
 VALUES(p_hash,p_account,p_ticket,p_close,p_profit,p_swap,p_commission,'EUR') ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE intents SET status='CLOSED',broker_ticket=p_ticket,updated_at=clock_timestamp() WHERE signal_hash=p_hash;
 RETURN true;
END $$;
-- A crash before arming is safe to release. Armed or unknown submissions remain locked.
CREATE FUNCTION sentinel_gateway_v2.expire_reservations(p_account text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway_v2 AS $$
DECLARE n integer;
BEGIN
 UPDATE intents SET status='NOT_SENT',updated_at=clock_timestamp()
 WHERE account_id=p_account AND status='RESERVED' AND created_at<clock_timestamp()-interval '45 seconds'
 AND EXISTS(SELECT 1 FROM sentinel_stream.meta_account_binding b WHERE b.id=1 AND b.provider_id=p_account AND b.server='MetaQuotes-Demo');
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END $$;
-- Record observed high-water marks only after an operator seeds a verified peak.
-- A stale or lower observed mark cannot relax the drawdown limit.
CREATE FUNCTION sentinel_gateway_v2.observe_equity_peak(p_account text,p_equity numeric)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway_v2 AS $$
BEGIN
 IF p_equity IS NULL OR p_equity<=0 OR p_equity::text IN ('NaN','Infinity','-Infinity') THEN RETURN false; END IF;
 UPDATE account_policy SET peak_equity=p_equity,peak_observed_at=clock_timestamp()
 WHERE account_id=p_account AND peak_equity<p_equity AND server='MetaQuotes-Demo'
 AND EXISTS(SELECT 1 FROM sentinel_stream.meta_account_binding b WHERE b.id=1 AND b.provider_id=p_account AND b.server='MetaQuotes-Demo');
 RETURN FOUND;
END $$;
CREATE FUNCTION sentinel_gateway_v2.legacy_intent_count(p_account text)
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM sentinel_stream.meta_account_binding b
   WHERE b.id=1 AND b.server='MetaQuotes-Demo' AND b.provider_id=p_account)
 THEN (SELECT count(*)::int FROM public.sentinel_cloud_trader_intents i WHERE i.account_id=p_account) END;
$$;
REVOKE ALL ON SCHEMA sentinel_gateway_v2 FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA sentinel_gateway_v2 FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sentinel_gateway_v2 FROM PUBLIC;
