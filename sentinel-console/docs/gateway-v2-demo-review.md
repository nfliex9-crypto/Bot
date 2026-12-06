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
- Audit incumbent runtime schedules, the pinned broker book and both legacy ledgers before any cutover. The database requires an explicit retirement timestamp before admitting an order reservation. The review worker continues to dry-run even after policy changes. Record the authenticated broker dry-run outcome and obtain explicit owner approval before any deployment. A future order submission also requires TickerAll to report the broker’s MT5 retail hedging margin mode. The provider field has fixture coverage and requires verification against the actual demo connection.

## Rollback

Stop the new runner or keep its account policy disabled. Retain all evidence tables and leave the legacy writer disabled. Review any armed or unknown ticket against the actual broker book. Restore the prior READY dashboard deployment only after owner authorization. The review branch and original MT5 bot remain at their original revisions.
