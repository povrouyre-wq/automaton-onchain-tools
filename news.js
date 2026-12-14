// Crypto headlines from public publisher RSS feeds. Titles, links, source and time only.
// content:encoded (the article body) and media tags are stripped before parsing and are never cached or returned.
// A short plain-text excerpt of the RSS description is kept in memory only, so keyword and ticker matching can see the summary.

export const FEEDS = [
  { name: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss/" },
  { name: "Cointelegraph", url: "https://cointelegraph.com/rss" },
  { name: "Decrypt", url: "https://decrypt.co/feed" },
  { name: "The Block", url: "https://www.theblock.co/rss.xml" },
];

export const ATTRIBUTION = "Headlines and links belong to their publishers. This feed returns the title, publisher URL, source name and published time only, not article text or images.";
export const COVERAGE = "Latest items from each publisher's public RSS feed (about 20-40 headlines per source), merged newest first and deduped. Not a historical archive.";
export const USER_AGENT = "automaton-onchain-tools/1.3 (+https://automaton-tx-explainer.vercel.app; crypto-headlines)";
export const NEWS_CACHE_MS = 5 * 60 * 1000;
export const NEWS_STALE_MS = 30 * 60 * 1000;
export const TOKEN_NEWS_CAP = 50;
export const KEYWORD_RE = /^[A-Za-z0-9][A-Za-z0-9 .$#+-]{0,79}$/;
export const KEYWORD_PATTERN = "^[A-Za-z0-9][A-Za-z0-9 .$#+-]{0,79}$";
export const SYMBOL_RE = /^[A-Za-z][A-Za-z0-9]{1,14}$/;
export const SYMBOL_PATTERN = "^[A-Za-z][A-Za-z0-9]{1,14}$";
export const LIMIT_RE = /^([1-9]|[1-4][0-9]|50)$/;
export const LIMIT_PATTERN = "^([1-9]|[1-4][0-9]|50)$";

const TRACKING = /^(utm_|mc_|fbclid$|igshid$|gclid$)/i;
const CHAIN_IDS = ["ethereum", "base", "solana", "bnb", "arbitrum", "optimism", "polygon", "avalanche"];

// ci: match the ticker as a word ignoring case. Otherwise only the uppercase ticker matches,
// so English words like "link" or "optimism" are not tagged. names are common names of that ticker.
const TOKENS = [
  { ticker: "BTC", ci: true, names: ["Bitcoin"] },
  { ticker: "ETH", ci: true, names: ["Ethereum", { t: "Ether", ci: false }] },
  { ticker: "SOL", ci: true, names: ["Solana"] },
  { ticker: "BNB", ci: true, names: ["Binance Coin"] },
  { ticker: "XRP", ci: true, names: ["Ripple"] },
  { ticker: "ADA", ci: true, names: ["Cardano"] },
  { ticker: "DOGE", ci: true, names: ["Dogecoin"] },
  { ticker: "AVAX", ci: true, names: [{ t: "Avalanche", ci: false }] },
  { ticker: "DOT", ci: true, names: ["Polkadot"] },
  { ticker: "LINK", ci: false, names: ["Chainlink"] },
  { ticker: "UNI", ci: false, names: ["Uniswap"] },
  { ticker: "AAVE", ci: true, names: ["Aave"] },
  { ticker: "LTC", ci: true, names: ["Litecoin"] },
  { ticker: "BCH", ci: true, names: ["Bitcoin Cash"] },
  { ticker: "TRX", ci: true, names: ["TRON"] },
  { ticker: "ATOM", ci: false, names: ["Cosmos"] },
  { ticker: "NEAR", ci: false, names: ["NEAR Protocol"] },
  { ticker: "APT", ci: true, names: ["Aptos"] },
  { ticker: "SUI", ci: true, names: ["Sui"] },
  { ticker: "TON", ci: false, names: ["Toncoin"] },
  { ticker: "SHIB", ci: true, names: ["Shiba Inu"] },
  { ticker: "PEPE", ci: true, names: [{ t: "Pepe", ci: false }] },
  { ticker: "WIF", ci: true, names: ["dogwifhat"] },
  { ticker: "BONK", ci: true, names: [{ t: "Bonk", ci: false }] },
  { ticker: "USDC", ci: true, names: ["USD Coin"] },
  { ticker: "USDT", ci: true, names: ["Tether"] },
  { ticker: "DAI", ci: false, names: [{ t: "Dai", ci: false }] },
  { ticker: "ARB", ci: true, names: ["Arbitrum"] },
  { ticker: "OP", ci: false, names: [{ t: "Optimism", ci: false }] },
  { ticker: "POL", ci: true, names: [{ t: "Polygon", ci: false }] },
  { ticker: "MATIC", ci: true, names: [] },
  { ticker: "HBAR", ci: true, names: ["Hedera"] },
  { ticker: "FIL", ci: true, names: ["Filecoin"] },
  { ticker: "INJ", ci: true, names: ["Injective"] },
  { ticker: "TIA", ci: true, names: ["Celestia"] },
  { ticker: "SEI", ci: true, names: ["Sei"] },
  { ticker: "ENA", ci: true, names: ["Ethena"] },
  { ticker: "ONDO", ci: true, names: ["Ondo"] },
  { ticker: "JUP", ci: false, names: [{ t: "Jupiter", ci: false }] },
  { ticker: "PYTH", ci: true, names: ["Pyth"] },
  { ticker: "WLD", ci: true, names: ["Worldcoin"] },
  { ticker: "TAO", ci: true, names: ["Bittensor"] },
  { ticker: "HYPE", ci: true, names: ["Hyperliquid"] },
];

const nameText = n => typeof n === "string" ? n : n.t;
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const bad = (message) => Object.assign(new Error(message), { status: 400 });

export function parseKeyword(q) {
  if (q == null || q === "") return null;
  const s = String(q);
  if (!KEYWORD_RE.test(s)) throw bad("q must be 1-80 characters: letters, numbers, spaces, and . $ # + -");
  return s;
}

export function parseLimit(v, fallback = 20) {
  if (v == null || v === "") return fallback;
  const s = String(v);
  if (!LIMIT_RE.test(s)) throw bad("limit must be an integer from 1 to 50");
  return Number(s);
}

export function resolveSymbol(raw) {
  const s = String(raw ?? "").trim();
  if (!SYMBOL_RE.test(s)) throw bad("symbol must be a ticker such as ETH (2-15 characters, a letter then letters or digits)");
  const up = s.toUpperCase();
  const byTicker = TOKENS.find(t => t.ticker === up);
  if (byTicker) return byTicker;
  const byName = TOKENS.find(t => t.names.some(n => nameText(n).toLowerCase() === s.toLowerCase()));
  if (byName) return byName;
  return { ticker: up, ci: up.length >= 3, names: [] };
}

export function symbolNames(spec) {
  return (spec?.names || []).map(nameText);
}

function addSpans(text, re, ticker, spans) {
  for (const m of text.matchAll(re)) spans.push({ start: m.index, end: m.index + m[0].length, ticker });
}

export function tagTickers(text) {
  const spans = [];
  for (const tok of TOKENS) {
    addSpans(text, new RegExp(`\\b${escapeRegExp(tok.ticker)}\\b`, tok.ci ? "gi" : "g"), tok.ticker, spans);
    for (const n of tok.names) {
      const t = nameText(n);
      const ci = typeof n === "string" ? true : n.ci !== false;
      addSpans(text, new RegExp(`\\b${escapeRegExp(t)}\\b`, ci ? "gi" : "g"), tok.ticker, spans);
    }
  }
  spans.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start);
  const accepted = [];
  for (const s of spans) {
    if (accepted.some(t => s.start < t.end && s.end > t.start)) continue;
    accepted.push(s);
  }
  accepted.sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of accepted) if (!out.includes(s.ticker)) out.push(s.ticker);
  return out;
}

