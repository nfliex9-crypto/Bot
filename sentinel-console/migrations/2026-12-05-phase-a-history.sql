-- Phase A: isolated, immutable market-history cache, no order privileges.
CREATE SCHEMA sentinel_history_v2;
CREATE TABLE sentinel_history_v2.bars(
 symbol text NOT NULL CHECK(symbol IN ('XAUUSD','XAGUSD','EURUSD','GBPUSD','AUDUSD','EURGBP','USDCAD','USDCHF','USDJPY','US30','US500')),
 timeframe text NOT NULL CHECK(timeframe IN ('M5','M15','H1')),bar_time timestamptz NOT NULL,
 open numeric NOT NULL CHECK(open>0),high numeric NOT NULL,low numeric NOT NULL CHECK(low>0),close numeric NOT NULL CHECK(close>0),
 fetched_at timestamptz NOT NULL,source text NOT NULL DEFAULT 'METAQUOTES_DIRECT_CLOSED_RANGE' CHECK(source='METAQUOTES_DIRECT_CLOSED_RANGE'),
 PRIMARY KEY(symbol,timeframe,bar_time),CHECK(high>=greatest(open,close) AND low<=least(open,close)),
 CHECK(mod(extract(epoch FROM bar_time),CASE timeframe WHEN 'M5' THEN 300 WHEN 'M15' THEN 900 ELSE 3600 END)=0),
 CHECK(fetched_at>=bar_time+CASE timeframe WHEN 'M5' THEN interval '5 minutes' WHEN 'M15' THEN interval '15 minutes' ELSE interval '1 hour' END)
);
CREATE TABLE sentinel_history_v2.window_audit(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,symbol text NOT NULL,timeframe text NOT NULL,
 observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),status text NOT NULL,stored int NOT NULL
);
CREATE FUNCTION sentinel_history_v2.record_window(p_symbol text,p_tf text,p_rows jsonb) RETURNS TABLE(status text,stored integer)
 LANGUAGE plpgsql SET search_path=pg_catalog,sentinel_history_v2 AS $$
 DECLARE n int; period interval; first_bar timestamptz; last_bar timestamptz;
 BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('sentinel_history_v2'),hashtext(p_symbol||':'||p_tf));
 period:=CASE p_tf WHEN 'M5' THEN interval '5 minutes' WHEN 'M15' THEN interval '15 minutes' WHEN 'H1' THEN interval '1 hour' END;
 IF period IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows)<>64 THEN
 RETURN QUERY SELECT 'INCOMPLETE_WINDOW'::text,0;RETURN;END IF;
 SELECT min(x.bar_time),max(x.bar_time),count(DISTINCT x.bar_time) INTO first_bar,last_bar,n
 FROM jsonb_to_recordset(p_rows) x(symbol text,timeframe text,bar_time timestamptz,open numeric,high numeric,low numeric,close numeric,fetched_at timestamptz);
 IF n<>64 OR last_bar-first_bar<>63*period OR EXISTS(SELECT 1 FROM jsonb_to_recordset(p_rows) x(symbol text,timeframe text,bar_time timestamptz,open numeric,high numeric,low numeric,close numeric,fetched_at timestamptz)
 WHERE x.symbol IS DISTINCT FROM p_symbol OR x.timeframe IS DISTINCT FROM p_tf OR x.fetched_at>clock_timestamp() OR x.fetched_at<x.bar_time+period) THEN
 RETURN QUERY SELECT 'INVALID_WINDOW'::text,0;RETURN;END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_rows) x(bar_time timestamptz,open numeric,high numeric,low numeric,close numeric)
 JOIN bars b ON b.symbol=p_symbol AND b.timeframe=p_tf AND b.bar_time=x.bar_time
 WHERE (b.open,b.high,b.low,b.close) IS DISTINCT FROM (x.open,x.high,x.low,x.close)) THEN
 INSERT INTO window_audit(symbol,timeframe,status,stored) VALUES(p_symbol,p_tf,'SOURCE_CONFLICT',0);
 RETURN QUERY SELECT 'SOURCE_CONFLICT'::text,0;RETURN;END IF;
 INSERT INTO bars(symbol,timeframe,bar_time,open,high,low,close,fetched_at)
 SELECT p_symbol,p_tf,x.bar_time,x.open,x.high,x.low,x.close,x.fetched_at
 FROM jsonb_to_recordset(p_rows) x(bar_time timestamptz,open numeric,high numeric,low numeric,close numeric,fetched_at timestamptz)
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 INSERT INTO window_audit(symbol,timeframe,status,stored) VALUES(p_symbol,p_tf,'WINDOW_VERIFIED',n);
 RETURN QUERY SELECT 'WINDOW_VERIFIED'::text,n;
 END $$;
REVOKE ALL ON SCHEMA sentinel_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA sentinel_history_v2 FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA sentinel_history_v2 FROM PUBLIC;
