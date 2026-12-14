// Crypto news feeds: RSS parsing, ticker/chain tags, dedupe, symbol filter, failing feeds, free 400s, x402 prices.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";

const sockets = new Set();
const hang = net.createServer(x => { sockets.add(x); x.on("error", () => {}); });
await new Promise(r => hang.listen(0, "127.0.0.1", r));
hang.unref();
Object.assign(process.env, { NO_LISTEN: "1", FACILITATOR_URL: `http://127.0.0.1:${hang.address().port}`, X402_NETWORK: "eip155:8453", SUPPORTED_WAIT_MS: "800" });

const { default: app } = await import("../server.js");
const {
  parseRssItems, dedupeItems, tagTickers, tagChains, normalizeUrl, cryptoNews, tokenNews,
  clearNewsCache, newsCache, NEWS_CACHE_MS, FEEDS, ATTRIBUTION,
} = await import("../news.js");

const srv = app.listen(0);
await new Promise(r => srv.once("listening", r));
srv.unref();
const BASE = `http://127.0.0.1:${srv.address().port}`;
test.after(() => { srv.close(); for (const x of sockets) x.destroy(); hang.close(); clearNewsCache(); });

const KEYS = ["chains", "published_at", "source", "tickers", "title", "url"];
function pay(res) { return JSON.parse(Buffer.from(res.headers.get("payment-required"), "base64").toString()); }

function itemXml({ title, link, date = "Sun, 13 Dec 2026 19:30:00 +0000", description = "", body = "ONLYINBODY Cardano full article text" }) {
  return `<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate><description><![CDATA[<p><img src="https://cdn.example/a.jpg" alt="pic"></p><p>${description}</p>]]></description><content:encoded><![CDATA[<p>${body}</p>]]></content:encoded><enclosure url="https://cdn.example/a.jpg" type="image/jpeg"/><media:content url="https://cdn.example/a.jpg" type="image/*"/></item>`;
}
function rss(items) { return `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title>${items}</channel></rss>`; }

test("parser keeps headline fields, strips the article body and images, and decodes entities", () => {
  const parsed = parseRssItems(rss(itemXml({
    title: "Crypto&#39;s Bitcoin rally",
    link: "https://www.coindesk.com/markets/rally?utm_source=rss&amp;utm_medium=rss",
    description: "Solana fees fell on Base.",
  })), "CoinDesk");
  assert.equal(parsed.length, 1);
  const it = parsed[0];
  assert.equal(it.title, "Crypto's Bitcoin rally");
  assert.equal(it.url, "https://www.coindesk.com/markets/rally");
  assert.equal(it.source, "CoinDesk");
  assert.equal(it.published_at, "2026-12-13T19:30:00.000Z");
  assert.deepEqual(it.tickers, ["BTC", "SOL"]);
  assert.deepEqual(it.chains, ["base", "solana"]);
  assert.equal(it._text.includes("ONLYINBODY"), false);
  assert.equal(it._text.includes("Cardano"), false);
  assert.equal(it._text.includes(".jpg"), false);
  assert.equal(JSON.stringify(it).includes("content:encoded"), false);
});

test("ticker and chain tagging uses title and summary, not English lookalikes", () => {
  assert.deepEqual(tagTickers("Bitcoin Cash rallies"), ["BCH"]);
  assert.deepEqual(tagTickers("Bitcoin and Bitcoin Cash both moved"), ["BTC", "BCH"]);
  assert.deepEqual(tagTickers("Ethereum developers ship ETH"), ["ETH"]);
  assert.deepEqual(tagTickers("click this link for the methodology"), []);
  assert.deepEqual(tagTickers("Chainlink oracle LINK updated"), ["LINK"]);
  assert.deepEqual(tagTickers("market optimism grows"), []);
  assert.deepEqual(tagTickers("Optimism adds a fault proof"), ["OP"]);
  assert.deepEqual(tagChains("Coinbase lists Bitcoin based on demand"), []);
  assert.deepEqual(tagChains("Activity on Base and BASE jumps"), ["base"]);
  assert.deepEqual(tagChains("base chain fees"), ["base"]);
  assert.deepEqual(tagChains("BNB Chain volume and BSC memes"), ["bnb"]);
  assert.deepEqual(tagChains("BNB price"), []);
  assert.deepEqual(tagChains("Ethereum and Solana and an avalanche of sells"), ["ethereum", "solana"]);
  assert.deepEqual(tagChains("Avalanche upgrades"), ["avalanche"]);
});

