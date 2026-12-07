\set ON_ERROR_STOP on
BEGIN;
-- Fixtures for the pre-existing Neon roles and upstream tables in an empty PostgreSQL database.
CREATE ROLE sentinel_demo_executor NOLOGIN;
CREATE ROLE sentinel_stream_worker NOLOGIN;
CREATE SCHEMA sentinel_stream;
CREATE TABLE public.sentinel_mt5_cloud_config(config_key text PRIMARY KEY,cipher_value text NOT NULL);
CREATE TABLE public.sentinel_cloud_trader_intents(account_id text NOT NULL);
\ir ../migrations/2026-12-03-meta-account-binding.sql
CREATE TABLE sentinel_stream.meta_demo_execution_approval(
 binding_id smallint PRIMARY KEY REFERENCES sentinel_stream.meta_account_binding,
 provider_id text NOT NULL,expected_server text NOT NULL,expected_last4 text NOT NULL,
 risk_pct numeric NOT NULL,approved boolean NOT NULL,approved_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,scope text NOT NULL
);
\ir ../migrations/2026-12-04-meta-demo-exec.sql
\ir ../migrations/2026-12-04-meta-demo-exec-permissions.sql
\ir ../migrations/2026-12-05-phase-a-history.sql
\ir ../migrations/2026-12-05-gateway-v2.sql
\ir ../migrations/2026-12-06-session-history.sql
\ir ../migrations/2026-12-06-gateway-v2-access.sql
\ir ../migrations/2026-12-06-gateway-v2-observability.sql
\ir ../migrations/2026-12-07-gateway-admission-hardening.sql

INSERT INTO sentinel_stream.meta_account_binding(id,provider_id,server) VALUES(1,'fixture-demo','MetaQuotes-Demo');
INSERT INTO sentinel_stream.meta_demo_execution_approval
 VALUES(1,'fixture-demo','MetaQuotes-Demo','1234',0.25,true,now()-interval '1 hour',now()+interval '1 hour','DEMO_TRIAL_ONLY');
INSERT INTO sentinel_gateway_v2.account_policy(account_id,server,enabled,peak_equity)
 VALUES('fixture-demo','MetaQuotes-Demo',true,10000),('other-demo','MetaQuotes-Demo',true,10000);
INSERT INTO sentinel_gateway_v2.daily_equity(account_id,utc_day,start_equity,observed_at)
 SELECT 'fixture-demo',d,10000,d::timestamp AT TIME ZONE 'UTC'
 FROM (SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date AS d) day;
INSERT INTO sentinel_gateway_v2.symbol_policy VALUES('XAUUSD',5,1);
INSERT INTO sentinel_gateway_v2.strategy_approval(strategy_id,symbol,approved_by,expires_at,risk_pct,exploration) VALUES
 ('basic','XAUUSD','fixture-owner',now()+interval '1 day',0.25,false),
 ('basic-b','XAUUSD','fixture-owner',now()+interval '1 day',0.25,false),
 ('basic-c','XAUUSD','fixture-owner',now()+interval '1 day',0.25,false),
 ('explore','XAUUSD','fixture-owner',now()+interval '1 day',0.10,true);
INSERT INTO sentinel_gateway_v2.strategy_approval(strategy_id,symbol,approved_by,expires_at,risk_pct,timeframe)
 VALUES ('fast','XAUUSD','fixture-owner',now()+interval '1 day',0.25,'M1');
INSERT INTO sentinel_history_v2.calendars VALUES('fixture-demo','MetaQuotes-Demo','XAUUSD',
 now()-interval '2 days',now()-interval '2 days',now(),'fixture-only','[{"state":"OPEN"}]');

DO $$
BEGIN
 IF has_function_privilege('sentinel_demo_executor','sentinel_gateway_v2.set_emergency_halt(boolean)','EXECUTE') OR
    has_table_privilege('sentinel_demo_executor','sentinel_demo_exec.intents','INSERT') OR
    has_table_privilege('sentinel_demo_executor','sentinel_gateway_v2.intents','UPDATE') OR
    has_table_privilege('sentinel_demo_executor','sentinel_gateway_v2.account_policy','UPDATE') OR
    has_table_privilege('sentinel_demo_executor','sentinel_history_v2.calendars','INSERT') OR
    has_table_privilege('sentinel_stream_worker','sentinel_demo_exec.provider_config','SELECT') OR
    has_table_privilege('sentinel_gateway_dashboard_read','sentinel_demo_exec.provider_config','SELECT') OR
    has_table_privilege('sentinel_gateway_dashboard_read','sentinel_gateway_v2.intents','SELECT')
 THEN RAISE EXCEPTION 'Isolated role has excess privileges'; END IF;
END $$;

CREATE FUNCTION pg_temp.try_gate(stage text,k text DEFAULT 'a',risk numeric DEFAULT 0.25,eq numeric DEFAULT 10000,
 eur numeric DEFAULT 10,strat text DEFAULT 'basic',id text DEFAULT 'fixture-demo',side int DEFAULT 1)
