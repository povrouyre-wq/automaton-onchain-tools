// Prepaid agent watch alerts. Snapshot + change detection is the same logic as the Telegram /watch checker.
import { randomBytes, createHmac, createHash } from "node:crypto";
import { isIP, isIPv4, isIPv6 } from "node:net";
import { promises as dns } from "node:dns";
import { getAddress, parseAbi, formatUnits, keccak256 } from "viem";
import { CHAINS, approvals } from "./lib.js";
import { findPools, holders, DEX } from "./deepscan.js";
import { solanaToken, isPubkey } from "./solana.js";
import { solanaDelegates } from "./solana-wallet.js";
import { hasDurableStore, putWatch, getWatch, loadState, saveState, listActive } from "./watch-store.js";

export const WATCH_CHAINS = [...Object.keys(CHAINS), "solana"];
export const WATCH_TYPES = ["token", "contract", "wallet"];
export const PRICE_PER_DAY = 0.01, MIN_PRICE = 0.05, MIN_DAYS = 1, MAX_DAYS = 30;
export const DEFAULT_DAYS = 5;
export const CHECK_EVERY_MIN = 30;
export const DEBOUNCE_MS = 6 * 3600e3;
export const LIQ_DROP = 0.5, HOLDER_PCT = 10, SUPPLY_EPS = 0.0001;
export const CRON_PATH = "/cron/watch";

const ZERO = "0x0000000000000000000000000000000000000000";
const DEAD = "0x000000000000000000000000000000000000dead";
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const low = a => String(a == null ? "" : a).toLowerCase();
const T = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, r) => { t = setTimeout(() => r(new Error(what + " timed out")), ms); })]).finally(() => clearTimeout(t)); };
const short = a => a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "none";
const SLOTS = {
  impl: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  admin: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
  beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
  zos: "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3",
};
const slotAddr = v => { if (!v || /^0x0*$/.test(v)) return null; const a = "0x" + v.slice(-40); return /^0x0{40}$/.test(a) ? null : getAddress(a); };
const NATIVE = { base: "eth", ethereum: "eth", bsc: "bnb" };
const POOLISH = /pool|pair|\blp\b|uniswap|aerodrome|pancake|sushi|locker|lock\b|uncx|unicrypt|team ?finance|pink|burn|bonding curve|vault/i;
const BLOCKED_HOSTS = new Set(["localhost", "localhost.", "metadata.google.internal", "metadata.google.internal.", "metadata", "unix"]);

export function parseDays(v) {
  if (v == null || v === "") return DEFAULT_DAYS;
  if (typeof v !== "string" && typeof v !== "number") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < MIN_DAYS || n > MAX_DAYS) return null;
  return n;
}

export function watchPriceUsd(days) {
  const d = parseDays(days);
  if (d == null) return null;
  return Math.max(MIN_PRICE, Math.round(d * PRICE_PER_DAY * 100) / 100);
}

export function watchPrice(days) {
  const usd = watchPriceUsd(days);
  return usd == null ? null : `$${usd.toFixed(2)}`;
}

export const dynamicWatchPrice = ctx => watchPrice(ctx?.adapter?.getQueryParam?.("days")) || watchPrice(DEFAULT_DAYS);

function bad400(msg) { return Object.assign(new Error(msg), { status: 400 }); }

export function parseWatchInput({ chain, type, address, webhookUrl, days } = {}) {
  const c = typeof chain === "string" ? chain.trim().toLowerCase() : "";
  if (!WATCH_CHAINS.includes(c)) throw bad400("chain must be one of " + WATCH_CHAINS.join(", "));
  const t = typeof type === "string" ? type.trim().toLowerCase() : "";
  if (!WATCH_TYPES.includes(t)) throw bad400("type must be token, contract, or wallet");
  if (c === "solana" && t === "contract") throw bad400("solana contract watches are not supported; use type=token for a mint or type=wallet");
  const a = typeof address === "string" ? address.trim() : "";
  if (c === "solana") {
    if (!isPubkey(a)) throw bad400("address must be a Solana pubkey");
  } else if (!EVM_RE.test(a)) throw bad400("address must be a 0x-prefixed 20-byte EVM address");
  const d = parseDays(days == null || days === "" ? DEFAULT_DAYS : days);
  if (d == null) throw bad400(`days must be an integer ${MIN_DAYS}-${MAX_DAYS}`);
  return { chain: c, type: t, address: c === "solana" ? a : getAddress(a), webhookUrl: typeof webhookUrl === "string" ? webhookUrl.trim() : webhookUrl, days: d, price: watchPrice(d), priceUsd: watchPriceUsd(d) };
}