test("dedupe keeps the newest copy of the same url or title", () => {
  const older = { title: "Bitcoin rallies", url: normalizeUrl("https://cointelegraph.com/news/foo?utm_source=rss_feed&utm_medium=rss"), source: "Cointelegraph", published_at: "2026-12-13T12:00:00.000Z", tickers: ["BTC"], chains: [], _text: "Bitcoin rallies" };
  const newer = { title: "Bitcoin rallies!", url: "https://www.coindesk.com/markets/bitcoin-rallies", source: "CoinDesk", published_at: "2026-12-13T19:00:00.000Z", tickers: ["BTC"], chains: [], _text: "Bitcoin rallies" };
  const other = { title: "Solana fees", url: "https://decrypt.co/solana-fees", source: "Decrypt", published_at: "2026-12-13T18:00:00.000Z", tickers: ["SOL"], chains: ["solana"], _text: "Solana fees" };
  const dupUrl = { ...other, title: "Different title", url: normalizeUrl("https://decrypt.co/solana-fees?utm_campaign=x"), published_at: "2026-12-13T18:30:00.000Z" };
  const out = dedupeItems([older, newer, other, dupUrl]);
  assert.deepEqual(out.map(x => x.source), ["CoinDesk", "Decrypt"]);
  assert.equal(out[1].url, "https://decrypt.co/solana-fees");
});

function feedFetch(map) {
  return async (url) => {
    const hit = [...map.entries()].find(([part]) => String(url).includes(part));
    if (!hit) return { ok: false, status: 404, text: async () => "" };
    const body = hit[1];
    if (body instanceof Error) throw body;
    if (typeof body === "number") return { ok: false, status: body, text: async () => "" };
    return { ok: true, status: 200, text: async () => body };
  };
}

test("keyword filter, symbol filter, and a failing feed", async () => {
  const docs = new Map([
    ["coindesk.com", rss(itemXml({ title: "Bitcoin ETFs take inflows", link: "https://www.coindesk.com/markets/etf", description: "Funds bought bitcoin." }))],
    ["cointelegraph.com", rss(itemXml({ title: "Ethereum client ships", link: "https://cointelegraph.com/news/eth-client?utm_source=rss", description: "Ether validators updated." }))],
    ["decrypt.co", rss(itemXml({ title: "Market recap", link: "https://decrypt.co/recap", description: "No token named here." }))],
    ["theblock.co", 503],
  ]);
  const fetchImpl = feedFetch(docs);
  const all = await cryptoNews({ limit: 10, fetchImpl });
  assert.equal(all.type, "crypto-news");
  assert.equal(all.query, null);
  assert.equal(all.limit, 10);
  assert.equal(all.attribution, ATTRIBUTION);
  assert.deepEqual(all.errors, [{ source: "The Block", error: "HTTP 503" }]);
  assert.equal(all.items.length, 3);
  for (const it of all.items) {
    assert.deepEqual(Object.keys(it).sort(), KEYS);
    assert.equal(JSON.stringify(it).includes("ONLYINBODY"), false);
    assert.equal(JSON.stringify(it).includes(".jpg"), false);
    assert.equal(JSON.stringify(it).includes("description"), false);
  }
  assert.equal(all.items[0].published_at >= all.items[1].published_at, true);
  const kw = await cryptoNews({ q: "etf", limit: 5, fetchImpl });
  assert.equal(kw.query, "etf");
  assert.equal(kw.items.length, 1);
  assert.equal(kw.items[0].tickers.includes("BTC"), true);
  const eth = await tokenNews({ symbol: "ETH", fetchImpl });
  assert.equal(eth.symbol, "ETH");
  assert.deepEqual(eth.names, ["Ethereum", "Ether"]);
  assert.equal(eth.items.length, 1);
  assert.equal(eth.items[0].title, "Ethereum client ships");
  assert.deepEqual(eth.items[0].tickers, ["ETH"]);
  assert.deepEqual(eth.items[0].chains, ["ethereum"]);
  const byName = await tokenNews({ symbol: "ethereum", fetchImpl });
  assert.equal(byName.symbol, "ETH");
  assert.equal(byName.items.length, 1);
  const sol = await tokenNews({ symbol: "SOL", fetchImpl });
  assert.equal(sol.items.length, 0);
  assert.equal(sol.errors.length, 1);
  const zec = await tokenNews({ symbol: "ZEC", fetchImpl: feedFetch(new Map([
    ["coindesk.com", rss(itemXml({ title: "ZEC jumps", link: "https://www.coindesk.com/markets/zec" }))],
    ["cointelegraph.com", rss("")], ["decrypt.co", rss("")], ["theblock.co", rss("")],
  ])) });
  assert.equal(zec.items.length, 1);
  assert.deepEqual(zec.items[0].tickers, ["ZEC"]);
});

