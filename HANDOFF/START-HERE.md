# Sentinel AI — engineering handoff (2026-12-03)

## Read this first
This is the full tracked source tree of the current Sentinel development branch, frozen at 9dce59a3c223ed542f3810bc293c7f08548fc765, plus this handoff. It is not a copy of the running cloud binaries or a database backup. The Git repository is `nfliex9-crypto/Bot`; active development branch: `sentinel-v11-realtime-learning`. The original production branch `sentinel-nexus-secure-v1` and legacy Python bot must remain unchanged unless separately approved. Old nested archives (project.zip, project_export.zip, project_review_package.zip) are excluded from this export as redundant historical snapshots. No .git history, dependencies, secrets, account credentials, broker data rows, or deployment credentials are included.

## What is actually running
Verified 2026-12-03 11:39 UTC in the existing connected Neon project (sentinel-mt5-connect), main branch `br-polished-butterfly-bamufqp4`:
| Function | Active release | Schedule | Scope |
|---|---:|---|---|
| sentinelautonomy | 25 | every 2 min cloud trader; every 15 min research | incumbent Fusion MT5 DEMO; not the newest development source |
| sentinelv3shadow | 8 | every 5 min (4-59/5) | broker reconciliation / shadow |
| sentinelm1learning | 3 | every minute | closed M1 broker candles, priority XAUUSD/NAS100 plus two rotating markets |
| sentinelresearchlab | 3 | every 5 min (4-59/5) | read-only model scoring, paper strategy/exit trials, external sources |

Last observed: 49 LEARNING_ACTIVE cycles, 752 stored M1 observations across 14 markets, 720 training evaluations (includes historical observations); 65 resolved prospective forecasts, 18 pending, 1 flat; 18 resolved simulated strategy trials, 36 pending. These are counts, not proof of profitability. Previous verified reconciliation: 17 closed demo fills, one open position, no unknown/unowned positions or mismatches. Recheck live state; never assume it remains unchanged.

Latest protected preview: https://sentinel-mt5-console-6a6ukbwvy-flashloan.vercel.app (Vercel READY, authenticated /api/nexus HTTP 200). Production alias remains https://sentinel-mt5-console.vercel.app; not promoted. Vercel protection remains enabled.

## Code map
- `sentinel-console/`: active Node 24 JavaScript cloud trading/research/UI code.
- `sentinel-console/worker/neon-entry-bundle.mjs`: incumbent trigger entrypoint source; actual release 25 is older than this development snapshot. Never overwrite blindly.
- `worker/cloud-trader/runner.js`, `core.js`, `provider.js`, `adaptive-v3.js`, `smart-entry.js`: broker data, execution and risk gates.
- `worker/cloud-trader/data-resilience.js`, `external-research.js`: data recovery and independent-source adapters. Direct UTC range recovery succeeded in read-only development canary for XAUUSD/NAS100. Execution promotion pending parity and flat-state audit.
- `worker/realtime/minute-learning.mjs`: deployed incremental M1 learning, genuine next-close forecasts, periodic M1/M5 parity evidence.
- `worker/realtime/research-core.mjs`, `research-lab.mjs`, `public-context.mjs`: forward strategy and exit trials, scoring, cross-market relationships, official calendar/headline diagnostics and independent sources.
- `worker/realtime/stream-worker.cjs`, `stream-brain.cjs`: optional full WebSocket worker, tested in CI but NOT running persistently (Railway trial expired, Render free sleep / workspace confirmation).
- `brain/`: original research registry, source strategies, robustness and memory.
- `api/nexus.js`, `nexus.js`, `index.html`, `nexus.css`: protected read-only dashboard. Minute Intelligence panel includes models, forward scoring, trial statistics, sources, parity and decision comparisons.
- `sentinel-console/migrations/`: additive migrations. `HANDOFF/schema-inventory.json` captures table/column metadata only, not a fully restorable schema or data dump. Some legacy tables are initialized elsewhere in code.
- `sentinel-console/tests/`: automated unit/API/browser tests. `sentinel-bridge/` and `sentinel-console/mt5-agent/`: separate native telemetry/Windows bridge. Root `app/` is legacy Python; not the currently deployed cloud worker.