function isPrivateIPv4(ip) {
  const p = ip.split(".").map(n => Number(n));
  if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const n = (p[0] << 24) >>> 0 | (p[1] << 16) | (p[2] << 8) | p[3];
  const inr = (a, bits) => (n >>> (32 - bits)) === (a >>> (32 - bits));
  if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
  if (p[0] === 169 && p[1] === 254) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT
  if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true;
  if (p[0] >= 224) return true; // multicast / reserved
  if (ip === "255.255.255.255") return true;
  return false;
}

function isPrivateIPv6(ip) {
  const s = ip.toLowerCase();
  if (s === "::" || s === "::1") return true;
  if (s.startsWith("fe80:") || s.startsWith("fec0:") || s.startsWith("fc") || s.startsWith("fd")) return true;
  if (s.startsWith("ff")) return true;
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/) || s.match(/^::ffff:0*:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  const hexMapped = s.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const a = parseInt(hexMapped[1], 16), b = parseInt(hexMapped[2], 16);
    return isPrivateIPv4(`${(a >> 8) & 255}.${a & 255}.${(b >> 8) & 255}.${b & 255}`);
  }
  return false;
}

function hostIsBlockedName(host) {
  const h = host.replace(/\.$/, "").toLowerCase();
  if (BLOCKED_HOSTS.has(h) || BLOCKED_HOSTS.has(h + ".")) return true;
  if (h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".arpa")) return true;
  if (h === "0" || h === "0.0" || h === "0.0.0") return true;
  return false;
}

export async function assertSafeWebhookUrl(raw, { lookup = dns.lookup } = {}) {
  if (typeof raw !== "string" || raw.length < 8 || raw.length > 2048) throw bad400("webhookUrl must be an https URL");
  let u;
  try { u = new URL(raw); } catch { throw bad400("webhookUrl must be an https URL"); }
  if (u.protocol !== "https:") throw bad400("webhookUrl must be https");
  if (u.username || u.password) throw bad400("webhookUrl must not include credentials");
  if (u.port && !["", "443"].includes(u.port)) throw bad400("webhookUrl must use port 443");
  const host = u.hostname.replace(/^\[(.*)\]$/, "$1");
  if (!host || hostIsBlockedName(host) || hostIsBlockedName(u.hostname)) throw bad400("webhookUrl host is not allowed");
  if (isIP(host)) {
    if (isIPv4(host) && isPrivateIPv4(host)) throw bad400("webhookUrl must not point at a private address");
    if (isIPv6(host) && isPrivateIPv6(host)) throw bad400("webhookUrl must not point at a private address");
    return u;
  }
  let addrs;
  try { addrs = await lookup(host, { all: true, verbatim: true }); }
  catch { throw bad400("webhookUrl host could not be resolved"); }
  const list = Array.isArray(addrs) ? addrs : [addrs];
  if (!list.length) throw bad400("webhookUrl host could not be resolved");
  for (const a of list) {
    const ip = a.address || a;
    if (isIPv4(ip) && isPrivateIPv4(ip)) throw bad400("webhookUrl must not resolve to a private address");
    if (isIPv6(ip) && isPrivateIPv6(ip)) throw bad400("webhookUrl must not resolve to a private address");
  }
  return u;
}

export function requireDurableStore() {
  if (!hasDurableStore()) throw Object.assign(new Error("watch storage is not configured; refusing to take payment"), { status: 503 });
}

