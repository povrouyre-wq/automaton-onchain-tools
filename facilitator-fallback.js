// CDP-primary facilitator with PayAI fallback (approved by Michael, Dec 31 2026).
// Why: Coinbase's x402 Bazaar only indexes an endpoint after the CDP facilitator settles a payment for it.
// Safety: a payment must never settle twice. Verify never moves funds, so verify falls back on any CDP
// failure. Settle falls back to PayAI only when CDP gave a definite answer that it did NOT settle
// (an HTTP error response, or HTTP 200 with success:false and no transaction). On a CDP settle timeout,
// network error or unreadable response, CDP may already have broadcast the transfer, so we do NOT fall
// back and the error is passed through unchanged.
import { HTTPFacilitatorClient } from "@x402/core/server";
import { createFacilitatorConfig } from "@coinbase/x402";

export const PAYAI_URL = "https://facilitator.payai.network";
const SOLANA_NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const COOLDOWN_MS = Number(process.env.CDP_COOLDOWN_MS || 10 * 60 * 1000);
const short = e => String(e?.message || e).replace(/[A-Za-z0-9+\/=_-]{40,}/g, "[redacted]").slice(0, 200);
const isTimeout = e => e?.name === "FacilitatorTimeoutError" || /timed? ?out|abort/i.test(String(e?.message || ""));
const statusOf = e => Number(e?.statusCode) || Number(/\((\d{3})\)/.exec(String(e?.message || ""))?.[1]) || 0;

export class FallbackFacilitatorClient {
  constructor({ primary, fallback, primaryName = "cdp", fallbackName = "payai", log = console } = {}) {
    this.primary = primary; this.fallback = fallback; this.primaryName = primaryName; this.fallbackName = fallbackName; this.log = log;
    this.url = primary.url; this.cdpDownUntil = 0; this.altSolanaFeePayers = []; this.lastSettle = null;
    this.stats = { cdpSettled: 0, payaiSettled: 0, fallbacks: 0 };
  }
  get cdpCoolingDown() { return Date.now() < this.cdpDownUntil; }
  coolDown(why) { this.cdpDownUntil = Date.now() + COOLDOWN_MS; this.log.warn(`facilitator: ${this.primaryName} unavailable (${why}); using ${this.fallbackName} for ${Math.round(COOLDOWN_MS / 1000)} s`); }

  // Solana: the 402 advertises one feePayer, and a Solana payment can only be settled by the facilitator that owns it.
  // If the client signed for the fallback's fee payer, send it straight to the fallback.
  wantsFallbackFeePayer(paymentPayload, requirements) {
    const net = requirements?.network || paymentPayload?.accepted?.network || "";
    if (!String(net).startsWith("solana:")) return false;
    const fp = paymentPayload?.accepted?.extra?.feePayer || requirements?.extra?.feePayer;
    return !!fp && this.altSolanaFeePayers.includes(fp);
  }

  async verify(paymentPayload, requirements) {
    if (this.wantsFallbackFeePayer(paymentPayload, requirements) || this.cdpCoolingDown) return this.fallback.verify(paymentPayload, requirements);
    let res;
    try { res = await this.primary.verify(paymentPayload, requirements); }
    catch (e) {
      const st = statusOf(e);
      this.log.warn(`facilitator: ${this.primaryName} verify failed (${st || (isTimeout(e) ? "timeout" : "error")}): ${short(e)}; retrying on ${this.fallbackName}`);
      if (st === 401 || st === 402 || st === 403 || st === 429 || st >= 500 || !st) this.coolDown(`verify ${st || "timeout/network"}`);
      this.stats.fallbacks++;
      return this.fallback.verify(paymentPayload, requirements);
    }
    if (res && res.isValid === false) {
      // Could be a CDP account problem (e.g. payment-method-required) rather than a bad payment. PayAI decides.
      this.log.warn(`facilitator: ${this.primaryName} verify invalid (${String(res.invalidReason || "").slice(0, 80)}); retrying on ${this.fallbackName}`);
      this.stats.fallbacks++;
      try { return await this.fallback.verify(paymentPayload, requirements); } catch { return res; }
    }
    return res;
  }