RETURNS text LANGUAGE sql AS $$
 SELECT sentinel_gateway_v2.gate(stage,id,repeat(k,64),
  CASE WHEN strat='basic' AND k IN ('b','c') THEN 'basic-'||k ELSE strat END,'XAUUSD',
  CASE WHEN strat='fast' THEN date_trunc('minute',clock_timestamp())-interval '1 minute'
  ELSE to_timestamp(floor(extract(epoch FROM clock_timestamp())/300)*300)-interval '5 minutes' END,
  side,eq,risk,eur,0.1,CASE WHEN side=-1 THEN 102 ELSE 99 END,
  CASE WHEN side=-1 THEN 99 ELSE 102 END,2,true,clock_timestamp());
$$;
SET LOCAL ROLE sentinel_demo_executor;
DO $$
BEGIN
 IF pg_temp.try_gate('DRY_RUN') IS DISTINCT FROM 'DRY_RUN_APPROVED' OR
    pg_temp.try_gate('DRY_RUN',side=>-1) IS DISTINCT FROM 'DRY_RUN_APPROVED' OR
    pg_temp.try_gate('DRY_RUN',strat=>'fast') IS DISTINCT FROM 'DRY_RUN_APPROVED' OR
    EXISTS(SELECT 1 FROM sentinel_gateway_v2.intents) THEN RAISE EXCEPTION 'Dry run reserved an intent or failed'; END IF;
 IF pg_temp.try_gate('DRY_RUN',risk=>0.26) IS DISTINCT FROM 'RISK_LIMIT' OR
    pg_temp.try_gate('DRY_RUN',strat=>'explore',risk=>0.11) IS DISTINCT FROM 'RISK_LIMIT' OR
    pg_temp.try_gate('DRY_RUN',strat=>'explore',risk=>0.10,eur=>9) IS DISTINCT FROM 'DRY_RUN_APPROVED' OR
    pg_temp.try_gate('DRY_RUN',eq=>9905) IS DISTINCT FROM 'DAILY_LOSS_LIMIT' OR
    pg_temp.try_gate('DRY_RUN',id=>'other-demo') IS DISTINCT FROM 'ACCOUNT_APPROVAL_NOT_VALID_AT_025'
 THEN RAISE EXCEPTION 'Risk or pinned-account gate failed'; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
 IF NOT sentinel_gateway_v2.set_emergency_halt(true) THEN RAISE EXCEPTION 'Cannot set emergency halt'; END IF;
END $$;
SET LOCAL ROLE sentinel_demo_executor;
DO $$
BEGIN
 IF pg_temp.try_gate('DRY_RUN') IS DISTINCT FROM 'EMERGENCY_HALT' THEN RAISE EXCEPTION 'Halt gate failed'; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
 IF NOT sentinel_gateway_v2.set_emergency_halt(false) THEN RAISE EXCEPTION 'Cannot clear emergency halt'; END IF;
 IF (SELECT enabled FROM sentinel_gateway_v2.account_policy WHERE account_id='fixture-demo') THEN
  RAISE EXCEPTION 'Clearing the halt reenabled submission'; END IF;
END $$;
UPDATE sentinel_gateway_v2.account_policy SET enabled=true WHERE account_id='fixture-demo';
UPDATE sentinel_gateway_v2.account_policy SET peak_equity=11000 WHERE account_id='fixture-demo';
SET LOCAL ROLE sentinel_demo_executor;
DO $$
BEGIN
 IF pg_temp.try_gate('DRY_RUN') IS DISTINCT FROM 'DRAWDOWN_LIMIT' THEN RAISE EXCEPTION 'Drawdown gate failed'; END IF;
END $$;
RESET ROLE;
UPDATE sentinel_gateway_v2.account_policy SET peak_equity=10000 WHERE account_id='fixture-demo';
SET LOCAL ROLE sentinel_demo_executor;
DO $$
BEGIN
 IF pg_temp.try_gate('RESERVE') IS DISTINCT FROM 'LEGACY_RETIREMENT_UNVERIFIED' OR
    NOT sentinel_gateway_v2.observe_equity_peak('fixture-demo',10001) OR
    sentinel_gateway_v2.observe_equity_peak('fixture-demo',9999) OR
    sentinel_gateway_v2.observe_equity_peak('other-demo',11000)
 THEN RAISE EXCEPTION 'Legacy retirement or peak observation failed'; END IF;
END $$;
RESET ROLE;
UPDATE sentinel_gateway_v2.account_policy SET legacy_retired_at=clock_timestamp() WHERE account_id='fixture-demo';
SET LOCAL ROLE sentinel_demo_executor;
DO $$
DECLARE st text; stored_count int;
 bar timestamptz:=date_trunc('hour',clock_timestamp())-interval '2 hours';
 page jsonb:=jsonb_build_array(jsonb_build_object('bar_time',bar,'open',100,'high',102,'low',99,'close',101,'fetched_at',bar+interval '1 hour'));
