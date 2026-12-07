import assert from "node:assert/strict";
import test from "node:test";
import { collectMinute } from "../worker/realtime/meta-minute-archive.mjs";
import { learn, normalize } from "../worker/realtime/meta-forex-existing-minute.mjs";

const minute = 60000;
const base = Date.parse("2026-12-07T00:00:00Z");
function fixture() {
 const cache = new Map();
 let slot = base, calls = 0;
 const run = overrides => collectMinute({ slot, normalize, learn,
  storage: { read: async t => cache.get(t), write: async (t, record) => {if (cache.has(t)) return false; cache.set(t, record); return true;} },
  readAccount: async () => {calls++; return { verified: true, at: slot + 1000, currency: "EUR", equity: 3000 };},
  readBars: async () => ({ coverage: "complete", timeBasis: "UTC", candles: [3, 2, 1].map(n =>
   ({ timestamp: slot - n * minute, open: 100, close: 101 + n, high: 105, low: 99 })) }),
  readQuotes: async symbols => ({ transport: { rejected: 0 }, ticks: Object.fromEntries(symbols.map(symbol =>
   [symbol, { symbol, broker_clock_verified: true, source_at: slot + 1000, bid: 100, ask: 101 }])) }),
  clock: () => slot + 2000, ...overrides });
 return { run, cache, next: () => {slot += minute;}, calls: () => calls };
}

test("adjacent scheduled slots append exact closed candles and learn from archived state", async () => {
 const f = fixture();
 assert.deepEqual(await f.run(), { status: "MINUTE_ARCHIVED", markets: 2, verified_quotes: 2,
  boundary_equity_captured: true, orders_sent: 0 });
 assert.equal((await f.run()).status, "MINUTE_ALREADY_ARCHIVED");
 assert.equal(f.calls(), 1);
 f.next();
 await f.run();
 const first = f.cache.get(base).markets.EURUSD, next = f.cache.get(base + minute).markets.EURUSD;
 assert.equal(first.bar.time, base - minute);
 assert.equal(next.bar.time, base);
 assert.equal(next.observations.length, 1);
 assert.equal(next.forecast.target, "2026-12-07T00:01:00.000Z");
 assert.equal(f.cache.get(base).equity.value, 3000);
});

test("provider rate limits and stale or missing data are explicit gaps, with no synthetic forecasts", async () => {
 const f = fixture();
 const r = await f.run({ readBars: async () => {throw Error("RATE_LIMITED");},
  readQuotes: async () => ({ transport: { rejected: 0 }, ticks: { EURUSD: { symbol: "EURUSD",
   broker_clock_verified: true, bid: 100, ask: 101, source_at: base - 1 } } }) });
 assert.equal(r.status, "MINUTE_GAP_ARCHIVED");
 assert.equal(r.verified_quotes, 0);
 assert.equal(f.cache.get(base).markets.EURUSD.status, "RATE_LIMITED");
 assert.equal(f.cache.get(base).markets.EURUSD.forecast, null);
});

test("unverified account never reaches market data or object writes", async () => {
 const f = fixture();
 assert.equal((await f.run({ readAccount: async () => ({ verified: false }) })).status, "PINNED_DEMO_UNVERIFIED");
 assert.equal(f.cache.size, 0);
});
