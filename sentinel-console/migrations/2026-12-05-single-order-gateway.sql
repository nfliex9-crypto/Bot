-- Additive, empty-by-default execution schema. Apply only after review.
CREATE SCHEMA IF NOT EXISTS sentinel_gateway;
CREATE TABLE IF NOT EXISTS sentinel_gateway.account_policy(
 account_id text PRIMARY KEY, server text NOT NULL CHECK(server='MetaQuotes-Demo'),
 expected_last4 text NOT NULL CHECK(expected_last4 ~ '^[0-9]{4}$'),
 enabled boolean NOT NULL DEFAULT false,
 risk_pct numeric NOT NULL DEFAULT 0.25 CHECK(risk_pct>0 AND risk_pct<=0.25),
 daily_loss_pct numeric NOT NULL DEFAULT 1 CHECK(daily_loss_pct>0 AND daily_loss_pct<=1),
 max_trades_per_day integer NOT NULL DEFAULT 2 CHECK(max_trades_per_day BETWEEN 1 AND 2)
);
CREATE TABLE IF NOT EXISTS sentinel_gateway.strategy_approval(
 account_id text NOT NULL REFERENCES sentinel_gateway.account_policy(account_id),
 strategy_id text NOT NULL,symbol text NOT NULL,approved_by text NOT NULL CHECK(length(trim(approved_by))>0),
 approved_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,
 risk_pct numeric NOT NULL CHECK(risk_pct>0 AND risk_pct<=0.25),revoked_at timestamptz,
 protocol_ref text NOT NULL CHECK(length(trim(protocol_ref))>0),
 evidence_ref text NOT NULL CHECK(length(trim(evidence_ref))>0),
 shadow_trades integer NOT NULL CHECK(shadow_trades>=20),
 shadow_days integer NOT NULL CHECK(shadow_days>=10),
 PRIMARY KEY(account_id,strategy_id,symbol),
 CHECK(expires_at>approved_at AND expires_at<=approved_at+interval '30 days')
);
CREATE TABLE IF NOT EXISTS sentinel_gateway.symbol_policy(
 account_id text NOT NULL REFERENCES sentinel_gateway.account_policy(account_id),
 symbol text NOT NULL CHECK(symbol ~ '^[A-Za-z0-9._#-]{2,24}$'),
 max_spread_bps numeric NOT NULL CHECK(max_spread_bps>0 AND max_spread_bps<=100),
 PRIMARY KEY(account_id,symbol)
);
-- An owner or a verified broker day-opening equity feed must seed this table.
-- Never use a later intraday balance as start-of-day equity.
CREATE TABLE IF NOT EXISTS sentinel_gateway.day_equity(
 account_id text NOT NULL REFERENCES sentinel_gateway.account_policy(account_id),
 utc_day date NOT NULL,start_equity numeric NOT NULL CHECK(start_equity>0 AND start_equity<'Infinity'::numeric),
 source text NOT NULL CHECK(source='VERIFIED_BROKER_DAY_OPEN'),
 observed_at timestamptz NOT NULL,
 PRIMARY KEY(account_id,utc_day),
 CHECK(observed_at>=(utc_day::timestamp AT TIME ZONE 'UTC') AND observed_at<(utc_day::timestamp AT TIME ZONE 'UTC')+interval '1 minute')
);
CREATE TABLE IF NOT EXISTS sentinel_gateway.execution_lease(
 account_id text PRIMARY KEY REFERENCES sentinel_gateway.account_policy(account_id), owner text NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS sentinel_gateway.reconciliation(
 account_id text PRIMARY KEY REFERENCES sentinel_gateway.account_policy(account_id),
 observed_at timestamptz NOT NULL,blocked boolean NOT NULL,detail jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS sentinel_gateway.intent(
 account_id text NOT NULL REFERENCES sentinel_gateway.account_policy(account_id),
 signal_hash text NOT NULL CHECK(signal_hash ~ '^[a-f0-9]{64}$'),
 strategy_id text NOT NULL,symbol text NOT NULL,bar_time timestamptz NOT NULL,
 side smallint NOT NULL CHECK(side IN(-1,1)),comment text NOT NULL UNIQUE,
 status text NOT NULL CHECK(status IN('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN','CLOSED','NOT_SENT')),
 equity numeric NOT NULL CHECK(equity>0 AND equity<'Infinity'::numeric),risk_pct numeric NOT NULL CHECK(risk_pct>0 AND risk_pct<=0.25),
 risk_eur numeric NOT NULL CHECK(risk_eur>0 AND risk_eur<=equity*risk_pct/100 AND risk_eur<=equity*0.0025),
 spread_bps numeric NOT NULL CHECK(spread_bps>=0),request jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 broker_ticket text,net_eur numeric,closed_at timestamptz,
 PRIMARY KEY(account_id,signal_hash)
);
CREATE UNIQUE INDEX IF NOT EXISTS gateway_one_active ON sentinel_gateway.intent(account_id)
 WHERE status IN('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN');
CREATE TABLE IF NOT EXISTS sentinel_gateway.decision(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 account_id text,signal_hash text,reason text NOT NULL,status text NOT NULL,
 observed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sentinel_gateway.proposal(
 account_id text NOT NULL,strategy_id text NOT NULL,symbol text NOT NULL,
 signal_hash text NOT NULL CHECK(signal_hash ~ '^[a-f0-9]{64}$'),
 bar_time timestamptz NOT NULL,side smallint NOT NULL CHECK(side IN(-1,1)),
 plan jsonb NOT NULL,source text NOT NULL CHECK(source IN('CLOUD','BRAIN_V12','META')),
 observed_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(account_id,signal_hash)
);
CREATE OR REPLACE FUNCTION sentinel_gateway.entry_reason(
 p_account text,p_strategy text,p_symbol text,p_equity numeric,p_risk numeric,p_risk_eur numeric,p_spread numeric,p_exclude text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway AS $$
DECLARE pol sentinel_gateway.account_policy%ROWTYPE; apr sentinel_gateway.strategy_approval%ROWTYPE;
 d date:=(clock_timestamp() AT TIME ZONE 'UTC')::date; baseline numeric; realized numeric; cap numeric;
BEGIN
 SELECT * INTO pol FROM sentinel_gateway.account_policy WHERE account_id=p_account FOR SHARE;
 IF NOT FOUND OR NOT pol.enabled THEN RETURN 'ACCOUNT_POLICY_DISABLED'; END IF;
 SELECT * INTO apr FROM sentinel_gateway.strategy_approval WHERE account_id=p_account AND strategy_id=p_strategy AND symbol=p_symbol FOR SHARE;
 IF NOT FOUND OR apr.revoked_at IS NOT NULL OR apr.approved_at>clock_timestamp() OR apr.expires_at<=clock_timestamp()+interval '20 seconds' THEN RETURN 'STRATEGY_NOT_APPROVED'; END IF;
 IF p_equity IS NULL OR p_equity<=0 OR p_equity>='Infinity'::numeric OR p_risk IS NULL OR p_risk<=0 OR p_risk>least(0.25,pol.risk_pct,apr.risk_pct) OR p_risk_eur IS NULL OR p_risk_eur<=0 OR p_risk_eur>p_equity*p_risk/100 THEN RETURN 'RISK_LIMIT'; END IF;
 SELECT max_spread_bps INTO cap FROM sentinel_gateway.symbol_policy WHERE account_id=p_account AND symbol=p_symbol FOR SHARE;
 IF NOT FOUND OR p_spread IS NULL OR p_spread<0 OR p_spread>cap THEN RETURN 'SPREAD_POLICY'; END IF;
 IF NOT EXISTS(SELECT 1 FROM sentinel_gateway.reconciliation WHERE account_id=p_account AND NOT blocked AND observed_at BETWEEN clock_timestamp()-interval '30 seconds' AND clock_timestamp()) THEN RETURN 'RECONCILIATION_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM sentinel_gateway.intent WHERE account_id=p_account AND signal_hash IS DISTINCT FROM p_exclude AND status IN('RESERVED','SUBMITTING','UNKNOWN','ACK','OPEN')) THEN RETURN 'ACTIVE_OR_UNRESOLVED_INTENT'; END IF;
 SELECT start_equity INTO baseline FROM sentinel_gateway.day_equity WHERE account_id=p_account AND utc_day=d FOR SHARE;
 IF NOT FOUND THEN RETURN 'DAY_OPEN_EQUITY_UNVERIFIED'; END IF;
 SELECT coalesce(sum(net_eur),0) INTO realized FROM sentinel_gateway.intent WHERE account_id=p_account AND status='CLOSED' AND (closed_at AT TIME ZONE 'UTC')::date=d;
 IF p_equity<=baseline*(1-pol.daily_loss_pct/100) OR realized<=-baseline*pol.daily_loss_pct/100 THEN RETURN 'DAILY_LOSS_CAP'; END IF;
 IF (SELECT count(*) FROM sentinel_gateway.intent WHERE account_id=p_account AND signal_hash IS DISTINCT FROM p_exclude AND (created_at AT TIME ZONE 'UTC')::date=d AND status<>'NOT_SENT')>=pol.max_trades_per_day THEN RETURN 'DAILY_TRADE_CAP'; END IF;
 RETURN 'OK';
END $$;
CREATE OR REPLACE FUNCTION sentinel_gateway.reserve(
 p_account text,p_hash text,p_strategy text,p_symbol text,p_bar timestamptz,p_side smallint,p_comment text,
 p_equity numeric,p_risk numeric,p_risk_eur numeric,p_spread numeric,p_request jsonb,p_owner text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway AS $$
DECLARE reason text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_account,0));
 IF NOT EXISTS(SELECT 1 FROM sentinel_gateway.execution_lease WHERE account_id=p_account AND owner=p_owner AND expires_at>clock_timestamp()+interval '20 seconds') THEN reason:='LEASE_EXPIRED';
 ELSIF EXISTS(SELECT 1 FROM sentinel_gateway.intent WHERE account_id=p_account AND signal_hash=p_hash) THEN reason:='DUPLICATE_SIGNAL';
 ELSE reason:=sentinel_gateway.entry_reason(p_account,p_strategy,p_symbol,p_equity,p_risk,p_risk_eur,p_spread); END IF;
 IF reason='OK' THEN
  INSERT INTO sentinel_gateway.intent(account_id,signal_hash,strategy_id,symbol,bar_time,side,comment,status,equity,risk_pct,risk_eur,spread_bps,request)
  VALUES(p_account,p_hash,p_strategy,p_symbol,p_bar,p_side,p_comment,'RESERVED',p_equity,p_risk,p_risk_eur,p_spread,p_request);
 ELSE
  INSERT INTO sentinel_gateway.decision(account_id,signal_hash,reason,status) VALUES(p_account,p_hash,reason,'NOT_SENT');
 END IF;
 RETURN reason;
END $$;
CREATE OR REPLACE FUNCTION sentinel_gateway.arm(
 p_account text,p_hash text,p_equity numeric,p_risk_eur numeric,p_spread numeric,p_owner text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_gateway AS $$
DECLARE i sentinel_gateway.intent%ROWTYPE; reason text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_account,0));
 SELECT * INTO i FROM sentinel_gateway.intent WHERE account_id=p_account AND signal_hash=p_hash FOR UPDATE;
 IF NOT FOUND OR i.status<>'RESERVED' THEN RETURN 'NOT_RESERVED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM sentinel_gateway.execution_lease WHERE account_id=p_account AND owner=p_owner AND expires_at>clock_timestamp()+interval '20 seconds') THEN reason:='LEASE_EXPIRED';
 ELSE reason:=sentinel_gateway.entry_reason(p_account,i.strategy_id,i.symbol,p_equity,i.risk_pct,p_risk_eur,p_spread,p_hash); END IF;
 IF reason='OK' THEN
  UPDATE sentinel_gateway.intent SET status='SUBMITTING',equity=p_equity,risk_eur=p_risk_eur,spread_bps=p_spread,updated_at=clock_timestamp() WHERE account_id=p_account AND signal_hash=p_hash;
 ELSE
  UPDATE sentinel_gateway.intent SET status='NOT_SENT',updated_at=clock_timestamp() WHERE account_id=p_account AND signal_hash=p_hash;
  INSERT INTO sentinel_gateway.decision(account_id,signal_hash,reason,status) VALUES(p_account,p_hash,reason,'NOT_SENT');
 END IF;
 RETURN reason;
END $$;
REVOKE ALL ON SCHEMA sentinel_gateway FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA sentinel_gateway FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sentinel_gateway FROM PUBLIC;

-- Separate existing restricted executor role; no UPDATE on owner approval or day baseline.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sentinel_demo_executor') THEN
  GRANT USAGE ON SCHEMA sentinel_gateway TO sentinel_demo_executor;
  GRANT SELECT ON sentinel_gateway.account_policy,sentinel_gateway.strategy_approval,sentinel_gateway.symbol_policy,sentinel_gateway.day_equity,sentinel_gateway.proposal TO sentinel_demo_executor;
  GRANT SELECT,INSERT,UPDATE ON sentinel_gateway.intent,sentinel_gateway.reconciliation,sentinel_gateway.execution_lease TO sentinel_demo_executor;
  GRANT INSERT ON sentinel_gateway.decision TO sentinel_demo_executor;
  GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA sentinel_gateway TO sentinel_demo_executor;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sentinel_gateway TO sentinel_demo_executor;
  -- The existing legacy journal is consulted only for unresolved-order checks.
  IF to_regclass('public.sentinel_cloud_trader_intents') IS NOT NULL THEN GRANT SELECT ON public.sentinel_cloud_trader_intents TO sentinel_demo_executor; END IF;
 END IF;
END $$;
