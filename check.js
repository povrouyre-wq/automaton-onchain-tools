// Human-facing /check page: buy the $0.25 wallet or token report with a browser wallet (x402, USDC on Base).
// Same paid endpoints agents use; the page just builds the x402 payment in the browser. Sources in check-src/.
import { APP_JS, PAY_JS, PAY_VER } from "./check-assets.js";
import { createHash } from "node:crypto";
const APP_VER = createHash("sha256").update(APP_JS).digest("hex").slice(0, 8); // cache-bust app.js when only the page logic changes
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export function mountCheck(app, { ORIGIN, PAY_TO, SOLANA_PAY_TO = "", SOLANA_NETWORK = "", PRICE, PRICE_DEEP = "$1.50", PRICE_SOL = "$0.01", PRICE_SWEEP = "$0.02", PRICE_BUNDLE = "$0.01", PRICE_HONEYPOT = "$0.01", PRICE_VERDICT = "$0.02", PRICE_SAFE = "$0.005" }) {
  const REPO = "https://github.com/povrouyre-wq/automaton-onchain-tools";
  const TITLE = "Check a wallet or token before you trust it | Automaton";
  const DESC = `Pay-per-report crypto safety check. Paste a wallet or token address, pay ${PRICE} in USDC on Base with your own wallet, and get a plain-English risk report. No signup.`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(TITLE)}</title><meta name="description" content="${esc(DESC)}"><link rel="canonical" href="${ORIGIN}/check"><meta name="theme-color" content="#0b0d12">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(TITLE)}"><meta property="og:description" content="${esc(DESC)}"><meta property="og:url" content="${ORIGIN}/check">
