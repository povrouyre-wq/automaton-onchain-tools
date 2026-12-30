import { test } from "node:test";
import assert from "node:assert/strict";
import { decideAgentSafe, OFAC_SANCTIONED } from "../agent-safe-to-send.js";

test("decideAgentSafe blocks address-poisoning spoof against intended address", () => {
  const r = decideAgentSafe({
    chain: "base",
    to: "0x123499999999999999999999999999999999abcd",
    intended: "0x123400000000000000000000000000000000abcd",
    baseResult: { reasons: [], checks: { account: { isContract: false } } },
  });
  assert.equal(r.decision, "block");
  assert.equal(r.intendedCheck.lookalike, true);
  assert.ok(r.reasons.some(x => x.code === "intended_address_poisoning"));
});

test("decideAgentSafe blocks OFAC-sanctioned address", () => {
  const addr = "0xd90e2f925da726b50c4ed8d0fb90ad053324f31b";
  const r = decideAgentSafe({
    chain: "ethereum",
    to: addr,
    baseResult: { reasons: [], checks: { account: { isContract: true } } },
    ofacHit: OFAC_SANCTIONED[addr],
  });
  assert.equal(r.decision, "block");
  assert.ok(r.reasons.some(x => x.code === "ofac_sanctioned"));
});

test("decideAgentSafe warns on unverified contract and allows clean EOA", () => {
  const warn = decideAgentSafe({
    chain: "base",
    to: "0x1111111111111111111111111111111111111111",
    baseResult: { reasons: [], checks: { account: { isContract: true, nonce: 1 } } },
    contractVerification: { verified: false },
  });
  assert.equal(warn.decision, "warn");
  assert.ok(warn.reasons.some(x => x.code === "unverified_contract"));

  const allow = decideAgentSafe({
    chain: "base",
    to: "0x1111111111111111111111111111111111111111",
    intended: "0x1111111111111111111111111111111111111111",
    baseResult: { reasons: [], checks: { account: { isContract: false, nonce: 50 } } },
  });
  assert.equal(allow.decision, "allow");
});
