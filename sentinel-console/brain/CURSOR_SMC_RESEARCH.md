# Cursor SMC research integration (2026-12-05)
Source: [Cursor PR #1](https://github.com/nfliex9-crypto/Bot/pull/1).
The legacy Python SMC modules already exist byte-for-byte in the review baseline;
the console also has closed-bar sweep/BOS, FVG, and multi-timeframe pullback research.
Do not copy duplicate engines, synthetic price feeds, random-split classifier, or legacy execution/risk code.
This patch adds three distinct price-only hypotheses (opposing candle zone, 50% impulse retracement, broken range level retest).
Each requires a prior sweep, subsequent displacement close beyond the pre-sweep range, first untouched retest with rejection, and EMA direction alignment.
A range break is a proxy, not verified market microstructure or CHoCH; order-block terminology describes OHLC only.
The strategy factory evaluates 28 fixed seeds plus eligible generated children using its existing chronological gross research and multiple-test correction. No broker orders, capital/risk changes, deployment, or automatic execution promotion. Test fixtures are not profitability evidence. Existing factory coverage and quality gates still apply; net profitability and prospective demo validation are required before execution integration.
