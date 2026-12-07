# Gateway V2 demo review

Development base `7cd27fa024160c1d259f552a9d88f3dac08f148a`. The current Nexus rollback is Vercel deployment `dpl_BMfZZ8geftJACJqf4wMbTxSfunoq` at `ddf9577837c21a815cd2c34cfbaaa2606cf5e124`. The previous READY deployment is `dpl_GELCJEcUdFLTmZLzHrHmzX4x2xKM`.

## Reproduction

Run `npm ci --ignore-scripts`, `npx --no-install playwright install chromium`, and `npm test` from `sentinel-console`. On an empty PostgreSQL 17 development database, run `psql -X -f tests/gateway-postgres.sql` as the local database owner. The integration uses a transaction and rolls back all fixture roles and data. Its account, inputs and tickets are fixtures.

The worker still invokes Gateway V2 with `dryRun: true`. It validates two independent broker reads and database admission without reserving or submitting an order. Existing manual broker positions and pending orders block new entries during cutover. Later reconciliation requires the exact bot comment, symbol, side and known ticket. Missing costs or an ambiguous submission keep the intent locked. Legacy functions and ledgers remain available for audit.

## Owner-controlled dry-run prerequisites

- Install the reviewed migrations on an isolated database first. Use the existing MetaQuotes binding and permissions migrations, then the Phase A history and Gateway V2 migrations. Apply the three December 6 migrations in session-history, access, observability order. The December 5 Gateway V2 draft changed before deployment. Check its installed definition before applying to any database where the draft already exists.
- Keep the pinned account and strategy approvals specific to the MetaQuotes demo. Use the dedicated executor role with the encrypted provider view, the existing runtime decryption secret, and a separate scheduler secret delivered by a trusted caller as a Bearer credential. The scheduler payload must contain its matching Neon invocation ID and scheduled UTC minute. Keep the existing private Vercel access protection and grant the dashboard service account membership in `sentinel_gateway_dashboard_read` if it uses a non-owner role.
- Import the broker's symbol-session evidence into `sentinel_history_v2.calendars`. Each revision records account, server, symbol, issue time, covered UTC range, evidence reference and a continuous JSON array of intervals. Each interval has Unix-millisecond `from` and `to` and a state of `OPEN` or `CLOSED`. Include holiday hours and DST changes from the broker. An absent, partial or gapped calendar blocks scoped candle verification. Keep the existing strategy's contiguous setup windows when evaluating a reopening.
- Set the verified UTC start-of-day equity and verified drawdown peak from the pinned demo account. An absent baseline blocks admission. The gateway can ratchet the seeded peak upward from verified account snapshots. Its 1% daily and 8% drawdown checks include projected stop risk. An unknown submission counts against the two-entry daily limit.
- Audit incumbent runtime schedules, the pinned broker book and both legacy ledgers before any cutover. The database requires an explicit retirement timestamp before admitting an order reservation. The review worker continues to dry-run even after policy changes. Record the authenticated broker dry-run outcome and obtain explicit owner approval before any deployment. A future order submission also requires TickerAll to report `marginMode: "hedging"` in the matching account roster entry. The provider field has fixture coverage and requires verification against the actual demo connection.

## Rollback

Stop the new runner or keep its account policy disabled. Retain all evidence tables and leave the legacy writer disabled. Review any armed or unknown ticket against the actual broker book. Restore the prior READY dashboard deployment only after owner authorization. The review branch and original MT5 bot remain at their original revisions.

## Demo deployment for owner approval

The isolated Neon target is `dev-sentinel-gateway-2d68eeb` (`br-flat-lake-ba71zj0y`) in `misty-mountain-05187056`. The branch has its own executor connection and a separate write-only invocation secret. Its inherited schedules are disabled. The staged worker accepts a Bearer-authenticated manual invocation with `x-sentinel-dry-run-id` and trigger type `manual-dry-run`.

1. Provide the matching `MT5_CLOUD_ENCRYPTION_KEY` through the isolated Neon function's write-only secret configuration. Supply the actual pinned MetaQuotes-Demo calendar for XAUUSD and EURUSD with broker UTC offsets and dated holiday exceptions. Verify the trading sessions against the broker's MT5 terminal and retain the evidence reference.
2. Run an authenticated manual cycle against the broker. Check the pinned roster and account identity, complete broker book, closed candle coverage, order-sizing preflight, and rejection reasons. Record a successful risk-gated dry run when a natural setup appears. Verify the demo approval, daily equity, observed peak and strategy policy on the same isolated branch before requesting authorization to send an order.
3. After approval, wire the isolated scheduler through a trusted caller that supplies the protected invocation credential. Verify end-to-end scheduler authentication while the executor is still dry-run only. Review and deploy the explicitly demo-enabled worker with the existing risk caps and a verified hedging account. Leave main's schedules and the existing Vercel deployment in place.
4. For the first normally qualified demo entry, verify the broker acknowledgment and independently match the ticket, bot comment, market and side in the broker book. Pause the demo schedule if the outcome is unknown or inconsistent. Disable the branch schedule and account policy to stop the rollout, preserving the ledger for reconciliation.

### Existing demo decryption secret

Use the original `MT5_CLOUD_ENCRYPTION_KEY` from the owner’s secret manager or the existing encrypted variable in Vercel project **sentinel-mt5-console** → **Settings** → **Environment Variables**. In [the isolated Neon branch](https://console.neon.tech/app/projects/misty-mountain-05187056/branches/br-flat-lake-ba71zj0y), select **Functions** → **sentinelmetademo** and submit it as a write-only **deployment secret** named `MT5_CLOUD_ENCRYPTION_KEY`. Preserve the two existing secret entries. If using the Neon deployment API, send it in the write-only `environment` field. Keep the function slug and branch fixed. Never place the key in readable config or a checked-in file.

For calendar evidence, export trade sessions for the exact XAUUSD and EURUSD symbols from the pinned MetaQuotes-Demo terminal, with the broker's UTC offsets and dated overrides. The normal weekly timetable alone cannot verify holiday closures. Have the owner review the isolated account approval at or below 0.25% and issue the strategy approval and broker-qualified equity baselines before validating order admission.

### Native MetaTrader evidence

The read-only script `research/phase-a/ExportMetaQuotesDemoEvidence.mq5` reads the exact symbols and the current account snapshot from a connected MetaQuotes-Demo terminal. Open it in MetaEditor under `MQL5/Scripts`, compile it, and run it with the pinned account's last four digits. The export is under the terminal's `MQL5/Files` folder. Synchronize the host clock before capturing any timed evidence. The script reads terminal data and writes a CSV locally.

The weekly session records do not establish dated exceptions. Attach dated broker holiday hours and the broker's UTC offsets for the requested period before importing a full session calendar. Keep a direct equity observation from the first five minutes of the UTC day. Day-to-date history and cash operations can corroborate an observation, but cannot supply its timestamp. The isolated Gateway requires an authenticated broker observation and an owner-reviewed baseline before admission.

Use authenticated manual invocation with `data.evidence="activation"` to read broker session-field availability, the EURUSD stream clock, and bounded trade and balance ledgers. This mode returns before the order-admission path.
