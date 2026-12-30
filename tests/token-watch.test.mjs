import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTokenWatchInput, deliverAlerts, diffSnapshots } from "../watch.js";

test("parseTokenWatchInput accepts telegramChatId, webhookUrl, or both, and rejects neither", () => {
  const a = parseTokenWatchInput({ chain: "base", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", telegramChatId: "123456789" });
  assert.equal(a.days, 30);
  assert.equal(a.price, "$3.00");
  assert.equal(a.telegramChatId, "123456789");
  assert.equal(a.webhookUrl, null);

  const b = parseTokenWatchInput({ chain: "base", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", webhookUrl: "https://example.com/hook" });
  assert.equal(b.webhookUrl, "https://example.com/hook");

  assert.throws(() => parseTokenWatchInput({ chain: "base", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }), /provide at least one alert target/);
});

test("diffSnapshots catches owner change, proxy upgrade, supply mint, and LP removal", () => {
  const t0 = Date.now();
  const baseSnap = {
    chain: "base", type: "token", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    owner: "0x1111111111111111111111111111111111111111",
    impl: "0x2222222222222222222222222222222222222222",
    supply: "1000000000000000000000",
    decimals: 18,
    liq: { WETH: 10 },
  };
  const { state: s0 } = diffSnapshots({}, baseSnap, t0);
  const changed = {
    ...baseSnap,
    owner: "0x3333333333333333333333333333333333333333",
    impl: "0x4444444444444444444444444444444444444444",
    supply: "2000000000000000000000",
    liq: { WETH: 2 },
  };
  const r1 = diffSnapshots(s0, changed, t0 + 1800e3);
  const r2 = diffSnapshots(r1.state, changed, t0 + 3600e3);
  const keys = [...r1.alerts, ...r2.alerts].map(x => x.key);
  assert.ok(keys.some(k => k.includes("owner")), "expected owner alert");
  assert.ok(keys.some(k => k.includes("impl") || k.includes("proxy")), "expected proxy alert");
  assert.ok(keys.includes("supply"), "expected supply mint alert");
  assert.ok(keys.includes("liq"), "expected LP removal alert");
});

test("deliverAlerts sends to Telegram when telegramChatId is set", async () => {
  let calledUrl = null, calledBody = null;
  const fakeFetch = async (url, init) => { calledUrl = url; calledBody = JSON.parse(init.body); return { ok: true, status: 200 }; };
  await deliverAlerts(
    { id: "abc", telegramChatId: "99999", webhookUrl: null },
    { id: "abc", chain: "base", address: "0x1234", alerts: [{ key: "liq", text: "LP dropped 80%" }] },
    { fetchFn: fakeFetch, botToken: "test-token" }
  );
  assert.ok(calledUrl.includes("/sendMessage"));
  assert.equal(calledBody.chat_id, "99999");
  assert.ok(calledBody.text.includes("[liq] LP dropped 80%"));
});