  async settle(paymentPayload, requirements) {
    if (this.wantsFallbackFeePayer(paymentPayload, requirements) || this.cdpCoolingDown) {
      const r = await this.fallback.settle(paymentPayload, requirements);
      this.note(this.fallbackName, r, this.wantsFallbackFeePayer(paymentPayload, requirements) ? "solana fee payer" : "cdp cooldown");
      return r;
    }
    let res;
    try { res = await this.primary.settle(paymentPayload, requirements); }
    catch (e) {
      const st = statusOf(e);
      const definiteNoSettle = st >= 400 && !e?.transaction && e?.errorReason !== "settlement_pending";
      if (!definiteNoSettle) { this.note(this.primaryName, null, `unclear failure, no fallback: ${short(e)}`); throw e; }
      if ([401, 402, 403, 429].includes(st) || st >= 500) this.coolDown(`settle ${st} ${short(e).slice(0, 80)}`);
      this.log.warn(`facilitator: ${this.primaryName} settle refused (${st}): ${short(e)}; retrying on ${this.fallbackName}`);
      this.stats.fallbacks++;
      const r = await this.fallback.settle(paymentPayload, requirements);
      this.note(this.fallbackName, r, `${this.primaryName} refused ${st}`);
      return r;
    }
    if (res && res.success === false && !res.transaction && res.errorReason !== "settlement_pending") {
      this.log.warn(`facilitator: ${this.primaryName} settle unsuccessful (${String(res.errorReason || "").slice(0, 80)}); retrying on ${this.fallbackName}`);
      this.stats.fallbacks++;
      const r = await this.fallback.settle(paymentPayload, requirements);
      this.note(this.fallbackName, r, `${this.primaryName} unsuccessful`);
      return r;
    }
    if (res?.success) this.cdpDownUntil = 0;
    this.note(this.primaryName, res, "");
    return res;
  }
  note(who, r, why) {
    if (r?.success) { if (who === this.primaryName) this.stats.cdpSettled++; else this.stats.payaiSettled++; }
    this.lastSettle = { facilitator: who, success: !!r?.success, tx: r?.transaction || "", why };
    this.log.log(`facilitator settle: ${who} success=${!!r?.success} tx=${r?.transaction || "-"} network=${r?.network || "-"}${why ? " (" + why + ")" : ""}`);
  }

  // Supported kinds: prefer CDP's (fee payer etc.), add PayAI's Solana fee payers as extra accepts when they differ,
  // and fall back to PayAI's list if CDP cannot answer. Never throws if either facilitator answers.
  async getSupported() {
    const [a, b] = await Promise.allSettled([this.primary.getSupported(), this.fallback.getSupported()]);
    const cdp = a.status === "fulfilled" ? a.value : null, pay = b.status === "fulfilled" ? b.value : null;
    if (!cdp && !pay) throw a.reason || b.reason;
    if (!cdp) { this.log.warn(`facilitator: ${this.primaryName} /supported unavailable: ${short(a.reason)}`); return pay; }
    if (!pay) return cdp;
    const base = { ...cdp, kinds: [...(cdp.kinds || [])], extensions: [...new Set([...(cdp.extensions || []), ...(pay.extensions || [])])] };
    const cdpSol = base.kinds.filter(k => k?.network === SOLANA_NETWORK && k?.scheme === "exact" && k?.x402Version === 2);
    const paySol = (pay.kinds || []).filter(k => k?.network === SOLANA_NETWORK && k?.scheme === "exact" && k?.x402Version === 2);
    const cdpFee = new Set([...cdpSol.map(k => k.extra?.feePayer), ...Object.values(cdp.signers || {}).flat()].filter(Boolean));
    this.altSolanaFeePayers = [];
    if (!cdpSol.length && paySol.length) { base.kinds.push(...paySol); this.altSolanaFeePayers.push(...paySol.map(k => k.extra?.feePayer).filter(Boolean)); }
    else for (const k of paySol) { const fp = k.extra?.feePayer; if (fp && !cdpFee.has(fp) && !this.altSolanaFeePayers.includes(fp)) this.altSolanaFeePayers.push(fp); }
    // PayAI may list several signers; any PayAI signer that is not CDP's is a fallback fee payer.
    for (const s of Object.values(pay.signers || {}).flat()) if (typeof s === "string" && !s.startsWith("0x") && !cdpFee.has(s) && !this.altSolanaFeePayers.includes(s) && paySol.length) this.altSolanaFeePayers.push(s);
    return base;
  }
}

// Adds a second Solana accepts[] entry (same price/payTo) for each fallback fee payer, so Solana buyers can pay
// through PayAI when CDP cannot settle. EVM accepts are unchanged.
export function advertiseAlternateSolanaFeePayers(server, client) {
  const orig = server.buildPaymentRequirementsFromOptions.bind(server);
  server.buildPaymentRequirementsFromOptions = async (opts, ctx) => {
    const reqs = await orig(opts, ctx);
    const alts = client?.altSolanaFeePayers || [];
    if (!alts.length) return reqs;
    const out = [];
    for (const r of reqs) {
      out.push(r);
      if (r.network === SOLANA_NETWORK && r.scheme === "exact") for (const fp of alts) if (fp !== r.extra?.feePayer && !out.some(o => o.network === r.network && o.extra?.feePayer === fp)) out.push({ ...r, extra: { ...(r.extra || {}), feePayer: fp } });
    }
    return out;
  };
  return server;
}

export function createCdpPayaiClient({ timeoutMs } = {}) {
  const primary = new HTTPFacilitatorClient({ ...createFacilitatorConfig(process.env.CDP_API_KEY_ID, process.env.CDP_API_KEY_SECRET), ...(timeoutMs ? { timeoutMs } : {}) });
  const fallback = new HTTPFacilitatorClient({ url: process.env.FALLBACK_FACILITATOR_URL || PAYAI_URL, ...(timeoutMs ? { timeoutMs } : {}) });
  return new FallbackFacilitatorClient({ primary, fallback });
}
