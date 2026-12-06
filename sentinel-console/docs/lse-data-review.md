# London Strategic Edge (LSE) v3 research adapter

Official docs: https://londonstrategicedge.com/docs/quick-start/

Run from sentinel-console with LSE_KEY already injected by an authorized secret manager:

```sh
node scripts/lse-probe.mjs
```

This calls /v3/usage, /v3/pairs and /v3/preview only. Checks free plan and exact catalog identity, uses at most 13 sequential GETs, does not call bulk export or WebSocket, and never prints credentials or raw usage metadata. Previews are at most ten rows per instrument, labelled incomplete research only; no broker candle replacement, no signals, no trade authorization. The key must be injected into the runtime that actually executes this probe. A Vercel production-only secret is not available in GitHub CI, preview, or Neon automatically. Do not copy it out through an API response. Run actual probe in authorized runtime after review, then plan a separate scoped storage/backfill integration. Spot indices are references, not CFD execution prices. All fixture tests use synthetic prices and cannot validate the account entitlement or live market data. No production deployment in this branch.
