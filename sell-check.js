// $0.10 Sell Check Before You Buy: simulates a buy then a sell on Base, Ethereum or BSC,
// measures buy/sell tax %, checks max tx / max wallet / trading-gate limits, reports the liquidity pair found,
// and returns an honest plain-English verdict (never claiming sellable when simulation is inconclusive).
import { getAddress, formatUnits, parseAbi } from "viem";
import { CHAINS } from "./lib.js";
import { DEX, findPools, simulate } from "./deepscan.js";

export const SELL_CHECK_CHAINS = ["base", "bsc", "ethereum"];
const GECKO_NET = { base: "base", ethereum: "eth", bsc: "bsc" };
const UA = { accept: "application/json", "user-agent": "automaton-onchain-tools/1.25 (+https://automaton-tx-explainer.vercel.app)" };
const low = a => String(a || "").toLowerCase();
const short = a => a ? a.slice(0, 6) + "…" + a.slice(-4) : "";
const fail = (status, msg) => Object.assign(new Error(msg), { status });
const T = (p, ms = 5000) => { let t; return Promise.race([p, new Promise((_, r) => { t = setTimeout(() => r(new Error("timeout")), ms); })]).finally(() => clearTimeout(t)); };

const ERC_META = parseAbi([
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function name() view returns (string)",
  "function totalSupply() view returns (uint256)",
]);

const MAX_TX_FNS = ["_maxTxAmount", "maxTxAmount", "maxTransactionAmount", "maxBuyAmount", "maxSellAmount", "maxTransferAmount"];
const MAX_WALLET_FNS = ["_maxWalletSize", "maxWallet", "maxWalletSize", "maxWalletAmount", "_maxWalletToken", "maxHoldingAmount"];
const GATE_FNS = ["paused", "tradingOpen", "tradingEnabled", "swapEnabled"];

const LIMIT_ABI = parseAbi([
  ...MAX_TX_FNS.map(f => `function ${f}() view returns (uint256)`),
  ...MAX_WALLET_FNS.map(f => `function ${f}() view returns (uint256)`),
  ...GATE_FNS.map(f => `function ${f}() view returns (bool)`),
]);

const pctOf = (part, total) => {
  if (part == null || total == null || total <= 0n || part <= 0n) return null;
  if (part >= total) return 100;
  return Math.round(Number(part * 1000000n / total)) / 10000;
};

async function detectLimits(C, token, decimals, totalSupply) {
  const fns = [...MAX_TX_FNS, ...MAX_WALLET_FNS, ...GATE_FNS];
  const res = await T(C.rpc.multicall({
    contracts: fns.map(functionName => ({ address: token, abi: LIMIT_ABI, functionName })),
    allowFailure: true,
  }), 5000).catch(() => null);
  const detected = [];
  let maxTx = null, maxTxPct = null, maxWallet = null, maxWalletPct = null;
  let paused = null, tradingOpen = null;
  if (!res) return { maxTx, maxTxPctOfSupply: maxTxPct, maxWallet, maxWalletPctOfSupply: maxWalletPct, paused, tradingOpen, detected };
  const SENTINEL = 2n ** 200n;
  for (let i = 0; i < fns.length; i++) {
    const r = res[i];
    if (!r || r.status !== "success") continue;
    const fn = fns[i], val = r.result;
    if (MAX_TX_FNS.includes(fn)) {
      const v = BigInt(val);
      const restrictive = v > 0n && v < SENTINEL && (totalSupply == null || v < totalSupply);
      const human = v < SENTINEL ? formatUnits(v, decimals) : "unlimited";
      const pct = restrictive ? pctOf(v, totalSupply) : null;
      detected.push({ kind: "maxTx", fn, value: human, pctOfSupply: pct, restrictive });
      if (restrictive && (maxTx == null || (pct != null && (maxTxPct == null || pct < maxTxPct)))) {
        maxTx = human; maxTxPct = pct;
      }
    } else if (MAX_WALLET_FNS.includes(fn)) {
      const v = BigInt(val);
      const restrictive = v > 0n && v < SENTINEL && (totalSupply == null || v < totalSupply);
      const human = v < SENTINEL ? formatUnits(v, decimals) : "unlimited";
      const pct = restrictive ? pctOf(v, totalSupply) : null;
      detected.push({ kind: "maxWallet", fn, value: human, pctOfSupply: pct, restrictive });
      if (restrictive && (maxWallet == null || (pct != null && (maxWalletPct == null || pct < maxWalletPct)))) {
        maxWallet = human; maxWalletPct = pct;
      }
    } else if (fn === "paused") {
      paused = Boolean(val);
      if (paused) detected.push({ kind: "gate", fn, value: true, restrictive: true });
    } else if (fn === "tradingOpen" || fn === "tradingEnabled" || fn === "swapEnabled") {
      const open = Boolean(val);
      if (tradingOpen === null) tradingOpen = open;
      if (!open) { tradingOpen = false; detected.push({ kind: "gate", fn, value: false, restrictive: true }); }
    }
  }
  return { maxTx, maxTxPctOfSupply: maxTxPct, maxWallet, maxWalletPctOfSupply: maxWalletPct, paused, tradingOpen, detected };
}