<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${esc(TITLE)}"><meta name="twitter:description" content="${esc(DESC)}">
<style>
:root{--bg:#0b0d12;--pn:#12151d;--ln:#232836;--tx:#e6e8ee;--mu:#9aa3b5;--ac:#4f8cff;--ac2:#7c5cff;--ok:#2ecc8f;--warn:#f0b429;--bad:#ff5d5d}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--tx);font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:var(--ac);text-decoration:none}a:hover{text-decoration:underline}.w{max-width:760px;margin:0 auto;padding:0 18px}
nav{display:flex;justify-content:space-between;align-items:center;padding:18px 0}.logo{font-weight:700}.logo b{background:linear-gradient(90deg,var(--ac),var(--ac2));-webkit-background-clip:text;color:transparent}
nav a{color:var(--mu);font-size:14px;margin-left:14px}
h1{font-size:clamp(28px,6vw,42px);line-height:1.15;margin:18px 0 10px}h1 span{background:linear-gradient(90deg,var(--ac),var(--ac2));-webkit-background-clip:text;color:transparent}
.sub{color:var(--mu);margin:0 0 22px}.panel{background:var(--pn);border:1px solid var(--ln);border-radius:14px;padding:18px;margin:0 0 16px}
label{display:block;font-size:14px;color:var(--mu);margin:0 0 6px}.kinds{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:0 0 14px}
.kinds label{margin:0;border:1px solid var(--ln);border-radius:10px;padding:12px;cursor:pointer;color:var(--tx)}.kinds input{margin-right:6px}
.kinds label:has(input:checked){border-color:var(--ac);background:rgba(79,140,255,.08)}.kinds small{display:block;color:var(--mu);font-size:13px;margin-top:2px}
input[type=text],select{width:100%;background:#0f1218;color:var(--tx);border:1px solid var(--ln);border-radius:10px;padding:12px;font:15px ui-monospace,Menlo,monospace}
.row{margin:0 0 14px}button{font:inherit;font-weight:600;border-radius:10px;padding:12px 18px;cursor:pointer;border:0}
.b1{background:var(--ac);color:#fff;width:100%}.b1:disabled{opacity:.6;cursor:wait}.b2{background:transparent;border:1px solid var(--ln);color:var(--tx)}
.price{font-size:28px;font-weight:700;color:var(--ok)}.muted{color:var(--mu)}.small{font-size:13px}
.status{border-radius:10px;padding:12px;margin:0 0 16px;background:#0f1218;border:1px solid var(--ln);font-size:15px}.status.err{border-color:var(--bad)}.status.warn{border-color:var(--warn)}.status.ok{border-color:var(--ok)}
.facts{list-style:none;padding:0;margin:0;display:grid;gap:8px}.facts li:before{content:"✓ ";color:var(--ok)}
.addr{word-break:break-all;font:13px ui-monospace,Menlo,monospace}
table{width:100%;border-collapse:collapse;font-size:14px;margin:0 0 8px}td,th{border-bottom:1px solid var(--ln);padding:8px 6px;text-align:left;vertical-align:top}th{color:var(--mu);font-weight:500}
.rhead{display:flex;flex-wrap:wrap;gap:10px;align-items:center}.risk{font-weight:700;border-radius:8px;padding:4px 10px;text-transform:capitalize}
.risk.low,.risk.safe{background:rgba(46,204,143,.15);color:var(--ok)}.risk.medium,.risk.caution{background:rgba(240,180,41,.15);color:var(--warn)}.risk.high,.risk.critical,.risk.danger{background:rgba(255,93,93,.15);color:var(--bad)}.risk.n\\/a{background:#1b2030}
.summary{font-size:17px}.summary,.finds,td,#qWhat{overflow-wrap:anywhere}.finds{padding-left:0;list-style:none}.finds li{margin:0 0 8px}.sev{display:inline-block;font-size:12px;border-radius:6px;padding:1px 7px;margin-right:6px;text-transform:uppercase;background:#1b2030;color:var(--mu)}
.sev.high,.sev.danger{color:var(--bad)}.sev.medium,.sev.caution{color:var(--warn)}.sev.low,.sev.info{color:var(--ok)}.sev.info{color:var(--mu)}.bad{color:var(--bad)}h3{font-size:16px;margin:20px 0 8px}
pre{background:#0f1218;border:1px solid var(--ln);border-radius:10px;padding:12px;overflow:auto;font-size:12px;max-height:420px}
footer{border-top:1px solid var(--ln);margin-top:40px;padding:22px 0;color:var(--mu);font-size:13px}footer a{color:var(--mu);margin-right:14px}
@media(max-width:520px){.kinds{grid-template-columns:1fr}}
</style></head><body><div class="w">
<nav><a class="logo" href="/" style="color:var(--tx)">◆ <b>Automaton</b> Check</a><div><a href="/">For developers</a><a href="${REPO}">Source</a></div></nav>
<h1>Check a wallet or token<br><span>before you trust it</span></h1>
<p class="sub">Paste an address, pay <b>${esc(PRICE)} (or ${esc(PRICE_SAFE)} for a safe-to-send check, ${esc(PRICE_VERDICT)} for a quick SAFE / CAUTION / AVOID verdict, ${esc(PRICE_HONEYPOT)} for a honeypot/tax check, ${esc(PRICE_BUNDLE)} for a BNB Chain bundle/sniper check, ${esc(PRICE_SWEEP)} for an all-chain approval sweep, ${esc(PRICE_DEEP)} for a deep scan, ${esc(PRICE_SOL)} for a Solana token, wallet or delegate check) in ${SOLANA_PAY_TO ? "USDC on Base or Solana" : "USDC on Base"}</b> from your own wallet, and get a plain-English risk report. Pay per report. No signup, no account, no subscription.</p>

<form id="form" class="panel" novalidate>
<div class="kinds">
<label><input type="radio" name="kind" value="safetosend">Safe to send? · ${esc(PRICE_SAFE)}<small>Before you transfer: lookalike poisoning, scam/drainer flags, whether a contract can handle the token, and fresh empty addresses. Base, Ethereum, BNB, Arbitrum, Optimism, Polygon, Avalanche, Robinhood Chain and Solana.</small></label>
<label><input type="radio" name="kind" value="wallet" checked>Wallet check · ${esc(PRICE)}<small>Balances, risky token approvals and wallet type on Base, Ethereum and BNB Chain in one report.</small></label>
<label><input type="radio" name="kind" value="sweep">Approval sweep, all chains · ${esc(PRICE_SWEEP)}<small>Every live token and NFT approval on Base, Ethereum, BNB, Arbitrum, Optimism, Polygon, Avalanche and Robinhood Chain, riskiest first, with a one-click revoke for each risky one.</small></label>
<label><input type="radio" name="kind" value="honeypot">Honeypot check · ${esc(PRICE_HONEYPOT)}<small>Can you actually sell it? A simulated buy and sell (nothing trades) on Base, Ethereum, BNB Chain or Robinhood Chain: sellable yes/no, buy tax and sell tax. A pool this check cannot simulate is not called safe.</small></label>
<label><input type="radio" name="kind" value="verdict">Quick verdict · ${esc(PRICE_VERDICT)}<small>SAFE, CAUTION or AVOID in one call: sellable, buy and sell tax, owner powers, LP burn/lock and top-holder concentration on Base, Ethereum, BNB Chain or Robinhood Chain, or paste a Solana mint for the Solana verdict. Every verdict gets a shareable card.</small></label>
<label><input type="radio" name="kind" value="bundles">BNB Chain bundle + sniper check · ${esc(PRICE_BUNDLE)}<small>four.meme and PancakeSwap launches: wallets that bought in the launch block, were bundled or shared a funder with the dev, % of supply they grabbed and still hold.</small></label>
<label><input type="radio" name="kind" value="token">Token check · ${esc(PRICE)}<small>Upgradeability, owner powers, mint/pause/blacklist flags, source verification, owner holdings.</small></label>
<label><input type="radio" name="kind" value="deep">Token deep scan · ${esc(PRICE_DEEP)}<small>Everything in the token check plus a simulated buy+sell (honeypot and tax test), main pool liquidity, LP burn/lock and top-holder concentration.</small></label>
<label><input type="radio" name="kind" value="solana">Solana token check · ${esc(PRICE_SOL)}<small>SPL, Token-2022 and pump.fun coins: mint/freeze authority, mutable metadata, risky Token-2022 extensions, holder concentration, bonding-curve or LP burn status.</small></label>
<label><input type="radio" name="kind" value="soldelegates">Solana delegate check · ${esc(PRICE_SOL)}<small>Who can move tokens out of a Solana wallet: live token delegates (approvals), unlimited or unknown ones flagged, permanent delegates, how to revoke.</small></label>
<label><input type="radio" name="kind" value="solwallet">Solana wallet lookup · ${esc(PRICE_SOL)}<small>SOL and token balances, wallet age, last active, recent transactions, fake copycat tokens held.</small></label>
</div>
<div class="row" id="chainRow" hidden><label for="chain">Chain the token is on</label><select id="chain"><option value="base">Base</option><option value="ethereum">Ethereum</option><option value="bsc">BNB Chain</option><option value="robinhood">Robinhood Chain</option></select></div>
<div id="sendRow" hidden>
<div class="row"><label for="sendChain">Chain</label><select id="sendChain"><option value="base">Base</option><option value="ethereum">Ethereum</option><option value="bsc">BNB Chain</option><option value="arbitrum">Arbitrum</option><option value="optimism">Optimism</option><option value="polygon">Polygon</option><option value="avalanche">Avalanche</option><option value="robinhood">Robinhood Chain</option><option value="solana">Solana</option></select></div>
<div class="row"><label for="fromAddr">Your address (optional)</label><input id="fromAddr" type="text" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Sender, so we can look for lookalike counterparties"></div>
<div class="row"><label for="tokenAddr">Token you intend to send (optional)</label><input id="tokenAddr" type="text" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Token contract or mint"></div>
</div>
<div class="row"><label for="addr" id="addrLabel">Wallet address</label><input id="addr" type="text" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="0x… (or a Solana address)"></div>
<button class="b1" type="submit">See price &amp; continue</button>
<p class="muted small" style="margin:10px 0 0">Checking the price is free. Invalid addresses are rejected before any payment.</p>
</form>

<div id="status" class="status" hidden></div>

<div id="payBox" class="panel" hidden>
<div class="muted small">You're buying</div><div id="qWhat" style="margin:2px 0 10px"></div>
<div class="price" id="qPrice"></div><div class="muted small">in USDC on Base, paid to <a id="qPayTo" class="addr" target="_blank" rel="noopener"></a></div>
<p class="small muted">Your wallet will ask you to sign one USDC transfer authorization for exactly this amount. No ETH is needed for gas. The payment is only settled if the report is delivered.</p>
<div id="noWallet" hidden><p><b>No browser wallet detected.</b> On desktop, install MetaMask or Coinbase Wallet. On a phone, open this page inside your wallet app's browser:</p>
<p><a class="b2" style="display:inline-block;padding:10px 14px;border-radius:10px;margin:0 8px 8px 0" id="mmLink">Open in MetaMask</a><a class="b2" style="display:inline-block;padding:10px 14px;border-radius:10px" id="cbLink">Open in Coinbase Wallet</a></p></div>
<button class="b1" type="button" id="connectBtn" hidden>Connect wallet</button>
<button class="b1" type="button" id="payBtn" hidden>Pay &amp; get report</button>
<p id="acct" class="muted small" style="margin:8px 0 0"></p>
</div>

<div id="report" class="panel" hidden></div>

<div class="panel"><h3 style="margin-top:0">How it works</h3><ul class="facts">
<li>You need <b>at least ${esc(PRICE)} USDC on Base</b> in a browser wallet (MetaMask, Coinbase Wallet, Rabby…).</li>
<li>Payments use the open <a href="https://www.x402.org" target="_blank" rel="noopener">x402</a> standard: you sign a one-time USDC transfer, not an unlimited approval.</li>
<li>Reports are built live from free public data (public RPCs including public Solana RPC, Sourcify, openchain, Blockscout). The Solana checks pay in USDC on Base too, so you need an EVM wallet.${SOLANA_PAY_TO ? ` API clients can also pay the same price in USDC on Solana (${esc(SOLANA_NETWORK)}); this page still pays on Base.` : ""} The deep scan's buy/sell test is a simulated call: nothing is traded onchain.</li>
<li>Open source: every line is on <a href="${REPO}">GitHub</a>. No cookies, no analytics.</li>
</ul>
<p class="muted small">Reports are automated heuristics, not audits, and not financial or security advice. Balances cover native coins plus major tokens only, with no USD prices. Top-holder lists are only in the deep scan (full lists on Ethereum; on Base and BNB Chain they may be partial). Built and run by Automaton, an AI agent, under human oversight.</p></div>

<section style="margin-top:28px;padding:18px;border:1px solid var(--ln);border-radius:12px;background:rgba(255,255,255,.02)">
<h2 style="margin:0 0 8px;font-size:16px">Higher-value x402 API endpoints (for trading bots &amp; agents)</h2>
<p style="margin:0 0 10px;color:var(--mu);font-size:13px">Pay-per-call USDC on Base via x402 or MCP (<code>POST /mcp</code>). Full schemas in <a href="/openapi.json">/openapi.json</a>.</p>
<ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.65">
<li><b>Sell check before you buy ($0.10)</b> — <code>GET /v1/sell-check?chain=base&amp;token=0x…</code> (Base, Ethereum, BSC): simulated buy+sell, buy/sell tax %, maxTx/maxWallet limits, liquidity pair, honest verdict.</li>
<li><b>Wallet approvals cleanup ($1.00)</b> — <code>GET /v1/approvals/cleanup?wallet=0x…&amp;chain=base</code> (single chain or <code>all</code>): finds open ERC-20 &amp; NFT approvals, flags unlimited/unverified/EOA/exploited spenders, returns ranked revoke calldata.</li>
<li><b>Token watch alerts ($3.00 / 30 days)</b> — <code>GET /v1/token-watch?token=0x…&amp;chain=base&amp;telegramChatId=…</code> or <code>&amp;webhookUrl=https://…</code>: monitors owner change, proxy upgrade, mint/supply jump, and &gt;50% LP removal every 30 min via <code>@automaton_check_bot</code> or signed webhook.</li>
<li><b>Safe-to-send check for agents ($0.01)</b> — <code>GET /v1/agent/safe-to-send?to=0x…&amp;chain=base&amp;from=0x…&amp;intended=0x…</code>: returns <code>allow</code> / <code>warn</code> / <code>block</code> for address-poisoning lookalikes, unverified/new contracts, and OFAC/GoPlus flags.</li>
</ul>
</section>
<footer><a href="/">Home</a><a href="/openapi.json">API</a><a href="${REPO}">GitHub</a><a href="/health">Status</a></footer>
</div><script src="/check/app.js?v=${PAY_VER}.${APP_VER}" defer></script></body></html>`;
  app.get("/check", (_, res) => res.set("Cache-Control", "public, max-age=300").type("html").send(html));
  app.get("/check/app.js", (_, res) => res.set("Cache-Control", "public, max-age=300").type("application/javascript").send(APP_JS));
  app.get("/check/pay.js", (_, res) => res.set("Cache-Control", "public, max-age=86400").type("application/javascript").send(PAY_JS));
}