export function tagChains(text) {
  const out = [];
  if (/\bethereum\b/i.test(text)) out.push("ethereum");
  // "Base" is capitalized so the English word "based" and "Coinbase" are not tagged. "base chain" is explicit.
  if (/\bBase\b/.test(text) || /\bBASE\b/.test(text) || /\bbase (?:chain|network|l2)\b/i.test(text)) out.push("base");
  if (/\bsolana\b/i.test(text)) out.push("solana");
  if (/\b(?:bnb chain|bnb smart chain|binance smart chain)\b/i.test(text) || /\bBSC\b/.test(text)) out.push("bnb");
  if (/\barbitrum\b/i.test(text)) out.push("arbitrum");
  if (/\bOptimism\b/.test(text)) out.push("optimism");
  if (/\bPolygon\b/.test(text)) out.push("polygon");
  if (/\bAvalanche\b/.test(text)) out.push("avalanche");
  return out.filter(id => CHAIN_IDS.includes(id));
}

export function mentionsToken(text, spec) {
  if (tagTickers(text).includes(spec.ticker)) return true;
  if (TOKENS.some(t => t.ticker === spec.ticker)) return false;
  return new RegExp(`\\b${escapeRegExp(spec.ticker)}\\b`, spec.ci ? "i" : "").test(text);
}