// ---------------- snapshots (Telegram /watch, plus wallet approvals) ----------------
export async function snapshotEvm(chain, address, { withHolders = true, type = "token" } = {}) {
  const C = CHAINS[chain], s = { chain, address, at: Date.now(), type };
  if (type === "wallet") {
    const a = await T(approvals(chain, address), 20000, "approvals");
    s.unlimited = (a.nonZeroApprovals || []).filter(x => x.unlimited).map(x => ({ token: low(x.tokenAddress), spender: low(x.spenderAddress), symbol: x.token, spenderName: x.spender }));
    return s;
  }
  const rd = (sig, fn) => C.rpc.readContract({ address, abi: parseAbi([sig]), functionName: fn });
  const st = slot => C.rpc.getStorageAt({ address, slot });
  const wantLiq = type === "token" && DEX[chain];
  const [code, owner, supply, decimals, symbol, impl, admin, beacon, zos, pools] = await Promise.allSettled([
    T(C.rpc.getCode({ address }), 10000, "code"), T(rd("function owner() view returns (address)", "owner"), 10000, "owner"),
    T(rd("function totalSupply() view returns (uint256)", "totalSupply"), 10000, "supply"), T(rd("function decimals() view returns (uint8)", "decimals"), 10000, "dec"),
    T(rd("function symbol() view returns (string)", "symbol"), 10000, "sym"), ...Object.values(SLOTS).map(x => T(st(x), 10000, "slot")),
    wantLiq ? T(findPools(chain, address), 20000, "pools") : Promise.resolve(null),
  ]);
  const ok = r => r.status === "fulfilled";
  if (ok(code)) { if (!code.value || code.value === "0x") s.gone = true; else s.codeHash = keccak256(code.value); }
  if (ok(owner)) s.owner = getAddress(owner.value);
  if (ok(supply)) s.supply = supply.value.toString();
  if (ok(decimals)) s.decimals = Number(decimals.value);
  if (ok(symbol)) s.symbol = String(symbol.value).slice(0, 20);
  if ([impl, admin, beacon, zos].every(ok)) {
    s.impl = slotAddr(impl.value) || slotAddr(zos.value); s.admin = slotAddr(admin.value); s.beacon = slotAddr(beacon.value);
    if (s.beacon) { try { s.impl = getAddress(await T(C.rpc.readContract({ address: s.beacon, abi: parseAbi(["function implementation() view returns (address)"]), functionName: "implementation" }), 8000, "beacon")); } catch { delete s.impl; } }
  }
  if (wantLiq && ok(pools) && pools.value) {
    const D = DEX[chain], liq = {};
    const unit = { [low(D.wnative)]: [NATIVE[chain], 18], [low(D.stable[0])]: [D.stable[2].toLowerCase(), D.stable[1]] };
    for (const p of pools.value) { const u = unit[low(p.quote)]; if (!u) continue; liq[u[0]] = (liq[u[0]] || 0) + Number(formatUnits(p.quoteBal || 0n, u[1])); }
    s.liq = liq; s.pools = pools.value.map(p => low(p.address));
  }
  if (type === "token" && withHolders && s.supply && BigInt(s.supply) > 0n && s.decimals != null && DEX[chain]) {
    const known = { [DEAD]: "burn", [ZERO]: "burn", [low(address)]: "token contract" };
    for (const p of s.pools || []) known[p] = "pool";
    for (const k of ["0x498581fF718922c3f8e6A244956aF099B2652b2b", "0x000000000004444c5dc75cB358380D2e3dE08A90", "0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF"]) known[low(k)] = "pool";
    try {
      const h = await T(holders(chain, address, BigInt(s.supply), s.decimals, known), 30000, "holders");
      if (h.available) { s.big = h.top.filter(x => !known[low(x.address)] && !POOLISH.test(x.label || "") && (x.pctOfSupply || 0) > HOLDER_PCT).map(x => ({ a: low(x.address), pct: x.pctOfSupply, label: x.label || null })); s.holdersPartial = !!h.partial; }
    } catch {}
  }
  return s;
}

