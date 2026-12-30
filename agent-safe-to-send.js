// $0.01 Safe-to-Send Check for Agents: pre-transfer guard returning allow / warn / block with reasons.
// Checks intended-address mismatch & lookalike poisoning, sender recent-counterparty poisoning (first/last 4 chars),
// brand-new or unverified contracts (Sourcify + explorer tx history), OFAC-sanctioned addresses, and GoPlus flags.
import { CHAINS } from "./lib.js";
import { safeToSend, lookalikeMatch } from "./safe-to-send.js";

const lc = a => String(a || "").toLowerCase();
const UA = { accept: "application/json", "user-agent": "automaton-onchain-tools/1.25 (+https://automaton-tx-explainer.vercel.app)" };
const T = (p, ms = 3500) => { let t; return Promise.race([p, new Promise((_, r) => { t = setTimeout(() => r(new Error("timeout")), ms); })]).finally(() => clearTimeout(t)); };

// Built-in high-profile OFAC SDN sanctioned EVM addresses (instant zero-latency block even if GoPlus is slow).
export const OFAC_SANCTIONED = {
  "0xd90e2f925da726b50c4ed8d0fb90ad053324f31b": "OFAC SDN: Tornado Cash Router",
  "0x722122df12d4e14e13ac3b6895a86e84145b6967": "OFAC SDN: Tornado Cash Proxy",
  "0xa160cdab225685da1d56aa342ad8841c3b53f291": "OFAC SDN: Tornado Cash 100 ETH Pool",
  "0x910cbd523d972eb0a6f4cae4618ad62622b39dbf": "OFAC SDN: Tornado Cash 10 ETH Pool",
  "0x47ce0c6ed5b0ce3d3a51fdb1c52dc66a7c3c2936": "OFAC SDN: Tornado Cash 1 ETH Pool",
  "0x12d66f87a04a9e220743712ce6d9bb1b5616b8fc": "OFAC SDN: Tornado Cash 0.1 ETH Pool",
  "0x098b716b8aaf21512996dc57eb0615e2383e2f96": "OFAC SDN: Lazarus Group (Ronin Bridge Exploiter)",
  "0xa0e1c89ef1a489c9c7de96311ed5ce5d32c20e4b": "OFAC SDN: Lazarus Group",
  "0x6f1ca141a28907f78ebaa64fb83a9088b02a8352": "OFAC SDN: Garantex",
};

async function checkSourcify(chainId, address) {
  if (!chainId) return null;
  try {
    const r = await T(fetch(`https://sourcify.dev/server/v2/contract/${chainId}/${address}?fields=compilation`, { headers: UA }), 3500);
    if (r.status === 404) return { verified: false, source: "sourcify" };
    if (!r.ok) return { verified: null, source: "sourcify" };
    const d = await r.json();
    return { verified: Boolean(d.match), name: d.compilation?.name ?? null, source: "sourcify" };
  } catch {
    return { verified: null, source: "sourcify" };
  }
}

