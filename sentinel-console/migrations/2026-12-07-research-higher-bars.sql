-- Isolated extra broker pages for the existing MTF research consumers.
CREATE TABLE sentinel_stream.meta_research_higher_cache(
 account_id text NOT NULL,
 symbol text NOT NULL CHECK(symbol IN ('XAUUSD','EURUSD')),
 timeframe text NOT NULL CHECK(timeframe IN ('M5','M15','H1')),
 bar_time timestamptz NOT NULL,
 open numeric NOT NULL CHECK(open>0),
 high numeric NOT NULL,
 low numeric NOT NULL CHECK(low>0),
 close numeric NOT NULL CHECK(close>0),
 fetched_at timestamptz NOT NULL,
 PRIMARY KEY(account_id,symbol,timeframe,bar_time),
 CHECK(high>=greatest(open,close) AND low<=least(open,close)),
 CHECK(mod(extract(epoch FROM bar_time),CASE timeframe WHEN 'M5' THEN 300 WHEN 'M15' THEN 900 ELSE 3600 END)=0),
 CHECK(fetched_at>=bar_time+CASE timeframe WHEN 'M5' THEN interval '5 minutes' WHEN 'M15' THEN interval '15 minutes' ELSE interval '1 hour' END)
);
REVOKE ALL ON sentinel_stream.meta_research_higher_cache FROM PUBLIC;
GRANT SELECT,INSERT ON sentinel_stream.meta_research_higher_cache TO sentinel_stream_worker;
REVOKE UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON sentinel_stream.meta_research_higher_cache FROM sentinel_stream_worker;

CREATE OR REPLACE VIEW sentinel_stream.meta_higher_bars AS
 WITH incumbent AS (
  SELECT c.symbol,c.timeframe,c.bar_time,c.open,c.high,c.low,c.close,c.spread,c.tick_volume,c.fetched_at
  FROM public.sentinel_brain_candles c JOIN sentinel_stream.meta_account_binding a
   ON a.provider_id=c.account_id AND a.id=1 AND a.server='MetaQuotes-Demo'
  WHERE c.symbol IN ('XAUUSD','XAGUSD','EURUSD','GBPUSD','AUDUSD','USDJPY','USDCHF','USDCAD','EURGBP','US500','US30','USTECH100M')
   AND c.timeframe IN ('M5','M15','H1') AND c.bar_time>=now()-interval '45 days'
 )
 SELECT symbol,timeframe,bar_time,open,high,low,close,spread,tick_volume,fetched_at FROM incumbent
 UNION ALL
 SELECT c.symbol,c.timeframe,c.bar_time,c.open,c.high,c.low,c.close,NULL::numeric,NULL::numeric,c.fetched_at
 FROM sentinel_stream.meta_research_higher_cache c JOIN sentinel_stream.meta_account_binding a
  ON a.provider_id=c.account_id AND a.id=1 AND a.server='MetaQuotes-Demo'
 WHERE c.bar_time>=now()-interval '45 days'
 AND NOT EXISTS(SELECT 1 FROM incumbent i WHERE i.symbol=c.symbol AND i.timeframe=c.timeframe AND i.bar_time=c.bar_time);
