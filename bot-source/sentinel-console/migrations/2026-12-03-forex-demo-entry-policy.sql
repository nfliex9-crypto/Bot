-- Account-scoped Demo entry policy. Existing positions, fills and history are retained.
SET LOCAL lock_timeout='3s';

LOCK TABLE public.sentinel_cloud_trader_intents IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.sentinel_demo_entry_universe (account_id text PRIMARY KEY, policy text NOT NULL CHECK(policy='FOREX_EX_EURUSD'), activated_at timestamptz NOT NULL DEFAULT now());

DO $guard$
DECLARE a text; m text; t timestamptz; s record;
BEGIN
 SELECT account_id,mode,observed_at INTO a,m,t FROM public.sentinel_cloud_trader_cycles ORDER BY observed_at DESC LIMIT 1;
 SELECT observed_at,observations->0 AS o INTO s FROM public.sentinel_v3_shadow_cycles ORDER BY observed_at DESC LIMIT 1;
 IF a IS NULL OR m IS DISTINCT FROM 'UNVERIFIED_DEMO_TRIAL' OR t IS NULL OR t<now()-interval '8 minutes' OR s.observed_at IS NULL OR s.observed_at<now()-interval '8 minutes' OR (s.o->>'account_scope') IS DISTINCT FROM a OR (s.o->'broker_reconciliation'->>'status') IS DISTINCT FROM 'MATCHED_READ_ONLY' OR (s.o->'broker_reconciliation'->>'pending_orders') IS DISTINCT FROM '0' OR NOT EXISTS (SELECT 1 FROM public.sentinel_cloud_trader_authorizations WHERE account_id=a AND enabled AND expires_at>now()) OR EXISTS (SELECT 1 FROM public.sentinel_cloud_trader_intents WHERE account_id=a AND status IN ('RESERVED','SUBMITTING','UNKNOWN','ACK_PENDING_RECONCILIATION')) THEN RAISE EXCEPTION 'DEMO_POLICY_PREFLIGHT_FAILED'; END IF;
 INSERT INTO public.sentinel_demo_entry_universe(account_id,policy) VALUES(a,'FOREX_EX_EURUSD');
END
$guard$;

CREATE FUNCTION public.sentinel_demo_entry_allowed(p_account text,p_symbol text) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $fn$ SELECT CASE WHEN EXISTS(SELECT 1 FROM public.sentinel_demo_entry_universe WHERE account_id=p_account) THEN coalesce(p_symbol IN ('GBPUSD','USDJPY','AUDUSD','USDCAD','USDCHF','EURGBP'),false) ELSE true END $fn$;

CREATE FUNCTION public.sentinel_demo_entry_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $fn$ BEGIN
 IF TG_OP='INSERT' THEN
  IF NOT public.sentinel_demo_entry_allowed(NEW.account_id,NEW.symbol) THEN RAISE EXCEPTION 'SENTINEL_FOREX_ENTRY_POLICY_BLOCKED' USING ERRCODE='P0001'; END IF;
 ELSIF NEW.status IN ('RESERVED','SUBMITTING') AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.symbol IS DISTINCT FROM OLD.symbol) THEN
  IF NOT public.sentinel_demo_entry_allowed(NEW.account_id,NEW.symbol) THEN RAISE EXCEPTION 'SENTINEL_FOREX_ENTRY_POLICY_BLOCKED' USING ERRCODE='P0001'; END IF;
 END IF;
 RETURN NEW;
END $fn$;

CREATE TRIGGER sentinel_forex_entry_guard BEFORE INSERT OR UPDATE OF status,account_id,symbol ON public.sentinel_cloud_trader_intents FOR EACH ROW EXECUTE FUNCTION public.sentinel_demo_entry_guard();

DO $test$ DECLARE a text; x text; BEGIN
 SELECT account_id INTO a FROM public.sentinel_demo_entry_universe LIMIT 1;
 FOREACH x IN ARRAY ARRAY['BTCUSD','EURUSD','XAUUSD','NAS100','BTCUSDm'] LOOP
  IF public.sentinel_demo_entry_allowed(a,x) THEN RAISE EXCEPTION 'EXCLUSION_TEST_FAILED'; END IF;
 END LOOP;
 FOREACH x IN ARRAY ARRAY['GBPUSD','USDJPY','AUDUSD','USDCAD','USDCHF','EURGBP'] LOOP
  IF NOT public.sentinel_demo_entry_allowed(a,x) THEN RAISE EXCEPTION 'ALLOWLIST_TEST_FAILED'; END IF;
 END LOOP;
 IF public.sentinel_demo_entry_allowed(a,NULL) THEN RAISE EXCEPTION 'NULL_SYMBOL_TEST_FAILED'; END IF;
END $test$;
