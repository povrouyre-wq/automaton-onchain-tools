// CDP-primary + PayAI-fallback facilitator wrapper: fallback only when CDP clearly did not settle.
import test from "node:test"; import assert from "node:assert/strict";
import { FallbackFacilitatorClient, advertiseAlternateSolanaFeePayers } from "../facilitator-fallback.js";

const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const quiet = { log() {}, warn() {} };
const settleErr = (status, extra = {}) => Object.assign(new Error(extra.errorReason || "refused"), { name: "SettleError", statusCode: status, transaction: "", ...extra });
function fake(name, beh = {}) { const c = { url: "http://" + name, calls: { verify: 0, settle: 0, supported: 0 },
  async verify() { c.calls.verify++; if (beh.verifyThrow) throw beh.verifyThrow; return beh.verify ?? { isValid: true, payer: "0x1" }; },
  async settle() { c.calls.settle++; if (beh.settleThrow) throw beh.settleThrow; return beh.settle ?? { success: true, transaction: "0x" + name, network: "eip155:8453" }; },
  async getSupported() { c.calls.supported++; if (beh.supportedThrow) throw beh.supportedThrow; return beh.supported ?? { kinds: [], extensions: [], signers: {} }; } }; return c; }
const payload = { x402Version: 2, accepted: { scheme: "exact", network: "eip155:8453" } }, reqs = { scheme: "exact", network: "eip155:8453" };
const mk = (p, f) => new FallbackFacilitatorClient({ primary: p, fallback: f, log: quiet });

test("CDP settles: PayAI is never called", async () => {
  const p = fake("cdp"), f = fake("payai"); const c = mk(p, f);
  const r = await c.settle(payload, reqs); assert.equal(r.transaction, "0xcdp"); assert.equal(f.calls.settle, 0);
  const v = await c.verify(payload, reqs); assert.equal(v.isValid, true); assert.equal(f.calls.verify, 0);
});
test("CDP settle refused with 402 payment-method-required: falls back to PayAI once", async () => {
  const p = fake("cdp", { settleThrow: Object.assign(new Error("Facilitator settle failed (402): payment-method-required"), {}) }), f = fake("payai"); const c = mk(p, f);
  const r = await c.settle(payload, reqs); assert.equal(r.transaction, "0xpayai"); assert.equal(p.calls.settle, 1); assert.equal(f.calls.settle, 1);
  // cooldown: next payment goes straight to PayAI, no extra CDP attempt
  await c.settle(payload, reqs); assert.equal(p.calls.settle, 1); assert.equal(f.calls.settle, 2);
});
test("CDP settle 200 success:false without tx: falls back", async () => {
  const p = fake("cdp", { settle: { success: false, errorReason: "unexpected_error", transaction: "", network: "eip155:8453" } }), f = fake("payai");
  const r = await mk(p, f).settle(payload, reqs); assert.equal(r.transaction, "0xpayai"); assert.equal(f.calls.settle, 1);
});
test("CDP settle timeout: outcome unknown, NO fallback (never settle twice)", async () => {
  const p = fake("cdp", { settleThrow: Object.assign(new Error("Facilitator settle request timed out after 90000ms"), { name: "FacilitatorTimeoutError" }) }), f = fake("payai");
  await assert.rejects(mk(p, f).settle(payload, reqs), /timed out/); assert.equal(f.calls.settle, 0);
});
test("CDP settle network error: NO fallback", async () => {
  const p = fake("cdp", { settleThrow: new TypeError("fetch failed") }), f = fake("payai");
  await assert.rejects(mk(p, f).settle(payload, reqs), /fetch failed/); assert.equal(f.calls.settle, 0);
});
test("CDP settlement_pending with a tx: NO fallback", async () => {
  const p = fake("cdp", { settleThrow: settleErr(500, { errorReason: "settlement_pending", transaction: "0xpending" }) }), f = fake("payai");
  await assert.rejects(mk(p, f).settle(payload, reqs), /settlement_pending/); assert.equal(f.calls.settle, 0);
  const p2 = fake("cdp", { settle: { success: false, errorReason: "settlement_pending", transaction: "0xpending", network: "eip155:8453" } });
  const r = await mk(p2, f).settle(payload, reqs); assert.equal(r.transaction, "0xpending"); assert.equal(f.calls.settle, 0);
});
test("CDP failure that carries a tx hash: NO fallback", async () => {
  const p = fake("cdp", { settleThrow: settleErr(500, { errorReason: "x", transaction: "0xabc" }) }), f = fake("payai");
  await assert.rejects(mk(p, f).settle(payload, reqs)); assert.equal(f.calls.settle, 0);
});
test("verify: CDP error, timeout or invalid -> PayAI verifies", async () => {
  for (const beh of [{ verifyThrow: Object.assign(new Error("Facilitator verify request timed out after 90000ms"), { name: "FacilitatorTimeoutError" }) }, { verifyThrow: new Error("Facilitator verify failed (500): x") }, { verify: { isValid: false, invalidReason: "payment-method-required" } }]) {
    const p = fake("cdp", beh), f = fake("payai"); const v = await mk(p, f).verify(payload, reqs); assert.equal(v.isValid, true); assert.equal(f.calls.verify, 1);
  }
});
test("supported: merges extensions, records PayAI Solana fee payer, survives CDP failure", async () => {
  const cdp = { kinds: [{ x402Version: 2, scheme: "exact", network: "eip155:8453" }, { x402Version: 2, scheme: "exact", network: SOL, extra: { feePayer: "CDPfee" } }], extensions: ["bazaar"], signers: {} };
  const pay = { kinds: [{ x402Version: 2, scheme: "exact", network: SOL, extra: { feePayer: "PAYfee" } }], extensions: ["bazaar", "builder-code"], signers: {} };
  const c = mk(fake("cdp", { supported: cdp }), fake("payai", { supported: pay }));
  const s = await c.getSupported(); assert.equal(s.kinds.find(k => k.network === SOL).extra.feePayer, "CDPfee"); assert.deepEqual(s.extensions.sort(), ["bazaar", "builder-code"]); assert.deepEqual(c.altSolanaFeePayers, ["PAYfee"]);
  const c2 = mk(fake("cdp", { supportedThrow: new Error("401") }), fake("payai", { supported: pay }));
  assert.equal((await c2.getSupported()).kinds[0].extra.feePayer, "PAYfee");
  const srv = { async buildPaymentRequirementsFromOptions() { return [{ scheme: "exact", network: "eip155:8453", extra: { name: "USD Coin" } }, { scheme: "exact", network: SOL, extra: { feePayer: "CDPfee" } }]; } };
  advertiseAlternateSolanaFeePayers(srv, c); const reqs2 = await srv.buildPaymentRequirementsFromOptions([], {});
  assert.equal(reqs2.length, 3); assert.equal(reqs2[2].extra.feePayer, "PAYfee");
});
test("Solana payment signed for PayAI fee payer goes straight to PayAI", async () => {
  const p = fake("cdp"), f = fake("payai"); const c = mk(p, f); c.altSolanaFeePayers = ["PAYfee"];
  const sp = { x402Version: 2, accepted: { scheme: "exact", network: SOL, extra: { feePayer: "PAYfee" } } };
  await c.settle(sp, { network: SOL }); assert.equal(p.calls.settle, 0); assert.equal(f.calls.settle, 1);
  const sc = { x402Version: 2, accepted: { scheme: "exact", network: SOL, extra: { feePayer: "CDPfee" } } };
  await c.settle(sc, { network: SOL }); assert.equal(p.calls.settle, 1);
});