## Safe development instructions for the next agent
1. Inspect source and current deployment/DB state first. Do not equate older README statements with current operation. Use this handoff as point-in-time evidence.
2. Keep the existing Fusion demo executor and any open position under the incumbent manager. No real orders, no new subscriptions, no changing account authorization or increasing risk; current authorization caps risk at 0.25% and expires 2026-12-20 unless changed by the owner. Never place a dummy order to force activity.
3. Work on a new branch from this export or the original development SHA, not the incumbent production branch. Use test fixtures and read-only integrations. Do not run `cloud:once`, `cloud:loop`, autonomy workers, or legacy bot against production credentials just to test.
4. Use Node 24 and run `npm ci --ignore-scripts --no-audit --no-fund` inside sentinel-console; run the tests below with NO trading credentials. Review GitHub workflows. Windows/MT5 integration is separate and requires an actual demo terminal. Do not infer native execution from telemetry.
5. Collect independent forward evidence before promotion: compare model with a no-skill baseline (Brier 0.25), use out-of-sample results with minimum sample sizes, date coverage and actual broker friction; no lookahead, no simulated-to-live conflation. Validate M5 recovery parity and freshly reconciled flat broker state before a separately reviewed cutover.
6. Verify all credentials in platform secret settings with owner authorization, never read/log/export secret values. For external feeds use public market data or user-configured read-only credentials. API keys are not in this package.
7. For every change, report exact commit, test output, deployment state, and what is not verified. Do not guarantee returns. The new research model does NOT control trade entries or exits.

## Remaining priorities / acceptance criteria
- Twelve Data/OANDA: adapters already coded. Twelve Data credential in legacy Vercel project is non-retrievable; OANDA practice token absent. Configure secrets only in isolated research runtime; verify freshness, exact instrument mapping, timestamps and quality. Coinbase BTC spot is not BTC CFD; ECB rates are daily references, not executable quotes.
- M5 recovery: validate enough exact matched closed broker M1/M5 candles (all OHLC), not just successful retrieval. Recovered bars remain research-only. Retest budget, trigger and idempotency protections before deploying release 26+.
- Model decision integration: current linkage compares already-issued forecasts against recorded demo signals; does not influence orders. Continue prospective evaluation, calibrate against stronger baselines, evaluate by symbol, market regime and horizon. Require sufficient independent sample size (current provisional thresholds: 300 forecasts and 10 days, 100 trials and 10 days); not proof of edge by itself.
- Strategy evolution: evaluate four research families × three exits, avoid overlapping/dependent trial inflation and multiple-testing selection bias. Test risk/returns after actual commission, spread and slippage. Persist lineage and retirement decisions; no auto-promotion. Hypothetical 0.10R stress costs are not actual broker costs.
- Cross-market: increase aligned 5-minute sample size; no correlation until >=30 pairs; no causality claim.
- News: BLS scheduled snapshot fallback and Fed RSS/ECB diagnostics implemented; BLS live calendar failed in Neon; Fed RSS returned no recent items. Build verified actual release/surprise data and event study before applying news filters. No invented results.
- Position management: compare fixed exits, break-even, trailing in paper first; incumbent manages open demo position. Do not modify real/live account or existing broker stops from new research.
- Dashboard: protected preview verified. Test browser and responsive UI, validate API read-only and authentication, then review promotion separately.
- Persistent WebSocket optional: M1 minute polling is currently live, not tick-by-tick. Do not claim permanent WebSocket streaming. Confirm allowed hosting/quotas before deployment.

## Tests and checks
```sh
cd sentinel-console
npm ci --ignore-scripts --no-audit --no-fund
node --check api/nexus.js
node --check nexus.js
node --test tests/nexus.test.cjs tests/m5-parity.test.mjs tests/research-lab.test.mjs tests/research-core.test.mjs tests/minute-learning.test.mjs tests/stream-brain.test.cjs tests/data-resilience.test.cjs tests/external-research.test.cjs
# Optional full suite in isolated fixtures; browser requires Playwright browser installation.
node --test tests/*.test.cjs tests/*.test.mjs
```
Latest focused GitHub workflow succeeded: https://github.com/nfliex9-crypto/Bot/actions/runs/47095936235. Full suite and a fresh deployment are not claimed. Current source archive contains both latest and legacy code; do not activate legacy workflows. Do not deploy from the handoff branch.

## Deploy recipe (documentation, not an instruction to deploy immediately)
Neon minute learning: package `minute-learning.mjs` as `index.mjs`, package.json type module, Node 24; private environment `STREAM_DATABASE_URL` (restricted sentinel_stream_worker role) and `MT5_CLOUD_ENCRYPTION_KEY` (existing encrypted provider config). Lab: package `research-lab.mjs` as `index.mjs` plus `research-core.mjs`, `public-context.mjs` and package.json type module; private restricted STREAM_DATABASE_URL only. Invoke through platform schedule with supported trigger marker and expected name. The owner must configure secrets in platform settings; do not expose credentials in a prompt, archive, logs or source. Dashboard requires its existing private database and SSO config. Verify the research role cannot modify order/authorization tables. Deployment trigger names and versions are listed above. No secrets or live DB rows are exported.