export async function snapshotSol(address, { withHolders = true, type = "token" } = {}) {
  if (type === "wallet") {
    const d = await T(solanaDelegates(address), 25000, "solana delegates");
    const unl = (d.delegates || []).filter(x => x.unlimited).map(x => ({ token: x.mint, spender: x.delegate, symbol: x.symbol || null }));
    return { chain: "solana", address, at: Date.now(), type, unlimited: unl };
  }
  const r = await T(solanaToken(address), 40000, "solana check");
  if (r.kind !== "mint") return { chain: "solana", address, at: Date.now(), type, notMint: r.kind };
  const s = { chain: "solana", address, at: Date.now(), type, symbol: r.token.symbol || null, decimals: r.token.decimals,
    supply: r.token.supply, mintAuth: r.mintAuthority.address, freezeAuth: r.freezeAuthority.address, updateAuth: r.metadata.source ? r.metadata.updateAuthority : undefined,
    ext: [r.extensions.permanentDelegate ? "permanent delegate " + r.extensions.permanentDelegate : null, r.extensions.transferHook ? "transfer hook " + r.extensions.transferHook : null, r.extensions.transferFeeBps != null ? `transfer fee ${r.extensions.transferFeeBps} bps` : null].filter(Boolean).join(", ") || "none" };
  const F = r.pumpfun || {};
  if (F.isPumpFun && F.status === "on-curve" && F.solInCurve != null) s.liq = { "sol in bonding curve": Number(F.solInCurve) };
  else if (F.pool?.quoteReserve != null) s.liq = { [`${(F.pool.quoteSymbol || "quote").toLowerCase()} in pumpswap pool`]: Number(F.pool.quoteReserve) };
  if (withHolders && r.holders.available) s.big = r.holders.top.filter(h => !h.label && h.pctOfSupply > HOLDER_PCT).map(h => ({ a: h.owner, pct: h.pctOfSupply, label: null }));
  for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k];
  return s;
}

export const snapshot = (chain, address, o) => chain === "solana" ? snapshotSol(address, o) : snapshotEvm(chain, address, o);

const CONTROL = [
  ["owner", "owner", "owner"], ["impl", "upgrade", "proxy implementation"], ["admin", "upgrade", "proxy admin"], ["beacon", "upgrade", "proxy beacon"],
  ["codeHash", "upgrade", "contract bytecode"], ["mintAuth", "owner", "mint authority"], ["freezeAuth", "owner", "freeze authority"], ["updateAuth", "owner", "metadata update authority"], ["ext", "upgrade", "token-2022 extensions"],
];
const fmtN = n => n >= 1000 ? Math.round(n).toLocaleString("en-US") : n >= 1 ? String(Math.round(n * 100) / 100) : n === 0 ? "0" : String(Number(n.toPrecision(3)));
const showVal = (f, v) => v == null ? (f === "owner" ? "none (no owner / renounced)" : f === "mintAuth" || f === "freezeAuth" || f === "updateAuth" ? "none (revoked)" : "none") : (f === "codeHash" ? "new code" : f === "ext" ? v : (low(v) === ZERO ? "0x0 (renounced)" : v));
const fmtSupply = (s, d) => { try { return d != null && /^\d+$/.test(s) ? fmtN(Number(formatUnits(BigInt(s), d))) : fmtN(Number(s)); } catch { return s; } };
const supplyNum = s => /^\d+$/.test(String(s)) ? BigInt(s) : null;

