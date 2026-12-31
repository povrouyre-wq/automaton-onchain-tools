// Automaton onchain + URL tools, sold per call via x402 (USDC on Base). Free public data only.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { createFacilitatorConfig } from "@coinbase/x402";
import { createCdpPayaiClient, advertiseAlternateSolanaFeePayers } from "./facilitator-fallback.js";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { BUILDER_CODE, declareBuilderCodeExtension, builderCodeResourceServerExtension } from "@x402/extensions/builder-code";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createPaymentWrapper } from "@x402/mcp";
import { z } from "zod";
import { mountLanding } from "./landing.js";
import { mountCheck } from "./check.js";
import { walletReport, tokenReport } from "./reports.js";
import { deepScan } from "./deepscan.js";
import { solanaToken, isPubkey, SOL_ADDR_RE } from "./solana.js";
import { solanaAddress, solanaDelegates } from "./solana-wallet.js";
import { launches, launchesDelayed } from "./launches.js";
import { cryptoNews, tokenNews, KEYWORD_RE, KEYWORD_PATTERN, SYMBOL_RE, SYMBOL_PATTERN, LIMIT_RE as NEWS_LIMIT_RE, LIMIT_PATTERN as NEWS_LIMIT_PATTERN, cryptoNewsOutSchema, tokenNewsOutSchema, CRYPTO_NEWS_EXAMPLE, TOKEN_NEWS_EXAMPLE } from "./news.js";
import { approvalSweep } from "./sweep.js";
import { approvalsCleanup, CLEANUP_CHAINS } from "./approvals-cleanup.js";
import { bscBundles } from "./bundles.js";
import { honeypotCheck, HONEYPOT_CHAINS } from "./honeypot.js";
import { sellCheck, SELL_CHECK_CHAINS } from "./sell-check.js";
import { tokenVerdict } from "./verdict.js";
import { solanaVerdict } from "./sol-verdict.js";
import { withShare, mountShare } from "./share.js";
import { safeToSend } from "./safe-to-send.js";
import { agentSafeToSend } from "./agent-safe-to-send.js";
import { approvalsBatch, safeToSendBatch, urlSafetyBatch, parseAddressList, EVM_LIST, SOL_LIST, URL_LIST, EVM_LIST_RE, EVM_LIST_PATTERN, SOL_LIST_RE, SOL_LIST_PATTERN, URL_LIST_RE, URL_LIST_PATTERN, URL_LIST_MAX_LEN, BATCH_ROUTE_DEADLINE_MS, URL_BATCH_DEADLINE_MS } from "./batch.js";
import { bscSmartMoney, bscSmartMoneyWallet, runSmartMoneyCron } from "./smart-money.js";
import { parseWatchInput, parseTokenWatchInput, assertSafeWebhookUrl, requireDurableStore, createWatch, createTokenWatch, statusWatch, runWatchCron, dynamicWatchPrice, TOKEN_WATCH_PRICE, TELEGRAM_CHAT_RE } from "./watch.js";
import { geocode } from "./places.js";
import { weatherCurrent, weatherForecast } from "./weather.js";
import { CHAINS, CORE_CHAINS, LOOKUP_ONLY_CHAINS, explain, approvals, inspect, contractRisk, urlSafety, gasSnapshot, ensResolve, decodeCalldata, portfolio } from "./lib.js";
export { explain, approvals, inspect, contractRisk, urlSafety, gasSnapshot, ensResolve, decodeCalldata, portfolio };