BEGIN
 IF pg_temp.try_gate('RESERVE') IS DISTINCT FROM 'RESERVED' OR
    pg_temp.try_gate('RESERVE') IS DISTINCT FROM 'DUPLICATE_SIGNAL' OR
    pg_temp.try_gate('DRY_RUN','b') IS DISTINCT FROM 'ACTIVE_OR_UNRESOLVED_INTENT' OR
    pg_temp.try_gate('ARM') IS DISTINCT FROM 'SUBMITTING'
 THEN RAISE EXCEPTION 'Reservation, deduplication or arming failed'; END IF;
 IF sentinel_gateway_v2.pre_submit('fixture-demo',repeat('a',64),clock_timestamp()-interval '11 seconds') IS DISTINCT FROM 'QUOTE_STALE' OR
    sentinel_gateway_v2.pre_submit('fixture-demo',repeat('a',64),clock_timestamp()) IS DISTINCT FROM 'SUBMISSION_ALLOWED' OR
    sentinel_gateway_v2.pre_submit('fixture-demo',repeat('a',64),clock_timestamp()) IS DISTINCT FROM 'SUBMISSION_FENCE_ALREADY_CONSUMED'
 THEN RAISE EXCEPTION 'Submission fence did not block expired or duplicate submission'; END IF;
 IF NOT sentinel_gateway_v2.transition('fixture-demo',repeat('a',64),'ACK','2001') OR
    sentinel_gateway_v2.record_close('fixture-demo',repeat('a',64),'2002',clock_timestamp(),3,0,-1) OR
    sentinel_gateway_v2.record_close('fixture-demo',repeat('a',64),'2001',clock_timestamp(),3,0,NULL) OR
    NOT sentinel_gateway_v2.record_close('fixture-demo',repeat('a',64),'2001',clock_timestamp(),3,0,-1)
 THEN RAISE EXCEPTION 'Broker close ownership or costs check failed'; END IF;
 IF pg_temp.try_gate('RESERVE','b') IS DISTINCT FROM 'RESERVED' OR
    pg_temp.try_gate('ARM','b') IS DISTINCT FROM 'SUBMITTING' OR
    NOT sentinel_gateway_v2.transition('fixture-demo',repeat('b',64),'UNKNOWN',NULL) OR
    pg_temp.try_gate('DRY_RUN','c') IS DISTINCT FROM 'DAILY_TRADE_LIMIT'
 THEN RAISE EXCEPTION 'Daily cap or unknown outcome check failed'; END IF;
 SELECT status,stored INTO st,stored_count FROM sentinel_history_v2.record_session_page('fixture-demo','MetaQuotes-Demo','XAUUSD','H1',page);
 IF st IS DISTINCT FROM 'SESSION_PAGE_VERIFIED' OR stored_count IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Initial cache write failed'; END IF;
 SELECT status,stored INTO st,stored_count FROM sentinel_history_v2.record_session_page('fixture-demo','MetaQuotes-Demo','XAUUSD','H1',page);
 IF st IS DISTINCT FROM 'SESSION_PAGE_VERIFIED' OR stored_count IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Cache replay not idempotent'; END IF;
 SELECT status INTO st FROM sentinel_history_v2.record_session_page('fixture-demo','MetaQuotes-Demo','XAUUSD','H1',jsonb_set(page,'{0,close}','100'));
 IF st IS DISTINCT FROM 'SESSION_PAGE_CONFLICT' THEN RAISE EXCEPTION 'Cache conflict not flagged'; END IF;
END $$;
RESET ROLE;
UPDATE sentinel_gateway_v2.intents SET created_at=clock_timestamp()-interval '2 minutes' WHERE signal_hash=repeat('b',64);
SET LOCAL ROLE sentinel_demo_executor;
DO $$
BEGIN
 IF sentinel_gateway_v2.expire_reservations('fixture-demo')<>0 OR
    NOT EXISTS (SELECT 1 FROM sentinel_gateway_v2.intents WHERE status='UNKNOWN' AND signal_hash=repeat('b',64))
 THEN RAISE EXCEPTION 'Unknown submission must remain locked'; END IF;
END $$;
RESET ROLE;
UPDATE sentinel_gateway_v2.intents SET status='RESERVED' WHERE signal_hash=repeat('b',64);
SET LOCAL ROLE sentinel_demo_executor;
DO $$
BEGIN
 IF sentinel_gateway_v2.expire_reservations('fixture-demo')<>1 THEN RAISE EXCEPTION 'Unarmed reservation must recover after restart'; END IF;
 IF NOT EXISTS (SELECT 1 FROM sentinel_gateway_v2.intents WHERE status='NOT_SENT' AND signal_hash=repeat('b',64))
 THEN RAISE EXCEPTION 'Restart recovery status not persisted'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE sentinel_gateway_dashboard_read;
DO $$
BEGIN
 IF (SELECT net FROM sentinel_gateway_v2.dashboard_fills WHERE broker_ticket='2001') IS DISTINCT FROM 2::numeric OR
    (SELECT count(*) FROM sentinel_gateway_v2.dashboard_bars)<>1
 THEN RAISE EXCEPTION 'Dashboard reconciliation or cache read failed'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
\echo Gateway PostgreSQL integration passed