export function diffSnapshots(prev, cur, now = Date.now()) {
  const st = structuredClone(prev || {}); st.base ||= {}; st.pending ||= {}; st.lastAlert ||= {}; const B = st.base, alerts = [];
  const raise = (key, text) => { if (st.lastAlert[key] && now - st.lastAlert[key] < DEBOUNCE_MS) return; st.lastAlert[key] = now; alerts.push({ key, text }); };
  if (cur.gone && !B.gone) { B.gone = true; raise("gone", "contract code is gone (self-destructed or the address is empty now)"); }
  for (const [f, key, label] of CONTROL) {
    if (!(f in cur)) continue;
    if (!(f in B)) { B[f] = cur[f]; continue; }
    if (low(B[f]) !== low(cur[f])) { raise(`${key}:${f}`, `${label} changed: ${f === "codeHash" ? "the contract's code is different from when you started watching" : `${showVal(f, B[f])} → ${showVal(f, cur[f])}`}`); B[f] = cur[f]; }
  }
  if ("supply" in cur) {
    if (!("supply" in B)) B.supply = cur.supply;
    else {
      const a = supplyNum(B.supply), b = supplyNum(cur.supply); let up = false, pct = 0;
      if (a != null && b != null) { up = b > a + (a * BigInt(Math.round(SUPPLY_EPS * 1e6))) / 1000000n; pct = a > 0n ? Number((b - a) * 1000000n / a) / 10000 : 100; }
      else { const x = Number(B.supply), y = Number(cur.supply); up = y > x * (1 + SUPPLY_EPS); pct = x > 0 ? Math.round((y / x - 1) * 1e6) / 1e4 : 100; }
      if (up) raise("supply", `total supply went up ${pct}% (${fmtSupply(B.supply, cur.decimals)} → ${fmtSupply(cur.supply, cur.decimals)}), new tokens were minted`);
      B.supply = cur.supply;
    }
  }
  if (cur.liq) {
    const was = B.liq || {}, keys = Object.keys(cur.liq), common = keys.filter(k => k in was);
    if (!B.liq || !common.length) { B.liq = { ...cur.liq }; delete st.pending.liq; }
    else {
      const drops = common.filter(k => was[k] > 0 && cur.liq[k] <= was[k] * (1 - LIQ_DROP));
      if (drops.length) {
        st.pending.liq = (st.pending.liq || 0) + 1;
        if (st.pending.liq >= 2) {
          const parts = drops.map(k => { const r = cur.liq[k] / was[k]; return r <= 0.05 ? `${k}: ${fmtN(was[k])} → ${fmtN(cur.liq[k])} (basically all of it pulled)` : `${k}: ${fmtN(was[k])} → ${fmtN(cur.liq[k])} (-${Math.round((1 - r) * 100)}%)`; });
          raise("liq", `liquidity dropped a lot. ${parts.join("; ")}`);
          B.liq = { ...cur.liq }; delete st.pending.liq;
        }
      } else { delete st.pending.liq; const nl = {}; for (const k of keys) nl[k] = Math.max(cur.liq[k], was[k] || 0); B.liq = nl; }
    }
  }
  if (cur.big) {
    const seen = new Set((B.bigSeen || []).map(low)); const fresh = cur.big.filter(h => !seen.has(low(h.a)));
    if (!B.bigSeen) { B.bigSeen = cur.big.map(h => h.a); delete st.pending.big; }
    else if (fresh.length) {
      const p = st.pending.big || {}; const next = {};
      for (const h of fresh) { next[low(h.a)] = (p[low(h.a)] || 0) + 1;
        if (next[low(h.a)] >= 2) { raise(`holder:${low(h.a)}`, `a single wallet now holds ${h.pct}% of supply: ${h.a}${cur.holdersPartial ? " (holder list on this chain is partial)" : ""}`); B.bigSeen.push(h.a); delete next[low(h.a)]; } }
      st.pending.big = next; if (!Object.keys(next).length) delete st.pending.big;
    } else delete st.pending.big;
  }
  if (cur.unlimited) {
    const seen = new Set((B.unlimited || []).map(x => `${low(x.token)}:${low(x.spender)}`));
    if (!B.unlimited) B.unlimited = cur.unlimited.map(x => ({ ...x }));
    else {
      for (const x of cur.unlimited) {
        const k = `${low(x.token)}:${low(x.spender)}`;
        if (seen.has(k)) continue;
        raise(`approval:${k}`, `new unlimited approval: ${x.symbol || x.token} to ${x.spenderName || x.spender}`);
        B.unlimited.push({ ...x });
      }
    }
  }
  st.lastSnap = { at: cur.at || now, liq: cur.liq, supply: cur.supply, big: cur.big };
  return { alerts, state: st, pending: !!(st.pending.liq || st.pending.big) };
}