async function fetchGeckoPools(chain, token) {
  const net = GECKO_NET[chain];
  if (!net) return [];
  try {
    const r = await T(fetch(`https://api.geckoterminal.com/api/v2/networks/${net}/tokens/${low(token)}/pools?page=1`, { headers: UA }), 4500);
    if (!r.ok) return [];
    const j = await r.json();
    return (j?.data || []).slice(0, 8).map(p => ({
      address: p.attributes?.address || (p.id ? p.id.replace(new RegExp("^" + net + "_"), "") : null),
      name: p.attributes?.name || null,
      dex: p.relationships?.dex?.data?.id || "unknown",
      reserveUsd: p.attributes?.reserve_in_usd != null ? Number(p.attributes.reserve_in_usd) : null,
      simulatable: false,
    })).sort((a, b) => (b.reserveUsd || 0) - (a.reserveUsd || 0));
  } catch {
    return [];
  }
}

export function classifySellCheck(sim, limits) {
  if (!sim) {
    return { canSell: null, verdict: "inconclusive", riskLevel: "unknown", why: "simulation did not complete" };
  }
  if (sim.canSell === false) {
    const reason = `${sim.failedAt || "sell reverted"}${sim.revertReason ? `: ${sim.revertReason}` : ""}`;
    return { canSell: false, verdict: "honeypot", riskLevel: "critical", why: `simulated buy succeeded but sell failed (${reason})` };
  }
  const buyTax = sim.buyTaxPct ?? 0, sellTax = sim.sellTaxPct ?? 0;
  const maxTax = Math.round(Math.max(buyTax, sellTax) * 100) / 100;
  if (maxTax >= 50) return { canSell: true, verdict: "honeypot", riskLevel: "critical", why: `extreme taxes eat most of the trade (buy ${buyTax}%, sell ${sellTax}%)` };
  if (limits?.paused === true) return { canSell: true, verdict: "taxed", riskLevel: "high", why: `contract reports paused=true (buy ${buyTax}%, sell ${sellTax}%)` };
  if (limits?.tradingOpen === false) return { canSell: true, verdict: "taxed", riskLevel: "high", why: `contract reports trading not open (buy ${buyTax}%, sell ${sellTax}%)` };
  if (maxTax >= 10) return { canSell: true, verdict: "high_tax", riskLevel: "high", why: `high transfer taxes (buy ${buyTax}%, sell ${sellTax}%)` };
  if (maxTax >= 3) return { canSell: true, verdict: "taxed", riskLevel: "medium", why: `moderate taxes (buy ${buyTax}%, sell ${sellTax}%)` };
  return { canSell: true, verdict: "sellable", riskLevel: "low", why: `buy tax ${buyTax}%, sell tax ${sellTax}%` };
}

