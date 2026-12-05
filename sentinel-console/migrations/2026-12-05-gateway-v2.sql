-- Additive, isolated schema. No approvals or enabled accounts are seeded.
CREATE SCHEMA sentinel_gateway_v2;
CREATE TABLE sentinel_gateway_v2.account_policy(
 account_id text PRIMARY KEY, server text NOT NULL CHECK(server='MetaQuotes-Demo'),
 enabled boolean NOT NULL DEFAULT false, daily_loss_pct numeric NOT NULL DEFAULT 1 CHECK(daily_loss_pct>0 AND daily_loss_pct<=1),
 max_trades integer NOT NULL DEFAULT 2 CHECK(max_trades BETWEEN 1 AND 2)
);
CREATE TABLE sentinel_gateway_v2.strategy_approval(
 strategy_id text NOT NULL,symbol text NOT NULL,approved_by text NOT NULL CHECK(length(trim(approved_by))>0),
 approved_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,
 risk_pct numeric NOT NULL CHECK(risk_pct>0 AND risk_pct<=0.25),revoked_at timestamptz,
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
 broker_ticket text,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(strategy_id,symbol,approval_at) REFERENCES sentinel_gateway_v2.strategy_approval(strategy_id,symbol,approved_at),
 UNIQUE(strategy_id,symbol,bar_time,side)
);
CREATE UNIQUE INDEX meta_demo_one_active_v2 ON sentinel_gateway_v2.intents(account_id) WHERE status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN');
CREATE TABLE sentinel_gateway_v2.decisions(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 account_id text NOT NULL,signal_hash text,stage text NOT NULL,reason text NOT NULL
);
CREATE FUNCTION sentinel_gateway_v2.gate(
 p_stage text,p_account text,p_hash text,p_strategy text,p_symbol text,p_bar timestamptz,p_side integer,
 p_equity numeric,p_risk_pct numeric,p_risk_eur numeric,p_volume numeric,p_sl numeric,p_tp numeric,
 p_spread numeric,p_reconciled boolean,p_quote_at timestamptz
) RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,sentinel_gateway_v2 AS $$
DECLARE
 v_now timestamptz:=clock_timestamp(); v_day date:=(v_now AT TIME ZONE 'UTC')::date;
 pol account_policy%ROWTYPE; ap strategy_approval%ROWTYPE; existing intents%ROWTYPE;
 sp symbol_policy%ROWTYPE; baseline numeric; n integer; why text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('sentinel_gateway_v2'),hashtext(p_account));
 SELECT * INTO pol FROM account_policy WHERE account_id=p_account FOR SHARE;
 SELECT * INTO existing FROM intents WHERE signal_hash=p_hash FOR UPDATE;
 SELECT * INTO ap FROM strategy_approval WHERE strategy_id=p_strategy AND symbol=p_symbol AND approved_at<=v_now
 ORDER BY approved_at DESC LIMIT 1 FOR SHARE;
 SELECT * INTO sp FROM symbol_policy WHERE symbol=p_symbol FOR SHARE;
 SELECT start_equity INTO baseline FROM daily_equity WHERE account_id=p_account AND utc_day=v_day FOR SHARE;
 SELECT count(*) INTO n FROM intents WHERE account_id=p_account AND (created_at AT TIME ZONE 'UTC')::date=v_day AND status<>'NOT_SENT' AND signal_hash<>p_hash;
 why:=CASE
 WHEN p_stage NOT IN ('RESERVE','ARM') THEN 'INVALID_STAGE'
 WHEN pol.enabled IS DISTINCT FROM true OR pol.server IS DISTINCT FROM 'MetaQuotes-Demo' THEN 'ACCOUNT_NOT_ENABLED'
 WHEN p_stage='RESERVE' AND existing.signal_hash IS NOT NULL THEN 'DUPLICATE_SIGNAL'
 WHEN p_stage='ARM' AND (existing.status IS DISTINCT FROM 'RESERVED' OR existing.account_id IS DISTINCT FROM p_account OR existing.strategy_id IS DISTINCT FROM p_strategy OR existing.symbol IS DISTINCT FROM p_symbol OR existing.bar_time IS DISTINCT FROM p_bar OR existing.side IS DISTINCT FROM p_side OR existing.volume IS DISTINCT FROM p_volume OR existing.stop_loss IS DISTINCT FROM p_sl OR existing.take_profit IS DISTINCT FROM p_tp) THEN 'RESERVATION_MISMATCH'
 WHEN ap.approved_at IS NULL OR ap.revoked_at IS NOT NULL OR ap.expires_at<=v_now+interval '20 seconds' THEN 'NO_VALID_APPROVAL'
 WHEN p_stage='ARM' AND existing.approval_at IS DISTINCT FROM ap.approved_at THEN 'APPROVAL_CHANGED'
 WHEN p_reconciled IS DISTINCT FROM true THEN 'RECONCILIATION_MISMATCH'
 WHEN p_quote_at IS NULL OR p_quote_at>v_now OR p_quote_at<v_now-interval '10 seconds' THEN 'QUOTE_STALE'
 WHEN p_equity IS NULL OR p_equity<=0 OR p_risk_pct IS NULL OR p_risk_pct<=0 OR p_risk_pct>0.25 OR p_risk_pct>ap.risk_pct OR p_risk_eur IS NULL OR p_risk_eur<=0 OR p_risk_eur>p_equity*p_risk_pct/100 THEN 'RISK_LIMIT'
 WHEN baseline IS NULL THEN 'START_OF_DAY_EQUITY_MISSING'
 WHEN p_equity<=baseline*(1-pol.daily_loss_pct/100) THEN 'DAILY_LOSS_LIMIT'
 WHEN n>=pol.max_trades THEN 'DAILY_TRADE_LIMIT'
 WHEN sp.symbol IS NULL OR p_spread IS NULL OR p_spread<0 OR p_spread>sp.max_spread_bps THEN 'SPREAD_POLICY'
 WHEN EXISTS(SELECT 1 FROM intents WHERE account_id=p_account AND signal_hash<>p_hash AND status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN')) THEN 'ACTIVE_OR_UNRESOLVED_INTENT'
 ELSE NULL END;
 IF why IS NULL THEN
  IF p_stage='RESERVE' THEN
   INSERT INTO intents(signal_hash,account_id,strategy_id,symbol,bar_time,side,approval_at,comment,status,equity,risk_pct,risk_eur,volume,stop_loss,take_profit)
   VALUES(p_hash,p_account,p_strategy,p_symbol,p_bar,p_side,ap.approved_at,'SG2-'||left(p_hash,24),'RESERVED',p_equity,p_risk_pct,p_risk_eur,p_volume,p_sl,p_tp)
   ON CONFLICT DO NOTHING;
   IF NOT FOUND THEN why:='DUPLICATE_OR_ACTIVE'; ELSE why:='RESERVED'; END IF;
  ELSE
   UPDATE intents SET status='SUBMITTING',equity=p_equity,risk_pct=p_risk_pct,risk_eur=p_risk_eur,updated_at=v_now WHERE signal_hash=p_hash AND status='RESERVED';
   why:='SUBMITTING';
  END IF;
 ELSIF p_stage='ARM' AND existing.status='RESERVED' AND existing.account_id=p_account THEN
  UPDATE intents SET status='NOT_SENT',updated_at=v_now WHERE signal_hash=p_hash AND status='RESERVED';
 END IF;
 INSERT INTO decisions(account_id,signal_hash,stage,reason) VALUES(p_account,p_hash,p_stage,why);
 RETURN why;
END $$;
REVOKE ALL ON SCHEMA sentinel_gateway_v2 FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA sentinel_gateway_v2 FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sentinel_gateway_v2 FROM PUBLIC;
