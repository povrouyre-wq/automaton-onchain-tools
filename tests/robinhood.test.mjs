// Robinhood Chain (chain id 4663): registry, paid routes, honest miss when a sell cannot be simulated, live reads.
import test from "node:test"; import assert from "node:assert/strict";
import net from "node:net";
const sockets = new Set(); const hang = net.createServer(x => { sockets.add(x); x.on("error", () => {}); }); await new Promise(r => hang.listen(0, "127.0.0.1", r)); hang.unref();
Object.assign(process.env, { NO_LISTEN: "1", FACILITATOR_URL: `http://127.0.0.1:${hang.address().port}`, X402_NETWORK: "eip155:8453" });
const { default: app } = await import("../server.js");
const { CHAINS, CORE_CHAINS, LOOKUP_ONLY_CHAINS, contractRisk, inspect } = await import("../lib.js");
const { honeypotCheck } = await import("../honeypot.js");
const { scoreTokenVerdict, tokenVerdict } = await import("../verdict.js");
const { impersonation } = await import("../impersonation.js");
const { findPools } = await import("../deepscan.js");
const srv = app.listen(0); await new Promise(r => srv.once("listening", r)); srv.unref();
const BASE = `http://127.0.0.1:${srv.address().port}`;
test.after(() => { srv.close(); for (const x of sockets) x.destroy(); hang.close(); });

const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const SHRUB = "0x5d9144d2d017386519a7134Fcc7f1E4bA22f920c"; // Uniswap V2 WETH pool, GeckoTerminal
const NVDA = "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC"; // NVIDIA stock token, Uniswap V3 WETH pool
const FAKE = "0x1234567890abcdef1234567890abcdef12345678";

test("robinhood is an EVM chain in the registry, not a core or lookup-only chain", () => {
  const C = CHAINS.robinhood;
  assert.equal(C.chainId, 4663);
  assert.equal(C.native, "ETH");
  assert.equal(C.name, "Robinhood Chain");
  assert.equal(C.copycat, true);
  assert.match(C.blockscout, /^https:\/\/robinhoodchain\.blockscout\.com$/);
  assert.ok(!CORE_CHAINS.includes("robinhood"));
  assert.ok(!LOOKUP_ONLY_CHAINS.includes("robinhood"));
  assert.deepEqual(LOOKUP_ONLY_CHAINS, ["arbitrum", "optimism", "polygon", "avalanche"]);
  assert.equal(C.tokens.WETH[0], WETH);
  assert.equal(C.tokens.USDG[0], USDG);
  assert.equal(C.tokens.USDG[1], 6);
});

test("copycat: official WETH and USDG are clean, a fake USDG is flagged", () => {
  assert.equal(impersonation("robinhood", WETH, { symbol: "WETH", name: "WETH" }), null);
  assert.equal(impersonation("robinhood", USDG, { symbol: "USDG", name: "Global Dollar" }), null);
  assert.equal(impersonation("robinhood", FAKE, { symbol: "USDG", name: "Global Dollar" }).copies, "USDG");
  assert.equal(impersonation("robinhood", FAKE, { symbol: "WETH" }).copies, "WETH");
  assert.equal(impersonation("base", FAKE, { symbol: "USDG" }), null);
});

test("a missing sell simulation is CAUTION and is not described as a successful sell", () => {
  const scored = scoreTokenVerdict({ sellable: null, buyTaxPct: null, sellTaxPct: null, ownerRenounced: true, isProxy: false, canMint: false, canPause: false, canBlacklist: false, canChangeFees: false, lpBurnedOrLockedPct: 100, top10HolderPct: 5, copycatName: false, simNote: "Sell simulation was not run (no V2/V3 pool), so this cannot be called safe." });
  assert.equal(scored.verdict, "CAUTION");
  assert.notEqual(scored.verdict, "SAFE");
  assert.ok(scored.findings.some(f => /not run/i.test(f.note)));
  assert.ok(!scored.findings.some(f => /both worked/i.test(f.note)));
});