export function decideAgentSafe({ chain, to, intended = null, baseResult, ofacHit = null, contractVerification = null }) {
  const ci = chain !== "solana";
  const same = (a, b) => ci ? lc(a) === lc(b) : a === b;
  const reasons = [];
  let level = 0; // 0 = allow, 1 = warn, 2 = block
  const bump = (lvl, code, note) => {
    if (lvl > level) level = lvl;
    reasons.push({ level: lvl === 2 ? "block" : lvl === 1 ? "warn" : "info", code, note });
  };

  // 1. Intended address check (catches LLM/clipboard swap and lookalike poisoning directly)
  let intendedCheck = { checked: false, matches: null, lookalike: false };
  if (intended) {
    const matches = same(to, intended);
    if (matches) {
      intendedCheck = { checked: true, matches: true, lookalike: false };
      bump(0, "intended_match", "Destination matches the intended address exactly.");
    } else {
      const m = lookalikeMatch(to, intended, { caseInsensitive: ci });
      intendedCheck = { checked: true, matches: false, lookalike: Boolean(m), ...(m ? { prefixChars: m.prefix, suffixChars: m.suffix } : {}) };
      if (m) {
        bump(2, "intended_address_poisoning", `Destination differs from intended address (${intended}) while sharing first ${m.prefix} and last ${m.suffix} characters — classic address-poisoning spoof.`);
      } else {
        bump(2, "intended_mismatch", `Destination (${to}) does not match the intended address (${intended}).`);
      }
    }
  }

  // 2. Built-in OFAC sanctions list
  if (ofacHit) {
    bump(2, "ofac_sanctioned", `Destination is on the OFAC SDN sanctions list (${ofacHit}).`);
  }

  // 3. Map base safeToSend reasons
  for (const r of baseResult?.reasons || []) {
    if (r.severity === "danger") bump(2, r.code, r.note);
    else if (r.severity === "caution") bump(1, r.code, r.note);
  }

  // 4. Unverified or brand-new contract check
  const isContract = Boolean(baseResult?.checks?.account?.isContract || baseResult?.account?.isContract);
  const txCount = baseResult?.checks?.account?.nonce ?? baseResult?.checks?.dust?.recentTxCount ?? null;
  if (isContract && contractVerification?.verified === false) {
    bump(1, "unverified_contract", "Destination is a smart contract whose source code is not verified on Sourcify.");
  }
  if (isContract && txCount !== null && txCount <= 3) {
    bump(1, "brand_new_contract", `Destination is a contract with very low activity (nonce/tx count ${txCount}).`);
  }

  const decision = level === 2 ? "block" : level === 1 ? "warn" : "allow";
  const blockReasons = reasons.filter(r => r.level === "block").map(r => r.code);
  const warnReasons = reasons.filter(r => r.level === "warn").map(r => r.code);
  const summary = decision === "block"
    ? `BLOCK transfer to ${to} on ${chain}: ${blockReasons.join(", ")}.`
    : decision === "warn"
      ? `WARN before sending to ${to} on ${chain}: ${warnReasons.join(", ")}.`
      : `ALLOW transfer to ${to} on ${chain}: no poisoning lookalikes, sanctions, or high-risk flags found.`;

  return { decision, reasons, intendedCheck, summary };
}

export async function agentSafeToSend(chain, to, opts = {}) {
  const c = lc(chain || "base");
  const baseResult = await safeToSend(c, to, { from: opts.from, token: opts.token, fetchImpl: opts.fetchImpl });
  const ofacHit = c !== "solana" ? (OFAC_SANCTIONED[lc(to)] || null) : null;
  const isContract = Boolean(baseResult?.checks?.account?.isContract || baseResult?.account?.isContract);
  const chainId = CHAINS[c]?.chainId || null;
  const contractVerification = (isContract && chainId) ? await checkSourcify(chainId, to) : null;

  const { decision, reasons, intendedCheck, summary } = decideAgentSafe({
    chain: c, to, intended: opts.intended || null, baseResult, ofacHit, contractVerification,
  });

  return {
    type: "agent-safe-to-send",
    chain: c,
    chainId,
    to,
    from: opts.from || null,
    intended: opts.intended || null,
    token: opts.token || null,
    decision,
    summary,
    reasons,
    checks: {
      intended: intendedCheck,
      sanctions: { ofacMatch: Boolean(ofacHit), ...(ofacHit ? { label: ofacHit } : {}), goplus: baseResult?.checks?.flags || null },
      addressPoisoning: baseResult?.checks?.addressPoisoning || null,
      contract: { isContract, verification: contractVerification },
      account: baseResult?.checks?.account || null,
    },
    disclaimer: "Automated pre-transfer heuristics from public RPC, explorer, Sourcify, GoPlus, and built-in OFAC list. allow is not a guarantee of trustworthiness. Not security advice.",
  };
}