export function describeBaseline(s) {
  const L = [];
  if (s.type === "wallet") {
    L.push(s.unlimited?.length ? `unlimited approvals now: ${s.unlimited.map(x => `${x.symbol || short(x.token)} → ${x.spenderName || short(x.spender)}`).join(", ")}` : "no unlimited approvals in the set we check");
    return L.map(x => "• " + x).join("\n");
  }
  if (s.chain === "solana") {
    L.push(`mint authority: ${s.mintAuth ? short(s.mintAuth) : "revoked"}`, `freeze authority: ${s.freezeAuth ? short(s.freezeAuth) : "revoked"}`);
    if (s.updateAuth !== undefined) L.push(`metadata update authority: ${s.updateAuth ? short(s.updateAuth) : "none (locked)"}`);
    if (s.ext && s.ext !== "none") L.push(`token-2022 extensions: ${s.ext}`);
  } else {
    if ("owner" in s) L.push(`owner: ${s.owner == null ? "no owner()" : low(s.owner) === ZERO ? "renounced" : short(s.owner)}`);
    if ("impl" in s) L.push(s.impl ? `upgradeable proxy, implementation ${short(s.impl)}` : "not an upgradeable proxy");
  }
  if (s.supply != null) L.push(`supply: ${fmtSupply(s.supply, s.decimals)}`);
  if (s.liq) { const e = Object.entries(s.liq); L.push(e.length ? "liquidity: " + e.map(([k, v]) => `${fmtN(v)} ${k}`).join(", ") : "liquidity: no pool found on the dexes i read (alerts on lp pulls won't work for this one)"); }
  else if (s.type === "token") L.push(s.chain === "solana" ? "liquidity: only pump.fun curve / pumpswap pools are tracked, so no lp alerts for this one" : DEX[s.chain] ? "liquidity: couldn't read pools right now, will retry" : "liquidity: pool tracking is only on Base, Ethereum and BNB Chain");
  if (s.type === "token") {
    if (s.big) L.push(s.big.length ? `wallets over ${HOLDER_PCT}% right now: ${s.big.map(h => `${short(h.a)} ${h.pct}%`).join(", ")}` : `no single wallet over ${HOLDER_PCT}% right now`);
    else L.push("holders: couldn't read right now, will retry");
  }
  return L.map(x => "• " + x).join("\n");
}

export function publicWatch(w, { includeSecret = false } = {}) {
  const now = Date.now();
  const out = {
    id: w.id, status: w.expiresAt > now ? "active" : "expired",
    chain: w.chain, type: w.type, address: w.address, webhookUrl: w.webhookUrl || null, telegramChatId: w.telegramChatId || null,
    days: w.days, price: w.price, createdAt: new Date(w.createdAt).toISOString(), expiresAt: new Date(w.expiresAt).toISOString(),
    checkEveryMinutes: CHECK_EVERY_MIN,
    lastCheckedAt: w.lastCheckedAt ? new Date(w.lastCheckedAt).toISOString() : null,
    lastAlertAt: w.lastAlertAt ? new Date(w.lastAlertAt).toISOString() : null,
    alertCount: w.alertCount || 0,
    lastError: w.lastError || null,
    baseline: w.baseline || null,
  };
  if (includeSecret) out.secret = w.secret;
  return out;
}

export function signWebhook(secret, bodyBuf) {
  return "sha256=" + createHmac("sha256", secret).update(bodyBuf).digest("hex");
}

export async function deliverWebhook(watch, payload, { fetchFn = fetch, lookup = dns.lookup } = {}) {
  await assertSafeWebhookUrl(watch.webhookUrl, { lookup });
  const body = Buffer.from(JSON.stringify(payload));
  const sig = signWebhook(watch.secret, body);
  const r = await fetchFn(watch.webhookUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-automaton-signature": sig,
      "x-automaton-watch-id": watch.id,
      "user-agent": "Automaton-Watch/1",
    },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error("webhook HTTP " + r.status);
}

