import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { watchPrice, watchPriceUsd, parseDays, parseWatchInput, assertSafeWebhookUrl, diffSnapshots, describeBaseline, createWatch, statusWatch, runWatchCron, signWebhook, DEFAULT_DAYS } from "../watch.js";
import { setWatchStore, memoryStore, hasDurableStore } from "../watch-store.js";

test("price is $0.01/day with a $0.05 minimum", () => {
  assert.equal(parseDays(undefined), DEFAULT_DAYS);
  assert.equal(parseDays("5"), 5);
  assert.equal(parseDays("30"), 30);
  assert.equal(parseDays("0"), null);
  assert.equal(parseDays("31"), null);
  assert.equal(parseDays("1.5"), null);
  assert.equal(watchPriceUsd(1), 0.05);
  assert.equal(watchPriceUsd(4), 0.05);
  assert.equal(watchPriceUsd(5), 0.05);
  assert.equal(watchPriceUsd(6), 0.06);
  assert.equal(watchPriceUsd(30), 0.30);
  assert.equal(watchPrice(5), "$0.05");
  assert.equal(watchPrice(30), "$0.30");
});

test("parseWatchInput accepts EVM and Solana, rejects bad combos", () => {
  const evm = parseWatchInput({ chain: "base", type: "token", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", webhookUrl: "https://example.com/hook", days: "5" });
  assert.equal(evm.address, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
  assert.equal(evm.price, "$0.05");
  const sol = parseWatchInput({ chain: "solana", type: "wallet", address: "FLkTRdUZtrDNi1qH9RHsAAR1AP5YaD324WUVEEnyYpCx", webhookUrl: "https://example.com/hook" });
  assert.equal(sol.days, 5);
  assert.throws(() => parseWatchInput({ chain: "solana", type: "contract", address: "FLkTRdUZtrDNi1qH9RHsAAR1AP5YaD324WUVEEnyYpCx", webhookUrl: "https://example.com/hook" }), /not supported/);
  assert.throws(() => parseWatchInput({ chain: "base", type: "token", address: "nope", webhookUrl: "https://example.com/hook" }), /address/);
});

test("webhook URL SSRF checks reject http, credentials, private and loopback IPs", async () => {
  const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  await assert.rejects(assertSafeWebhookUrl("http://example.com/hook"), /https/);
  await assert.rejects(assertSafeWebhookUrl("https://user:pass@example.com/hook"), /credentials/);
  await assert.rejects(assertSafeWebhookUrl("https://127.0.0.1/hook"), /private/);
  await assert.rejects(assertSafeWebhookUrl("https://10.0.0.5/hook"), /private/);
  await assert.rejects(assertSafeWebhookUrl("https://169.254.169.254/latest/meta-data/"), /private/);
  await assert.rejects(assertSafeWebhookUrl("https://[::1]/hook"), /private/);
  await assert.rejects(assertSafeWebhookUrl("https://localhost/hook"), /not allowed/);
  await assert.rejects(assertSafeWebhookUrl("https://metadata.google.internal/"), /not allowed/);
  await assert.rejects(assertSafeWebhookUrl("https://example.com/hook", { lookup: async () => [{ address: "10.1.2.3", family: 4 }] }), /private/);
  await assert.rejects(assertSafeWebhookUrl("https://example.com:8080/hook", { lookup: publicLookup }), /443/);
  const u = await assertSafeWebhookUrl("https://example.com/hook", { lookup: publicLookup });
  assert.equal(u.hostname, "example.com");
});

test("diffSnapshots raises on owner change, proxy upgrade, mint, confirmed LP pull, new 10% holder, and new unlimited approval", () => {
  const now = 1_000_000;
  const first = diffSnapshots({}, { owner: "0x1111111111111111111111111111111111111111", impl: "0x2222222222222222222222222222222222222222", supply: "1000", liq: { eth: 10 }, big: [{ a: "0xaaaa", pct: 12 }], unlimited: [] }, now);
  assert.equal(first.alerts.length, 0);
  const owner = diffSnapshots(first.state, { owner: "0x3333333333333333333333333333333333333333", impl: "0x2222222222222222222222222222222222222222", supply: "1000", liq: { eth: 10 }, big: [{ a: "0xaaaa", pct: 12 }], unlimited: [] }, now + 1000);
  assert.ok(owner.alerts.some(a => a.key.startsWith("owner")));
  const up = diffSnapshots(owner.state, { owner: "0x3333333333333333333333333333333333333333", impl: "0x4444444444444444444444444444444444444444", supply: "1000", liq: { eth: 10 }, big: [{ a: "0xaaaa", pct: 12 }], unlimited: [] }, now + 2000);
  assert.ok(up.alerts.some(a => a.key.startsWith("upgrade")));
  const mint = diffSnapshots(up.state, { owner: "0x3333333333333333333333333333333333333333", impl: "0x4444444444444444444444444444444444444444", supply: "2000", liq: { eth: 10 }, big: [{ a: "0xaaaa", pct: 12 }], unlimited: [] }, now + 3000);
  assert.ok(mint.alerts.some(a => a.key === "supply"));
  const lp1 = diffSnapshots(mint.state, { owner: "0x3333333333333333333333333333333333333333", impl: "0x4444444444444444444444444444444444444444", supply: "2000", liq: { eth: 1 }, big: [{ a: "0xaaaa", pct: 12 }], unlimited: [] }, now + 4000);
  assert.equal(lp1.alerts.some(a => a.key === "liq"), false);
  assert.equal(lp1.pending, true);
  const lp2 = diffSnapshots(lp1.state, { owner: "0x3333333333333333333333333333333333333333", impl: "0x4444444444444444444444444444444444444444", supply: "2000", liq: { eth: 1 }, big: [{ a: "0xaaaa", pct: 12 }], unlimited: [] }, now + 5000);
  assert.ok(lp2.alerts.some(a => a.key === "liq"));
  const holder1 = diffSnapshots(lp2.state, { owner: "0x3333333333333333333333333333333333333333", impl: "0x4444444444444444444444444444444444444444", supply: "2000", liq: { eth: 1 }, big: [{ a: "0xaaaa", pct: 12 }, { a: "0xbbbb", pct: 15 }], unlimited: [] }, now + 6000);
  assert.equal(holder1.alerts.some(a => a.key.startsWith("holder:")), false);
  const holder2 = diffSnapshots(holder1.state, { owner: "0x3333333333333333333333333333333333333333", impl: "0x4444444444444444444444444444444444444444", supply: "2000", liq: { eth: 1 }, big: [{ a: "0xaaaa", pct: 12 }, { a: "0xbbbb", pct: 15 }], unlimited: [] }, now + 7000);
  assert.ok(holder2.alerts.some(a => a.key === "holder:0xbbbb"));
  const wallet0 = diffSnapshots({}, { type: "wallet", unlimited: [{ token: "0xaaa", spender: "0xbbb", symbol: "USDC", spenderName: "Permit2" }] }, now);
  assert.equal(wallet0.alerts.length, 0);
  const wallet1 = diffSnapshots(wallet0.state, { type: "wallet", unlimited: [{ token: "0xaaa", spender: "0xbbb", symbol: "USDC", spenderName: "Permit2" }, { token: "0xccc", spender: "0xddd", symbol: "WETH", spenderName: "Router" }] }, now + 1000);
  assert.ok(wallet1.alerts.some(a => /unlimited approval/.test(a.text)));
});

test("createWatch persists a prepaid watch and status hides the secret", async () => {
  setWatchStore(memoryStore());
  assert.equal(hasDurableStore(), true);
  const snap = { chain: "base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", type: "token", at: Date.now(), owner: "0x1111111111111111111111111111111111111111", supply: "1000", decimals: 6, liq: { eth: 4 }, big: [] };
  const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const created = await createWatch({
    chain: "base", type: "token", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    webhookUrl: "https://example.com/hook", days: "7",
  }, { snapshotFn: async () => snap, lookup: publicLookup });
  assert.equal(created.status, "active");
  assert.equal(created.days, 7);
  assert.equal(created.price, "$0.07");
  assert.equal(created.checkEveryMinutes, 30);
  assert.match(created.id, /^[0-9a-f]{32}$/);
  assert.equal(created.secret.length, 48);
  assert.match(describeBaseline(snap), /owner/);
  const st = await statusWatch(created.id);
  assert.equal(st.id, created.id);
  assert.equal(st.secret, undefined);
  await assert.rejects(statusWatch("zzzz"), /32-char/);
  await assert.rejects(statusWatch("aa".repeat(16)), /not found/);
});

test("cron POSTs a signed webhook only when a watched field changes", async () => {
  setWatchStore(memoryStore());
  let n = 0;
  const snaps = [
    { chain: "base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", type: "token", owner: "0x1111111111111111111111111111111111111111", supply: "1000" },
    { chain: "base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", type: "token", owner: "0x2222222222222222222222222222222222222222", supply: "1000" },
  ];
  const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  const created = await createWatch({
    chain: "base", type: "token", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    webhookUrl: "https://example.com/hook", days: "5",
  }, { snapshotFn: async () => snaps[Math.min(n, snaps.length - 1)], lookup: publicLookup });
  const delivered = [];
  const first = await runWatchCron({ snapshotFn: async () => snaps[0], deliver: async () => { throw new Error("should not deliver"); } });
  assert.equal(first.alerted, 0);
  const second = await runWatchCron({
    snapshotFn: async () => snaps[1],
    deliver: async (w, payload) => { delivered.push({ w, payload }); },
  });
  assert.equal(second.alerted, 1);
  assert.equal(delivered.length, 1);
  assert.ok(delivered[0].payload.alerts.some(a => a.key.startsWith("owner")));
  const st = await statusWatch(created.id);
  assert.equal(st.alertCount, 1);
  const body = Buffer.from(JSON.stringify({ hello: "x" }));
  assert.match(signWebhook("abc", body), /^sha256=[0-9a-f]{64}$/);
});

// HTTP surface: set env before importing the app.
const hang = createServer((req, res) => { /* never answers /supported quickly enough */ });
await new Promise(r => hang.listen(0, r));
const fac = `http://127.0.0.1:${hang.address().port}`;
Object.assign(process.env, { NO_LISTEN: "1", FACILITATOR_URL: fac, X402_NETWORK: "eip155:8453", CRON_SECRET: "test-cron-secret" });
const app = (await import("../server.js")).default;
const withServer = async fn => {
  const s = app.listen(0);
  await new Promise(r => s.once("listening", r));
  try { return await fn(`http://127.0.0.1:${s.address().port}`); }
  finally { s.close(); }
};

test("GET /v1/watch without params is 402; bad webhook or missing store is a free 400/503; cron requires the secret", async () => {
  setWatchStore(null);
  await withServer(async base => {
    const bare = await fetch(base + "/v1/watch");
    assert.equal(bare.status, 402);
    const bad = await fetch(base + "/v1/watch?address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913&chain=base&type=token&webhookUrl=http://example.com/hook");
    assert.equal(bad.status, 400);
    const body = await bad.json();
    assert.match(body.error || "", /https/);
    const nos = await fetch(base + "/v1/watch?address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913&chain=base&type=token&webhookUrl=https://93.184.216.34/hook&days=5");
    assert.equal(nos.status, 503);
    // default test env has no injected store at request time unless setWatchStore was used above.
    // After previous tests the module-level injected store may still be set; a localhost webhook is already 400 first.
    const priv = await fetch(base + "/v1/watch?address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913&chain=base&type=token&webhookUrl=https://127.0.0.1/hook&days=5");
    assert.equal(priv.status, 400);
    const cronNo = await fetch(base + "/cron/watch");
    assert.equal(cronNo.status, 401);
    const cron = await fetch(base + "/cron/watch", { headers: { authorization: "Bearer test-cron-secret" } });
    assert.equal(cron.status, 200);
    const oa = await (await fetch(base + "/openapi.json")).json();
    assert.equal(oa.info.version, "1.21.0");
    assert.ok(oa.paths["/v1/watch"]);
    assert.ok(oa.paths["/v1/watch/{id}"]);
    const health = await (await fetch(base + "/health")).json();
    assert.ok(health.ok);
    assert.ok(health.endpoints.some(e => e.url.includes("/v1/watch")));
    const still402 = await fetch(base + "/v1/base/address");
    assert.equal(still402.status, 402);
    const badId = await fetch(base + "/v1/watch/not-an-id");
    assert.equal(badId.status, 400);
  });
});

hang.close();
