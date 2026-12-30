import { test } from "node:test";
import assert from "node:assert/strict";
import { classifySellCheck } from "../sell-check.js";

test("classifySellCheck identifies honeypot when sell fails", () => {
  const r = classifySellCheck({ canSell: false, failedAt: "sell reverted", revertReason: "TRANSFER_FAILED" }, {});
  assert.equal(r.canSell, false);
  assert.equal(r.verdict, "honeypot");
  assert.equal(r.riskLevel, "critical");
});

test("classifySellCheck identifies sellable, taxed, high_tax, and extreme-tax honeypot", () => {
  assert.equal(classifySellCheck({ canSell: true, buyTaxPct: 0, sellTaxPct: 0 }, {}).verdict, "sellable");
  assert.equal(classifySellCheck({ canSell: true, buyTaxPct: 4, sellTaxPct: 4 }, {}).verdict, "taxed");
  assert.equal(classifySellCheck({ canSell: true, buyTaxPct: 12, sellTaxPct: 12 }, {}).verdict, "high_tax");
  assert.equal(classifySellCheck({ canSell: true, buyTaxPct: 0, sellTaxPct: 60 }, {}).verdict, "honeypot");
});

test("classifySellCheck returns inconclusive when simulation is null", () => {
  const r = classifySellCheck(null, {});
  assert.equal(r.canSell, null);
  assert.equal(r.verdict, "inconclusive");
});
