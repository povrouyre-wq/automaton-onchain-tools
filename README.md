# Automaton Onchain Tools

[![M8ven Score](https://m8ven.ai/badge/mcp/povrouyre-wq-automaton-onchain-tools-1wyi9g?v=0e560c4d737408fa245aa4e54cf10936)](https://m8ven.ai/mcp/povrouyre-wq-automaton-onchain-tools-1wyi9g?s=readme)

Pay-per-call crypto, security, and weather APIs for AI agents. You pay with **x402**: $0.001 to $0.02 per call, or $0.05 for a batch of up to 20 addresses or URLs, in **USDC on Base** (`eip155:8453`). Weather is $0.002. Geocoding a city is $0.001. When `SOLANA_PAY_TO` is set, the same USD price is also accepted as native **USDC on Solana** (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`); Base stays the first `accepts` entry. There's no signup and no API key. An MCP server is included.

**Live:** https://automaton-tx-explainer.vercel.app · [OpenAPI](https://automaton-tx-explainer.vercel.app/openapi.json) · [llms.txt](https://automaton-tx-explainer.vercel.app/llms.txt) · [x402 discovery](https://automaton-tx-explainer.vercel.app/.well-known/x402)

**Not an agent?** [/check](https://automaton-tx-explainer.vercel.app/check) is a web page where anyone can buy the $0.005 safe-to-send check, the $0.02 quick token verdict, the $0.25 wallet or token report, or the $1.50 token deep scan, with a browser wallet (MetaMask, Coinbase Wallet, etc.) using the same x402 flow. Page sources are in `check-src/`; `node check-src/build.mjs` (needs `esbuild`) regenerates `check-assets.js`.

## Endpoints

`{chain}` is one of `base`, `ethereum`, `bsc`, `arbitrum`, `optimism`, `polygon`, `avalanche` (C-Chain) or `robinhood`. Safe to send also accepts `solana`. With the Solana token check, the Solana address and delegate lookups, the launch feeds, the crypto news feed, the token news feed, the quick-verdict routes (Base, Ethereum, BNB Chain, Robinhood Chain and Solana), the safe-to-send routes, the two BNB smart-money routes, the approval batch routes, the safe-to-send batch routes the URL safety batch, current weather, the weather forecast and city geocoding.

**Arbitrum, Optimism, Polygon and Avalanche** get the four per-chain lookups only (tx, approvals, address, contract-risk), all at **$0.01**, and their address and contract-risk responses carry the copycat-token flag (see below). They are not part of the gas snapshot, portfolio, wallet/token reports, deep scan or launch feeds, which stay on Base, Ethereum and BNB Chain.

| Tool | Endpoint | Price | What it does |
|---|---|---|---|
| Tx Explainer | `GET /v1/{chain}/tx?hash=0x…` | $0.01 | Status, fee, decoded method + args, ERC-20 transfers |
| Token Approval Check | `GET /v1/{chain}/approvals?address=0x…` | $0.01 | Allowances of major tokens to common spenders; flags unlimited |
| Token Approval Batch | `GET /v1/{chain}/approvals/batch?addresses=0x…,0x…` | $0.05 | Same approval check for 1 to 20 wallets on one chain. One result per address, in request order. A bad address on one wallet does not fail the batch. Duplicates are checked once. Not Solana. |
| Address Inspector | `GET /v1/{chain}/address?address=0x…` | $0.01 | EOA / contract / EIP-7702, balance, proxy impl, ERC-20 metadata |
| Contract Risk Heuristics | `GET /v1/{chain}/contract-risk?address=0x…` | $0.01 | Sourcify verification, proxy/admin, owner type, mint/pause/blacklist/fee selectors |
| URL Safety Check | `GET /v1/url-safety?url=…` | $0.005 | Phishing blocklists, domain age (RDAP), punycode/lookalikes, HTTPS |
| URL Safety Batch | `GET /v1/url-safety/batch?urls=…,…` | $0.05 | Same URL check for 1 to 20 links. One result per URL, in request order. A failure or timeout is marked on that item. Duplicates are checked once. |
| Multi-chain Gas Snapshot | `GET /v1/gas?chain=all` | $0.005 | Gas price, base fee, utilization, est. cost of transfer/ERC-20/swap |
| ENS / Basename Resolver | `GET /v1/ens?name=vitalik.eth` | $0.005 | Name to address + text records, or reverse lookup |
| Calldata Decoder | `GET /v1/decode?data=0x…` | $0.005 | Decode calldata before signing, with plain-English warnings |
| Current Weather | `GET /v1/weather/current?place=Oslo` | $0.002 | Current conditions for a city name or `latitude,longitude`. MET Norway worldwide (CC BY 4.0). US locations use the National Weather Service when it answers |
| Weather Forecast | `GET /v1/weather/forecast?place=Oslo` | $0.002 | Up to 7 days for a city name or `latitude,longitude`. Same sources and attribution as current weather |
| City Geocoder | `GET /v1/geocode?place=Springfield, IL` | $0.001 | City name to coordinates, or `latitude,longitude` to the nearest city. Bundled GeoNames places with population ≥ 15000 (CC BY 4.0). Ambiguous names return the largest match plus alternatives |
| Wallet Portfolio | `GET /v1/portfolio?address=0x…` | $0.01 | Native + 8 major token balances on Base, Ethereum, BNB |
| Wallet Security Report | `GET /v1/wallet-report?address=0x…` | $0.25 | One-call wallet report across 3 chains: balances, approvals, 7702 delegation, plain-English summary |
| Token Due-Diligence Report | `GET /v1/token-report?address=0x…&chain=base` | $0.25 | Metadata, proxy, owner/admin, owner holdings, Sourcify, mint/pause/blacklist/fee flags |
| **Solana Token Check** | `GET /v1/solana/token?address=<mint>` | $0.01 | SPL / Token-2022 / pump.fun mint: mint + freeze authority, metadata mutability (Metaplex isMutable / Token-2022 metadata), risky Token-2022 extensions (transfer fee, permanent delegate, transfer hook, pausable, default-frozen), top-holder concentration with pools and the bonding curve excluded where identifiable, pump.fun curve progress or PumpSwap LP burn share. Free public Solana RPC only; lists what it couldn't determine |
| **Solana Address Lookup** | `GET /v1/solana/address?address=<pubkey>` | $0.01 | Account type (wallet, mint, token account, program, program-owned), SOL balance, SPL and Token-2022 balances with names (no USD prices), wallet age from the first transaction (lower bound for very busy wallets), last active, tx counts for 24h/7d/30d, recent transactions, flags for fake copycat tokens, frozen accounts and live delegates |
| **Solana Token Delegate Check** | `GET /v1/solana/delegates?address=<pubkey>` | $0.01 | Live SPL / Token-2022 delegates (Solana's token approvals): how much each delegate can move, unlimited flag, whether it's a plain wallet, a known program (Jupiter, Raydium, Orca, Meteora, pump.fun) or unknown; also permanent delegates on held Token-2022 tokens and foreign close authorities. Risk level and how to revoke |
| **All-Chain Approval Sweep** | `GET /v1/approvals/sweep?address=0x...` | $0.02 | One call sweeps Base, Ethereum, BNB Chain, Arbitrum, Optimism, Polygon, Avalanche and Robinhood Chain for live ERC-20 allowances and NFT `setApprovalForAll` approvals, ranks them by risk (unlimited amount, unknown spender, unverified or non-contract spender, GoPlus-flagged spender) and returns a ready-to-sign revoke tx (`to`, `data`, `chainId`, value 0) for each risky one. Per-chain status; one chain failing still returns the others. GoPlus does not cover Robinhood Chain; that chain's row says so. |
| **Honeypot Check (Base, Ethereum, BNB Chain, Robinhood Chain)** | `GET /v1/{base\|ethereum\|bsc\|robinhood}/honeypot?token=0x...` | $0.01 | Can you actually sell it? Simulates a small buy and a sell back into the token's deepest WETH/WBNB pool (Uniswap V2/V3, Aerodrome, SushiSwap V2, PancakeSwap V2/V3; on Robinhood Chain also SushiSwap V3) with one `eth_call` + state override, so nothing trades. Returns `sellable`, `buyTaxPct`, `sellTaxPct`, the pool used, a verdict (sellable, taxed, high tax, honeypot) and coverage notes. No pool, not a token or an inconclusive simulation is not charged. A Robinhood Chain pool on a DEX this simulator cannot swap comes back as `sellable: null` / `verdict: "not simulated"`, not as safe. |
| **Quick Token Verdict (Base, Ethereum, BNB Chain, Robinhood Chain)** | `GET /v1/{base\|ethereum\|bsc\|robinhood}/verdict?token=0x...` | $0.02 | SAFE, CAUTION or AVOID in one call, plus the raw flags: sellable, buy/sell tax, owner renounced, proxy, mint/pause/blacklist/fee, LP burned or locked %, top 10 holders excluding pools and burn, and a copycat-of-a-major-token flag. Same simulation and reads as the honeypot check, contract-risk scan and deep-scan holder/LP code. No pool, not a token or an inconclusive simulation is not charged. A missing sell simulation is CAUTION, never SAFE. MCP tools: `base_token_verdict`, `ethereum_token_verdict`, `bsc_token_verdict`, `robinhood_token_verdict`. |
| **Quick Token Verdict (Solana)** | `GET /v1/solana/verdict?token=<mint>` | $0.02 | SAFE, CAUTION or AVOID for an SPL, Token-2022 or pump.fun token: mint/freeze authority, mutable metadata, Token-2022 traps (permanent delegate, transfer hook, transfer fee, pausable, non-transferable, default-frozen), top 10 holders excluding pools and the curve, largest wallet, pump.fun curve or PumpSwap LP burn, DEX liquidity in USD (DexScreener) and a copycat flag. No sell simulation. Not a mint is a 422 and is not charged. MCP tool: `solana_token_verdict`. |
| **Safe to Send? (all 9 chains)** | `GET /v1/{chain}/safe-to-send?to=…&from=…&token=…` | $0.005 | Pre-transfer check of the recipient. Verdict is `safe`, `caution` or `danger`. `to` is required. `from` (optional) turns on the address-poisoning lookalike check against that sender's recent counterparties. `token` (optional) is the token the agent intends to send. Heuristics only: lookalike prefix/suffix, dust-only spam history, free GoPlus scam/drainer flags on EVM, whether a contract looks unable to handle the token, and a fresh empty address (no history, zero native balance). Solana is included; it has no free address-flag source here and the response says so. GoPlus does not cover Robinhood Chain either, and the response says so. Bad input is a free 400. |
| **Safe to Send Batch (all 9 chains)** | `GET /v1/{chain}/safe-to-send/batch?addresses=…,…&from=…&token=…` | $0.05 | Same pre-transfer check for 1 to 20 recipients on one chain, including Solana and Robinhood Chain. Optional `from` and `token` apply to every recipient. One result per address, in request order. A failure or timeout is marked on that item. |
| **BNB Chain Bundle + Sniper Check** | `GET /v1/bsc/bundles?token=0x...` | $0.01 | For a four.meme or PancakeSwap launch: finds the launch block, reads the next 10 blocks and clusters launch-block buyers, bundled txs, dev hand-outs and wallets BNB-funded by the dev or a shared wallet in the 40 blocks before launch. Returns % of supply grabbed, % still held, dev-in-cluster, risk verdict and an honest `coverage` field (free public RPC: 50k-block log chunks, recent history only). Failed/timed-out calls are not charged. |
| **BNB Chain Smart Money** | `GET /v1/bsc/smart-money?limit=10&minHits=2` | $0.02 | Wallets that repeatedly bought in the first blocks (first 20 buyers) of four.meme and PancakeSwap v2/v3 launches that then ran: about 2x from the first public candle, liquidity still there, and still trading. Returns early hits, hit rate, sample tokens with entry time and an approximate multiple, and last seen. Routers, deployers and bundled sniper clusters are excluded with the bundle-check rules. `limit` is 1–20 (default 10). `minHits` is 1–10 (default 2). |
| **BNB Chain Smart Money Wallet** | `GET /v1/bsc/smart-money/{wallet}` | $0.02 | What that wallet received recently from a pool, router or other contract: token, time, size, whether it was in the first blocks, and whether the launch ran. |
| **Agent Watch Webhook** | `GET /v1/watch?address=…&chain=…&type=token\|contract\|wallet&webhookUrl=https://…&days=5` | $0.01/day, min $0.05, 1–30 days (default 5) | Prepaid watch. A 30-minute cron re-runs our existing checks and POSTs the webhook only when something changes: owner swapped, proxy upgraded, LP pulled, supply minted, a wallet crossing 10% of supply, or a new unlimited approval (wallets). Same logic as Telegram `/watch`. `webhookUrl` must be https and is checked against private/loopback addresses before payment. Free status: `GET /v1/watch/{id}`. Not listed on PayAI until the production deploy is approved. |
| **Launch Feed (Base + BNB + Solana)** | `GET /v1/launches?chain=all&limit=10` | $0.02 | Newest token launches on Base, BNB Chain (four.meme, PancakeSwap) and Solana (mostly pump.fun), up to 20 per chain, each run through our risk check at request time: pool DEX, age, liquidity, FDV, 1h buys/sells, plus risk level and flags |
| **Base Launch Feed** | `GET /v1/base/launches?limit=10` | $0.01 | Base only: verified source, upgradeable proxy, owner type, mint/pause/blacklist/fee selectors on each new token (B20 native tokens are labeled as not checkable by bytecode) |
| **BNB Chain Launch Feed** | `GET /v1/bsc/launches?limit=10` | $0.01 | BNB Chain only (four.meme bonding curves, PancakeSwap v2/v3/Infinity, Uniswap v4): verified source, upgradeable proxy, owner type, mint/pause/blacklist/fee selectors on each new token |
| **Solana Launch Feed** | `GET /v1/solana/launches?limit=10` | $0.01 | Solana only: mint/freeze authority, metadata mutability, Token-2022 extensions, holder concentration, pump.fun curve progress on each new mint |
| **Crypto News** | `GET /v1/news/crypto?q=bitcoin&limit=20` | $0.002 | Latest crypto headlines from CoinDesk, Cointelegraph, Decrypt and The Block, newest first, deduped. `q` is an optional keyword. `limit` is 1–50 (default 20). Title, publisher URL, source, time, tagged tickers and chains. No article text |
| **Token News** | `GET /v1/news/token?symbol=ETH` | $0.003 | Recent headlines that mention that ticker or its common name (ETH / Ethereum / Ether). Same publishers and item shape, up to 50 |
| **Token Deep Scan** | `GET /v1/token/deep-scan?address=0x…&chain=base` | $1.50 | Simulated buy + sell against the main DEX pool (honeypot and buy/sell tax), main pool liquidity in USD, V2 LP burned/locked share, top-holder concentration, owner powers, and a list of what it couldn't determine |

### Robinhood Chain

Chain id **4663** (Arbitrum Orbit, ETH gas). Public RPC `https://rpc.mainnet.chain.robinhood.com` (override with `ROBINHOOD_RPC`, comma-separated, same pattern as the other chains). Explorer is Blockscout at `https://robinhoodchain.blockscout.com`.

The same paid EVM routes as the other chains accept `robinhood`, at the same prices: tx, approvals, address, contract-risk ($0.01), honeypot ($0.01), verdict ($0.02), safe-to-send ($0.005), the $0.05 batches, token report ($0.25) and deep scan ($1.50). It is not added to the gas snapshot, portfolio or 3-chain wallet report.

- **Pools:** Uniswap, PancakeSwap and SushiSwap V2/V3 factories, read from live pools, plus GeckoTerminal's free API (`networks/robinhood`) for liquidity on other DEXes. Uniswap V4, Aerodrome Slipstream, Ramses and the rest are listed and **not simulated**. `sellable` stays null and the verdict cannot be SAFE.
- **Holders:** Blockscout's public holder API when it answers. If it doesn't (Cloudflare challenge, or any non-JSON response), the same partial recent-Transfer-log fallback the other chains use, labeled partial.
- **Source:** Sourcify (it indexes chain 4663). If Sourcify has no verified match, Blockscout's smart-contract API is tried. A failed lookup is "could not check", not "unverified".
- **Not available:** GoPlus address/approval security. Safe-to-send and the approval sweep say so for this chain instead of treating a missing flag as clean. No launch feed and no smart-money cron.

### Arbitrum, Optimism, Polygon and Avalanche lookups

- **Data:** free public RPCs with a fallback (Arbitrum `arb1.arbitrum.io` + publicnode, Optimism `mainnet.optimism.io` + publicnode, Polygon publicnode + `polygon-rpc.com`, Avalanche `api.avax.network` + publicnode; override with `ARB_RPC`, `OP_RPC`, `POLYGON_RPC`, `AVAX_RPC`, comma-separated). Source verification is Sourcify, which supports all four chains; if Sourcify can't be reached the response says so (`verified: null` plus an info finding) instead of guessing.
- **Approvals:** 8 major tokens per chain (native USDC and bridged USDC.e, USDT/USDT0, WETH, WBTC/BTC.b, DAI, plus ARB, OP, WPOL or WAVAX/JOE) against 8-10 spenders: Permit2, Uniswap Universal Router (v4 and older), SwapRouter02, 1inch v6, LI.FI, Odos v2, the 0x Exchange Proxy where it is deployed (not on Optimism), Velodrome v2 (Optimism), QuickSwap (Polygon) and LFJ/Trader Joe (Avalanche). Addresses come from Circle, Uniswap's deployment docs and Sourcify/Routescan verified contract names, and were checked onchain.
- **Copycat flag:** `/address` adds `copycat` and `/contract-risk` adds `copycat` plus a finding (and raises risk to at least `medium`) when a token's name or symbol copies a major asset but its address isn't that chain's official one. On these chains ARB, OP, POL/WPOL/MATIC/WMATIC, AVAX/WAVAX and USDT0 count as majors too, only on their home chain.

### How the approval sweep works
- **Discovery (free, keyless):** GoPlus approval-security data (ERC-20 on Ethereum, BNB, Base, Arbitrum, Polygon; NFTs on Ethereum, BNB, Arbitrum, Polygon), `Approval` / `ApprovalForAll` event logs where the owner is the wallet from Routescan (Ethereum, Avalanche) and Blockscout (Ethereum, Optimism, Base, Arbitrum, Polygon, when reachable), plus our major-token x common-spender pairs on every chain.
- **Everything is re-read onchain** (`allowance()` / `isApprovedForAll()` via Multicall3), so revoked or stale index entries never show as live. Unlimited = at least 2^96-1.
- **Spender checks:** known label (per-chain list; same-address contracts like Uniswap's SwapRouter only count where that chain's verified name matches), EOA / EIP-7702 / contract via `eth_getCode`, verified source via GoPlus or Sourcify, GoPlus malicious flags.
- **Risk score:** flagged +10, plain-wallet spender +5, unlimited (or approve-all NFTs) +3, unknown spender +2, unverified contract +2, wallet holds the token +1. High >= 7, medium >= 3. Medium and high get a `revokeTx`.
- **Not covered:** single-NFT `approve`, Permit2 sub-allowances, unused off-chain permits. BNB Chain has no free event-log index, so it relies on GoPlus + known pairs. Output lists the 200 riskiest approvals.

### How the launch feed works

- **Source:** GeckoTerminal's free public `new_pools` API for `base`, `bsc` and `solana` (newest pools first, deduplicated to one row per new token, majors like WETH/WBNB/USDT/USDC/SOL skipped). On Base that covers Uniswap v2/v3/v4, Aerodrome, Bankr, Clanker-style launchpads and anything else GeckoTerminal indexes; on BNB Chain it is four.meme bonding curves, PancakeSwap v2/v3/Infinity and Uniswap v4; on Solana it is mostly pump.fun bonding curves plus PumpSwap/Meteora pools. Data by GeckoTerminal.
- **Risk:** each token goes through the same code as `/v1/base/contract-risk`, `/v1/bsc/contract-risk` or `/v1/solana/token`, at request time, cached about 10 minutes per token. Results are summarized to a risk level plus flags.
- **No database, no cron:** everything is computed when you call it, so rows are as fresh as GeckoTerminal (usually under a minute). Upstream pages are cached 45 s.
- **Copycat flag:** if a token's symbol or name matches a major asset (USDC, USDT, ETH, WETH, BTC, WBTC, cbBTC, SOL, BNB, WBNB, DAI, BUSD, FDUSD, PYUSD, USD1, USDe, USDS and similar, case-insensitive, ignoring spaces, punctuation and Cyrillic/Greek lookalike letters) but its address isn't that chain's official contract or mint, it gets the flag "name copies a major token (SYM) but isn't the real contract" and its risk is raised to at least `medium`. The official address list lives in `impersonation.js`; real tokens are never flagged. The same check runs in the Solana token check and the token report / deep scan.
- **Free delayed sample:** `GET /free/launches?chain=all|base|bsc|solana` returns up to 5 launches per chain with risk level and short flags. Base and BNB Chain rows are at least 15 minutes old; Solana rows come from the oldest page GeckoTerminal serves (about 5–10 minutes) and the response is CDN-cached for 10 minutes, so roughly 5–20 minutes behind.
- **Limits:** if GeckoTerminal is down or rate-limits us, the paid response says so in `errors`. B20 (Base native precompile) tokens can't be checked by bytecode and are marked `unknown`. On BNB Chain, four.meme tokens are owned by the launchpad contract while on the curve and its template exposes a blacklist-style function, so most of them show up as `medium`. Not an audit; most new launches fail.

### How the BNB smart-money feed works

`GET /v1/bsc/smart-money` and `GET /v1/bsc/smart-money/{wallet}` are $0.02 each. A paid call only reads a snapshot. It does not scan the chain. Vercel Cron calls `GET /cron/smart-money` every 10 minutes (`vercel.json`). Each run samples the next slice of four.meme and PancakeSwap logs, scores a few launches, and merges them into the snapshot, so the window fills across runs instead of in one request. GeckoTerminal calls are spaced at least 1.2 seconds apart and a 429 backs off (1s, 2s, 4s) before that run stops and saves what it has.

The snapshot lives in Upstash or Vercel KV when `KV_REST_API_URL` and `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`) are set. On Vercel without those, it uses the runtime cache. Locally it is `.cache/smart-money.json` unless `SMART_MONEY_FILE` is set. Set `CRON_SECRET` so only Vercel Cron can trigger the job. Free public BNB Chain RPC nodes only keep about two days of logs, and that window moves, so both responses include `lookback_hours` for the span actually stored. `partial` stays true while the queue is unfinished, a price is missing, or a run stopped early. An empty cache is a 502 and is not charged.

- **Launches:** PancakeSwap v2 `PairCreated`, PancakeSwap v3 `PoolCreated` (WBNB or stable pairs only) and four.meme `TokenCreate`, sampled across that log window. A launch has to be at least 10 minutes old before it is scored.
- **Early:** among the first 20 buyers in the launch block and the next 10 blocks. The same classifier as the bundle check drops bundled multi-wallet buys and dev hand-outs. Known routers, the deployer and contracts (`eth_getCode`) are dropped too. A wallet that was early on at least half of the launches we read (and at least 4 of them, when we read at least 6) is treated as a spray bot and left off the ranking.
- **Ran:** GeckoTerminal's first 15-minute candle open versus the latest close is at least 2x, pool liquidity is at least about $1,000, and the pool had buys or sells in the last hour. If the price, liquidity or trade count is missing, that launch is not a hit and not a miss (`partial: true`). The multiple is approximate. It is not the wallet's fill price.
- **Wallet route:** incoming token receipts in the same log window, skipping plain wallet-to-wallet transfers. `early` is true only when the receipt falls in those first 10 blocks of the pool GeckoTerminal lists. `status` is `ran`, `did_not_run` or `unknown`.
- Shared-funder links from the bundle check (native BNB in the blocks before launch) are not re-read here; the coverage field says so. A failed log read on every sampled launch is a 502 and is not charged. Bad `limit`, `minHits` or wallet is a free 400.

After deploy, index both routes on CDP Bazaar with one paid call each ($0.04 total, settled to the service wallet). This environment does not ship a key:

```bash
PRIVATE_KEY=0x... node scripts/self-pay-smart-money.mjs
```

### How the quick verdict works

`GET /v1/{base|ethereum|bsc|robinhood}/verdict?token=0x…` is $0.02. It answers SAFE, CAUTION or AVOID and returns the same flags agents otherwise buy one at a time. Rules (also commented in `verdict.js`):

- **AVOID** if the simulated sell fails, buy tax + sell tax is at least 10% (at least 50% is `critical`), a non-renounced owner can mint or blacklist, the top 10 holders excluding pools and burn own at least 50%, or the name/symbol copies a major token at a non-official address. A simulation that was not run (Robinhood Chain liquidity only on a DEX this checker cannot swap) is **CAUTION**, not SAFE and not AVOID.
- **CAUTION** if combined tax is 3% up to 10%, the contract is a proxy or upgradeable, LP burned/locked is under 50% or unknown (V3 positions are unknown), top 10 is 20% up to 50%, the holder list is only a partial recent-transfer sample, a live owner can pause or change fees, or the contract-risk read failed.
- **SAFE** only when it is sellable, combined tax is under 3%, LP burn/lock is at least 50% and conclusive, and none of the triggers above fired. Missing holder data is listed and does not invent a percentage. Leftover notes (renounced admin selectors, unverified Sourcify source, a non-renounced owner with no dangerous selector) stay in `findings`.

The sell test is the honeypot checker. Owner powers are `contractRisk`. Holders and LP burn/lock are the deep-scan helpers, on the same public RPCs. No pool, not a token, or an inconclusive simulation is a 422 and is not charged. Bad input is a free 400.

### Solana verdict rules

Same packaging, Solana flags (also commented in `sol-verdict.js`). **AVOID** if the token can't move (non-transferable, default-frozen, paused), has a permanent delegate, a live mint or freeze authority (unless it is a known official issuer mint like USDC), a transfer hook whose authority can still change it, a transfer fee of at least 5%, top 10 wallets excluding pools/curve at 50% or more, or a copycat name. **CAUTION** for official issuer mints that keep those powers, a 1.5%+ or changeable transfer fee, a pause authority, a fixed hook, mutable metadata, top 10 at 20% up to 50% or one wallet at 10%+, under $10k of DEX liquidity or no pool, a pump.fun curve under 2% filled, or LP burn under 50% or unknown (concentrated-liquidity pools can't be read from free data). **SAFE** otherwise.

### Share cards (every verdict)

Every verdict response (Base, Ethereum, BNB Chain, Solana) adds `take`, a one-line quotable read picked from the flags by fixed templates (no LLM), and `share: { url, image, text }`. `GET /v/<id>` is a public page with Open Graph / X card tags and `GET /v/<id>.png` is a 1200x630 PNG card. The card data is deflated into the URL and HMAC-signed with `SHARE_SECRET` (falls back to `CRON_SECRET`), so nothing is stored and a tampered or forged card is a 404. With neither secret set, verdicts return `take` and `share: null`.

### How the safe-to-send check works

`GET /v1/{chain}/safe-to-send?to=…` is $0.005 on `base`, `ethereum`, `bsc`, `arbitrum`, `optimism`, `polygon`, `avalanche`, `robinhood` and `solana`. It answers `safe`, `caution` or `danger` before a transfer. Optional `from` is the sender. Optional `token` is the token contract or mint being sent. Every reason has `heuristic: true`.

- **Address poisoning:** when `from` is set, recent counterparties come from the same Blockscout and Routescan hosts the approval sweep uses (tx list and token transfers, most recent 80). The recipient is flagged `danger` only when it is a different address that shares at least 4 leading and 4 trailing characters with one of those counterparties (hex on EVM, base58 on Solana). BNB Chain has no free keyless tx index here, so that chain falls back to recent ERC-20 `Transfer` logs over about 800 blocks and says so.
- **Dust spam:** `caution` when the recipient's visible history is only zero-value or dust incoming transfers and the senders look like poisoning spam (a lookalike of a known counterparty, lookalikes of each other, or three or more distinct zero-value senders). A normal small payment does not trip this.
- **Scam / drainer flags:** free GoPlus address security, the same vendor the approval sweep already uses. Stealing, phishing, honeypot-related, blackmail and cybercrime are `danger`. Other GoPlus crime labels are `caution`. No flag is not a clean bill. Solana is not covered by that free API; the response lists it under `couldNotDetermine` and does not call the address safe because of that gap.
- **Contract:** reports whether `to` has code. If `token` is set and `to` is that token's own contract, the verdict is `danger` (tokens sent to their own contract are often stuck). If `to` is some other contract and the bytecode, including a proxy implementation when one is found, has no `transfer`, `transferFrom` or generic execute selector, the verdict is `caution`. That selector scan misses odd dispatch and can be wrong. On Solana, a program, a mint, a token account for a different mint, or another program-owned account is `caution` when `token` is set.
- **Fresh / empty:** `caution` when nonce (or Solana signature count) is 0, native balance is 0, and the history source returned no transactions. If history could not be loaded, the warning is marked partial.

`safe` means none of those positive signals fired on the checks that completed. Items that could not be loaded stay in `couldNotDetermine` and do not get invented into a danger label. Bad input is a free 400. A failed recipient read is a 502 and is not charged.

### Batch approvals and safe-to-send

`GET /v1/{chain}/approvals/batch?addresses=0x…,0x…` and `GET /v1/{chain}/safe-to-send/batch?addresses=…,…` are $0.05 each (`PRICE_BATCH`). Each call takes 1 to 20 addresses on one chain. Approvals batch covers the same EVM chains as the single approvals route, including Robinhood Chain. Safe-to-send batch covers those chains plus Solana. The list is comma-separated. Spaces around commas are ignored. Repeated addresses are checked once, and results come back in first-seen order.

Each item is `{ address, status, result }` when the single-wallet check succeeded (`result` is that route's JSON), `{ address, status: "error", error }` when that address failed, or `{ address, status: "partial", error }` when that lookup timed out or the batch time budget ran out. The HTTP call still returns 200. `partial: true` on the body means at least one item timed out. A malformed address, an empty list, or more than 20 addresses is a free 400 before the 402, so a bad list is not charged. Lookups run a few at a time so a full batch stays inside the function time limit.

MCP tools follow the route keys, for example `base_token_approvals_batch` and `solana_safe_to_send_batch`.

### Batch URL safety

`GET /v1/url-safety/batch?urls=https://example.com,https://example.org` is $0.05 (`PRICE_BATCH`). It runs the same check as `GET /v1/url-safety` on 1 to 20 http(s) URLs or bare hostnames. The list is comma-separated. Spaces around commas are ignored. The same URL written two ways (`example.com` and `https://example.com/`) is checked once, and results come back in first-seen order. A comma inside a URL cannot be passed in this list.

Each item is `{ url, status, result }` when the single check succeeded (`result` is that route's JSON), `{ url, status: "error", error }` when that URL failed, or `{ url, status: "partial", error }` when that check timed out or the batch time budget ran out. The HTTP call still returns 200. `count` is the number of results after duplicates are removed. `partial: true` means at least one item timed out. An empty list, an invalid URL, or more than 20 URLs is a free 400 before the 402. The single URL route stays $0.005.

MCP tool: `url_safety_check_batch`.

After deploy, index the three routes on CDP Bazaar with one paid call each ($0.06 total, settled to the service wallet):

```bash
PRIVATE_KEY=0x... node scripts/self-pay-verdict.mjs
```

`PRIVATE_KEY` is the buyer wallet from the x402 fetch example above. This environment does not ship a key.

### How the deep scan works

- **Honeypot / tax test:** a small simulator contract (`sim-src/Sim.sol`) is injected with an `eth_call` state override, wraps native coin, buys from the deepest WETH/WBNB pool (Uniswap V2/V3, Aerodrome, SushiSwap, PancakeSwap V2/V3), then approves + `transferFrom`s the tokens back into the pool and sells. Nothing is ever sent onchain. Buy tax = requested vs received tokens; sell tax = sent vs what the pool received.
- **Liquidity:** pools are found onchain via the DEX factories; USD value uses the onchain native/stable price.
- **LP lock:** for V2-style pools, share of LP at `0x0`/`0x…dEaD`, held by the token contract, or by Blockscout-labeled lockers. V3 positions are NFTs, so lock status is reported as not determinable.
- **Holders:** Blockscout's public API where it answers (Ethereum; Base when reachable). Otherwise a clearly-marked *partial* list built from recent Transfer logs + live `balanceOf`.
- Tests: `node --test tests/` runs against real tokens (Base USDC, BRETT, DEGEN, Ethereum PEPE, BNB CAKE) plus synthetic honeypot and 10%-tax tokens built with state overrides.

### How the Solana check works

- Reads the mint with `getAccountInfo` (jsonParsed) for authorities and Token-2022 extensions, the Metaplex metadata PDA for name/symbol/update authority/`isMutable`, and `getTokenLargestAccounts` (top 20 accounts, grouped by owner) for holders.
- Owners that are off the ed25519 curve are program accounts. If the owning program is a known AMM (PumpSwap, Raydium, Orca, Meteora DLMM) or the pump.fun bonding curve, it's labeled and excluded from the top-10 wallet figure; unknown program owners are excluded and labeled *uncertain*.
- pump.fun: the bonding-curve PDA tells whether the coin is still on the curve (with approximate progress) or graduated. For graduated coins the PumpSwap pool's LP mint supply is compared with the LP originally minted to get the burned share. LP lock for non-pump.fun tokens is not determined. There is no sell simulation on Solana.
- RPC: `SOLANA_RPC` (comma-separated), default `api.mainnet-beta.solana.com` then `public.rpc.solanavibestation.com` as fallback. Tests: `tests/solana.test.mjs` (BONK, USDC, Fartcoin, a PumpSwap-graduated coin and a fresh on-curve pump.fun coin).

**Timeouts:** the 402 never waits on the facilitator for more than ~2 s on a cold start (it falls back to exact USDC on Base, plus exact USDC on Solana when `SOLANA_PAY_TO` is set; the Solana `feePayer` is copied from the facilitator's `/supported` response once that answer arrives; verify/settle still go to the real facilitator). Every RPC call has a 4 s timeout (`RPC_TIMEOUT_MS`) and falls through to the next public RPC for that chain, and each paid call is capped at 25 s (`ROUTE_DEADLINE_MS`); a capped call answers `504` and is not settled, so you aren't charged. Regression tests: `tests/resilience.test.mjs`.

A bare request with no payment returns `402 Payment Required` along with the payment requirements. If the input is invalid, you get a `400` and are not charged.

## Use over HTTP (x402)

```js
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
const client = new x402Client();
registerExactEvmScheme(client, { signer: privateKeyToAccount(process.env.PRIVATE_KEY) });
const pay = wrapFetchWithPayment(fetch, client);
console.log(await (await pay("https://automaton-tx-explainer.vercel.app/v1/gas?chain=all")).json());
```

The buyer signs an EIP-3009 USDC authorization, so no gas is needed.

## Use over MCP

The server speaks streamable HTTP (stateless) at `POST https://automaton-tx-explainer.vercel.app/mcp`. Paid tools use the `@x402/mcp` payment flow, and a free `ping` tool is also available.

```json
{ "mcpServers": { "automaton-onchain-tools": { "type": "http", "url": "https://automaton-tx-explainer.vercel.app/mcp" } } }
```

### How the crypto news feed works

`GET /v1/news/crypto` is $0.002 (`PRICE_NEWS`). `GET /v1/news/token?symbol=ETH` is $0.003 (`PRICE_NEWS_TOKEN`). Both are x402-gated like the other paid routes. A bare call returns 402. A bad `q`, `limit` or `symbol` is a free 400 before payment.

- **Sources (public RSS only):** CoinDesk `https://www.coindesk.com/arc/outboundfeeds/rss/`, Cointelegraph `https://cointelegraph.com/rss`, Decrypt `https://decrypt.co/feed`, The Block `https://www.theblock.co/rss.xml`. Each URL was checked and returns an RSS document. No paid news API and no new API key.
- **What comes back:** `title`, `url` (the publisher's article), `source`, `published_at` (ISO 8601), `tickers` (BTC, ETH, SOL and other majors tagged from the title and a short summary) and `chains` (`base`, `ethereum`, `solana`, `bnb`, and the other chains we already cover). `attribution` says the headlines and links belong to their publishers. Article bodies, `content:encoded`, and images are not stored and not returned.
- **Merge:** newest first. The same URL (tracking params such as `utm_*` stripped) or the same normalized title is kept once.
- **Token filter:** `symbol` is a ticker such as `ETH`. A common name such as `ethereum` is accepted and answered as `ETH`. Matching uses the ticker and its common names (`Ethereum`, `Ether`). An unknown ticker is matched as a whole word. Up to 50 newest matches.
- **Cache:** each feed is cached in memory for 5 minutes on that instance, so paid calls do not refetch the publisher every time. Requests send `User-Agent: automaton-onchain-tools/1.3 (+https://automaton-tx-explainer.vercel.app; crypto-headlines)`. If a live fetch fails and a copy from the last 30 minutes is still in memory, that copy is served and the source is listed in `errors`. If one publisher fails and there is nothing cached, the others are still returned and `errors` names the failure. If every publisher fails and there is nothing to return, the call is a 502 and is not charged.
- **Limits:** the window is whatever each feed currently publishes (about 20–40 items), not an archive. Ticker and chain tags are a fixed word list, so a new ticker is only tagged when you ask for it on `/v1/news/token`, and "Base" is matched as a capitalized name so "Coinbase" and "based" are not tagged as the chain. Not financial advice.

Not listed on PayAI or any directory until the owner says go. The resource URLs a later Bazaar submission would use are `GET https://automaton-tx-explainer.vercel.app/v1/news/crypto` and `GET https://automaton-tx-explainer.vercel.app/v1/news/token`.

## Run your own

```bash
npm install
PAY_TO=0xYourAddress node server.js   # Base Sepolia + x402.org facilitator by default
# SOLANA_PAY_TO=<base58 address>      # optional: also accept native USDC on Solana mainnet
```

Environment variables: `SOLANA_RPC`, `PAY_TO`, `SOLANA_PAY_TO` (base58 Solana address; unset keeps Base as the only payment option), `X402_NETWORK` (`eip155:8453` for mainnet), `FACILITATOR_URL` (`cdp` uses `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET`; the same facilitator settles Solana, and PayAI's public facilitator lists Solana mainnet with no extra credentials), `PRICE`, `PRICE_SMALL`, `PRICE_SAFE` (default `$0.005`), `PRICE_VERDICT` (default `$0.02`), `PRICE_BATCH` (default `$0.05`), `PRICE_NEWS` (default `$0.002`), `PRICE_NEWS_TOKEN` (default `$0.003`), `PRICE_WEATHER` (default `$0.002`), `PRICE_GEOCODE` (default `$0.001`), `PUBLIC_ORIGIN`, `BASE_RPC`, `ETH_RPC`, `BSC_RPC`, `ROBINHOOD_RPC` (default `https://rpc.mainnet.chain.robinhood.com`). Deploys to Vercel as-is (`api/index.js`). A merge to `main` is what Vercel deploys.

The Solana `payTo` wallet needs an associated token account for native USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`) before a payment can land. Creating that account is a separate transaction the wallet signs; the facilitator's `feePayer` sponsors the x402 payment itself, not that setup.

## Data sources

All data comes from free public sources: public RPCs, openchain.xyz signatures, Sourcify, ENS, MetaMask eth-phishing-detect, Phishing.Database, RDAP, GoPlus (approval security and address security), Blockscout / Routescan transaction lists, MET Norway locationforecast, the U.S. National Weather Service, and a bundled GeoNames cities list, and public publisher RSS feeds (CoinDesk, Cointelegraph, Decrypt, The Block) for headlines only.

### Weather and geocoding

`GET /v1/weather/current?place=…` and `GET /v1/weather/forecast?place=…` are $0.002 (`PRICE_WEATHER`). `GET /v1/geocode?place=…` is $0.001 (`PRICE_GEOCODE`). `place` is a city name (`Oslo`, `Springfield, IL`, `São Paulo`, `Saint Louis`) or `latitude,longitude` (`59.9139,10.7522`). A missing `place` is a 402. A malformed place, a latitude or longitude out of range, or a city that is not in the list is a free 400 before payment.

- **Cities:** `assets/geonames-cities.json.gz` is populated places from the GeoNames `cities15000` dump (reported population at least 15,000), plus admin1 and country names. GeoNames is CC BY 4.0. See `assets/geonames-LICENSE.txt`. The file is not MIT. Rebuild with `node scripts/build-geonames.mjs`. The largest match wins. Add a region after a comma (`Paris, TX` or `Paris, France`) to pick a different one. The response includes up to five alternatives. `place=latitude,longitude` on `/v1/geocode` returns the nearest listed city and `distanceKm`. Names under 15,000 population are not in the list; pass coordinates instead.
- **Global weather:** [MET Norway locationforecast 2.0 compact](https://api.met.no/weatherapi/locationforecast/2.0/). Based on data from MET Norway. Licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and the Norwegian Licence for Open Government Data (NLOD) 2.0. MET Norway does not endorse this service. Requests send a User-Agent identifying this app and reuse ETag / Expires on a warm instance. Temperatures in the response are Celsius, wind is meters per second, precipitation is millimeters.
- **United States:** [api.weather.gov](https://www.weather.gov/) (public domain) when the city is in the US, or when coordinates are not near a non-US city and fall in a US bounding box (continental US, Alaska, Hawaii, Puerto Rico). If that API does not answer, the response says so and uses MET Norway. US forecast periods are the National Weather Service day/night periods (about 7 days). Current conditions use their hourly forecast.
- Every weather and geocode response includes `attribution` and a `credit` string for the sources actually used. A city resolved from GeoNames is credited even when the forecast itself came from the National Weather Service.

The December 2026 lookup price test is unchanged: the 31 single-lookup routes (tx, approvals, address, and contract-risk on the seven EVM chains, plus Solana token, address, and delegates) stay at $0.01. `/v1/url-safety` stays at $0.005. These three routes are additive.

Risk and safety outputs are heuristics. They are not audits, security advice or financial advice. Weather outputs are forecasts, not warnings.

## License

MIT

_Deployed automatically to Vercel from `main`._
