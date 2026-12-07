# Isolated research operations

Neon branch `dev-sentinel-gateway-2d68eeb` (`br-flat-lake-ba71zj0y`) uses the existing broker learner, strategy laboratory and daily references worker. Each deployment checks the branch, host, database and `sentinel_stream_worker` login before work. The research role lacks usage on both execution schemas. The collector uses scoped read-only broker calls.

| Worker | UTC schedule | Source |
|---|---|---|
| Broker observations and learning | 00, 01, 30 and 31 minutes every hour | Pinned MetaQuotes Demo. XAUUSD and EURUSD have priority, with bounded pending and rotating symbols |
| Prospective strategy research | 02 and 32 minutes every hour | Independently persisted broker candles, calendar and public market context |
| Daily reference comparison | 18:01 weekdays | ECB and Bank of Canada |

The paired jobs share the same compute wake window. The collector requests 38 minutes of M1 data on each poll so polls overlap. It rescans only observations newer than the existing model cursor and retains the strict forecast issue-time rule. XAUUSD and EURUSD quote audits use short broker WebSocket subscriptions with verified timestamps. The schedule provides two one-minute runs in each burst while allowing the free compute to suspend between bursts. The laboratory uses only persisted closed bars, retains issued trial configurations and outcomes, and keeps promotion disabled. UTC boundary balances are collected as research evidence when the direct broker observation arrives within the first five minutes. Gateway daily equity remains a separate reviewed input.

On December 7 at 07:23 UTC the native scheduler ran the collector and persisted 108 new M1 bars across XAUUSD, EURUSD and US30. It issued three prospective forecasts. At 07:24 UTC the lab issued three prospective strategy trials. The independent job stored both daily references. These reference rates and public context are research inputs.

Run the frozen historic comparison from `sentinel-console` with `node scripts/sentinel-retrospective.mjs`, using the branch's read-only Nexus login in `SENTINEL_RETROSPECTIVE_DATABASE_URL`. Its three chronological holdouts are disjoint. The source bars had already been observed by the research system. The replay has no measured commission, slippage or swap. The archived results therefore contain only gross R. There were 1,361 XAUUSD and 1,457 EURUSD M1 bars. A swing comparison was skipped because each market supplied only 21 complete H1 context bars. The historical evaluation never writes to the forward trial tables. The forecast and trial outcome logs continue to record the genuinely prospective experiments separately.

On December 7 at 08:42 and 08:43 UTC the native scheduler ran both one-minute collector slots. Each processed four markets. At 08:44 UTC the laboratory processed six markets and issued 21 prospective simulations. At that snapshot, 45 strategy variants remained in `COLLECTING`.

To pause the branch workers, disable only the three named research triggers in this branch. The separate Gateway execution trigger remains disabled. The research jobs cannot change signal approvals, Gateway policy or broker positions.

The scheduled learner now reserves one bounded follow-up market for pending forecasts or trials before rotating the ordinary secondary market. This lets outcomes resolve even when the research universe changes between polls. The existing M5, M15 and H1 research view also receives exact closed pages in an additive branch-only cache. The inherited candles remain readable. Pages with gaps or unqualified timestamps never enter the cache, and the Gateway session tables remain separate.