export async function createWatch(input, { now = Date.now(), snapshotFn = snapshot, lookup } = {}) {
  requireDurableStore();
  const p = parseWatchInput(input);
  await assertSafeWebhookUrl(p.webhookUrl, lookup ? { lookup } : {});
  if (p.type === "token" && p.chain !== "solana") {
    // cheap token-ness check happens in the baseline snapshot
  }
  const snap = await snapshotFn(p.chain, p.address, { type: p.type });
  if (p.type === "token" && snap.notMint) throw bad400("that's not a solana token mint, so there's nothing to watch");
  if (p.type === "token" && p.chain !== "solana" && snap.supply == null && !snap.gone) throw bad400("that contract doesn't answer totalSupply(), so it doesn't look like a token we can watch");
  const { state } = diffSnapshots({}, snap, now);
  const id = createHash("sha256").update(randomBytes(32)).digest("hex").slice(0, 32);
  const secret = randomBytes(24).toString("hex");
  const watch = {
    id, secret, chain: p.chain, type: p.type, address: p.address, webhookUrl: p.webhookUrl,
    days: p.days, price: p.price, createdAt: now, expiresAt: now + p.days * 86400e3,
    lastCheckedAt: now, lastAlertAt: null, alertCount: 0, lastError: null,
    baseline: describeBaseline(snap), state,
  };
  await putWatch(watch);
  return publicWatch(watch, { includeSecret: true });
}

export async function statusWatch(id) {
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) throw bad400("id must be a 32-char hex watch id");
  const w = await getWatch(id);
  if (!w) throw Object.assign(new Error("watch not found"), { status: 404 });
  return publicWatch(w);
}

const CRON_BUDGET_MS = 50000;

export const TOKEN_WATCH_DAYS = 30;
export const TOKEN_WATCH_PRICE = "$3.00";
export const TELEGRAM_CHAT_RE = /^-?\d{5,20}$/;

export function parseTokenWatchInput({ chain = "base", token, address, webhookUrl, telegramChatId } = {}) {
  const c = typeof chain === "string" ? chain.trim().toLowerCase() : "base";
  if (!WATCH_CHAINS.includes(c)) throw bad400("chain must be one of " + WATCH_CHAINS.join(", "));
  const a = typeof (token ?? address) === "string" ? String(token ?? address).trim() : "";
  if (c === "solana") {
    if (!isPubkey(a)) throw bad400("token must be a Solana mint pubkey");
  } else if (!EVM_RE.test(a)) {
    throw bad400("token must be a 0x-prefixed 20-byte EVM address");
  }
  const wh = typeof webhookUrl === "string" && webhookUrl.trim() ? webhookUrl.trim() : null;
  const tg = telegramChatId != null && String(telegramChatId).trim() ? String(telegramChatId).trim() : null;
  if (!wh && !tg) throw bad400("provide at least one alert target: webhookUrl (https://...) or telegramChatId (numeric Telegram chat id)");
  if (tg && !TELEGRAM_CHAT_RE.test(tg)) throw bad400("telegramChatId must be a numeric Telegram chat/channel ID (e.g. 123456789 or -100...)");
  return { chain: c, type: "token", address: c === "solana" ? a : getAddress(a), webhookUrl: wh, telegramChatId: tg, days: TOKEN_WATCH_DAYS, price: TOKEN_WATCH_PRICE };
}

export async function deliverTelegram(watch, payload, { fetchFn = fetch, botToken = process.env.TELEGRAM_BOT_TOKEN } = {}) {
  if (!botToken) throw new Error("TELEGRAM_BOT_TOKEN not configured");
  const lines = [
    `🚨 Automaton Token Watch Alert (${payload.chain})`,
    `Token: ${payload.address}`,
    ...(payload.alerts || []).map(a => `• [${a.key || a.kind || "alert"}] ${a.text}`),
    `Watch ID: ${payload.id}`,
  ];
  const r = await fetchFn(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: watch.telegramChatId, text: lines.join("\n"), disable_web_page_preview: true }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error("telegram HTTP " + r.status);
}

