# Phase A forward research protocol (registered before new behaviour implementation)
Date: 2026-12-05 UTC. Scope: MetaQuotes-Demo, EUR; no use of historical outcomes for selection.

Primary objective: restore complete, timestamped market context and verified broker reconciliation. Historical data is permitted only for warmup, source parity, data diagnostics, and implementation correctness, not selection.

Initial candidates, fixed before observation:
- Open momentum continuation: opening-range breakout with directional close and higher-timeframe alignment.
- Liquidity sweep reversal: take out a closed prior-session extreme then close back inside.
- Compression breakout: trailing closed-bar range contraction followed by close outside it.
- HTF pullback: prior fixed MTF_STRUCTURE_PULLBACK_V1 remains shadow-only; its supplied negative historical result is not overridden.
- Opening range failure: close back inside after a preceding close outside a completed opening range.
- Exhaustion fade: outsized closed impulse followed by confirmed rejection.

Implementations must freeze exact thresholds, session windows with DST, exit and costs in a versioned per-behaviour supplement before first prospective evaluation. The above is a roadmap, not executable strategy approval.
Log all candidates including rejected ones at actual issue time. Entry can occur only after issue time; no OHLC interpolation, stop-first ambiguous candles, unknown costs or incomplete outcome = unresolved. Record actual broker costs separately from any proxy. Use paired forward decisions, temporal blocks, calibration and uncertainty; a posterior probability alone on 50 correlated decisions is not enough for promotion.
No automatic execution authorization in this phase. Exploration planned risk 0.10%, exploitation <=0.25%; no increase to 0.5% until code and SQL limits explicitly reviewed. Preserve stricter existing 1% daily stop and 2 entries/day until reconciliation. No main deployment until owner approval and verified dry-run. No live flags.
