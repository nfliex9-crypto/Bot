-- Owner-verified broker calendar revisions. Each revision covers a continuous UTC interval.
CREATE TABLE sentinel_history_v2.calendars(
 account_id text NOT NULL, server text NOT NULL CHECK(server='MetaQuotes-Demo'),
 symbol text NOT NULL, issued_at timestamptz NOT NULL, starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
 evidence_ref text NOT NULL CHECK(length(trim(evidence_ref))>0),
 intervals jsonb NOT NULL CHECK(jsonb_typeof(intervals)='array' AND jsonb_array_length(intervals)>0),
 PRIMARY KEY(account_id,server,symbol,issued_at), CHECK(starts_at<ends_at)
);
CREATE TABLE sentinel_history_v2.session_bars(
 LIKE sentinel_history_v2.bars INCLUDING DEFAULTS INCLUDING CONSTRAINTS,
 account_id text NOT NULL, server text NOT NULL CHECK(server='MetaQuotes-Demo'),
 PRIMARY KEY(account_id,server,symbol,timeframe,bar_time)
);
CREATE FUNCTION sentinel_history_v2.record_session_page(p_account text,p_server text,p_symbol text,p_tf text,p_rows jsonb)
RETURNS TABLE(status text,stored integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,sentinel_history_v2 AS $$
DECLARE n integer;
BEGIN
 IF p_account IS NULL OR p_account !~ '^[A-Za-z0-9_-]{3,128}$' OR p_server IS DISTINCT FROM 'MetaQuotes-Demo' OR
    NOT EXISTS (SELECT 1 FROM sentinel_stream.meta_account_binding b WHERE b.id=1 AND b.provider_id=p_account AND b.server=p_server) OR
    NOT EXISTS (SELECT 1 FROM calendars WHERE account_id=p_account AND server=p_server AND symbol=p_symbol) OR
    jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RETURN QUERY SELECT 'INVALID_SESSION_PAGE'::text,0; RETURN; END IF;
 IF jsonb_array_length(p_rows) NOT BETWEEN 1 AND 32 THEN RETURN QUERY SELECT 'INVALID_SESSION_PAGE'::text,0; RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('sentinel_history_v2'),hashtext(p_account||':'||p_server||':'||p_symbol||':'||p_tf));
 IF EXISTS (
  SELECT 1 FROM jsonb_to_recordset(p_rows) x(bar_time timestamptz,open numeric,high numeric,low numeric,close numeric,fetched_at timestamptz)
  LEFT JOIN session_bars b ON b.account_id=p_account AND b.server=p_server AND b.symbol=p_symbol AND b.timeframe=p_tf AND b.bar_time=x.bar_time
  WHERE x.fetched_at>clock_timestamp() OR
   (b.bar_time IS NOT NULL AND (b.open,b.high,b.low,b.close) IS DISTINCT FROM (x.open,x.high,x.low,x.close))
 ) OR (SELECT count(DISTINCT x.bar_time) FROM jsonb_to_recordset(p_rows) x(bar_time timestamptz))<>jsonb_array_length(p_rows)
 THEN RETURN QUERY SELECT 'SESSION_PAGE_CONFLICT'::text,0; RETURN; END IF;
 INSERT INTO session_bars(account_id,server,symbol,timeframe,bar_time,open,high,low,close,fetched_at)
 SELECT p_account,p_server,p_symbol,p_tf,x.bar_time,x.open,x.high,x.low,x.close,x.fetched_at
 FROM jsonb_to_recordset(p_rows) x(bar_time timestamptz,open numeric,high numeric,low numeric,close numeric,fetched_at timestamptz)
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN QUERY SELECT 'SESSION_PAGE_VERIFIED'::text,n;
END $$;
REVOKE ALL ON FUNCTION sentinel_history_v2.record_session_page(text,text,text,text,jsonb) FROM PUBLIC;
