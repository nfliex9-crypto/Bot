import { AwsClient } from "aws4fetch";

const MIN = 60000;
export const SAMPLE_NAME = "sentinel-market-sample-m1";
const MARKETS = ["XAUUSD", "EURUSD"];
const BRANCH_STORAGE = "https://br-flat-lake-ba71zj0y.storage.c-8.eu-central-1.aws.neon.tech";
const BUCKET = "sentinelm1evidence";
const iso = value => new Date(value).toISOString();
const key = slot => `m1/${iso(slot).slice(0, 16).replace(":", "-")}.json`;

export function archiveStorage(env = process.env) {
 const { AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_ENDPOINT_URL_S3, AWS_REGION } = env;
 if (!AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY || AWS_REGION !== "eu-central-1" ||
     AWS_ENDPOINT_URL_S3?.replace(/\/$/, "") !== BRANCH_STORAGE) throw Error("ISOLATED_STORAGE_REQUIRED");
 const client = new AwsClient({ accessKeyId: AWS_ACCESS_KEY_ID, secretAccessKey: AWS_SECRET_ACCESS_KEY,
  region: AWS_REGION, service: "s3", retries: 0 });
 const request = (slot, options) => client.fetch(`${BRANCH_STORAGE}/${BUCKET}/${key(slot)}`, {
  ...options, redirect: "error", signal: AbortSignal.timeout(3500) });
 return {
  async read(slot) {
   const response = await request(slot, { method: "GET" });
   if (response.status === 404) return null;
   if (!response.ok) throw Error("ARCHIVE_READ_UNAVAILABLE");
   const record = await response.json();
   if (record?.version !== 1 || record.slot !== iso(slot)) throw Error("ARCHIVE_SCOPE_MISMATCH");
   return record;
  },
  async write(slot, record) {
   const response = await request(slot, { method: "PUT", headers: { "content-type": "application/json", "if-none-match": "*" },
    body: JSON.stringify(record) });
   if (response.status === 412 || response.status === 409) return false;
   if (!response.ok) throw Error("ARCHIVE_WRITE_UNAVAILABLE");
   return true;
  }
 };
}

function verifiedTick(result, symbol, slot, seen) {
 const tick = result?.ticks?.[symbol];
 if (result?.transport?.rejected !== 0 || !tick?.broker_clock_verified || tick.symbol !== symbol ||
     !Number.isSafeInteger(tick.source_at) || tick.source_at < slot || tick.source_at > seen || seen - tick.source_at > 10000 ||
     !Number.isFinite(tick.bid) || !Number.isFinite(tick.ask) || !(tick.bid > 0 && tick.ask > tick.bid)) return null;
 return { at: iso(tick.source_at), bid: tick.bid, ask: tick.ask, source: "TICKERALL_BROKER_CLOCK_WS" };
}

export async function collectMinute({ slot, storage, readAccount, readBars, readQuotes, normalize, learn, clock = Date.now }) {
 if (await storage.read(slot)) return { status: "MINUTE_ALREADY_ARCHIVED", orders_sent: 0 };
 const [previous, account] = await Promise.all([storage.read(slot - MIN), readAccount()]);
 if (!account?.verified) return { status: "PINNED_DEMO_UNVERIFIED", orders_sent: 0 };
 const equity = account.currency === "EUR" && Number.isSafeInteger(account.at) && account.at >= slot && account.at < slot + MIN &&
  slot % 86400000 < 5 * MIN && account.at % 86400000 < 5 * MIN &&
  Number.isFinite(account.equity) && account.equity > 0
  ? { value: account.equity, observed_at: iso(account.at), currency: "EUR", source: "PINNED_TICKERALL_ACCOUNT" } : null;
 const quotes = readQuotes(MARKETS).catch(() => null);
 const pages = await Promise.allSettled(MARKETS.map(readBars));
 const proof = await quotes, seen = clock();
 const markets = Object.fromEntries(MARKETS.map((symbol, index) => {
  const prior = previous?.markets?.[symbol];
  const bars = pages[index].status === "fulfilled" ? normalize(pages[index].value, slot) : [];
  const current = bars.at(-1)?.time === slot - MIN;
  const quote = verifiedTick(proof, symbol, slot, seen);
  const state = current ? learn(prior?.model, bars) : { model: prior?.model ?? null, observations: [] };
  const bar = current ? bars.at(-1) : null;
  const forecast = bar && quote && state.model?.pending?.time === slot - MIN && seen - slot <= 10000
   ? { issued: iso(seen), target: iso(slot), reference: bar.c, probability_up: state.model.pending.prob,
       horizon: "NEXT_CLOSE_NOT_TRADABLE_AT_OPEN" } : null;
  return [symbol, { status: pages[index].reason?.message === "RATE_LIMITED" ? "RATE_LIMITED" : bar ? "CLOSED_M1_OBSERVED" : "M1_GAP",
   bar, quote, model: state.model, observations: state.observations, forecast }];
 }));
 const fresh = Object.values(markets).filter(x => x.bar).length;
 const record = { version: 1, slot: iso(slot), source: "TICKERALL_METAQUOTES_DEMO_M1", equity, markets, execution_enabled: false };
 const written = await storage.write(slot, record);
 return { status: !written ? "MINUTE_ALREADY_ARCHIVED" : fresh ? "MINUTE_ARCHIVED" : "MINUTE_GAP_ARCHIVED",
  markets: fresh, verified_quotes: Object.values(markets).filter(x => x.quote).length, boundary_equity_captured: equity !== null, orders_sent: 0 };
}