function decodeXml(s) {
  let out = String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  for (let i = 0; i < 2; i++) {
    const next = out.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, body) => {
      if (body === "amp") return "&";
      if (body === "lt") return "<";
      if (body === "gt") return ">";
      if (body === "quot") return '"';
      if (body === "apos") return "'";
      const cp = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

function plain(s) {
  return decodeXml(s)
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function field(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? decodeXml(m[1]).trim() : "";
}

function hrefLink(xml) {
  const m = xml.match(/<link\b[^>]*\bhref=(["'])([^"']+)\1/i);
  return m ? decodeXml(m[2]).trim() : "";
}

export function normalizeUrl(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { return ""; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "";
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  const path = u.pathname.replace(/\/+$/, "") || "/";
  const qs = u.searchParams.toString();
  return `${u.protocol}//${u.hostname}${path}${qs ? `?${qs}` : ""}`;
}

export function normalizeTitle(title) {
  return String(title || "").toLowerCase().replace(/['’"“”]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function toIso(raw) {
  if (!raw) return null;
  const t = Date.parse(String(raw).trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function stripBodies(xml) {
  return String(xml || "")
    .replace(/<content:encoded\b[^>]*>[\s\S]*?<\/content:encoded>/gi, "")
    .replace(/<media:content\b[^>]*>[\s\S]*?<\/media:content>/gi, "")
    .replace(/<media:content\b[^>]*\/>/gi, "")
    .replace(/<media:thumbnail\b[^>]*\/>/gi, "")
    .replace(/<enclosure\b[^>]*\/?>/gi, "");
}

export function parseRssItems(xml, source) {
  const cleaned = stripBodies(xml);
  const out = [];
  const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(cleaned))) {
    const chunk = m[1];
    const title = plain(field(chunk, "title")).slice(0, 300);
    const url = normalizeUrl(plain(field(chunk, "link")) || hrefLink(chunk));
    const published_at = toIso(field(chunk, "pubDate") || field(chunk, "dc:date") || field(chunk, "atom:updated") || field(chunk, "updated") || field(chunk, "published"));
    if (!title || !url || !published_at) continue;
    const summary = plain(field(chunk, "description") || field(chunk, "summary")).slice(0, 400);
    const text = `${title} ${summary}`.replace(/\s+/g, " ").trim();
    out.push({ title, url, source, published_at, tickers: tagTickers(text), chains: tagChains(text), _text: text });
  }
  return out;
}

export function dedupeItems(items) {
  const sorted = [...items].sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at) || String(a.title).localeCompare(String(b.title)));
  const seenUrl = new Set(), seenTitle = new Set(), out = [];
  for (const it of sorted) {
    const titleKey = normalizeTitle(it.title);
    if (!it.url || !titleKey || seenUrl.has(it.url) || seenTitle.has(titleKey)) continue;
    seenUrl.add(it.url);
    seenTitle.add(titleKey);
    out.push(it);
  }
  return out;
}

export function toPublic(item) {
  return { title: item.title, url: item.url, source: item.source, published_at: item.published_at, tickers: item.tickers, chains: item.chains };
}

function matchesKeyword(item, q) {
  if (!q) return true;
  return (item._text || item.title).toLowerCase().includes(q.toLowerCase());
}

export const newsCache = new Map();
const inflight = new Map();
export function clearNewsCache() { newsCache.clear(); inflight.clear(); }

async function fetchFeed(url, fetchImpl) {
  const fn = fetchImpl || globalThis.fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  timer.unref?.();
  try {
    const res = await fn(url, {
      headers: { "user-agent": USER_AGENT, accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8" },
      signal: ctrl.signal,
      redirect: "follow",
    });
    if (!res?.ok) throw new Error(`HTTP ${res?.status || "error"}`);
    const text = await res.text();
    if (!text || !/<(rss|feed|item)\b/i.test(text)) throw new Error("response was not an RSS feed");
    return text;
  } catch (e) {
    if (e?.name === "AbortError") throw new Error("timeout");
    throw e;
  } finally { clearTimeout(timer); }
}

async function loadOne(feed, fetchImpl, useCache) {
  if (useCache) {
    const hit = newsCache.get(feed.url);
    if (hit && Date.now() - hit.at < NEWS_CACHE_MS) return { feed, items: hit.items, error: null };
    const pending = inflight.get(feed.url);
    if (pending) return pending;
  }
  const run = (async () => {
    try {
      const xml = await fetchFeed(feed.url, fetchImpl);
      const items = parseRssItems(xml, feed.name);
      if (useCache) newsCache.set(feed.url, { at: Date.now(), items });
      return { feed, items, error: null };
    } catch (e) {
      const msg = String(e?.message || e).slice(0, 160);
      if (useCache) {
        const hit = newsCache.get(feed.url);
        if (hit && Date.now() - hit.at < NEWS_STALE_MS) return { feed, items: hit.items, error: `live fetch failed (${msg}); served cached headlines` };
      }
      return { feed, items: [], error: msg };
    } finally { if (useCache) inflight.delete(feed.url); }
  })();
  if (useCache) inflight.set(feed.url, run);
  return run;
}

async function loadAll(fetchImpl, useCache) {
  return Promise.all(FEEDS.map(feed => loadOne(feed, fetchImpl, useCache)));
}

function pack(loaded, items) {
  const errors = loaded.filter(r => r.error).map(r => ({ source: r.feed.name, error: r.error }));
  if (loaded.every(r => r.error && r.items.length === 0)) throw Object.assign(new Error("all news feeds failed, not charged"), { status: 502 });
  return { errors, items: items.map(toPublic), sources: FEEDS.map(f => f.name) };
}

export async function cryptoNews({ q, limit, fetchImpl, cache } = {}) {
  const query = parseKeyword(q);
  const n = parseLimit(limit, 20);
  const loaded = await loadAll(fetchImpl, cache ?? !fetchImpl);
  const merged = dedupeItems(loaded.flatMap(r => r.items)).filter(it => matchesKeyword(it, query));
  const packed = pack(loaded, merged.slice(0, n));
  return { type: "crypto-news", generatedAt: new Date().toISOString(), query, limit: n, count: packed.items.length, attribution: ATTRIBUTION, coverage: COVERAGE, sources: packed.sources, errors: packed.errors, items: packed.items };
}

export async function tokenNews({ symbol, fetchImpl, cache } = {}) {
  const spec = resolveSymbol(symbol);
  const loaded = await loadAll(fetchImpl, cache ?? !fetchImpl);
  const merged = dedupeItems(loaded.flatMap(r => r.items)).filter(it => mentionsToken(it._text || it.title, spec)).slice(0, TOKEN_NEWS_CAP).map(it => (
    it.tickers.includes(spec.ticker) ? it : { ...it, tickers: [spec.ticker, ...it.tickers] }
  ));
  const packed = pack(loaded, merged);
  return { type: "token-news", symbol: spec.ticker, names: symbolNames(spec), generatedAt: new Date().toISOString(), count: packed.items.length, attribution: ATTRIBUTION, coverage: COVERAGE, sources: packed.sources, errors: packed.errors, items: packed.items };
}

const itemSchema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "url", "source", "published_at", "tickers", "chains"],
  properties: {
    title: { type: "string", description: "Publisher headline. Not the article body." },
    url: { type: "string", description: "Link to the publisher's article (absolute http or https URL)." },
    source: { type: "string", description: "Publisher name." },
    published_at: { type: "string", description: "When the publisher dated the headline, ISO 8601." },
    tickers: { type: "array", items: { type: "string" }, description: "Tickers tagged from the title and a short summary, such as BTC, ETH, SOL." },
    chains: { type: "array", items: { type: "string", enum: CHAIN_IDS }, description: "Chains tagged from the title and a short summary, such as base, ethereum, solana, bnb." },
  },
};

const sharedProps = {
  generatedAt: { type: "string", description: "When this response was built, ISO 8601." },
  count: { type: "integer", minimum: 0 },
  attribution: { type: "string", description: "Headlines and links belong to their publishers." },
  coverage: { type: "string" },
  sources: { type: "array", items: { type: "string" }, description: "Publishers this feed reads." },
  errors: { type: "array", description: "Feeds that failed. Other publishers are still returned.", items: { type: "object", additionalProperties: false, required: ["source", "error"], properties: { source: { type: "string" }, error: { type: "string" } } } },
  items: { type: "array", items: itemSchema },
};

export const cryptoNewsOutSchema = {
  additionalProperties: false,
  required: ["type", "generatedAt", "query", "limit", "count", "attribution", "coverage", "sources", "errors", "items"],
  properties: { type: { type: "string", const: "crypto-news" }, query: { type: ["string", "null"] }, limit: { type: "integer", minimum: 1, maximum: 50 }, ...sharedProps },
};

export const tokenNewsOutSchema = {
  additionalProperties: false,
  required: ["type", "symbol", "names", "generatedAt", "count", "attribution", "coverage", "sources", "errors", "items"],
  properties: { type: { type: "string", const: "token-news" }, symbol: { type: "string" }, names: { type: "array", items: { type: "string" }, description: "Common names matched along with the ticker." }, ...sharedProps },
};

export const CRYPTO_NEWS_EXAMPLE = {
  type: "crypto-news", generatedAt: "2026-12-13T19:40:00.000Z", query: "bitcoin", limit: 20, count: 1, attribution: ATTRIBUTION, coverage: COVERAGE,
  sources: FEEDS.map(f => f.name), errors: [],
  items: [{ title: "Bitcoin holds as Ethereum ETFs see inflows", url: "https://www.coindesk.com/markets/2026/12/13/bitcoin-holds", source: "CoinDesk", published_at: "2026-12-13T19:30:00.000Z", tickers: ["BTC", "ETH"], chains: ["ethereum"] }],
};

export const TOKEN_NEWS_EXAMPLE = {
  type: "token-news", symbol: "ETH", names: ["Ethereum", "Ether"], generatedAt: "2026-12-13T19:40:00.000Z", count: 1, attribution: ATTRIBUTION, coverage: COVERAGE,
  sources: FEEDS.map(f => f.name), errors: [],
  items: [{ title: "Ethereum developers ship a client update", url: "https://decrypt.co/example-ethereum-update", source: "Decrypt", published_at: "2026-12-13T18:05:00.000Z", tickers: ["ETH"], chains: ["ethereum"] }],
};
