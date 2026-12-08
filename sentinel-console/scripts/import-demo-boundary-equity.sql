-- Import only a directly observed UTC boundary equity from the pinned demo
-- research collector. Run as the isolated database owner after evidence review.
-- Does not enable admission or approve strategies. Existing values are preserved.
WITH evidence AS (
 SELECT (c.payload->'boundary_equity'->>'equity')::numeric AS equity,
        (c.payload->'boundary_equity'->>'observed_at')::timestamptz AS observed_at
 FROM sentinel_stream.meta_m1_cycles c
 WHERE c.status='LEARNING_ACTIVE'
 AND c.slot >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
 AND c.slot < (date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')+interval '5 minutes'
 AND c.payload->'boundary_equity'->>'server'='MetaQuotes-Demo'
 AND c.payload->'boundary_equity'->>'currency'='EUR'
 AND c.payload->'boundary_equity'->>'source'='PINNED_TICKERALL_ACCOUNT'
 AND (c.payload->'boundary_equity'->>'equity')::numeric>0
 AND (c.payload->'boundary_equity'->>'observed_at')::timestamptz >= c.slot
 AND (c.payload->'boundary_equity'->>'observed_at')::timestamptz < c.slot+interval '1 minute'
 ORDER BY c.slot LIMIT 1
)
INSERT INTO sentinel_gateway_v2.daily_equity(account_id,utc_day,start_equity,observed_at)
SELECT a.account_id,(e.observed_at AT TIME ZONE 'UTC')::date,e.equity,e.observed_at
FROM evidence e
JOIN sentinel_gateway_v2.account_policy a ON a.server='MetaQuotes-Demo' AND a.enabled=false
JOIN sentinel_stream.meta_account_binding b ON b.id=1 AND b.provider_id=a.account_id AND b.server=a.server
ON CONFLICT DO NOTHING
RETURNING utc_day,start_equity,observed_at;
