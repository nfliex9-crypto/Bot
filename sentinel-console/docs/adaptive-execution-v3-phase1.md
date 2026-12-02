# Sentinel Adaptive Execution V3 — phase 1
Date: 2026-12-02. Base: cd047bfbcc3202aa362232008ed19fd8c5ed59e5 (console source revision; active worker revision not independently established).
## Boundaries
Development-only branch. No deployment, no order submission, no changes to account permissions, risk, production runner, database schema or production records. Probe and replay are standalone, not wired to the active worker. No claim of verified edge.
## Findings
The existing provider request is in HOURS (40 M15, 100 H1), not candle counts. Completeness, closed bar count (110 M15 and 90 H1), freshness and provider truncation are separate checks. New bounded recovery retries complete-but-short data with 72/168 hours, and incomplete coverage with 36/96 hours. Never waives coverage or synthesizes missing bars. Broker responses for alternative windows have not been verified live. The quote probe is independent of historical-candle readiness.
The existing runner uses source_only (PDF sweep/BOS and FVG retest). Baseline is evaluated independently in shadow. No auto-promotion.
## Actual stored-data replay
UTC 2026-11-25 00:00 through 2026-12-02 09:45, warmup from 2026-11-17. Latest known Sentinel broker account only, stored M15 and H1 bars, H1 closes available as of each signal, 160/100 maximum prior bars, no priority pauses assumed. Each mode simulated separately, one position per symbol, next contiguous M15 open, existing ATR stop and target, 8-bar time exit (research assumption), stop-first ambiguous paths, unresolved paths excluded and reported. Gross R is not actual profit. Proxy subset uses preceding quote snapshots no older than 15 minutes; commission, slippage and actual execution are unverified. No future quote or invented zero spread. Source history contains no per-candle spread.
| Symbol | Source signals | Baseline signals | Source resolved / gross R | Baseline resolved / gross R | Baseline spread proxy subset / R |
|---|---:|---:|---:|---:|---:|
| BTCUSD | 13 | 47 | 13 / -3.662 | 32 / -0.384 | 30 / -2.732 |
| EURUSD | 10 | 45 | 9 / +2.700 | 29 / -6.270 | 0 / unavailable |
| NAS100 | 11 | 65 | 10 / -2.449 | 36 / +4.183 | 31 / +1.039 |
| XAUUSD | 8 | 42 | 7 / +1.716 | 24 / +3.204 | 20 / +1.172 |
Three unresolved paths on NAS100 and one on XAUUSD. This is a short exploratory replay, not an out-of-sample promotion test. Profitability cannot be inferred. Prior observed quotes within 15m matched 689/711 BTC, 22/515 EUR, 441/468 NAS, 454/481 XAU M15 bar opens. EUR cost evidence inadequate.
## Validation
14 committed regression cases executed successfully in isolated JavaScript harness; native Node CI and end-to-end live read-only provider probe not run. Actual DB replay exercised existing decision functions plus new replay module. Native test command: node --test sentinel-console/tests/adaptive-execution-v3.test.cjs (from repository root).
## Next promotion gates
Validate the active worker revision and live TickerAll coverage and retry windows via read-only probe; improve EUR quote capture; add per-family/regime analysis with longer fixed chronological holdout and stressed execution costs, timeframes M1/M5 only after provider support and data quality validation. No strategy activation until verified demo review and risk-preserving integration.