test("every feed failing is a 502 and is not an empty 200; bad inputs throw 400", async () => {
  await assert.rejects(() => cryptoNews({ fetchImpl: async () => { throw new Error("down"); } }), e => e.status === 502 && /not charged/.test(e.message));
  await assert.rejects(() => cryptoNews({ q: "<script>", fetchImpl: async () => { throw new Error("should not fetch"); } }), e => e.status === 400);
  await assert.rejects(() => cryptoNews({ limit: "51" }), e => e.status === 400 && /limit/.test(e.message));
  await assert.rejects(() => cryptoNews({ limit: "0" }), e => e.status === 400);
  await assert.rejects(() => tokenNews({ symbol: "E" }), e => e.status === 400 && /ticker/.test(e.message));
  await assert.rejects(() => tokenNews({ symbol: "eth!" }), e => e.status === 400);
  const def = await cryptoNews({ fetchImpl: feedFetch(new Map(FEEDS.map(f => [new URL(f.url).hostname, rss(itemXml({ title: "Quiet day " + f.name, link: "https://example.com/" + f.name }))]))) });
  assert.equal(def.limit, 20);
  assert.equal(def.errors.length, 0);
});

test("feed fetches are cached for five minutes and a later failure can serve that copy", async () => {
  clearNewsCache();
  let calls = 0;
  let fail = false;
  const fetchImpl = async () => {
    calls++;
    if (fail) throw new Error("HTTP 500");
    return { ok: true, status: 200, text: async () => rss(itemXml({ title: "Cached bitcoin headline", link: "https://www.coindesk.com/markets/cached" })) };
  };
  const opts = { limit: 5, fetchImpl, cache: true };
  const first = await cryptoNews(opts);
  const after = calls;
  assert.equal(after, FEEDS.length);
  const second = await cryptoNews(opts);
  assert.equal(calls, after);
  assert.equal(second.items[0].title, first.items[0].title);
  assert.equal(second.errors.length, 0);
  for (const hit of newsCache.values()) hit.at -= NEWS_CACHE_MS + 1000;
  fail = true;
  const stale = await cryptoNews(opts);
  assert.equal(stale.items.length, 1);
  assert.equal(stale.errors.length, FEEDS.length);
  assert.match(stale.errors[0].error, /cached headlines/);
  for (const hit of newsCache.values()) hit.at -= 31 * 60 * 1000;
  await assert.rejects(() => cryptoNews(opts), e => e.status === 502);
  clearNewsCache();
});

