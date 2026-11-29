// Durable store for prepaid agent watches.
// Order: an injected test store, then Upstash/Vercel KV, then Vercel Blob, then a local JSON file.
// Runtime Cache is intentionally not used: it can evict, and a prepaid watch can last 30 days.
// Tests stay on an in-memory store unless one is injected. Do not accept payment unless a durable store is configured.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const KEY = "agent-watches-v1";
let injected = null;
const memory = { value: emptyState() };

export function emptyState() { return { watches: {} }; }

export function setWatchStore(store) { injected = store; }
export function memoryStore(initial = emptyState()) {
  let value = initial;
  return { async load() { return value; }, async save(v) { value = v; return v; } };
}

function kvConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

function kvStore(cfg) {
  const headers = { Authorization: `Bearer ${cfg.token}` };
  return {
    async load() {
      const r = await fetch(`${cfg.url}/get/${KEY}`, { headers, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw Object.assign(new Error("watch store read failed: " + r.status), { status: 502 });
      const j = await r.json();
      if (j.result == null) return emptyState();
      return typeof j.result === "string" ? JSON.parse(j.result) : j.result;
    },
    async save(state) {
      const r = await fetch(`${cfg.url}/set/${KEY}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(JSON.stringify(state)), signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw Object.assign(new Error("watch store write failed: " + r.status), { status: 502 });
      return state;
    },
  };
}

function blobStore(token) {
  const pathname = `${KEY}.json`;
  return {
    async load() {
      const { get } = await import("@vercel/blob");
      const r = await get(pathname, { access: "private", token, useCache: false });
      if (!r || r.statusCode !== 200 || !r.stream) return emptyState();
      return JSON.parse(await new Response(r.stream).text());
    },
    async save(state) {
      const { put } = await import("@vercel/blob");
      await put(pathname, JSON.stringify(state), { access: "private", allowOverwrite: true, addRandomSuffix: false, token, contentType: "application/json" });
      return state;
    },
  };
}

function fileStore() {
  const path = process.env.WATCH_FILE || ".cache/agent-watches.json";
  return {
    async load() {
      try { return JSON.parse(await readFile(path, "utf8")); }
      catch (e) { if (e.code === "ENOENT") return emptyState(); throw e; }
    },
    async save(state) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify(state));
      return state;
    },
  };
}

export function hasDurableStore() {
  if (injected) return true;
  if (kvConfig()) return true;
  if (process.env.BLOB_READ_WRITE_TOKEN) return true;
  if (process.env.WATCH_FILE) return true;
  return false;
}

export async function activeStore() {
  if (injected) return injected;
  if (process.env.NODE_TEST_CONTEXT && !process.env.WATCH_FILE) {
    return { async load() { return memory.value; }, async save(v) { memory.value = v; return v; } };
  }
  const kv = kvConfig();
  if (kv) return kvStore(kv);
  if (process.env.BLOB_READ_WRITE_TOKEN) return blobStore(process.env.BLOB_READ_WRITE_TOKEN);
  if (!process.env.NODE_TEST_CONTEXT || process.env.WATCH_FILE) return fileStore();
  return { async load() { return memory.value; }, async save(v) { memory.value = v; return v; } };
}

export async function loadState() {
  const s = await (await activeStore()).load();
  if (!s || typeof s !== "object" || typeof s.watches !== "object" || !s.watches) return emptyState();
  return s;
}

export async function saveState(state) { return (await activeStore()).save(state); }

export async function putWatch(watch) {
  const state = await loadState();
  state.watches[watch.id] = watch;
  await saveState(state);
  return watch;
}

export async function getWatch(id) {
  const state = await loadState();
  return state.watches[id] || null;
}

export async function updateWatch(id, fn) {
  const state = await loadState();
  const cur = state.watches[id];
  if (!cur) return null;
  const next = await fn(cur);
  if (next) state.watches[id] = next;
  await saveState(state);
  return next;
}

export function listActive(state, now = Date.now()) {
  return Object.values(state.watches || {}).filter(w => w && w.expiresAt > now);
}