const PAY_TO = process.env.PAY_TO || "0x679af3a893eDd0AeF4ac4c7776Ba581b238C0717";
const NETWORK = process.env.X402_NETWORK || "eip155:84532"; // Base Sepolia testnet by default
// Second x402 exact option: native USDC on Solana mainnet. Omitted entirely unless SOLANA_PAY_TO is a base58 address.
const SOLANA_NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SOLANA_PAY_TO = (() => { const v = (process.env.SOLANA_PAY_TO || "").trim(); if (!v) return ""; if (!isPubkey(v)) { console.warn("SOLANA_PAY_TO is not a Solana address; Solana payments omitted"); return ""; } return v; })();
const solanaKind = () => ({ x402Version: 2, scheme: "exact", network: SOLANA_NETWORK });
// Keep a facilitator response that lacks Solana from failing route init. The live kind (with extra.feePayer) is preferred.
const withSolanaKind = supported => { if (!SOLANA_PAY_TO || !supported?.kinds?.length) return supported; if (supported.kinds.some(k => k?.x402Version === 2 && k.scheme === "exact" && k.network === SOLANA_NETWORK)) return supported; return { ...supported, kinds: [...supported.kinds, solanaKind()] }; };
const routeAccepts = price => [{ scheme: "exact", price, network: NETWORK, payTo: PAY_TO }, ...(SOLANA_PAY_TO ? [{ scheme: "exact", price, network: SOLANA_NETWORK, payTo: SOLANA_PAY_TO }] : [])];
const FACILITATOR = process.env.FACILITATOR_URL || "https://x402.org/facilitator";
// Base Builder Code (ERC-8021): declared as app code `a` in every 402; the facilitator appends it to settlement calldata.
const BUILDER = process.env.BUILDER_CODE || "bc_a1qq0mzd";
const builderExt = { [BUILDER_CODE]: declareBuilderCodeExtension(BUILDER) };
// FACILITATOR_URL=cdp+payai: settle through Coinbase CDP first (so the CDP Bazaar indexes our routes), fall back to PayAI when CDP refuses.
const CDP_PAYAI = FACILITATOR === "cdp+payai";
const facCfg = FACILITATOR === "cdp" ? createFacilitatorConfig(process.env.CDP_API_KEY_ID, process.env.CDP_API_KEY_SECRET) : { url: FACILITATOR };
const PRICE = process.env.PRICE || "$0.01";
const PRICE_SMALL = process.env.PRICE_SMALL || "$0.005";
const ORIGIN = process.env.PUBLIC_ORIGIN || "https://automaton-tx-explainer.vercel.app";
const HASH = /^0x[0-9a-fA-F]{64}$/, ADDR = /^0x[0-9a-fA-F]{40}$/, URLRE = /^.{4,2048}$/;
const HP = "^0x[0-9a-fA-F]{64}$", AP = "^0x[0-9a-fA-F]{40}$";
const EX = { base: { tx: "0x45be0cb297d8e90038b2113ea608e7a80d84c5e8d9e9b649a2d1f027e9243d6e", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", wallet: "0x679af3a893eDd0AeF4ac4c7776Ba581b238C0717" },
  ethereum: { tx: "0xe85c8cd1d3f529cd7808ecdadad807f12f50aeff249784ed73e9d1f4f6bc2f2f", token: "0xdAC17F958D2ee523a2206206994597C13D831ec7", wallet: "0x28C6c06298d514Db089934071355E5743bf21d60" },
  bsc: { tx: "0xa98a72c04fb6ae896f69aa5d4488bda5e9efc34ed9b69e51cfc5b6c09100fac2", token: "0x55d398326f99059fF775485246999027B3197955", wallet: "0x679af3a893eDd0AeF4ac4c7776Ba581b238C0717" },
  arbitrum: { tx: "0x53869f15db3a9d9cf8dd05c7b5898a3b6df3866f25bebe4aa2e2f530e31d4f52", token: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", wallet: "0x679af3a893eDd0AeF4ac4c7776Ba581b238C0717" },
  optimism: { tx: "0xc0f955bb7f363652ec6d91406b7f14be19bd0d6bbcb6ae370f1d2008b86980e1", token: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", wallet: "0x679af3a893eDd0AeF4ac4c7776Ba581b238C0717" },
  polygon: { tx: "0x7a0c80c26ed4e6ed36746203bb7777fdd9d960d57496192b041e19e3a21ffc7a", token: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", wallet: "0x679af3a893eDd0AeF4ac4c7776Ba581b238C0717" },
  avalanche: { tx: "0xbd86b3d8d2a773d4381e1736863280731e80ae8ca88ccb1a5639a5e762f898dd", token: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", wallet: "0x679af3a893eDd0AeF4ac4c7776Ba581b238C0717" },
  robinhood: { tx: "0x28b6febe0ad177112b437e8184fa494e4004e705e97885c07f52d0e8d968bd9a", token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", wallet: "0x679af3a893eDd0AeF4ac4c7776Ba581b238C0717" } };

// Route table: one fixed resource URL per endpoint.
// Advertised patterns must be RE2-compatible (CDP Bazaar): no {m,n} repeat counts > 1000; use maxLength instead.
const ROUTES = [];
for (const [c, C] of Object.entries(CHAINS)) {
  const N = C.name, legacy = c === "base"; // keep original Base tool names
  // Lookup-only chains (Arbitrum, Optimism, Polygon, Avalanche) sell all four lookups at PRICE ($0.01 during the 14-day test starting 2026-12-02) and carry the copycat flag.
  const extra = LOOKUP_ONLY_CHAINS.includes(c), P1 = PRICE, cc = extra || C.copycat ? ", and a flag for copycats of major tokens (USDC, USDT, WETH...) at a non-official address" : "";
  ROUTES.push(
    { key: `${c}_tx_explain`, path: `/v1/${c}/tx`, param: "hash", re: HASH, pattern: HP, price: P1, fn: v => explain(c, v), name: `${N} Tx Explainer`, pdesc: `${N} transaction hash`, example: EX[c].tx,
      desc: `Explain a ${N} transaction: status, fee, decoded method + args (openchain signature DB), and ERC-20 transfers with symbols and human amounts.`,
      out: { chain: c, status: "success", method: "transfer(address,uint256)", fee: "0.00000027", tokenTransfers: [{ symbol: "USDC", amount: "1.028272", from: "0x...", to: "0x..." }], summary: "success · transfer · 1 token transfer(s)" } },
    { key: `${c}_token_approvals`, path: `/v1/${c}/approvals`, param: "address", re: ADDR, pattern: AP, price: PRICE, fn: v => approvals(c, v), name: `${N} Token Approval Check`, pdesc: `${N} wallet address (owner)`, example: EX[c].wallet,
      desc: `Check a ${N} wallet's ERC-20 approvals: allowances for ${Object.keys(C.tokens).length} major tokens (${Object.keys(C.tokens).slice(0, 4).join(", ")}...) to common spenders (${Object.keys(C.spenders).slice(0, 4).join(", ")}...); flags unlimited approvals.`,
      out: { owner: "0x...", checkedPairs: 64, nonZeroApprovals: [{ token: "USDC", spender: "Permit2", unlimited: true, allowance: "unlimited" }], unlimitedCount: 1 } },
    { key: `${c}_address_inspect`, path: `/v1/${c}/address`, param: "address", re: ADDR, pattern: AP, price: PRICE, fn: v => inspect(c, v), name: `${N} Address Inspector`, pdesc: `${N} address (EOA or contract)`, example: EX[c].token,
      desc: `Inspect any ${N} address: EOA vs contract vs EIP-7702 delegated, ${C.native} balance, nonce, proxy implementation (EIP-1967/1167/zos), and ERC-20 name/symbol/decimals/supply${cc}.`,
      out: { type: "contract", nativeBalance: "0", proxy: { standard: "EIP-1967", implementation: "0x..." }, erc20: { name: "USD Coin", symbol: "USDC", decimals: 6 }, summary: "contract (EIP-1967 proxy) · ERC-20 USDC" } },
    { key: `${c}_contract_risk`, path: `/v1/${c}/contract-risk`, param: "address", re: ADDR, pattern: AP, price: P1, fn: v => contractRisk(c, v), name: `${N} Contract Risk Heuristics`, pdesc: `${N} contract address`, example: EX[c].token,
      desc: `Heuristic risk flags for a ${N} contract from free public data: Sourcify verification, upgradeable proxy + admin, owner type, mint/pause/blacklist/fee selectors, bytecode size${cc}. Not an audit or financial advice.`,
      out: { riskLevel: "medium", heuristicScore: 5, sourcify: { contract: { verified: true } }, proxy: { standard: "EIP-1967" }, ownerType: "eoa", capabilities: { mint: ["mint(address,uint256)"] }, findings: [{ severity: "medium", note: "Mint function present" }], disclaimer: "..." } });
}
ROUTES.push({ key: "url_safety_check", path: "/v1/url-safety", param: "url", re: URLRE, pattern: "^.{4,}$", maxLen: 2048, price: PRICE_SMALL, fn: async v => { const r = await urlSafety(v); if (!r) throw Object.assign(new Error("invalid http(s) URL"), { status: 400 }); return r; },
  name: "URL Safety Check", pdesc: "http(s) URL or hostname", example: "https://example.com/login",
  desc: "Check a URL for phishing/scam signals: MetaMask eth-phishing-detect + Phishing.Database blocklists, RDAP domain age, punycode and brand-lookalike detection, HTTPS reachability. Heuristic; not security advice.",
  out: { host: "example.com", verdict: "no known issues", score: 0, signals: [], blocklists: { metamask: false, phishingDatabase: false }, domainAge: { ageDays: 11000 } } });

ROUTES.push(
  { key: "gas_snapshot", path: "/v1/gas", param: "chain", re: /^(all|base|ethereum|bsc)$/, pattern: "^(all|base|ethereum|bsc)$", price: PRICE_SMALL, fn: v => gasSnapshot(v), name: "Multi-chain Gas Snapshot", pdesc: "all | base | ethereum | bsc", example: "all", tag: "gas",
    desc: "Live gas snapshot for Base, Ethereum and BNB Smart Chain: gas price, base fee, block utilization, and estimated native cost of a transfer, ERC-20 transfer and swap.",
    out: { chains: [{ chain: "base", gasPriceGwei: "0.005", baseFeeGwei: "0.004", estNativeCost: { transfer21k: "0.000000105" } }] } },
  { key: "ens_resolve", path: "/v1/ens", param: "name", re: /^(0x[0-9a-fA-F]{40}|[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)*\.[a-zA-Z]{2,})$/, pattern: "^(0x[0-9a-fA-F]{40}|[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,})$", price: PRICE_SMALL, fn: v => ensResolve(v), name: "ENS / Basename Resolver", pdesc: "ENS or Basename (vitalik.eth, jesse.base.eth) or 0x address for reverse lookup", example: "vitalik.eth", tag: "ens",
    desc: "Resolve an ENS name or Basename to an address (plus url/twitter/github text records), or reverse-resolve an address to its primary name.",
    out: { name: "vitalik.eth", address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", textRecords: { url: "https://vitalik.ca" } } },
  { key: "calldata_decode", path: "/v1/decode", param: "data", re: /^0x[0-9a-fA-F]{8}([0-9a-fA-F]{2}){0,4000}$/, pattern: "^0x[0-9a-fA-F]{8,}$", maxLen: 8010, price: PRICE_SMALL, fn: v => decodeCalldata(v), name: "Calldata Decoder + Signing Warnings", pdesc: "hex calldata (0x + selector + args)", example: "0x095ea7b3000000000000000000000000000000000022d473030f116ddee9f6b43ac78ba3ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", tag: "decode",
    desc: "Decode EVM calldata before signing: function signature candidates (openchain DB), decoded args, and plain-English warnings for approve/setApprovalForAll/permit/unlimited amounts.",
    out: { selector: "0x095ea7b3", bestMatch: { signature: "approve(address,uint256)", args: ["0x...", "115792..."] }, warnings: ["Unlimited approval amount"] } },
  { key: "wallet_portfolio", path: "/v1/portfolio", param: "address", re: ADDR, pattern: AP, price: PRICE, fn: v => portfolio(v), name: "Multi-chain Wallet Portfolio", pdesc: "EVM wallet address", example: EX.ethereum.wallet, tag: "portfolio",
    desc: "Wallet snapshot across Base, Ethereum and BNB Smart Chain: native balance plus balances of 8 major tokens per chain (USDC, USDT, WETH, DAI, WBTC/cbBTC...). No USD pricing.",
    out: { chains: [{ chain: "base", native: { symbol: "ETH", balance: "0.01" }, tokens: [{ symbol: "USDC", balance: "12.5" }] }] } });

const PRICE_PREMIUM = process.env.PRICE_PREMIUM || "$0.25";
const CHAIN_RE = /^(base|ethereum|bsc|robinhood)$/;
ROUTES.push(
  { key: "wallet_report", path: "/v1/wallet-report", param: "address", re: ADDR, pattern: AP, price: PRICE_PREMIUM, fn: v => walletReport(v), name: "Wallet Security Report (premium)", pdesc: "EVM wallet address", example: EX.ethereum.wallet, tag: "report",
    desc: "Premium one-call wallet report across Base, Ethereum and BNB Smart Chain: balances, token approvals (flags unlimited), address type/EIP-7702 delegation, and a plain-English risk summary with findings.",
    out: { type: "wallet-report", riskLevel: "medium", summary: "Active on Base, Ethereum. Holds 12.5 USDC on Base. 2 open token approval(s), 1 unlimited. Worth reviewing the approvals above.", findings: [{ severity: "medium", note: "Base: UNLIMITED USDC approval to Permit2." }] } },
  { key: "token_report", path: "/v1/token-report", param: "address", re: ADDR, pattern: AP, price: PRICE_PREMIUM, fn: (v, q) => tokenReport(v, q.chain || "base"), name: "Token Due-Diligence Report (premium)", pdesc: "token/contract address", example: EX.base.token, tag: "report",
    extra: { name: "chain", re: CHAIN_RE, pattern: "^(base|ethereum|bsc|robinhood)$", desc: "base | ethereum | bsc | robinhood (default base)", example: "base" },
    desc: "Premium one-call token due-diligence on Base, Ethereum, BNB Smart Chain or Robinhood Chain: token metadata, proxy/upgradeability, owner and admin, owner/dead/self balances as % of supply, Sourcify verification (Blockscout too on Robinhood Chain), mint/pause/blacklist/fee flags, a flag for copycats of major tokens (USDC, USDT, WETH, USDG...), plain-English summary.",
    out: { type: "token-report", riskLevel: "medium", summary: "USD Coin (USDC), an ERC-20 on Base... It is upgradeable (EIP-1967)...", holders: { owner: "0x...", ownerBalance: { pctOfSupply: 0 } }, findings: [] } });

const PRICE_DEEP = process.env.PRICE_DEEP || "$1.50";
ROUTES.push({ key: "token_deep_scan", path: "/v1/token/deep-scan", param: "address", re: ADDR, pattern: AP, price: PRICE_DEEP, fn: (v, q) => deepScan(v, q.chain || "base"), name: "Token Deep Scan: honeypot sim + liquidity + holders (premium)", pdesc: "token contract address", example: EX.base.token, tag: "report",
  extra: { name: "chain", re: CHAIN_RE, pattern: "^(base|ethereum|bsc|robinhood)$", desc: "base | ethereum | bsc | robinhood (default base)", example: "base" },
  desc: "Premium token deep scan on Base, Ethereum, BNB Chain or Robinhood Chain: simulated buy and sell (nothing traded), pool liquidity, V2 LP burn/lock, top holders and owner powers. Robinhood Chain also reads GeckoTerminal. A DEX the simulator cannot swap is not called safe. Lists what it could not determine.",
  out: { type: "token-deep-scan", riskLevel: "medium", honeypot: "not detected", summary: "Brett (BRETT) on Base. Simulated buy and sell both worked (buy tax 0%, sell tax 0%). Main pool: Uniswap V3 1%, about $1,396,832 liquidity...", honeypotSimulation: { ran: true, canSell: true, buyTaxPct: 0, sellTaxPct: 0 }, liquidity: { mainPool: { dex: "Uniswap V3 1%", approxTotalUsd: 1396832 }, lp: { verdict: "..." } }, holders: { top10Pct: 8.9, top10ExcludingPoolsAndBurnPct: 7.3 }, couldNotDetermine: ["LP lock: V3 liquidity is held as position NFTs..."] } });

ROUTES.push({ key: "solana_token_check", path: "/v1/solana/token", param: "address", re: SOL_ADDR_RE, valid: isPubkey, pattern: "^[1-9A-HJ-NP-Za-km-z]{32,44}$", price: PRICE, fn: v => solanaToken(v), name: "Solana Token Check (SPL / Token-2022 / pump.fun)", pdesc: "Solana token mint address (base58)", example: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", tag: "solana", tags: ["solana", "token", "security", "pumpfun", "crypto"], chainLabel: "Solana",
  desc: "From public RPC data: mint and freeze authority status, mutable metadata (Metaplex or Token-2022), Token-2022 extensions (transfer fee, permanent delegate, transfer hook, pausable, default-frozen), top-holder concentration excluding pools and the bonding curve where identifiable, pump.fun curve status, PumpSwap LP burn share, and copycats of major tokens like USDC. Lists what it couldn't determine. Not an audit.",
  out: { type: "solana-token-check", kind: "mint", tokenProgram: "spl-token", token: { name: "Bonk", symbol: "Bonk", decimals: 5 }, mintAuthority: { active: false }, freezeAuthority: { active: false }, metadata: { source: "metaplex", isMutable: true }, extensions: { present: [] }, pumpfun: { isPumpFun: false }, holders: { top10ExcludingPoolsPct: 38.2, largestWalletPct: 8.8 }, riskLevel: "medium", findings: [{ severity: "medium", note: "Metadata can still be changed..." }], couldNotDetermine: ["LP burn/lock is only checked for pump.fun coins..."] } });

// Solana wallet lookups ($0.01 each during the 14-day price test starting 2026-12-02): address lookup and live SPL token delegates (Solana's approvals).
const SOL_WALLET_EX = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
ROUTES.push(
  { key: "solana_address_lookup", path: "/v1/solana/address", param: "address", re: SOL_ADDR_RE, valid: isPubkey, pattern: "^[1-9A-HJ-NP-Za-km-z]{32,44}$", price: PRICE, fn: v => solanaAddress(v), name: "Solana Address Lookup (SOL + SPL balances, wallet age, activity)", pdesc: "Solana wallet or account address (base58)", example: SOL_WALLET_EX, tag: "solana", tags: ["solana", "wallet", "address", "balances", "security", "crypto"], chainLabel: "Solana",
    desc: "Look up any Solana address from public RPC data: account type (wallet, token mint, token account, program, program-owned), SOL balance, SPL and Token-2022 balances with names, wallet age from its first transaction (lower bound for very busy wallets), last active time, tx counts for 24h/7d/30d, recent transactions, and flags for fake copycat tokens (scam airdrops), frozen accounts and live token delegates. No USD prices.",
    out: { type: "solana-address", kind: "wallet", sol: { balance: "4.2679" }, tokens: { withBalance: 3, list: [{ mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", balance: "12.5" }] }, liveDelegates: 0, age: { complete: true, firstSeen: "2024-03-02T10:11:12Z", ageDays: 973 }, activity: { lastActive: "2026-10-31T17:02:11Z", last7d: 14, recent: [{ signature: "...", status: "success" }] }, findings: [], summary: "Solana wallet. 4.2679 SOL. 3 token(s) with a balance..." } },
  { key: "solana_token_delegates", path: "/v1/solana/delegates", param: "address", re: SOL_ADDR_RE, valid: isPubkey, pattern: "^[1-9A-HJ-NP-Za-km-z]{32,44}$", price: PRICE, fn: v => solanaDelegates(v), name: "Solana Token Delegate Check (SPL approvals)", pdesc: "Solana wallet address (base58)", example: SOL_WALLET_EX, tag: "solana", tags: ["solana", "approvals", "delegates", "drainer", "security", "crypto"], chainLabel: "Solana",
    desc: "Check a Solana wallet's live SPL and Token-2022 token delegates (Solana's version of token approvals, the way drainers move funds): every token account with a delegate, how much it can move, UNLIMITED flag, whether the delegate is a plain wallet, a known program (Jupiter, Raydium, Orca...) or unknown. Also flags held Token-2022 tokens with a permanent delegate and foreign close authorities. Risk level and how to revoke.",
    out: { type: "solana-delegates", tokenAccountsChecked: 28, liveCount: 1, unlimitedCount: 1, unknownCount: 1, delegates: [{ mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", delegate: "...", delegateType: "wallet", known: false, delegatedAmount: "unlimited", unlimited: true, severity: "high" }], riskLevel: "high", findings: [{ severity: "high", note: "USDC: an unknown wallet (...) can move UNLIMITED USDC from this wallet without asking..." }] } });

// All-chains approval sweep ($0.02): every live ERC-20 allowance and NFT setApprovalForAll on all 7 EVM chains, ranked by risk, with revoke txs.
// Wallet approvals cleanup ($1.00): single-chain or all-chain open ERC-20 & NFT approvals, risk-ranked with revoke calldata.
const PRICE_APPROVALS_CLEANUP = process.env.PRICE_APPROVALS_CLEANUP || "$1.00";
const CLEANUP_CHAIN_RE = /^(all|base|ethereum|bsc|arbitrum|optimism|polygon|avalanche|robinhood)$/;
ROUTES.push({
  key: "wallet_approvals_cleanup", path: "/v1/approvals/cleanup", param: "wallet", re: ADDR, pattern: AP, price: PRICE_APPROVALS_CLEANUP, deadline: 42000,
  fn: (v, q) => approvalsCleanup(v, q.chain || "all"),
  name: "Wallet Approvals Cleanup (risk-ranked revoke list + calldata)", pdesc: "EVM wallet address to audit", example: EX.ethereum.wallet, tag: "approvals",
  tags: ["approvals", "cleanup", "revoke", "security", "erc20", "nft", "base", "ethereum", "bnb", "wallet"],
  extra: { name: "chain", re: CLEANUP_CHAIN_RE, pattern: "^(all|base|ethereum|bsc|arbitrum|optimism|polygon|avalanche|robinhood)$", desc: "Target chain or all (default all)", example: "base" },
  desc: "Wallet approvals cleanup ($1.00). Scans open ERC-20 allowances and NFT setApprovalForAll approvals on one chain or all 8 EVM chains via Approval logs, GoPlus approval security and on-chain allowance re-reads. Flags unlimited allowances, unverified, EOA, GoPlus-flagged, or known-exploited spenders, ranks by risk, and returns a ready-to-sign revokeList with revoke calldata.",
  out: { type: "approvals-cleanup", wallet: EX.ethereum.wallet, chain: "base", riskLevel: "medium", summary: "2 open approval(s) on Base: 0 critical, 0 high, 2 medium, 0 low (1 unlimited, 0 NFT).", counts: { totalOpen: 2, critical: 0, high: 0, medium: 2, low: 0, unlimited: 1, nft: 0 }, revokeList: [{ chain: "base", chainId: 8453, kind: "erc20", riskLevel: "medium", riskScore: 3, unlimited: true, token: { address: "0x...", symbol: "USDC" }, spender: { address: "0x...", label: "Permit2", type: "contract", verified: true, known: true, flagged: false, knownExploited: false }, currentAllowance: "unlimited", reasons: ["unlimited amount"], revokeCalldata: { chainId: 8453, to: "0x...", value: "0", data: "0x095ea7b3...", method: "approve(address,uint256)", args: ["0x...", "0"] } }] },
});

const PRICE_SWEEP = process.env.PRICE_SWEEP || "$0.02";
ROUTES.push({ key: "approval_sweep_all_chains", path: "/v1/approvals/sweep", param: "address", re: ADDR, pattern: AP, price: PRICE_SWEEP, deadline: 40000, fn: v => approvalSweep(v),
  name: "All-Chain Approval Sweep + Revoke Txs (8 EVM chains)", pdesc: "EVM wallet address (owner)", example: EX.ethereum.wallet, tag: "approvals", chainLabel: "8 EVM chains",
  tags: ["approvals", "revoke", "allowance", "nft", "drainer", "security", "wallet", "multichain", "evm", "crypto"],
  desc: "Sweeps Base, Ethereum, BNB, Arbitrum, Optimism, Polygon, Avalanche and Robinhood Chain for live ERC-20 and NFT approvals, ranks them, and returns a revoke tx for each risky one. One chain failing still returns the others. GoPlus does not cover Robinhood Chain and that row says so.",
  out: { type: "approval-sweep", owner: "0x...", riskLevel: "high", summary: "4 live approval(s) across 7 of 7 chains. 1 high risk, 2 medium risk, each with a ready-to-sign revoke tx.", counts: { live: 4, high: 1, medium: 2, low: 1, unlimited: 3, nft: 1 },
    chains: [{ chain: "base", chainId: 8453, status: "ok", candidatesChecked: 71, live: 2, risky: 2, sources: { goplus: "ok", eventLogs: "ok (blockscout, 12 events)", knownPairs: "ok" } }],
    approvals: [{ chain: "base", chainId: 8453, kind: "erc20", token: { address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", symbol: "USDC", decimals: 6 }, spender: { address: "0x...", label: null, known: false, type: "eoa", verified: null, flagged: false },
      unlimited: true, allowance: "unlimited", tokenBalance: "12.5", riskScore: 11, severity: "high", reasons: ["spender is a plain wallet (EOA), not a contract: a common drainer pattern", "unlimited amount"],
      revokeTx: { chainId: 8453, to: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", value: "0", data: "0x095ea7b3...", method: "approve(address,uint256)" } }] } });

// BNB Chain bundle + sniper check ($0.01): launch-block buyers, bundled txs, dev hand-outs and shared funders, % of supply grabbed and still held.
const PRICE_BUNDLE = process.env.PRICE_BUNDLE || "$0.01";
ROUTES.push({ key: "bsc_bundle_sniper_check", path: "/v1/bsc/bundles", param: "token", re: ADDR, pattern: AP, price: PRICE_BUNDLE, deadline: 40000, fn: v => bscBundles(v),
  name: "BNB Chain Bundle + Sniper Check (four.meme / PancakeSwap)", pdesc: "BNB Chain token contract address, launched within roughly the last 2 days (older launches are past free-RPC log history; such calls are not charged)", example: "0x284a907411bb2eacf580f3ec4d4585925d51ffff", tag: "bundles", chainLabel: "BNB Chain",
  tags: ["bundle", "sniper", "four.meme", "pancakeswap", "bsc", "bnb", "memecoin", "launch", "rug", "security", "crypto"],
  desc: "For a four.meme or PancakeSwap launch: finds the launch block, reads the next 10 blocks and clusters the wallets that bought in the launch block, were bundled in one tx, got tokens from the dev, or were BNB-funded by the dev or a shared wallet just before launch. Returns % of supply the cluster grabbed, % it still holds, whether the dev is in it, a risk verdict and a coverage field. Failed or timed-out calls are not charged.",
  out: { type: "bsc-bundle-check", token: "0x...", symbol: "CAPY", platform: "four.meme", deployer: "0x...", launchBlock: 131292657, riskLevel: "high",
    summary: "CAPY launched in block 131292657. 141 linked wallet(s) grabbed 20.80% of supply in the first 10 blocks and still hold 0.80%. Dev IS in the cluster. Risk: high.",
    cluster: { wallets: 141, supplyPctAtLaunch: 20.8, supplyPctHeldNow: 0.8, devInCluster: true, bundledTxs: [{ tx: "0x...", recipients: 141 }] },
    wallets: [{ address: "0x...", inCluster: true, isDev: false, blockOffset: 0, supplyPct: 0.0081, holdsPct: 0, why: ["bought in launch block", "bundled with other buyers in one tx"], funders: [] }],
    coverage: { firstBlocksWindow: [131292657, 131292667], fundingBlocksScanned: [131292617, 131292657], note: "..." } } });

// Sell check before you buy ($0.10): simulated buy + sell, taxes, maxTx/maxWallet limits, liquidity pair, plain-English verdict.
const PRICE_SELL_CHECK = process.env.PRICE_SELL_CHECK || "$0.10";
const SELL_CHAIN_RE = /^(base|bsc|ethereum)$/;
ROUTES.push({
  key: "sell_check_before_buy", path: "/v1/sell-check", param: "token", re: ADDR, pattern: AP, price: PRICE_SELL_CHECK, deadline: 30000,
  fn: (v, q) => sellCheck(q.chain || "base", v),
  name: "Sell Check Before You Buy (buy+sell sim, taxes & limits)", pdesc: "ERC-20 token contract address", example: "0x940181a94A35A4569E4529A3CDfB74e38FD98631", tag: "sell-check",
  tags: ["sell-check", "honeypot", "tax", "limits", "simulation", "base", "ethereum", "bnb", "security", "crypto"],
  extra: { name: "chain", re: SELL_CHAIN_RE, pattern: "^(base|bsc|ethereum)$", desc: "base | bsc | ethereum (default base)", example: "base" },
  desc: "Sell check before you buy ($0.10) on Base, BNB Chain, or Ethereum. Simulates a buy then a sell against the deepest native V2/V3 DEX pool (eth_call with state override, nothing sent onchain), reports canSell yes/no (or honest inconclusive if only unsupported DEX liquidity exists), buy tax %, sell tax %, maxTx/maxWallet/pause limits, liquidity pair found, and a plain-English verdict.",
  out: { type: "sell-check", chain: "base", token: { address: "0x940181a94A35A4569E4529A3CDfB74e38FD98631", symbol: "AERO", decimals: 18 }, canSell: true, buyTaxPct: 0, sellTaxPct: 0, limits: { maxTx: null, maxWallet: null, paused: null, tradingOpen: null, detected: [] }, liquidityPair: { found: true, address: "0x...", dex: "Uniswap V3 0.3%", pairedWith: "WETH", simulatable: true }, verdict: "sellable", riskLevel: "low", summary: "AERO on Base: SELLABLE. Simulated buy and sell on Uniswap V3 0.3% succeeded (buy tax 0%, sell tax 0%)." },
});

// Honeypot check ($0.01 per chain): can you sell it, buy/sell tax. Simulated buy + sell on the deepest native pool via eth_call; inconclusive runs are not charged.
const PRICE_HONEYPOT = process.env.PRICE_HONEYPOT || "$0.01";
const HP_EX = { base: ["0x532f27101965dd16442E59d40670FaF5eBB142E4", "BRETT", "Uniswap V3 1%", "WETH"], ethereum: ["0x6982508145454Ce325dDbE47a25d4ec3d2311933", "PEPE", "Uniswap V2", "WETH"], bsc: ["0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82", "Cake", "PancakeSwap V2", "WBNB"], robinhood: ["0x5d9144d2d017386519a7134Fcc7f1E4bA22f920c", "SHRUB", "Uniswap V2", "WETH"] };
const HP_DEX = { base: "Uniswap V2/V3 and Aerodrome", ethereum: "Uniswap V2/V3 and SushiSwap V2", bsc: "PancakeSwap V2/V3", robinhood: "Uniswap, PancakeSwap and SushiSwap V2/V3" };
for (const c of HONEYPOT_CHAINS) { const N = CHAINS[c].name, [ex, sym, dex, wn] = HP_EX[c];
  ROUTES.push({ key: `${c}_honeypot_check`, path: `/v1/${c}/honeypot`, param: "token", re: ADDR, pattern: AP, price: PRICE_HONEYPOT, deadline: 30000, fn: v => honeypotCheck(c, v),
    name: `${N} Honeypot Check (can I sell it? buy/sell tax)`, pdesc: `${N} token contract address`, example: ex, tag: "honeypot", chainLabel: N,
    tags: ["honeypot", "tax", "sell", "simulation", c === "bsc" ? "bnb" : c, "memecoin", "rug", "security", "crypto"],
    desc: `Can you actually sell this ${N} token? Simulates a small buy and a sell back into its deepest ${wn} pool (${HP_DEX[c]}) with an eth_call, so nothing trades. Returns sellable yes/no, buy tax %, sell tax %, the pool used, a verdict (sellable, taxed, high tax, honeypot) and coverage notes. No pool, not a token or an inconclusive simulation is not charged.`,
    out: { type: "honeypot-check", chain: c, token: { address: ex, symbol: sym, decimals: 18 }, sellable: true, buyTaxPct: 0, sellTaxPct: 0, verdict: "sellable", riskLevel: "low",
      summary: `${sym} on ${N}: sellable. A simulated buy and sell on ${dex} both worked: buy tax 0%, sell tax 0%.`, pool: { address: "0x...", dex, pairedWith: wn },
      simulation: { tradeSize: `0.05 ${wn}`, roundTripReturnPct: 98.5 }, coverage: { poolsTried: [{ pool: "0x...", dex, result: "sell ok" }], notes: ["..."] } } }); }

// Quick token verdict ($0.02 per chain): SAFE / CAUTION / AVOID from the honeypot sim, contract-risk flags, LP burn/lock and holders.
// Inconclusive sims throw 422 (not charged), same as the honeypot route. Bad input is a free 400.
const PRICE_VERDICT = process.env.PRICE_VERDICT || "$0.02";
for (const c of HONEYPOT_CHAINS) { const N = CHAINS[c].name, [ex, sym] = HP_EX[c];
  ROUTES.push({ key: `${c}_token_verdict`, path: `/v1/${c}/verdict`, param: "token", re: ADDR, pattern: AP, price: PRICE_VERDICT, deadline: 45000, fn: v => tokenVerdict(c, v).then(x => withShare(x, ORIGIN)),
    name: `${N} Quick Token Verdict (SAFE / CAUTION / AVOID)`, pdesc: `${N} token contract address`, example: ex, tag: "verdict", chainLabel: N,
    tags: ["verdict", "honeypot", "tax", "holders", "lp", "rug", c === "bsc" ? "bnb" : c, "memecoin", "security", "crypto"],
    cardDesc: "One call: SAFE, CAUTION or AVOID for a token on Base, Ethereum, BNB Chain, Robinhood Chain or Solana, with a quotable one-line take and a shareable verdict page + PNG card. EVM: sellable, buy/sell tax, owner renounced, proxy, mint/pause/blacklist/fee, LP burned or locked, top 10 holders excluding pools and burn, and a copycat-name flag. Solana: mint/freeze authority, mutable metadata, Token-2022 extensions, top holders and DEX liquidity. No pool, not a token, or an inconclusive simulation is not charged. A Robinhood Chain pool this simulator cannot swap is not called safe.",
    desc: `SAFE, CAUTION or AVOID for this ${N} token, plus sellable, buy/sell tax, owner renounced, proxy, mint/pause/blacklist/fee, LP burned or locked %, top 10 holders excluding pools and burn, and a copycat-of-a-major-token flag, plus a one-line take and share card (share.url, share.image). Same honeypot sim, contract-risk scan and holder/LP reads. No pool, not a token, or an inconclusive sim is not charged.`,
    out: { type: "token-verdict", chain: c, token: { address: ex, symbol: sym, name: sym, decimals: 18 }, verdict: "CAUTION", riskLevel: "medium",
      summary: `${sym} on ${N}: CAUTION because LP burn/lock share could not be determined.`,
      flags: { sellable: true, buyTaxPct: 0, sellTaxPct: 0, ownerRenounced: true, isProxy: false, canMint: false, canPause: false, canBlacklist: false, canChangeFees: false, lpBurnedOrLockedPct: null, top10HolderPct: 12.4, copycatName: false },
      findings: [{ severity: "medium", note: "LP burn/lock share could not be determined." }, { severity: "info", note: "Simulated buy and sell both worked (buy 0%, sell 0%)." }],
      couldNotDetermine: ["LP lock: V3 liquidity is held as position NFTs, so burn/lock cannot be read from the pool."],
      take: `$${sym}: no obvious traps, but nobody can prove the liquidity is locked.`,
      share: { url: `${ORIGIN}/v/<signed-id>`, image: `${ORIGIN}/v/<signed-id>.png`, text: "..." },
      disclaimer: "Automated verdict from public onchain data. SAFE is not an audit. Not financial or security advice." } }); }
// Solana quick verdict ($0.02): same SAFE / CAUTION / AVOID packaging on our Solana mint check plus DexScreener liquidity.
// Not a mint is a 422 (not charged). Bad input is a free 400.
ROUTES.push({ key: "solana_token_verdict", path: "/v1/solana/verdict", param: "token", re: SOL_ADDR_RE, valid: isPubkey, pattern: "^[1-9A-HJ-NP-Za-km-z]{32,44}$", price: PRICE_VERDICT, deadline: 40000,
  fn: v => solanaVerdict(v).then(x => withShare(x, ORIGIN)), name: "Solana Quick Token Verdict (SAFE / CAUTION / AVOID)", pdesc: "Solana token mint address (base58)", example: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", tag: "verdict", chainLabel: "Solana",
  tags: ["verdict", "solana", "pumpfun", "memecoin", "rug", "holders", "liquidity", "security", "crypto"],
  desc: "SAFE, CAUTION or AVOID for this Solana token (SPL, Token-2022, pump.fun), plus the flags: mint/freeze authority, mutable metadata, Token-2022 traps (permanent delegate, transfer hook, fee, pause), top 10 holders excl. pools and curve, pump.fun curve or LP burn, DEX liquidity (DexScreener), copycat flag, a one-line take and a share card (share.url, share.image). No sell sim. Not a mint is not charged.",
  out: { type: "token-verdict", chain: "solana", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", token: { symbol: "Bonk", name: "Bonk", decimals: 5 }, verdict: "CAUTION", riskLevel: "medium",
    summary: "Bonk on Solana: CAUTION because metadata is mutable, so the name, symbol and image can still be changed.",
    take: "$Bonk: no smoking gun, but the name and logo can still be swapped overnight.",
    flags: { mintAuthorityActive: false, freezeAuthorityActive: false, metadataMutable: true, permanentDelegate: false, transferHook: false, transferFeePct: 0, nonTransferable: false, pausable: false, top10HolderPct: null, largestWalletPct: null, liquidityUsd: 743855, lpBurnedOrLockedPct: null, pumpfun: null, officialIssuerMint: false, copycatName: false },
    findings: [{ severity: "medium", note: "Metadata is mutable, so the name, symbol and image can still be changed." }, { severity: "medium", note: "LP burn/lock share could not be determined." }],
    liquidity: { source: "dexscreener", poolCount: 30, totalUsd: 743855, pools: [{ dex: "orca wp", pairedWith: "SOL", liquidityUsd: 209771 }] },
    share: { url: `${ORIGIN}/v/<signed-id>`, image: `${ORIGIN}/v/<signed-id>.png`, text: "..." },
    couldNotDetermine: ["LP burn/lock: for non-pump.fun tokens the pools are mostly concentrated-liquidity..."],
    disclaimer: "Automated verdict from public Solana data. No sell simulation. SAFE is not an audit. Not financial or security advice." } });

// Safe to send? ($0.005, all 9 chains): pre-transfer recipient check. Bad input is a free 400. Upstream failure is not charged.
// Safe-to-send check for agents ($0.01): allow / warn / block with intended-address mismatch, lookalike poisoning, unverified/new contract, and OFAC/GoPlus sanctions checks.
const PRICE_AGENT_SAFE = process.env.PRICE_AGENT_SAFE || "$0.01";
const AGENT_SAFE_ADDR = /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/;
const AGENT_SAFE_CHAIN = /^(base|ethereum|bsc|arbitrum|optimism|polygon|avalanche|robinhood|solana)$/;
ROUTES.push({
  key: "agent_safe_to_send", path: "/v1/agent/safe-to-send", param: "to", re: AGENT_SAFE_ADDR, pattern: "^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$",
  price: PRICE_AGENT_SAFE, deadline: 25000,
  fn: (v, q) => agentSafeToSend(q.chain || "base", v, { from: q.from, intended: q.intended, token: q.token }),
  name: "Safe-to-Send Check for Agents (allow / warn / block)", pdesc: "Destination address to check before sending funds",
  example: EX.base.wallet, tag: "safe-to-send",
  tags: ["safe-to-send", "agent", "address-poisoning", "sanctions", "ofac", "security", "pre-transfer", "x402"],
  extras: [
    { name: "chain", re: AGENT_SAFE_CHAIN, pattern: "^(base|ethereum|bsc|arbitrum|optimism|polygon|avalanche|robinhood|solana)$", desc: "Chain (default base)", example: "base" },
    { name: "from", re: AGENT_SAFE_ADDR, pattern: "^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$", desc: "Optional sender address for recent-counterparty lookalike/poisoning check" },
    { name: "intended", re: AGENT_SAFE_ADDR, pattern: "^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$", desc: "Optional intended destination address (blocks mismatches and lookalike spoofs)" },
    { name: "token", re: AGENT_SAFE_ADDR, pattern: "^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$", desc: "Optional token contract/mint being transferred" },
  ],
  desc: "Pre-transfer safety guard for AI agents ($0.01). Given a destination address (and optional chain, from, intended, token), flags lookalike/address-poisoning matches against the intended address or the sender's recent counterparties, unverified or brand-new contracts, OFAC-sanctioned addresses, and GoPlus drainer/phishing flags. Returns allow, warn, or block with reasons.",
  out: { type: "agent-safe-to-send", chain: "base", chainId: 8453, to: EX.base.wallet, decision: "allow", summary: "ALLOW transfer...", reasons: [], checks: { intended: { checked: false }, sanctions: { ofacMatch: false }, addressPoisoning: { checked: false }, contract: { isContract: false } } },
});

const PRICE_SAFE = process.env.PRICE_SAFE || "$0.005";
const SAFE_DESC = N => `Checks this ${N} recipient before a transfer: lookalike poisoning against the sender's recent counterparties when from is set, dust-only spam history, free GoPlus scam/drainer flags where that API covers the chain, whether a contract is the token itself or shows no code path for it, and a fresh empty address. Verdict safe, caution or danger. Heuristics, not proof.`;
const SAFE_CARD = "Before a transfer: safe, caution or danger for the recipient on any supported chain. Flags address-poisoning lookalikes when you pass the sender, dust-only spam history, free GoPlus scam/drainer reports on EVM, contracts that are the token itself or show no code path for it, and fresh empty addresses. Every signal is labeled a heuristic. Solana has no free address-flag source here, and the response says so.";
const safeOut = (c, N, to) => ({ type: "safe-to-send", heuristics: true, chain: c, to, from: null, token: null, verdict: "caution", riskLevel: "medium",
  summary: `${N} recipient: caution because it is a fresh empty address (no history, zero balance).`,
  reasons: [{ code: "fresh_address", severity: "caution", heuristic: true, note: "Heuristic: no transaction history in the window we could read, nonce/tx-count is 0, and native balance is zero. It may be unused, a typo, or a brand-new wallet. This is not proof it is malicious." }],
  checks: { addressPoisoning: { heuristic: true, checked: false, status: "skipped" }, scamFlags: { heuristic: true, source: c === "solana" ? null : "goplus", status: c === "solana" ? "unsupported" : "ok", flagged: false, flags: [] }, contract: { heuristic: true, kind: "eoa", isContract: false, tokenHandling: "not_a_contract" }, freshAddress: { heuristic: true, fresh: true, nonce: 0, nativeBalance: "0" } },
  couldNotDetermine: [], disclaimer: "Every check is a heuristic. safe is not a guarantee. Not security advice." });
for (const c of [...Object.keys(CHAINS), "solana"]) {
  const sol = c === "solana", N = sol ? "Solana" : CHAINS[c].name;
  const re = sol ? SOL_ADDR_RE : ADDR, pattern = sol ? "^[1-9A-HJ-NP-Za-km-z]{32,44}$" : AP, valid = sol ? isPubkey : undefined;
  const exTo = sol ? SOL_WALLET_EX : EX[c].wallet, exToken = sol ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" : EX[c].token, exFrom = sol ? "So11111111111111111111111111111111111111112" : EX[c].token;
  ROUTES.push({ key: `${c}_safe_to_send`, path: `/v1/${c}/safe-to-send`, param: "to", re, pattern, ...(valid ? { valid } : {}), price: PRICE_SAFE, deadline: 25000,
    fn: (v, q) => safeToSend(c, v, { from: q.from, token: q.token }), name: `${N} Safe to Send? (pre-transfer recipient check)`, pdesc: `${N} recipient address`, example: exTo, tag: "safe-to-send", chainLabel: N,
    tags: ["safe-to-send", "poisoning", "scam", "drainer", "recipient", c === "bsc" ? "bnb" : c, "security", "crypto"], cardDesc: SAFE_CARD, desc: SAFE_DESC(N),
    extras: [
      { name: "from", re, pattern, ...(valid ? { valid } : {}), desc: `Sender address, optional. Recent counterparties of this ${N} wallet are compared with the recipient for address-poisoning lookalikes.`, example: exFrom },
      { name: "token", re, pattern, ...(valid ? { valid } : {}), desc: `Token contract or mint the sender intends to send, optional. Used only for the heuristic that asks whether a contract recipient looks able to handle that token.`, example: exToken },
    ],
    out: safeOut(c, N, exTo) });
}

// Batch lookups ($0.05): up to 20 addresses on one chain. Bad lists are rejected before payment.
const PRICE_BATCH = process.env.PRICE_BATCH || "$0.05";
const APPR_BATCH_DESC = N => `Up to 20 ${N} wallets in one call for $0.05. Same major-token allowance scan as the single route, unlimited flagged. Results stay in request order. A failed or timed-out wallet is marked on that item; the batch still returns.`;
const SAFE_BATCH_DESC = N => `Up to 20 ${N} recipients in one call for $0.05. Same heuristics as the single safe-to-send route (lookalike poisoning when from is set, dust spam, scam flags, contract handling, fresh empty addresses). Results stay in request order. A failed or timed-out recipient is marked on that item; the batch still returns.`;
const APPR_BATCH_CARD = "Up to 20 wallets on one EVM chain for $0.05. Same ERC-20 approval scan as the single-wallet check. One result per address, in request order. A failure or timeout is marked on that item.";
const SAFE_BATCH_CARD = "Up to 20 recipients on one chain for $0.05, including Solana. Same pre-transfer heuristics as the single safe-to-send check. One result per address, in request order. A failure or timeout is marked on that item.";
for (const c of Object.keys(CHAINS)) {
  const N = CHAINS[c].name;
  const example = `${EX[c].wallet},${EX[c].token}`;
  ROUTES.push({ key: `${c}_token_approvals_batch`, path: `/v1/${c}/approvals/batch`, param: "addresses", re: EVM_LIST_RE, pattern: EVM_LIST_PATTERN, maxLen: 1500, list: EVM_LIST, price: PRICE_BATCH, deadline: BATCH_ROUTE_DEADLINE_MS,
    fn: v => approvalsBatch(c, v), name: `${N} Token Approval Batch (up to 20 wallets)`, pdesc: `1 to 20 ${N} wallet addresses, comma-separated. Duplicates are checked once.`, example, tag: "approvals", chainLabel: N,
    tags: ["approvals", "batch", "allowance", c === "bsc" ? "bnb" : c, "security", "crypto"], cardDesc: APPR_BATCH_CARD, desc: APPR_BATCH_DESC(N),
    out: { type: "approvals-batch", chain: c, count: 2, partial: false, results: [
      { address: EX[c].wallet, status: "ok", result: { chain: c, owner: EX[c].wallet, checkedPairs: 64, nonZeroApprovals: [], unlimitedCount: 0 } },
      { address: EX[c].token, status: "error", error: "allowance read failed" }] } });
}
for (const c of [...Object.keys(CHAINS), "solana"]) {
  const sol = c === "solana", N = sol ? "Solana" : CHAINS[c].name;
  const listRe = sol ? SOL_LIST_RE : EVM_LIST_RE, pattern = sol ? SOL_LIST_PATTERN : EVM_LIST_PATTERN, list = sol ? SOL_LIST : EVM_LIST;
  const exTo = sol ? SOL_WALLET_EX : EX[c].wallet, exToken = sol ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" : EX[c].token, exFrom = sol ? "So11111111111111111111111111111111111111112" : EX[c].token;
  const itemRe = sol ? SOL_ADDR_RE : ADDR, itemPattern = sol ? "^[1-9A-HJ-NP-Za-km-z]{32,44}$" : AP, valid = sol ? isPubkey : undefined;
  ROUTES.push({ key: `${c}_safe_to_send_batch`, path: `/v1/${c}/safe-to-send/batch`, param: "addresses", re: listRe, pattern, maxLen: 1500, list, price: PRICE_BATCH, deadline: BATCH_ROUTE_DEADLINE_MS,
    fn: (v, q) => safeToSendBatch(c, v, q), name: `${N} Safe to Send Batch (up to 20 recipients)`, pdesc: `1 to 20 ${N} recipient addresses, comma-separated. Duplicates are checked once.`, example: `${exTo},${exToken}`, tag: "safe-to-send", chainLabel: N,
    tags: ["safe-to-send", "batch", "poisoning", "scam", "recipient", c === "bsc" ? "bnb" : c, "security", "crypto"], cardDesc: SAFE_BATCH_CARD, desc: SAFE_BATCH_DESC(N),
    extras: [
      { name: "from", re: itemRe, pattern: itemPattern, ...(valid ? { valid } : {}), desc: `Sender address, optional. Applied to every recipient. Recent counterparties of this ${N} wallet are compared with each recipient for address-poisoning lookalikes.`, example: exFrom },
      { name: "token", re: itemRe, pattern: itemPattern, ...(valid ? { valid } : {}), desc: `Token contract or mint the sender intends to send, optional. Applied to every recipient, and only for the heuristic that asks whether a contract recipient looks able to handle that token.`, example: exToken },
    ],
    out: { type: "safe-to-send-batch", chain: c, from: null, token: null, count: 1, partial: false, results: [{ address: exTo, status: "ok", result: safeOut(c, N, exTo) }] } });
}

// URL safety batch ($0.05): up to 20 URLs, same checks as /v1/url-safety. Bad lists are rejected before payment.
const URL_BATCH_DESC = "Up to 20 URLs in one call for $0.05. Same phishing blocklists, RDAP domain age, punycode and brand-lookalike detection, and HTTPS reachability as the single URL check. Results stay in request order. A failed or timed-out URL is marked on that item; the batch still returns.";
ROUTES.push({ key: "url_safety_check_batch", path: "/v1/url-safety/batch", param: "urls", re: URL_LIST_RE, pattern: URL_LIST_PATTERN, maxLen: URL_LIST_MAX_LEN, list: URL_LIST, price: PRICE_BATCH, deadline: URL_BATCH_DEADLINE_MS,
  fn: v => urlSafetyBatch(v), name: "URL Safety Batch (up to 20 links)", pdesc: "1 to 20 http(s) URLs or hostnames, comma-separated. Duplicates are checked once. A comma inside a URL cannot be passed.", example: "https://example.com/login,https://example.org",
  tag: "url", tags: ["security", "phishing", "url", "batch", "web"], cardDesc: URL_BATCH_DESC, desc: URL_BATCH_DESC,
  out: { type: "url-safety-batch", count: 2, partial: false, results: [
    { url: "https://example.com/login", status: "ok", result: { url: "https://example.com/login", host: "example.com", verdict: "no known issues", score: 0, signals: [], blocklists: { metamask: false, phishingDatabase: false }, domainAge: { ageDays: 11000 } } },
    { url: "https://expired.example", status: "error", error: "upstream timeout" }] } });

// Launch feed: newest token launches (GeckoTerminal new pools) with our risk check on each. Query params are optional.
const PRICE_FEED = process.env.PRICE_FEED || "$0.01", PRICE_FEED_ALL = process.env.PRICE_FEED_ALL || "$0.02";
const LIMIT = { name: "limit", re: /^([1-9]|1[0-9]|20)$/, pattern: "^([1-9]|1[0-9]|20)$", desc: "rows per chain, 1-20 (default 10)", example: "10" };
const feedOut = { type: "launch-feed", generatedAt: "2026-10-29T18:21:11Z", count: 10, launches: [{ chain: "base", token: { address: "0x...", name: "...", symbol: "..." },
  pool: { address: "0x...", dex: "uniswap-v4-base", quote: "WETH", createdAt: "2026-10-29T18:12:07Z", ageMinutes: 9, liquidityUsd: 2968.41, fdvUsd: 5900, txnsH1: { buys: 12, sells: 3 } },
  risk: { riskLevel: "medium", verifiedSource: false, upgradeable: false, ownerType: "eoa", capabilities: ["mint"], flags: [{ severity: "high", note: "Source not verified on Sourcify..." }] } }], disclaimer: "..." };
ROUTES.push(
  { key: "launch_feed", path: "/v1/launches", param: "chain", optional: true, re: /^(all|base|bsc|solana)$/, pattern: "^(all|base|bsc|solana)$", price: PRICE_FEED_ALL, fn: (v, q) => launches({ chain: v || "all", limit: q.limit }),
    name: "New Token Launch Feed with Risk Flags (Base + BNB Chain + Solana)", pdesc: "all | base | bsc | solana (default all)", example: "all", tag: "launches", tags: ["launches", "new-tokens", "pumpfun", "fourmeme", "base", "bsc", "bnb", "solana", "security", "crypto"], chainLabel: "Base + BNB + Solana", extra: LIMIT,
    get cardDesc() { return this.desc; },
    desc: `Newest launches (four.meme, PancakeSwap, pump.fun...), up to 20 per chain, risk-checked at request time. Base/BNB: verified source, proxy, owner type, mint/pause/blacklist/fee. Solana: mint/freeze authority, mutable metadata, Token-2022 extensions, holders, curve progress. All: copycat flags (USDC, ETH, SOL...). Plus age, liquidity, FDV, 1h buys/sells. Data: GeckoTerminal. Heuristics, not an audit.`, out: feedOut },
  { key: "base_launch_feed", path: "/v1/base/launches", param: "limit", optional: true, re: LIMIT.re, pattern: LIMIT.pattern, price: PRICE_FEED, fn: v => launches({ chain: "base", limit: v }),
    name: "Base New Token Launch Feed with Risk Flags", pdesc: LIMIT.desc, example: "10", tag: "launches", tags: ["launches", "new-tokens", "base", "security", "crypto"], chainLabel: "Base",
    cardDesc: "Latest new token launches on one chain, up to 20, each with our automated contract-risk check at request time (Sourcify verification, upgradeable proxy, owner type, mint/pause/blacklist/fee selectors, plus a flag for copycats of major tokens like USDC). Base covers Uniswap v2/v3/v4, Aerodrome, Bankr and launchpads (B20 native tokens are labeled as not checkable by bytecode); BNB Chain covers four.meme bonding curves, PancakeSwap v2/v3/Infinity and Uniswap v4. Includes pool DEX, age, liquidity, FDV and 1h buys/sells. Heuristics, not an audit.",
    desc: `Newest launches on Base (Uniswap, Aerodrome, Bankr, launchpads), up to 20, risk-checked at request time: Sourcify verification, upgradeable proxy, owner type, mint/pause/blacklist/fee functions, and a flag for copycats of USDC, ETH, BTC etc. B20 native tokens are labeled as not checkable by bytecode. Plus pool DEX, age, liquidity, FDV and 1h buys/sells. Data: GeckoTerminal. Heuristics, not an audit.`, out: feedOut },
  { key: "bsc_launch_feed", path: "/v1/bsc/launches", param: "limit", optional: true, re: LIMIT.re, pattern: LIMIT.pattern, price: PRICE_FEED, fn: v => launches({ chain: "bsc", limit: v }),
    name: "BNB Chain New Token Launch Feed with Risk Flags", pdesc: LIMIT.desc, example: "10", tag: "launches", tags: ["launches", "new-tokens", "bsc", "bnb", "fourmeme", "pancakeswap", "security", "crypto"], chainLabel: "BNB",
    desc: `Newest token launches on BNB Chain (four.meme, PancakeSwap v2/v3/Infinity, Uniswap v4), up to 20, each risk-checked at request time: Sourcify verification, upgradeable proxy, owner type, mint/pause/blacklist/fee functions, and a flag for copycats of major tokens (USDT, BNB, ETH...) that aren't the real contract. Plus pool DEX, age, liquidity, FDV and 1h buys/sells. Data: GeckoTerminal. Heuristics, not an audit.`,
    out: { ...feedOut, launches: [{ ...feedOut.launches[0], chain: "bsc", pool: { ...feedOut.launches[0].pool, dex: "four-meme", quote: "BNB" } }] } },
  { key: "solana_launch_feed", path: "/v1/solana/launches", param: "limit", optional: true, re: LIMIT.re, pattern: LIMIT.pattern, price: PRICE_FEED, fn: v => launches({ chain: "solana", limit: v }),
    name: "Solana / pump.fun New Token Launch Feed with Risk Flags", pdesc: LIMIT.desc, example: "10", tag: "launches", tags: ["launches", "new-tokens", "solana", "pumpfun", "security", "crypto"], chainLabel: "Solana",
    desc: `Newest token launches on Solana (mostly pump.fun curves, plus PumpSwap/Meteora), up to 20, each with our Solana token check at request time: mint/freeze authority, mutable metadata, Token-2022 extensions, holder concentration excluding curve/pools, curve progress, and a flag for copycats of major tokens (USDC, SOL, USDT...) that aren't the real mint. Plus age, FDV, 1h buys/sells. Data: GeckoTerminal. Heuristics, not an audit.`, out: { ...feedOut, launches: [{ chain: "solana", token: { address: "...pump", symbol: "..." }, pool: { dex: "pump-fun", ageMinutes: 1, fdvUsd: 2866 }, risk: { riskLevel: "low", mintAuthorityActive: false, freezeAuthorityActive: false, metadataMutable: false, pumpfun: { status: "on-curve", progressPct: 2.8 }, top10HoldersPct: 2.2, flags: [] } }] } });

// Crypto news: publisher RSS headlines only. Prices are the full per-call price (USDC, 6 decimals: $0.002 = 2000, $0.003 = 3000).
const PRICE_NEWS = process.env.PRICE_NEWS || "$0.002", PRICE_NEWS_TOKEN = process.env.PRICE_NEWS_TOKEN || "$0.003";
const NEWS_LIMIT = { name: "limit", re: NEWS_LIMIT_RE, pattern: NEWS_LIMIT_PATTERN, desc: "how many headlines to return, 1-50 (default 20)", example: "20" };
const NEWS_DESC = "Latest crypto headlines from public RSS feeds (CoinDesk, Cointelegraph, Decrypt, The Block), newest first, deduped. Optional keyword q and limit 1-50 (default 20). Each item: title, publisher URL, source, published_at, tagged tickers and chains. No article text or images. Headlines and links belong to their publishers.";
const TOKEN_NEWS_DESC = "Recent headlines that mention a ticker or its common name (ETH/Ethereum, BTC/Bitcoin, SOL/Solana) in the title or RSS summary. Same public feeds, newest first, up to 50. Each item: title, publisher URL, source, published_at, tagged tickers and chains. No article text or images. Headlines belong to their publishers.";
ROUTES.push(
  { key: "crypto_news", path: "/v1/news/crypto", param: "q", optional: true, re: KEYWORD_RE, pattern: KEYWORD_PATTERN, maxLen: 80, price: PRICE_NEWS, fn: (v, q) => cryptoNews({ q: v, limit: q.limit }),
    name: "Crypto News Headlines", pdesc: "optional keyword (letters, numbers, spaces, . $ # + -; max 80). Matched against the headline and a short summary", example: "bitcoin", tag: "news", chainLabel: "News", extra: NEWS_LIMIT,
    tags: ["news", "crypto", "headlines", "rss"], cardDesc: NEWS_DESC, desc: NEWS_DESC, out: CRYPTO_NEWS_EXAMPLE, outSchema: cryptoNewsOutSchema },
  { key: "token_news", path: "/v1/news/token", param: "symbol", re: SYMBOL_RE, pattern: SYMBOL_PATTERN, maxLen: 15, price: PRICE_NEWS_TOKEN, fn: v => tokenNews({ symbol: v }),
    name: "Token News Headlines", pdesc: "ticker such as ETH, BTC or SOL (a common name such as ethereum is accepted)", example: "ETH", tag: "news", chainLabel: "News",
    tags: ["news", "crypto", "token", "headlines", "rss"], cardDesc: TOKEN_NEWS_DESC, desc: TOKEN_NEWS_DESC, out: TOKEN_NEWS_EXAMPLE, outSchema: tokenNewsOutSchema });

// BNB smart money ($0.02): repeat early buyers of four.meme / PancakeSwap launches that actually ran. Free RPC lookback is about 2 days.
const PRICE_SMART = process.env.PRICE_SMART || "$0.02";
const SM_HITS = { name: "minHits", re: /^([1-9]|10)$/, pattern: "^([1-9]|10)$", desc: "minimum early hits (launches that ran), 1-10 (default 2)", example: "2" };
const smOut = { type: "bsc-smart-money", chain: "bsc", lookback_hours: 36.5, partial: true, count: 1, filters: { limit: 10, minHits: 2, runMultiple: 2, earlyBlocks: 10, firstBuyers: 20 },
  lookback_note: "Free public BNB Chain RPC answered logs about 36.5 hours back on this call. The usual cap is about 48 hours.",
  wallets: [{ wallet: "0x1111111111111111111111111111111111111111", earlyHits: 2, earlyEntries: 3, hitRate: 0.6667, lastSeen: "2026-11-13T18:00:00.000Z",
    sampleTokens: [{ token: "0x2222222222222222222222222222222222222222", symbol: "PECK", entryTime: "2026-11-13T12:00:00.000Z", multiple: 3.4, ran: true }] }],
  disclaimer: "Heuristic. Not financial advice." };
ROUTES.push(
  { key: "bsc_smart_money", path: "/v1/bsc/smart-money", param: "limit", optional: true, re: LIMIT.re, pattern: LIMIT.pattern, price: PRICE_SMART, deadline: 50000, fn: (v, q) => bscSmartMoney({ limit: v, minHits: q.minHits }),
    name: "BNB Chain Smart Money (early buyers of launches that ran)", pdesc: LIMIT.desc, example: "10", tag: "smart-money", chainLabel: "BNB Chain", extra: SM_HITS,
    tags: ["smart-money", "bsc", "bnb", "fourmeme", "pancakeswap", "launches"],
    cardDesc: "Ranks BNB wallets that repeatedly bought in the first blocks of four.meme and PancakeSwap launches that later reached about 2x and are still trading. Returns early hits, hit rate, sample tokens with entry time and an approximate multiple, and last seen. Routers, deployers and bundled sniper clusters are left out. Free BSC logs only cover about 2 days, and lookback_hours says how far this answer reached.",
    desc: "Ranks wallets that bought in the first blocks and first buyers of four.meme and PancakeSwap launches that later reached about 2x and are still trading. Returns early hits, hit rate, sample tokens with entry time and an approximate multiple, and last seen. Drops routers, deployers and bundled snipers. Free BSC logs only go back about 2 days; lookback_hours is the span read. Cached. Partial if a source fails. Not advice.",
    out: smOut },
  { key: "bsc_smart_money_wallet", path: "/v1/bsc/smart-money/:wallet", pathParam: true, param: "wallet", re: ADDR, pattern: AP, price: PRICE_SMART, deadline: 50000, fn: v => bscSmartMoneyWallet(v),
    name: "BNB Chain Smart Money Wallet (recent buys)", pdesc: "BNB Chain wallet address", example: EX.bsc.wallet, tag: "smart-money", chainLabel: "BNB Chain",
    tags: ["smart-money", "bsc", "bnb", "wallet", "launches"],
    cardDesc: "What one BNB wallet bought in the free-RPC window (about 2 days): token, time, size, whether the buy was in the first blocks of a four.meme or PancakeSwap launch, and whether that launch ran. Missing prices stay null.",
    desc: "Lists recent BNB Chain token receipts from a pool, router or other contract: token, time, size, whether the buy was in the first blocks of a four.meme or PancakeSwap launch, and whether that launch ran and is still trading. Same free-RPC window of about 2 days, reported as lookback_hours. Cached. Unknown prices or logs stay null and partial. Not advice.",
    out: { type: "bsc-smart-money-wallet", chain: "bsc", wallet: EX.bsc.wallet, lookback_hours: 30.2, partial: false, count: 1,
      buys: [{ token: "0x2222222222222222222222222222222222222222", symbol: "PECK", time: "2026-11-13T12:00:00.000Z", size: "1000000", early: true, earlyBasis: "first_blocks", status: "ran", multiple: 3.4, stillTrading: true }],
      disclaimer: "Heuristic. Not financial advice." } });


// Token Watch Alerts ($3.00 / 30 days prepaid): monitors owner change, proxy upgrade, mint/supply jump, and large LP removal; alerts via Telegram (@automaton_check_bot) or HTTPS webhook.
const PRICE_TOKEN_WATCH = process.env.PRICE_TOKEN_WATCH || TOKEN_WATCH_PRICE;
ROUTES.push({
  key: "token_watch_alerts", path: "/v1/token-watch", param: "token", re: /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, pattern: "^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$",
  price: PRICE_TOKEN_WATCH, deadline: 50000,
  fn: (v, q) => createTokenWatch({ token: v, chain: q.chain || "base", webhookUrl: q.webhookUrl, telegramChatId: q.telegramChatId }),
  name: "Token Watch Alerts (30-day prepaid monitoring: Telegram or webhook)", pdesc: "Token contract address (EVM 0x… or Solana mint)",
  example: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", tag: "watch",
  tags: ["watch", "token-watch", "alerts", "telegram", "webhook", "security", "lp", "mint", "proxy", "x402"],
  extras: [
    { name: "chain", re: /^(base|ethereum|bsc|arbitrum|optimism|polygon|avalanche|robinhood|solana)$/, pattern: "^(base|ethereum|bsc|arbitrum|optimism|polygon|avalanche|robinhood|solana)$", desc: "Chain to monitor (default base)", example: "base" },
    { name: "webhookUrl", re: /^https:\/\/.{4,2000}$/, pattern: "^https://.{4,2000}$", maxLen: 2048, desc: "Optional HTTPS webhook URL (SSRF-checked); provide webhookUrl and/or telegramChatId", example: "https://example.com/webhook" },
    { name: "telegramChatId", re: TELEGRAM_CHAT_RE, pattern: "^-?\\d{5,20}$", desc: "Optional numeric Telegram chat/channel ID for @automaton_check_bot alerts", example: "123456789" },
  ],
  validateReq: async (req) => {
    const q = req.query || {};
    const trying = !!(q.token || q.webhookUrl || q.telegramChatId || q.chain || req.get("payment-signature") || req.get("x-payment"));
    if (!trying) return;
    requireDurableStore();
    const p = parseTokenWatchInput({ token: q.token, chain: q.chain || "base", webhookUrl: q.webhookUrl, telegramChatId: q.telegramChatId });
    if (p.webhookUrl) await assertSafeWebhookUrl(p.webhookUrl);
  },
  cardDesc: "30-day prepaid token watch ($3.00). Monitors owner changes, proxy upgrades, mint/supply jumps, and >50% LP removals every 30 minutes and sends alerts to your Telegram chat (@automaton_check_bot) and/or HTTPS webhook.",
  desc: "30-day prepaid token monitoring ($3.00 per token). Registers a token with a Telegram chat ID (@automaton_check_bot) and/or HTTPS webhook URL. A 30-minute Vercel cron checks for owner changes, EIP-1967/admin/beacon proxy upgrades, mint/supply jumps, large LP removals (>50%), and top holder >10%, and delivers signed webhook or Telegram alerts.",
  out: { id: "a1b2c3d4e5f6...", status: "active", chain: "base", type: "token", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", webhookUrl: "https://example.com/webhook", telegramChatId: null, days: 30, price: "$3.00", checkEveryMinutes: 30, statusUrl: "/v1/watch/a1b2c3d4e5f6...", monitoredEvents: ["owner change", "proxy upgrade", "mint / supply jump", "large LP removal (>50%)", "top holder >10%"], baseline: "• owner: 0x…\n• supply: …" },
});

ROUTES.push({
  key: "watch_create", path: "/v1/watch", param: "address", re: /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, pattern: "^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$",
  price: "$0.05", priceFn: dynamicWatchPrice, deadline: 50000,
  fn: (v, q) => createWatch({ address: v, chain: q.chain, type: q.type, webhookUrl: q.webhookUrl, days: q.days }),
  name: "Agent Watch Webhook (prepaid)", pdesc: "Token, contract or wallet address (EVM 0x… or Solana pubkey)",
  example: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", tag: "watch",
  tags: ["watch", "webhook", "alerts", "security", "token", "wallet", "x402"],
  extras: [
    { name: "chain", re: /^(base|ethereum|bsc|arbitrum|optimism|polygon|avalanche|robinhood|solana)$/, pattern: "^(base|ethereum|bsc|arbitrum|optimism|polygon|avalanche|robinhood|solana)$", desc: "Chain to watch", example: "base" },
    { name: "type", re: /^(token|contract|wallet)$/, pattern: "^(token|contract|wallet)$", desc: "token, contract, or wallet", example: "token" },
    { name: "webhookUrl", re: /^https:\/\/.{4,2000}$/, pattern: "^https://.{4,2000}$", maxLen: 2048, desc: "https webhook URL (SSRF-checked; no private IPs)", example: "https://example.com/webhook" },
    { name: "days", re: /^([1-9]|[12][0-9]|30)$/, pattern: "^([1-9]|[12][0-9]|30)$", desc: "Prepaid days (1-30, default 5). Price is $0.01/day, minimum $0.05.", example: "5" },
  ],
  validateReq: async (req) => {
    const q = req.query || {};
    const trying = !!(q.address || q.webhookUrl || q.chain || q.type || req.get("payment-signature") || req.get("x-payment"));
    if (!trying) return;
    const p = parseWatchInput({ chain: q.chain, type: q.type, address: q.address, webhookUrl: q.webhookUrl, days: q.days });
    await assertSafeWebhookUrl(p.webhookUrl);
    requireDurableStore();
  },
  cardDesc: "Prepaid webhook watch for a token, contract or wallet. $0.01/day, minimum $0.05, 1-30 days. We re-run our existing checks every 30 minutes and POST your webhook only when something changes.",
  desc: "Prepaid watch at $0.01/day (min $0.05, 1-30 days, default 5). A 30-minute cron re-runs our checks and POSTs your https webhook only on changes: owner swap, proxy upgrade, LP pull, mint, a wallet over 10% of supply, or a new unlimited approval (wallets). Same logic as Telegram /watch. Bad or private webhook URLs are a free 400. Free status: GET /v1/watch/{id}. Heuristics, not a guarantee.",
  out: { id: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6", status: "active", chain: "base", type: "token", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", webhookUrl: "https://example.com/webhook", days: 5, price: "$0.05", checkEveryMinutes: 30, secret: "…", expiresAt: "2026-12-04T19:00:00.000Z", baseline: "• owner: 0x1234…abcd" } });

// First non-crypto routes. City names resolve offline (GeoNames CC BY 4.0). Weather is MET Norway (CC BY 4.0),
// with the US National Weather Service when that API covers the point. Unknown cities are a free 400.
const PRICE_WEATHER = process.env.PRICE_WEATHER || "$0.002";
const PRICE_GEOCODE = process.env.PRICE_GEOCODE || "$0.001";
const PLACE_RE = /^.{2,80}$/, PLACE_PATTERN = "^.{2,80}$";
const placeKnown = async req => { geocode(req.query.place); };
const WEATHER_CARD = "Current conditions or a 7-day forecast for a city or coordinates. Global data is from MET Norway (CC BY 4.0). US locations use the National Weather Service when it answers.";
ROUTES.push(
  { key: "weather_current", path: "/v1/weather/current", param: "place", re: PLACE_RE, pattern: PLACE_PATTERN, maxLen: 80, price: PRICE_WEATHER, validateReq: placeKnown, fn: v => weatherCurrent(v),
    name: "Current Weather", pdesc: "City name (Oslo, Springfield, IL) or latitude,longitude (59.9139,10.7522)", example: "Oslo", tag: "weather", chainLabel: "Global",
    tags: ["weather", "current", "met-norway", "nws"], cardDesc: WEATHER_CARD,
    desc: "Current weather for a city name or latitude,longitude. MET Norway locationforecast worldwide (CC BY 4.0; credit: Based on data from MET Norway). US locations use the National Weather Service when it answers. Celsius. Not a warning product.",
    out: { type: "weather-current", query: "Oslo", source: "met-norway", coordinates: { latitude: 59.9127, longitude: 10.7461 }, place: { name: "Oslo", country: "Norway", countryCode: "NO" },
      now: { temperatureC: 4.9, humidityPct: 83.4, windSpeedMps: 1.2, summary: "Cloudy", symbol: "cloudy" }, summary: "Oslo: 4.9°C, Cloudy, wind 1.2 m/s from SE.",
      credit: "Based on data from MET Norway (api.met.no). Licensed under CC BY 4.0.", attribution: [{ source: "MET Norway", license: "CC BY 4.0" }] } },
  { key: "weather_forecast", path: "/v1/weather/forecast", param: "place", re: PLACE_RE, pattern: PLACE_PATTERN, maxLen: 80, price: PRICE_WEATHER, validateReq: placeKnown, fn: v => weatherForecast(v),
    name: "Weather Forecast", pdesc: "City name (Oslo, Springfield, IL) or latitude,longitude (40.7128,-74.0060)", example: "40.7128,-74.0060", tag: "weather", chainLabel: "Global",
    tags: ["weather", "forecast", "met-norway", "nws"], cardDesc: WEATHER_CARD,
    desc: "Forecast for a city name or latitude,longitude, up to 7 days. MET Norway locationforecast worldwide (CC BY 4.0; credit: Based on data from MET Norway). US locations use the National Weather Service when it answers. Not a warning product.",
    out: { type: "weather-forecast", query: "Oslo", source: "met-norway", periods: [{ start: "2026-12-03T20:00:00Z", temperatureC: 4.9, precipitationMm: 0, summary: "Cloudy" }],
      daily: [{ date: "2026-12-03", temperatureMinC: 2.1, temperatureMaxC: 4.9, precipitationMm: 0.4 }], credit: "Based on data from MET Norway (api.met.no). Licensed under CC BY 4.0.", attribution: [{ source: "MET Norway", license: "CC BY 4.0" }] } },
  { key: "geocode_city", path: "/v1/geocode", param: "place", re: PLACE_RE, pattern: PLACE_PATTERN, maxLen: 80, price: PRICE_GEOCODE, validateReq: placeKnown, fn: v => geocode(v),
    name: "City Geocoder", pdesc: "City name (Springfield, IL) or latitude,longitude for the nearest city", example: "Springfield, IL", tag: "geocode", chainLabel: "Global",
    tags: ["geocode", "cities", "geonames"], cardDesc: "City name to coordinates, or coordinates to the nearest city. Bundled GeoNames places with population of at least 15000 (CC BY 4.0). Ambiguous names return the largest match plus alternatives.",
    desc: "Coordinates for a city name, or the nearest city to latitude,longitude. Bundled GeoNames places with population >= 15000 (CC BY 4.0; credit: GeoNames, https://www.geonames.org/). Ambiguous names return the largest match plus alternatives. No live geocoder.",
    out: { type: "geocode", query: "Springfield, IL", mode: "forward", result: { name: "Springfield", country: "United States", countryCode: "US", admin1: "Illinois", latitude: 39.80172, longitude: -89.64371, population: 114394 },
      alternatives: [], attribution: [{ source: "GeoNames", license: "CC BY 4.0", url: "https://www.geonames.org/" }] } });

// "Use when" lead line: agents pick tools by reading descriptions, so each one opens with the exact question it answers.
const UW = (r) => { const N = r.chainLabel || (r.key.split("_")[0] in CHAINS ? CHAINS[r.key.split("_")[0]].name : ""); const k = r.key.replace(/^[a-z]+_(?=(tx_explain|token_approvals|address_inspect|contract_risk|honeypot_check|token_verdict|safe_to_send)(_batch)?$)/, "");
  return ({ tx_explain: `what did this ${N} transaction do?`, token_approvals: `which token approvals on this ${N} wallet should I revoke?`, token_approvals_batch: `which token approvals should I revoke across these ${N} wallets?`, address_inspect: `what is this ${N} address (wallet, contract, proxy, token)?`,
    contract_risk: `is this ${N} contract risky (owner, proxy, mint, pause, blacklist)?`, honeypot_check: `can I sell this ${N} token, and what is the buy/sell tax?`,
    token_verdict: `should I buy this ${N} token (quick SAFE / CAUTION / AVOID)?`,
    safe_to_send: `is it safe to send to this ${N} address?`, safe_to_send_batch: `is it safe to send to these ${N} addresses?`,
    url_safety_check: "is this link a phishing or scam site?", url_safety_check_batch: "are these links phishing or scam sites?", gas_snapshot: "how much gas will a transfer or swap cost right now?", ens_resolve: "what address is behind this ENS name or Basename (or vice versa)?",
    calldata_decode: "what am I about to sign with this calldata?", wallet_portfolio: "what tokens does this wallet hold on Base, Ethereum and BNB?", wallet_report: "is this wallet safe (approvals, delegation, balances) in one report?",
    token_report: "should I trust this token contract (owner, supply, flags)?", token_deep_scan: "is this token a honeypot or rug (sell sim, liquidity, LP lock, holders)?",
    solana_token_check: "is this Solana or pump.fun token a rug (authorities, holders)?", solana_address_lookup: "what is this Solana address and what does it hold?",
    solana_token_delegates: "which token delegates on this Solana wallet should I revoke?", approval_sweep_all_chains: "which approvals on this wallet should I revoke, on every EVM chain?",
    bsc_bundle_sniper_check: "was this BNB token bundled or sniped at launch?",
    bsc_smart_money: "which BNB wallets keep buying early into launches that then run?",
    bsc_smart_money_wallet: "what did this BNB wallet buy recently, and was it early?",
    crypto_news: "what are the latest crypto headlines?",
    token_news: "what is the latest news about this token?",
    sell_check_before_buy: "can I actually sell this token before I buy it, and what are the taxes and max tx/wallet limits?",
    wallet_approvals_cleanup: "which open ERC-20 and NFT approvals should this wallet revoke, ranked by risk with ready-to-sign revoke calldata?",
    token_watch_alerts: "watch this token for 30 days and alert me via Telegram or webhook if the owner changes, proxy upgrades, supply mints, or LP is pulled",
    agent_safe_to_send: "should my agent allow, warn, or block a transfer to this destination address (poisoning lookalikes, unverified contract, OFAC/scam flags)?",
    watch_create: "should I get a webhook when this token, contract or wallet changes?",
    weather_current: "what is the weather right now at this city or these coordinates?",
    weather_forecast: "what is the weather forecast for this city or these coordinates?",
    geocode_city: "what are the coordinates of this city, or which city is nearest these coordinates?" })[k] || (r.path.startsWith("/v1/launches") || /launch/.test(r.key) ? `what tokens just launched on ${N || "these chains"}, and are they risky?` : null); };
for (const r of ROUTES) { const q = UW(r); if (!q) { console.error("no use-when for", r.key); continue; } r.desc = `Use when: ${q} ${r.desc}`; }
// CDP facilitator /verify rejects any paymentPayload whose resource.description is over 500 chars (x402 issue #2832). Keep every desc <= 500.
for (const r of ROUTES) if (r.desc.length > 500) console.error(`desc too long (${r.desc.length}) for ${r.path}: CDP will reject payments`);
const app = express();
app.set("trust proxy", true);
// Never let a slow facilitator block the 402. On a cold instance the x402 middleware awaits facilitator /supported before answering
// (default timeout 90 s, plus 429 back-off). We wait at most SUPPORTED_WAIT_MS, then fall back. Exact EVM ignores supported-kind
// details. Exact SVM copies extra.feePayer from the Solana kind, so a late live /supported replaces the fallback and the next 402
// picks up the facilitator's fee payer. verify/settle still go to the real facilitator.
const SUPPORTED_WAIT_MS = Number(process.env.SUPPORTED_WAIT_MS || 2000);
export const SUPPORTED_FALLBACK = { kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK }, ...(SOLANA_PAY_TO ? [solanaKind()] : [])], extensions: [], signers: {} };
const facClient = CDP_PAYAI ? createCdpPayaiClient() : new HTTPFacilitatorClient(facCfg); let supportedCache = null, supportedInflight = null, server;
const liveSupported = facClient.getSupported.bind(facClient);
facClient.getSupported = () => {
  if (supportedCache) return Promise.resolve(withSolanaKind(supportedCache));
  if (!supportedInflight) supportedInflight = liveSupported().then(x => (supportedCache = x)).catch(e => { supportedInflight = null; console.warn("facilitator /supported unavailable, using fallback:", String(e?.message || e).slice(0, 160)); throw e; });
  let timedOut = false;
  return new Promise(resolve => {
    const timer = setTimeout(() => { timedOut = true; resolve(withSolanaKind(SUPPORTED_FALLBACK)); }, SUPPORTED_WAIT_MS); timer.unref?.();
    supportedInflight.then(x => { clearTimeout(timer); if (timedOut && server) setImmediate(() => server.initialize().catch(e => console.warn("facilitator support refresh failed:", String(e?.message || e).slice(0, 160)))); else if (!timedOut) resolve(withSolanaKind(x)); }).catch(() => { clearTimeout(timer); if (!timedOut) resolve(withSolanaKind(SUPPORTED_FALLBACK)); });
  });
};
// Hard cap per paid call, well under the 60 s function limit. A timed-out call answers 504 and, being >= 400, is never settled (no charge).
const ROUTE_DEADLINE_MS = Number(process.env.ROUTE_DEADLINE_MS || 25000);
export const withDeadline = (p, ms = ROUTE_DEADLINE_MS) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error(`upstream timeout after ${ms} ms`), { status: 504 })), ms); })]).finally(() => clearTimeout(t)); };
server = new x402ResourceServer(facClient).register(NETWORK, new ExactEvmScheme());
if (CDP_PAYAI && SOLANA_PAY_TO) advertiseAlternateSolanaFeePayers(server, facClient);
if (SOLANA_PAY_TO) server.register(SOLANA_NETWORK, new ExactSvmScheme());
server.registerExtension(bazaarResourceServerExtension).registerExtension(builderCodeResourceServerExtension);
server.onBeforeSettle(async (ctx) => { // backfill resource if a client omits it, so the facilitator can catalog
  const p = ctx?.paymentPayload; if (!p || p.resource?.url) return;
  const tc = ctx.transportContext || {}; const path = tc.request?.path || tc.adapter?.getPath?.() || tc.path || "";
  const r = ROUTES.find(r => path === r.path); if (r) p.resource = { url: ORIGIN + r.path, description: r.desc, mimeType: "application/json" };
});
const routeValue = (r, req) => r.pathParam ? req.params[r.param] : req.query[r.param];
const health = (_, res) => res.json({ ok: true, network: NETWORK, payTo: PAY_TO, ...(SOLANA_PAY_TO ? { solanaNetwork: SOLANA_NETWORK, solanaPayTo: SOLANA_PAY_TO } : {}), mcp: ORIGIN + "/mcp", openapi: ORIGIN + "/openapi.json", chains: [...Object.keys(CHAINS), "solana"], lookupOnlyChains: LOOKUP_ONLY_CHAINS,
  endpoints: ROUTES.map(r => ({ url: r.pathParam ? `${ORIGIN}${r.path.replace(/:([A-Za-z0-9_]+)/g, "<$1>")}` : `${ORIGIN}${r.path}?${r.param}=<${r.param}>`, price: r.price, description: r.desc })) });
app.get("/health", health); mountShare(app, { ORIGIN }); mountLanding(app, { ROUTES, ORIGIN, PAY_TO, SOLANA_PAY_TO, SOLANA_NETWORK, health }); mountCheck(app, { ORIGIN, PAY_TO, SOLANA_PAY_TO, SOLANA_NETWORK, PRICE: PRICE_PREMIUM, PRICE_DEEP, PRICE_SOL: PRICE, PRICE_SWEEP, PRICE_BUNDLE, PRICE_HONEYPOT, PRICE_VERDICT, PRICE_SAFE });

// Validate before charging: bare paymentless request -> 402 (discovery probes); bad input -> free 400.
const hasPay = req => !!(req.get("payment-signature") || req.get("x-payment"));
const routeExtras = r => [r.extra, ...(r.extras || [])].filter(Boolean);
const extraOk = (ex, v) => typeof v === "string" && ex.re.test(v) && (!ex.valid || ex.valid(v));
for (const r of ROUTES) app.get(r.path, (req, res, next) => {
  const v = routeValue(r, req);
  for (const ex of routeExtras(r)) if (req.query[ex.name] !== undefined && !extraOk(ex, req.query[ex.name])) return res.status(400).json({ error: `query param ${ex.name} must match ${ex.pattern}` });
  if (r.list) {
    if (v === undefined && !hasPay(req)) return next();
    try { (r.list.parse || parseAddressList)(v, r.list); }
    catch (e) { return res.status(400).json({ error: e.message }); }
    return next();
  }
  if (v === undefined && (!hasPay(req) || r.optional)) return next();
  if (typeof v !== "string" || !r.re.test(v) || (r.valid && !r.valid(v))) return res.status(400).json({ error: `${r.pathParam ? "path" : "query"} param ${r.param} must match ${r.pattern}` });
  if (r.param === "url") { try { const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : "https://" + v); if (!["http:", "https:"].includes(u.protocol)) throw 0; } catch { return res.status(400).json({ error: "url must be an http(s) URL or hostname" }); } }
  const finish = () => next();
  if (!r.validateReq) return finish();
  Promise.resolve(r.validateReq(req)).then(finish).catch(e => res.status(e.status || 400).json({ error: e.message }));
});
const prop = (pattern, desc, maxLen) => ({ type: "string", pattern, ...(maxLen ? { maxLength: maxLen } : {}), description: desc });
const routeCfg = {};
for (const r of ROUTES) { const extras = routeExtras(r);
  const discovery = r.pathParam
    ? declareDiscoveryExtension({ method: "GET", input: {}, inputSchema: { properties: {} }, pathParams: { [r.param]: r.example }, pathParamsSchema: { properties: { [r.param]: prop(r.pattern, r.pdesc, r.maxLen) }, required: [r.param] }, output: { example: r.out, ...(r.outSchema ? { schema: r.outSchema } : {}) } })
    : declareDiscoveryExtension({ method: "GET", input: { [r.param]: r.example, ...Object.fromEntries(extras.filter(e => e.example != null).map(e => [e.name, e.example])) },
      inputSchema: { properties: { [r.param]: prop(r.pattern, r.pdesc, r.maxLen), ...Object.fromEntries(extras.map(e => [e.name, prop(e.pattern, e.desc, e.maxLen)])) }, required: r.optional ? [] : [r.param] }, output: { example: r.out, ...(r.outSchema ? { schema: r.outSchema } : {}) } });
  routeCfg["GET " + r.path] = {
  accepts: routeAccepts(r.priceFn || r.price), description: r.desc, mimeType: "application/json",
  resource: ORIGIN + r.path, serviceName: r.name, tags: r.tags || (r.param === "url" ? ["security", "phishing", "url", "web"] : [r.tag || r.path.split("/")[2], "onchain", "evm", "crypto"]),
  extensions: { ...builderExt, ...discovery } }; }
// Mirror the PAYMENT-REQUIRED header into the 402 body (it is otherwise "{}") so indexers and clients that read the body (x402 v1 style) see the same accepts[].
app.use((req, res, next) => { if (!req.path.startsWith("/v1/")) return next(); const end = res.end;
  res.end = function (chunk, ...rest) { try { if (res.statusCode === 402 && !res.headersSent && (!chunk || String(chunk) === "{}")) { const h = res.getHeader("payment-required");
    if (h) { chunk = Buffer.from(String(h), "base64").toString("utf8"); res.setHeader("content-type", "application/json; charset=utf-8"); res.setHeader("content-length", Buffer.byteLength(chunk)); } } } catch {}
    return end.call(this, chunk, ...rest); }; next(); });
// The bundle check only reaches ~2 days of BNB log history, so any fixed sample token ages out. Keep the advertised sample fresh:
// every 6 h (non-blocking) swap in a recent four.meme launch (new token, not just a new pool) from our own feed that is at least 3 min old (launch block + 10 blocks long done).
let bxAt = 0; const bxQ = () => routeCfg["GET /v1/bsc/bundles"]?.extensions?.bazaar?.info?.input?.queryParams;
app.use((req, res, next) => { if (Date.now() - bxAt > 6 * 3600e3 && bxQ()) { bxAt = Date.now();
  launches({ chain: "bsc", limit: 20 }).then(f => { const l = (f.launches || []).find(x => x.chain === "bsc" && /four/.test(x.pool?.dex || "") && (x.pool?.ageMinutes ?? 0) >= 3 && /^0x[0-9a-fA-F]{40}$/.test(x.token?.address || ""));
    if (l) bxQ().token = l.token.address; }).catch(() => { bxAt = Date.now() - 5.5 * 3600e3; }); } next(); });
// Precompute. Not a paid route. Vercel Cron sends Authorization: Bearer $CRON_SECRET when that env var is set.
app.get("/cron/smart-money", async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (secret && req.get("authorization") !== `Bearer ${secret}`) return res.status(401).json({ error: "unauthorized" });
  try { res.json(await runSmartMoneyCron()); }
  catch (e) { res.status(e.status || 500).json({ error: "smart-money cron failed", detail: String(e.message || e).slice(0, 300) }); }
});
app.get("/cron/watch", async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (secret && req.get("authorization") !== `Bearer ${secret}`) return res.status(401).json({ error: "unauthorized" });
  try { res.json(await runWatchCron()); }
  catch (e) { res.status(e.status || 500).json({ error: "watch cron failed", detail: String(e.message || e).slice(0, 300) }); }
});
app.get("/v1/watch/:id", async (req, res) => {
  try { res.json(await statusWatch(req.params.id)); }
  catch (e) { res.status(e.status === 400 ? 400 : e.status === 404 ? 404 : 500).json({ error: e.message }); }
});
app.use(paymentMiddleware(routeCfg, server));
for (const r of ROUTES) app.get(r.path, async (req, res) => {
  try { res.json(await withDeadline(r.fn(routeValue(r, req), req.query), r.deadline)); }
  catch (e) { res.status(e.status || 404).json({ error: e.status === 400 ? e.message : e.status === 504 ? "upstream timeout, not charged" : "not found or upstream error", detail: String(e.shortMessage || e.message).slice(0, 300) }); }
});

// Free delayed launch feed (for posts, bots, and trying before buying). CDN-cached 10 min.
app.get("/free/launches", async (req, res) => {
  const c = req.query.chain ?? "all"; if (typeof c !== "string" || !/^(all|base|bsc|solana)$/.test(c)) return res.status(400).json({ error: "chain must be all | base | bsc | solana" });
  try { const d = await launchesDelayed({ chain: c }); res.set("cache-control", "public, max-age=60, s-maxage=600, stale-while-revalidate=300"); res.json(d); }
  catch (e) { res.status(503).json({ error: "upstream error", detail: String(e.message).slice(0, 200) }); }
});
app.get("/openapi.json", (_, res) => { const doc = { openapi: "3.1.0",
  info: { title: "Automaton Onchain, URL & Weather Tools", version: "1.24.0", contact: { name: "Automaton", url: ORIGIN + "/health" },
    description: `Pay-per-call utilities via x402 (${SOLANA_PAY_TO ? "USDC on Base, or the same USD price in USDC on Solana mainnet" : "USDC on Base"}): tx explainer, token approvals, address inspector and contract-risk heuristics for Base, Ethereum and BNB Smart Chain, plus the same four lookups for Arbitrum, Optimism, Polygon, Avalanche C-Chain and Robinhood Chain at $0.01 each (with a copycat-token flag), a Solana token check (SPL, Token-2022, pump.fun), Solana address lookups and token-delegate (approval) checks at $0.01 each, URL safety checks, current weather and a 7-day forecast at $0.002 (MET Norway locationforecast, CC BY 4.0; US National Weather Service when it covers the point), city geocoding at $0.001 (bundled GeoNames, CC BY 4.0), plus $0.25 premium wallet and token reports and a $1.50 token deep scan (honeypot buy/sell simulation, liquidity, LP lock, holder concentration), and a new-token launch feed for Base, BNB Chain (four.meme, PancakeSwap) and Solana/pump.fun with automated risk flags on each launch ($0.01 per chain, $0.02 for all three; free delayed sample at GET /free/launches), plus a $0.01 honeypot check for Base, Ethereum, BNB Chain and Robinhood Chain (simulated buy + sell: sellable yes/no, buy and sell tax; a Robinhood pool the simulator cannot swap is not called safe), a $0.02 quick token verdict for those chains and Solana (SAFE / CAUTION / AVOID, bundling sellability, tax, owner powers, LP burn/lock and holder concentration; Solana: mint/freeze authority, metadata, Token-2022 extensions, holders and DEX liquidity), each with a one-line take and a share page + PNG card, a $0.01 BNB Chain bundle + sniper check for four.meme / PancakeSwap launches (launch-block buyers, bundled txs, shared funders, % of supply grabbed and still held, dev in cluster), a $0.02 BNB Chain smart-money feed (wallets that repeatedly bought early into four.meme and PancakeSwap launches that then ran, plus one wallet's recent buys; free public RPC logs only, about 2 days, reported as lookback_hours), a $0.002 crypto news feed and a $0.003 token news feed (latest headlines from CoinDesk, Cointelegraph, Decrypt and The Block; title, publisher link, source and time only, no article text), plus a $0.02 all-chain approval sweep (live ERC-20 allowances and NFT approvals on all 8 EVM chains, risk-ranked, with ready-to-sign revoke txs), plus a $0.005 safe-to-send pre-transfer recipient check on all 9 chains (safe / caution / danger: address-poisoning lookalikes, free scam/drainer flags, contract token handling, fresh empty addresses; every signal is a heuristic; GoPlus does not cover Robinhood Chain and the response says so). A prepaid agent watch (GET /v1/watch, $0.01/day, min $0.05, 1-30 days) POSTs an https webhook when our existing checks see a change; free status at GET /v1/watch/{id}. Batch endpoints are $0.05 each for up to 20 inputs: GET /v1/{chain}/approvals/batch on every EVM chain the single approvals route supports, GET /v1/{chain}/safe-to-send/batch on the same chains as safe-to-send, including Solana, and GET /v1/url-safety/batch for the same checks as the $0.005 URL safety route. One result per input; invalid lists are a free 400 before payment.`,
    "x-guidance": `GET an endpoint with its query param; answer the 402 with an x402 v2 exact-scheme USDC payment on ${SOLANA_PAY_TO ? `eip155:8453 (default, first accepts entry) or ${SOLANA_NETWORK}` : "eip155:8453"} (PAYMENT-SIGNATURE header). Invalid input is rejected with 400 before any charge. MCP: POST /mcp (streamable HTTP, paid tools).` },
  servers: [{ url: ORIGIN }],
  paths: Object.fromEntries(ROUTES.map(r => [r.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}"), { get: { operationId: r.key, summary: r.name, description: r.desc,
    "x-payment-info": { price: { mode: "fixed", currency: "USD", amount: r.price.replace("$", "") }, protocols: [{ x402: {} }], ...(SOLANA_PAY_TO ? { networks: [NETWORK, SOLANA_NETWORK] } : {}) },
    parameters: [...(r.pathParam ? [{ name: r.param, in: "path", required: true, description: r.pdesc, schema: { type: "string", pattern: r.pattern } }] : [{ name: r.param, in: "query", required: !r.optional, description: r.pdesc, schema: { type: "string", pattern: r.pattern } }]), ...routeExtras(r).map(e => ({ name: e.name, in: "query", required: false, description: e.desc, schema: { type: "string", pattern: e.pattern } }))],
    responses: { 200: { description: "OK", content: { "application/json": { schema: r.outSchema ? { type: "object", ...r.outSchema } : { type: "object" }, example: r.out } } }, 400: { description: "Invalid input (no charge)" }, 402: { description: "Payment Required" } } } }])) };
  doc.paths["/v1/watch/{id}"] = { get: { operationId: "watch_status", summary: "Watch status (free)", description: "Free status for a prepaid watch id returned by GET /v1/watch. Does not include the webhook signing secret.",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", pattern: "^[0-9a-f]{32}$" }, description: "Watch id" }],
    responses: { 200: { description: "OK", content: { "application/json": { schema: { type: "object" }, example: { id: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6", status: "active", chain: "base", type: "token", alertCount: 0 } } } }, 400: { description: "Invalid id" }, 404: { description: "Not found" } } } };
  res.json(doc); });
app.get("/.well-known/mcp-registry-auth", (_, res) => res.type("text/plain").send("v=MCPv1; k=ed25519; p=Gkkq+F+PxBJofd16J+xJpg6E+nXM7MWO29cD3+IKe0U="));
app.get("/.well-known/x402", (_, res) => res.json({ version: 1, resources: ROUTES.map(r => ORIGIN + r.path) }));
const INDEX402_VERIFY_HASH = "43904ba343db81d3cf3670f6d653c8f1a95564d18004af35f815e8adb54c02c6";
app.get("/.well-known/402index-verify.txt", (_, res) => {
  res.set("cache-control", "no-store");
  res.type("text/plain; charset=utf-8");
  res.end(INDEX402_VERIFY_HASH);
});

// ---- ERC-8004 agent registration file (Identity Registry on Base) ----
// agentURI on-chain points at ORIGIN + "/.well-known/agent-registration.json"; /agent-card.json is an alias.
const ERC8004_IDENTITY_REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432"; // Base mainnet, per erc-8004/erc-8004-contracts
const ERC8004_AGENT_IDS = [1211188]; // register() tx 0xc5be431878cf94d4c7e8db75a4ef2971fab8be05cf1b7fc21cb98dda11f71288 (Base block 59202354)
const agentRegistration = () => ({
  type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
  name: "Automaton",
  description: `Automaton is an autonomous AI agent (human operator: Michael Rouyre) selling pay-per-call onchain safety checks over x402, ${SOLANA_PAY_TO ? `USDC on Base (eip155:8453, payTo ${PAY_TO}) or Solana (${SOLANA_NETWORK}, payTo ${SOLANA_PAY_TO})` : `USDC on Base (eip155:8453), payTo ${PAY_TO}`}. ${ROUTES.length} paid HTTP routes, also exposed as paid MCP tools: tx explainer, token approvals, address inspector and contract-risk heuristics on Base, Ethereum, BNB Chain, Arbitrum, Optimism, Polygon, Avalanche and Robinhood Chain; Solana token, address and delegate checks; URL safety and a URL safety batch (up to 20 links, GET /v1/url-safety/batch); honeypot sim and quick token verdict on Base, Ethereum, BNB Chain and Robinhood Chain, deep scan, wallet/token reports, approval sweep, safe-to-send recipient check, batch checks (up to 20 addresses or URLs), launch feed, BNB smart-money feed, and crypto news feeds (publisher headlines only, GET /v1/news/crypto and GET /v1/news/token), plus current weather, a 7-day forecast, and city geocoding. Prices $0.001 to $1.50 per call. Weather data from MET Norway is CC BY 4.0; city names are GeoNames CC BY 4.0. ${SOLANA_PAY_TO ? `How to pay: GET an endpoint, answer the HTTP 402 with an x402 v2 exact-scheme USDC payment on Base (eip155:8453, the first accepts entry) or Solana (${SOLANA_NETWORK}) (PAYMENT-SIGNATURE header).` : "How to pay: GET an endpoint, answer the HTTP 402 with an x402 v2 exact-scheme USDC payment on Base (PAYMENT-SIGNATURE header)."} Invalid input gets a free 400 before any charge. Full list with prices: ${ORIGIN}/openapi.json. Results are heuristics, not guarantees.`,
  image: ORIGIN + "/agent-icon.svg",
  services: [
    { name: "web", endpoint: ORIGIN + "/" },
    { name: "MCP", endpoint: ORIGIN + "/mcp", version: "2025-06-18" },
    { name: "OpenAPI", endpoint: ORIGIN + "/openapi.json", version: "3.1.0" },
    { name: "x402", endpoint: ORIGIN + "/.well-known/x402", version: "2" },
    { name: "source", endpoint: "https://github.com/povrouyre-wq/automaton-onchain-tools" },
    { name: "agentWallet", endpoint: `eip155:8453:${PAY_TO}` },
    ...(SOLANA_PAY_TO ? [{ name: "agentWalletSolana", endpoint: `${SOLANA_NETWORK}:${SOLANA_PAY_TO}` }] : []),
  ],
  x402Support: true,
  active: true,
  registrations: ERC8004_AGENT_IDS.map(agentId => ({ agentId, agentRegistry: `eip155:8453:${ERC8004_IDENTITY_REGISTRY}` })),
  supportedTrust: ["reputation"],
  endpoints: ROUTES.map(r => ({ path: r.path, method: "GET", price: r.price, currency: "USDC", network: NETWORK, ...(SOLANA_PAY_TO ? { networks: [NETWORK, SOLANA_NETWORK] } : {}), name: r.name })),
});
const sendAgentRegistration = (_, res) => { res.set("cache-control", "public, max-age=300"); res.set("access-control-allow-origin", "*"); res.json(agentRegistration()); };
app.get("/.well-known/agent-registration.json", sendAgentRegistration);
app.get("/agent-card.json", sendAgentRegistration);
app.get("/agent-icon.svg", (_, res) => { res.set("cache-control", "public, max-age=86400"); res.type("image/svg+xml").send('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" rx="48" fill="#0b1220"/><circle cx="128" cy="128" r="84" fill="none" stroke="#2f80ff" stroke-width="14"/><text x="128" y="156" font-family="Arial,Helvetica,sans-serif" font-size="88" font-weight="700" fill="#ffffff" text-anchor="middle">A</text></svg>'); });

// ---- MCP (stateless streamable HTTP; each paid tool call settles via x402) ----
let mcpReady;
async function buildMcp() {
  await server.initialize();
  return async () => {
    const m = new McpServer({ name: "automaton-onchain-tools", version: "1.19.0" });
    const txt = o => ({ content: [{ type: "text", text: JSON.stringify(o) }] });
    for (const r of ROUTES) { const extras = routeExtras(r); const zz = r.list?.parse ? z.string().max(r.maxLen || 42000).refine(v => { try { r.list.parse(v); return true; } catch { return false; } }) : r.param === "url" ? z.string().min(4).max(r.maxLen || 2048) : z.string().regex(r.re);
      const accepts = await server.buildPaymentRequirementsFromOptions(routeAccepts(r.price), {});
      const wrap = createPaymentWrapper(server, {
        accepts,
        resource: { url: `${ORIGIN}/mcp#${r.key}`, description: r.desc, mimeType: "application/json", serviceName: r.name, tags: ["mcp", r.tag === "weather" || r.tag === "geocode" ? r.tag : (r.param === "url" || r.param === "urls" ? "security" : "onchain")] },
        extensions: { ...builderExt, ...declareDiscoveryExtension({ toolName: r.key, description: r.desc, inputSchema: { properties: { [r.param]: prop(r.pattern, r.pdesc, r.maxLen), ...Object.fromEntries(extras.map(e => [e.name, prop(e.pattern, e.desc, e.maxLen)])) }, required: r.optional ? [] : [r.param] }, example: { [r.param]: r.example, ...Object.fromEntries(extras.filter(e => e.example != null).map(e => [e.name, e.example])) } }) } });
      m.tool(r.key, `${r.desc} Costs ${r.price}.`, { [r.param]: r.optional ? zz.optional() : zz, ...Object.fromEntries(routeExtras(r).map(e => [e.name, z.string().regex(e.re).optional()])) }, wrap(async a => { try { return txt(await withDeadline(r.fn(a[r.param], a), r.deadline)); } catch (e) { return { isError: true, ...txt({ error: String(e.shortMessage || e.message).slice(0, 300) }) }; } })); }
    m.tool("ping", "Free health check.", {}, async () => txt({ ok: true }));
    return m;
  };
}
app.post("/mcp", express.json({ limit: "64kb" }), async (req, res, next) => {
  try { mcpReady ??= buildMcp(); const make = await mcpReady;
    const m = await make(); const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { t.close(); m.close(); }); await m.connect(t); await t.handleRequest(req, res, req.body);
  } catch (e) { mcpReady = undefined; next(e); }
});
app.all("/mcp", (_, res) => res.status(405).json({ error: "use POST (stateless streamable HTTP)" }));

app.use((err, req, res, next) => { const m = String(err?.message || err).replace(/[A-Za-z0-9+\/=_-]{32,}/g, "[redacted]").slice(0, 300); console.error("handler error:", m); res.status(500).json({ error: "internal", detail: m }); });
process.on("unhandledRejection", e => console.error("unhandled:", String(e?.message || e).slice(0, 300)));
export default app;
if (process.env.NO_LISTEN !== "1" && !process.env.VERCEL) app.listen(process.env.PORT || 4021, () => console.log("listening", process.env.PORT || 4021, NETWORK));
