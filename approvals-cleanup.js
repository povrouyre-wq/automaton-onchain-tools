// $1.00 Wallet Approvals Cleanup: finds open ERC-20 and NFT setApprovalForAll approvals for a wallet on one chain or all 8 EVM chains,
// flags unlimited allowances, unverified contracts, EOAs, GoPlus-flagged and known-exploited spenders, ranks by risk,
// and returns a complete ready-to-sign revoke list (spender, token, currentAllowance, revokeCalldata).
import { getAddress } from "viem";
import { CHAINS } from "./lib.js";
import { approvalSweep, revokeTx } from "./sweep.js";

export const CLEANUP_CHAINS = ["all", ...Object.keys(CHAINS)];
const lc = a => String(a || "").toLowerCase();
const fail = (status, msg) => Object.assign(new Error(msg), { status });

// Historical high-profile exploited router/bridge spenders (revoking any lingering allowance is urgent).
export const KNOWN_EXPLOITED_SPENDERS = {
  "0x3a23f943181408eac424116af7b7790c94cb97a5": "Socket Gateway (Jan 2024 approval exploit; old route)",
  "0x6b7a87899490ece95443e979ca9485cbe7e71522": "Multichain / Anyswap Router (exploited 2022/2023)",
  "0x0000000000007f150bd6f54c40a34d7c3d5e9f56": "Sushiswap RouteProcessor2 (Apr 2023 approval exploit)",
  "0x044b75f554b886a065b9567891e45c79542d7357": "Transit Swap Router (Oct 2022 approval exploit)",
  "0xdef1c0ded9bec7f1a1670819833240f027b25eff": null, // 0x Exchange Proxy - active/legit, not exploited
};

export function enrichApprovalItem(a) {
  const spAddr = lc(a.spender?.address);
  const exploitNote = KNOWN_EXPLOITED_SPENDERS[spAddr] || null;
  const reasons = [...(a.reasons || [])];
  let riskScore = Number(a.riskScore || 0);
  if (exploitNote) {
    riskScore += 12;
    reasons.unshift(`known exploited spender: ${exploitNote}`);
  }
  const riskLevel = (exploitNote || a.spender?.flagged || riskScore >= 10)
    ? "critical"
    : riskScore >= 7 ? "high" : riskScore >= 3 ? "medium" : "low";
  const tx = a.revokeTx || revokeTx(a.chainId, a.kind === "erc20" ? "erc20" : "nft", a.token.address, a.spender.address);
  return {
    chain: a.chain,
    chainId: a.chainId,
    kind: a.kind,
    riskLevel,
    riskScore,
    unlimited: Boolean(a.unlimited),
    token: {
      address: getAddress(a.token.address),
      symbol: a.token.symbol || null,
      ...(a.token.name ? { name: a.token.name } : {}),
      ...(a.token.decimals != null ? { decimals: a.token.decimals } : {}),
    },
    spender: {
      address: getAddress(a.spender.address),
      label: a.spender.label || null,
      type: a.spender.type,
      verified: a.spender.verified,
      known: Boolean(a.spender.known),
      flagged: Boolean(a.spender.flagged),
      knownExploited: Boolean(exploitNote),
      ...(exploitNote ? { exploitNote } : {}),
      ...(a.spender.flags ? { flags: a.spender.flags } : {}),
    },
    currentAllowance: a.allowance,
    ...(a.tokenBalance != null ? { tokenBalance: a.tokenBalance } : {}),
    reasons,
    revokeCalldata: {
      chainId: tx.chainId,
      to: getAddress(tx.to),
      value: tx.value,
      data: tx.data,
      method: tx.method,
      args: tx.args,
    },
  };
}

export async function approvalsCleanup(wallet, chain = "all", opts = {}) {
  const c = lc(chain || "all");
  if (!CLEANUP_CHAINS.includes(c)) throw fail(400, "chain must be " + CLEANUP_CHAINS.join(", "));
  const owner = getAddress(wallet);
  const chains = c === "all" ? Object.keys(CHAINS) : [c];
  const sweep = await approvalSweep(owner, { chains, budgetMs: opts.budgetMs || 32000 });

  const revokeList = (sweep.approvals || [])
    .map(enrichApprovalItem)
    .sort((a, b) => b.riskScore - a.riskScore || a.chain.localeCompare(b.chain));

  const count = lvl => revokeList.filter(x => x.riskLevel === lvl).length;
  const critical = count("critical"), high = count("high"), medium = count("medium"), low = count("low");
  const unlimited = revokeList.filter(x => x.unlimited).length;
  const nft = revokeList.filter(x => x.kind !== "erc20").length;
  const riskLevel = critical ? "critical" : high ? "high" : medium ? "medium" : "low";

  const summary = revokeList.length === 0
    ? `No open ERC-20 or NFT approvals found for ${owner} on ${c === "all" ? "all 8 EVM chains" : CHAINS[c].name}.`
    : `${revokeList.length} open approval(s) on ${c === "all" ? "8 EVM chains" : CHAINS[c].name}: ${critical} critical, ${high} high, ${medium} medium, ${low} low (${unlimited} unlimited, ${nft} NFT). Ranked by risk with ready-to-sign revoke calldata.`;

  return {
    type: "approvals-cleanup",
    wallet: owner,
    chain: c,
    generatedAt: new Date().toISOString(),
    riskLevel,
    summary,
    counts: { totalOpen: revokeList.length, critical, high, medium, low, unlimited, nft },
    revokeList,
    chains: sweep.chains,
    howToRevoke: "Sign and submit each revokeCalldata transaction from the wallet on its chainId (to, data, value=0). This calls approve(spender, 0) for ERC-20 or setApprovalForAll(operator, false) for NFTs.",
    coverage: sweep.coverage,
    disclaimer: sweep.disclaimer,
  };
}