export async function sellCheck(chain, address, opts = {}) {
  const c = low(chain || "base");
  if (!SELL_CHECK_CHAINS.includes(c)) throw fail(400, "chain must be " + SELL_CHECK_CHAINS.join(", "));
  const C = CHAINS[c], D = DEX[c], t0 = Date.now(), token = getAddress(address);
  const wn = C.native === "BNB" ? "WBNB" : "WETH";
  const dexNames = [...D.v2, ...D.v3].map(d => d.name).join(", ");

  const [code, meta] = await Promise.all([
    C.rpc.getCode({ address: token }).catch(() => null),
    C.rpc.multicall({
      contracts: ["decimals", "symbol", "name", "totalSupply"].map(functionName => ({ address: token, abi: ERC_META, functionName })),
      allowFailure: true,
    }).catch(() => null),
  ]);
  if (!code || code === "0x") throw fail(404, `no contract at ${token} on ${C.name}`);
  const decimals = meta?.[0]?.status === "success" ? Number(meta[0].result) : null;
  if (decimals === null) throw fail(404, "not an ERC-20 token (no decimals())");
  const symbol = meta?.[1]?.status === "success" ? meta[1].result : null;
  const name = meta?.[2]?.status === "success" ? meta[2].result : null;
  const totalSupply = meta?.[3]?.status === "success" ? BigInt(meta[3].result) : null;
  if (low(token) === low(D.wnative)) throw fail(400, `${wn} is the quote coin itself; nothing to test`);

  const [pools, limits, geckoPools] = await Promise.all([
    findPools(c, token).catch(() => []),
    detectLimits(C, token, decimals, totalSupply),
    fetchGeckoPools(c, token),
  ]);

  const nativePools = pools
    .filter(p => (p.kind === "v2" || p.kind === "v3") && low(p.quote) === low(D.wnative) && p.quoteBal > 0n)
    .sort((a, b) => (b.quoteBal > a.quoteBal ? 1 : b.quoteBal < a.quoteBal ? -1 : 0));
  const stablePools = pools
    .filter(p => (p.kind === "v2" || p.kind === "v3") && low(p.quote) !== low(D.wnative) && p.quoteBal > 0n);

  const tried = [];
  let sim = null, usedPool = null;
  for (const p of nativePools.slice(0, 2)) {
    const s = await simulate(c, token, p, decimals, opts.overrides ? opts.overrides(p) : {});
    tried.push({
      pool: p.address,
      dex: p.dex + (p.fee ? ` ${p.fee / 10000}%` : ""),
      result: s.ran ? (s.canSell === true ? "sell ok" : s.canSell === false ? "sell reverted" : s.failedAt) : s.reason,
    });
    if (s.ran && (s.canSell === true || s.canSell === false)) { sim = s; usedPool = p; break; }
  }

  const label = symbol || name || short(token);

  // Honest inconclusive path: no simulatable native V2/V3 pool, or simulation failed before completing buy+sell.
  if (!sim) {
    const topGecko = geckoPools[0] || null;
    const topStable = stablePools[0] || null;
    let liquidityPair = null;
    let reason = "";
    let riskLevel = "unknown";

    if (tried.length) {
      const p = nativePools[0];
      liquidityPair = {
        found: true,
        address: getAddress(p.address),
        dex: p.dex + (p.fee ? ` ${p.fee / 10000}%` : ""),
        type: p.kind === "v3" ? "concentrated (V3)" : "constant-product (V2)",
        pairedWith: wn,
        nativeReserve: formatUnits(p.quoteBal, 18),
        reserveUsd: topGecko?.reserveUsd ?? null,
        simulatable: true,
      };
      reason = `Simulation inconclusive on ${tried.map(t => `${t.dex} (${t.result})`).join("; ")}. Could not confirm sellability.`;
      riskLevel = "high";
    } else if (topStable) {
      liquidityPair = {
        found: true,
        address: getAddress(topStable.address),
        dex: topStable.dex + (topStable.fee ? ` ${topStable.fee / 10000}%` : ""),
        type: topStable.kind === "v3" ? "concentrated (V3)" : "constant-product (V2)",
        pairedWith: D.stable[2],
        nativeReserve: null,
        reserveUsd: topGecko?.reserveUsd ?? null,
        simulatable: false,
      };
      reason = `Only ${D.stable[2]}-paired pool found on ${liquidityPair.dex}; buy/sell simulator requires a ${wn} pool. Sellability not confirmed.`;
    } else if (topGecko) {
      liquidityPair = {
        found: true,
        address: topGecko.address,
        dex: topGecko.dex,
        type: "unsupported",
        pairedWith: topGecko.name,
        nativeReserve: null,
        reserveUsd: topGecko.reserveUsd,
        simulatable: false,
      };
      const usdNote = topGecko.reserveUsd != null ? ` (~$${topGecko.reserveUsd.toFixed(2)} reserve)` : "";
      reason = `No simulatable ${wn} pool on ${dexNames}. GeckoTerminal lists liquidity only on ${geckoPools.slice(0, 3).map(g => g.dex).join(", ")}${usdNote}, which this simulator cannot swap. Do not assume this token is sellable.`;
      if (topGecko.reserveUsd != null && topGecko.reserveUsd < 100) riskLevel = "high";
    } else {
      liquidityPair = { found: false, address: null, dex: null, type: null, pairedWith: null, nativeReserve: null, reserveUsd: null, simulatable: false };
      reason = `No liquidity pair found on ${dexNames} or GeckoTerminal. Cannot simulate buy or sell.`;
      riskLevel = "high";
    }
    if (limits.paused === true || limits.tradingOpen === false) riskLevel = "high";

    return {
      type: "sell-check",
      chain: c,
      chainId: C.chainId,
      token: { address: token, name, symbol, decimals, totalSupply: totalSupply != null ? formatUnits(totalSupply, decimals) : null },
      canSell: null,
      buyTaxPct: null,
      sellTaxPct: null,
      limits,
      liquidityPair,
      otherPools: geckoPools.slice(0, 5),
      verdict: "inconclusive",
      riskLevel,
      summary: `${label} on ${C.name}: INCONCLUSIVE. ${reason}`,
      simulation: { ran: tried.length > 0, inconclusive: true, poolsTried: tried, method: "eth_call with state override (not sent onchain)" },
      elapsedMs: Date.now() - t0,
      disclaimer: "Automated simulation from public RPC and DEX data (never sent onchain). An inconclusive result is NOT a safe result. Not financial advice.",
    };
  }

  const cls = classifySellCheck(sim, limits);
  const limitNote = [
    limits.maxTx ? `maxTx ${limits.maxTx}${limits.maxTxPctOfSupply != null ? ` (${limits.maxTxPctOfSupply}%)` : ""}` : null,
    limits.maxWallet ? `maxWallet ${limits.maxWallet}${limits.maxWalletPctOfSupply != null ? ` (${limits.maxWalletPctOfSupply}%)` : ""}` : null,
  ].filter(Boolean).join(", ");

  const summary = cls.canSell === false
    ? `${label} on ${C.name}: DO NOT BUY (HONEYPOT). ${cls.why}.`
    : `${label} on ${C.name}: ${cls.verdict.toUpperCase().replace("_", " ")}. Simulated buy and sell on ${sim.dex} succeeded (buy tax ${sim.buyTaxPct}%, sell tax ${sim.sellTaxPct}%${limitNote ? `; limits: ${limitNote}` : ""}).`;

  return {
    type: "sell-check",
    chain: c,
    chainId: C.chainId,
    token: { address: token, name, symbol, decimals, totalSupply: totalSupply != null ? formatUnits(totalSupply, decimals) : null },
    canSell: cls.canSell,
    buyTaxPct: sim.buyTaxPct ?? null,
    sellTaxPct: sim.sellTaxPct ?? null,
    limits,
    liquidityPair: {
      found: true,
      address: getAddress(usedPool.address),
      dex: sim.dex,
      type: usedPool.kind === "v3" ? "concentrated (V3)" : "constant-product (V2)",
      pairedWith: wn,
      nativeReserve: formatUnits(usedPool.quoteBal, 18),
      reserveUsd: geckoPools.find(g => low(g.address) === low(usedPool.address))?.reserveUsd ?? geckoPools[0]?.reserveUsd ?? null,
      simulatable: true,
      poolsFound: nativePools.length + stablePools.length,
    },
    otherPools: geckoPools.slice(0, 5),
    verdict: cls.verdict,
    riskLevel: cls.riskLevel,
    summary,
    simulation: {
      ran: true,
      inconclusive: false,
      tradeSize: sim.tradeSize,
      tokensBought: sim.tokensBought ?? null,
      roundTripReturnPct: sim.roundTripReturnPct ?? null,
      failedAt: sim.failedAt ?? null,
      revertReason: sim.revertReason ?? null,
      poolsTried: tried,
      method: sim.method,
    },
    elapsedMs: Date.now() - t0,
    disclaimer: "Automated buy+sell simulation from public RPC data (eth_call with state override, never sent onchain). A clean result now does not prevent an owner from changing taxes, blacklisting wallets, or pulling liquidity later. Not financial advice.",
  };
}