test("402 prices, discovery schema, openapi, llms.txt, and free 400s", { timeout: 20000 }, async () => {
  const crypto = await fetch(BASE + "/v1/news/crypto");
  assert.equal(crypto.status, 402);
  const cReq = pay(crypto);
  assert.equal(cReq.accepts[0].amount, "2000");
  assert.equal(cReq.accepts[0].network, "eip155:8453");
  assert.match(cReq.resource.description, /^Use when: what are the latest crypto headlines\?/);
  assert.ok(cReq.resource.description.length <= 500, String(cReq.resource.description.length));
  assert.equal(cReq.extensions.bazaar.info.input.queryParams.q, "bitcoin");
  assert.equal(cReq.extensions.bazaar.info.input.queryParams.limit, "20");
  const cSchema = cReq.extensions.bazaar.schema.properties.output.properties.example;
  assert.equal(cSchema.properties.items.items.properties.url.type, "string");
  assert.match(cSchema.properties.items.items.properties.published_at.description, /ISO 8601/);
  assert.ok(cSchema.required.includes("attribution"));
  assert.equal(cReq.extensions.bazaar.info.output.example.type, "crypto-news");

  const token = await fetch(BASE + "/v1/news/token?symbol=ETH");
  assert.equal(token.status, 402);
  const tReq = pay(token);
  assert.equal(tReq.accepts[0].amount, "3000");
  assert.match(tReq.resource.description, /^Use when: what is the latest news about this token\?/);
  assert.ok(tReq.resource.description.length <= 500, String(tReq.resource.description.length));
  assert.equal(tReq.extensions.bazaar.info.input.queryParams.symbol, "ETH");
  assert.equal(tReq.extensions.bazaar.schema.properties.input.properties.queryParams.required.includes("symbol"), true);

  for (const url of ["/v1/news/crypto?q=", "/v1/news/crypto?limit=51", "/v1/news/crypto?limit=0", "/v1/news/crypto?q=" + "a".repeat(81), "/v1/news/token?symbol=E", "/v1/news/token?symbol=eth!"]) {
    const bad = await fetch(BASE + url);
    assert.equal(bad.status, 400, url);
    assert.equal(bad.headers.get("payment-required"), null, url);
    const body = await bad.json();
    assert.match(body.error, /must match|param/);
  }
  assert.equal((await fetch(BASE + "/v1/news/token")).status, 402);

  const o = await (await fetch(BASE + "/openapi.json")).json();
  assert.equal(o.info.version, "1.22.0");
  const op = o.paths["/v1/news/crypto"].get;
  assert.equal(op.operationId, "crypto_news");
  assert.equal(op["x-payment-info"].price.amount, "0.002");
  assert.equal(op.parameters.find(p => p.name === "q").required, false);
  assert.equal(op.parameters.find(p => p.name === "limit").required, false);
  assert.equal(op.responses["200"].content["application/json"].schema.properties.items.items.required.includes("published_at"), true);
  const top = o.paths["/v1/news/token"].get;
  assert.equal(top.operationId, "token_news");
  assert.equal(top["x-payment-info"].price.amount, "0.003");
  assert.equal(top.parameters.find(p => p.name === "symbol").required, true);
  assert.equal(top.responses["200"].content["application/json"].example.symbol, "ETH");
  assert.equal(o.paths["/v1/gas"].get.responses["200"].content["application/json"].schema.properties, undefined);

  const disc = await (await fetch(BASE + "/.well-known/x402")).json();
  assert.ok(disc.resources.some(u => u.endsWith("/v1/news/crypto")));
  assert.ok(disc.resources.some(u => u.endsWith("/v1/news/token")));
  const llms = await (await fetch(BASE + "/llms.txt")).text();
  assert.match(llms, /\/v1\/news\/crypto\?q=<q>&limit=<limit>/);
  assert.match(llms, /\/v1\/news\/token\?symbol=<symbol>/);
  const health = await (await fetch(BASE + "/health")).json();
  assert.ok(health.endpoints.some(e => e.url.endsWith("/v1/news/crypto?q=<q>") && e.price === "$0.002"));
  assert.ok(health.endpoints.some(e => e.url.endsWith("/v1/news/token?symbol=<symbol>") && e.price === "$0.003"));
});