test("402 for robinhood token-check routes at the same prices, listed in openapi, llms.txt, x402 and /check", async () => {
  const prices = { verdict: "20000", honeypot: "10000", "contract-risk": "10000", address: "10000", tx: "10000", approvals: "10000", "safe-to-send": "5000" };
  for (const [path, amount] of Object.entries(prices)) {
    const r = await fetch(`${BASE}/v1/robinhood/${path}`);
    assert.equal(r.status, 402, path);
    const req = JSON.parse(Buffer.from(r.headers.get("payment-required"), "base64").toString());
    assert.equal(req.accepts[0].amount, amount, path);
    assert.equal(req.accepts[0].network, "eip155:8453");
    assert.match(req.resource.description, /^Use when: /);
    assert.ok(req.resource.description.length <= 500, `${path} ${req.resource.description.length}`);
  }
  assert.equal((await fetch(`${BASE}/v1/robinhood/verdict?token=0x123`)).status, 400);
  assert.equal((await fetch(`${BASE}/v1/robinhood/honeypot?token=0x123`)).headers.get("payment-required"), null);
  const o = await (await fetch(BASE + "/openapi.json")).json();
  assert.equal(o.info.version, "1.22.0");
  for (const p of ["/v1/robinhood/verdict", "/v1/robinhood/honeypot", "/v1/robinhood/contract-risk", "/v1/robinhood/address", "/v1/robinhood/safe-to-send"]) assert.ok(o.paths[p], p);
  assert.equal(o.paths["/v1/robinhood/verdict"].get["x-payment-info"].price.amount, "0.02");
  assert.equal(o.paths["/v1/robinhood/honeypot"].get["x-payment-info"].price.amount, "0.01");
  assert.match(o.paths["/v1/token/deep-scan"].get.parameters.find(p => p.name === "chain").schema.pattern, /robinhood/);
  assert.match(o.paths["/v1/token-report"].get.parameters.find(p => p.name === "chain").schema.pattern, /robinhood/);
  const w = await (await fetch(BASE + "/.well-known/x402")).json();
  for (const p of ["/v1/robinhood/verdict", "/v1/robinhood/honeypot", "/v1/robinhood/contract-risk", "/v1/robinhood/approvals/batch", "/v1/robinhood/safe-to-send/batch"]) assert.ok(w.resources.some(u => u.endsWith(p)), p);
  const llms = await (await fetch(BASE + "/llms.txt")).text();
  assert.match(llms, /\/v1\/robinhood\/verdict\?token=<token>/);
  assert.match(llms, /\/v1\/robinhood\/honeypot\?token=<token>/);
  const html = await (await fetch(BASE + "/check")).text();
  assert.match(html, /value="robinhood">Robinhood Chain/);
  const home = await (await fetch(BASE + "/", { headers: { accept: "text/html" } })).text();
  assert.match(home, /Robinhood/);
});

test("live: WETH contract-risk, SHRUB pool + honeypot, SHRUB and NVDA verdicts", { timeout: 180000 }, async () => {
  const risk = await contractRisk("robinhood", WETH);
  assert.equal(risk.chainId, 4663);
  assert.equal(risk.isContract, true);
  assert.equal(risk.copycat.flagged, false);
  assert.ok(risk.sourcify?.contract?.verified !== false, JSON.stringify(risk.sourcify));
  const info = await inspect("robinhood", WETH);
  assert.equal(info.erc20.symbol, "WETH");
  assert.equal(info.copycat.flagged, false);

  const pools = await findPools("robinhood", SHRUB);
  const v2 = pools.filter(p => p.kind === "v2" && p.quoteBal > 0n);
  assert.ok(v2.length >= 1, "SHRUB has a simulatable WETH pool");
  const hp = await honeypotCheck("robinhood", SHRUB);
  console.log("  SHRUB honeypot:", hp.summary);
  assert.equal(hp.chainId, 4663);
  if (hp.sellable === true) { assert.ok(hp.buyTaxPct < 5 && hp.sellTaxPct < 5); assert.notEqual(hp.verdict, "not simulated"); }
  else if (hp.sellable === false) assert.equal(hp.verdict, "honeypot");
  else { assert.equal(hp.sellable, null); assert.equal(hp.verdict, "not simulated"); assert.match(hp.summary, /not a sellable or safe/i); assert.notEqual(hp.verdict, "sellable"); }

  const shrub = await tokenVerdict("robinhood", SHRUB);
  console.log("  SHRUB verdict:", shrub.summary);
  console.log("  SHRUB flags:", JSON.stringify(shrub.flags));
  console.log("  SHRUB couldNot:", shrub.couldNotDetermine);
  assert.equal(shrub.chain, "robinhood");
  assert.equal(shrub.token.symbol, "SHRUB");
  assert.ok(["SAFE", "CAUTION", "AVOID"].includes(shrub.verdict));
  if (shrub.flags.sellable !== true) { assert.equal(shrub.verdict, "CAUTION"); assert.notEqual(shrub.verdict, "SAFE"); }
  assert.ok(shrub.flags.top10HolderPct == null || (shrub.flags.top10HolderPct >= 0 && shrub.flags.top10HolderPct <= 100));

  const nvda = await tokenVerdict("robinhood", NVDA);
  console.log("  NVDA verdict:", nvda.summary);
  console.log("  NVDA flags:", JSON.stringify(nvda.flags));
  console.log("  NVDA holders:", nvda.coverage?.holderSource, "partial", nvda.coverage?.holdersPartial);
  assert.equal(nvda.token.symbol, "NVDA");
  assert.equal(nvda.flags.copycatName, false);
  assert.ok(["SAFE", "CAUTION", "AVOID"].includes(nvda.verdict));
  if (nvda.flags.sellable == null) assert.notEqual(nvda.verdict, "SAFE");
});
