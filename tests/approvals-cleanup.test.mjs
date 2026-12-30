import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichApprovalItem } from "../approvals-cleanup.js";

test("enrichApprovalItem marks known exploited spender as critical and includes revokeCalldata", () => {
  const item = enrichApprovalItem({
    chain: "ethereum",
    chainId: 1,
    kind: "erc20",
    unlimited: true,
    allowance: "unlimited",
    riskScore: 3,
    severity: "medium",
    reasons: ["unlimited amount"],
    token: { address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", symbol: "USDC", decimals: 6 },
    spender: { address: "0x3a23f943181408eac424116af7b7790c94cb97a5", label: "Socket Gateway", type: "contract", verified: true, known: false, flagged: false },
  });
  assert.equal(item.riskLevel, "critical");
  assert.equal(item.spender.knownExploited, true);
  assert.ok(item.revokeCalldata.data.startsWith("0x095ea7b3"));
  assert.equal(item.revokeCalldata.args[1], "0");
});

test("enrichApprovalItem generates setApprovalForAll calldata for NFT approvals", () => {
  const item = enrichApprovalItem({
    chain: "base",
    chainId: 8453,
    kind: "nft-approval-for-all",
    unlimited: true,
    allowance: "all tokens in collection",
    riskScore: 5,
    severity: "medium",
    reasons: ["approval for ALL NFTs in this collection"],
    token: { address: "0x1111111111111111111111111111111111111111", name: "TestNFT" },
    spender: { address: "0x2222222222222222222222222222222222222222", label: null, type: "eoa", verified: null, known: false, flagged: false },
  });
  assert.ok(item.revokeCalldata.data.startsWith("0xa22cb465"));
  assert.equal(item.revokeCalldata.args[1], false);
});
