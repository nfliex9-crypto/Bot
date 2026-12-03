-- Prospective research ledger, never a broker order queue.
CREATE TABLE IF NOT EXISTS public.sentinel_v11_forward_trials (
 account_id text NOT NULL,symbol text NOT NULL,
 timeframe text NOT NULL CHECK(timeframe IN ('M5','M15')),
 family text NOT NULL CHECK(family IN ('trend_pullback','donchian_breakout','range_sweep_reclaim')),
 side smallint NOT NULL CHECK(side IN (-1,1)),signal_bar timestamptz NOT NULL,
 detected_at timestamptz NOT NULL,entry_at timestamptz NOT NULL CHECK(entry_at>detected_at),
 distance numeric NOT NULL CHECK(distance>0),reward_r numeric NOT NULL CHECK(reward_r>0),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','RESOLVED','GAP_UNRESOLVED','INVALID_EVIDENCE')),
 outcome jsonb,evaluated_at timestamptz,
 PRIMARY KEY(account_id,symbol,timeframe,family,side,signal_bar)
);
CREATE UNIQUE INDEX IF NOT EXISTS sentinel_v11_forward_pending_idx ON public.sentinel_v11_forward_trials(account_id,symbol,timeframe,family) WHERE status='PENDING';