export async function deliverAlerts(watch, payload, opts = {}) {
  const errs = [];
  if (watch.webhookUrl) {
    try { await deliverWebhook(watch, payload, opts); } catch (e) { errs.push("webhook: " + e.message); }
  }
  if (watch.telegramChatId) {
    try { await deliverTelegram(watch, payload, opts); } catch (e) { errs.push("telegram: " + e.message); }
  }
  if (errs.length) throw new Error(errs.join("; "));
}

export async function createTokenWatch(input, { now = Date.now(), snapshotFn = snapshot, lookup, putWatchFn = putWatch } = {}) {
  requireDurableStore();
  const p = parseTokenWatchInput(input);
  if (p.webhookUrl) await assertSafeWebhookUrl(p.webhookUrl, lookup ? { lookup } : {});
  if (p.telegramChatId && !process.env.TELEGRAM_BOT_TOKEN) {
    throw Object.assign(new Error("Telegram alert delivery is not configured on this server"), { status: 503 });
  }
  const snap = await snapshotFn(p.chain, p.address, { type: "token" });
  if (snap.notMint) throw bad400("that's not a solana token mint, so there's nothing to watch");
  if (p.chain !== "solana" && snap.supply == null && !snap.gone) throw bad400("that contract doesn't answer totalSupply(), so it doesn't look like a token we can watch");
  const { state } = diffSnapshots({}, snap, now);
  const id = createHash("sha256").update(randomBytes(32)).digest("hex").slice(0, 32);
  const secret = p.webhookUrl ? randomBytes(24).toString("hex") : null;
  const watch = {
    id, secret, chain: p.chain, type: "token", address: p.address,
    webhookUrl: p.webhookUrl, telegramChatId: p.telegramChatId,
    days: p.days, price: p.price, createdAt: now, expiresAt: now + p.days * 86400e3,
    lastCheckedAt: now, lastAlertAt: null, alertCount: 0, lastError: null,
    baseline: describeBaseline(snap), state,
  };
  await putWatchFn(watch);
  return {
    ...publicWatch(watch, { includeSecret: Boolean(secret) }),
    statusUrl: `/v1/watch/${id}`,
    monitoredEvents: ["owner change", "proxy upgrade", "mint / supply jump", "large LP removal (>50%)", "top holder >10%"],
    ...(p.telegramChatId ? { telegramBot: "@automaton_check_bot", telegramNote: "Make sure you have pressed /start on @automaton_check_bot (or added it to your group/channel) so Telegram allows alert delivery." } : {}),
  };
}

export async function runWatchCron({ now = Date.now(), snapshotFn = snapshot, deliver = deliverAlerts, deadline = now + CRON_BUDGET_MS } = {}) {
  if (!hasDurableStore()) return { ok: true, skipped: "no durable store", checked: 0, alerted: 0, expired: 0 };
  const state = await loadState();
  const active = listActive(state, now);
  const expired = Object.values(state.watches).filter(w => w && w.expiresAt <= now).length;
  let checked = 0, alerted = 0, errors = 0, pending = 0;
  for (const w of active) {
    if (Date.now() >= deadline) { pending = active.length - checked; break; }
    try {
      const snap = await snapshotFn(w.chain, w.address, { type: w.type });
      const { alerts, state: st } = diffSnapshots(w.state, snap, Date.now());
      w.state = st; w.lastCheckedAt = Date.now(); w.lastError = null;
      if (alerts.length) {
        const payload = {
          type: "watch.alerts",
          id: w.id,
          chain: w.chain,
          watchType: w.type,
          address: w.address,
          at: new Date(w.lastCheckedAt).toISOString(),
          alerts,
        };
        await deliver(w, payload);
        w.lastAlertAt = w.lastCheckedAt; w.alertCount = (w.alertCount || 0) + alerts.length; alerted++;
      }
      checked++;
    } catch (e) {
      w.lastError = String(e.message || e).slice(0, 200); w.lastCheckedAt = Date.now(); errors++; checked++;
    }
    state.watches[w.id] = w;
  }
  await saveState(state);
  return { ok: true, checked, alerted, errors, expired, pending };
}
