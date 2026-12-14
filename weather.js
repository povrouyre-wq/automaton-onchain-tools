// Current conditions and a 7-day forecast.
// Global: MET Norway locationforecast 2.0 compact (CC BY 4.0 and NLOD 2.0). User-Agent is required,
// and responses are cached with ETag / Expires so a warm instance does not refetch.
// United States: api.weather.gov (public domain) when the point is in the US; MET Norway if that call fails.
import { geocode, GEONAMES_ATTRIBUTION } from "./places.js";

export const MET_ATTRIBUTION = {
  source: "MET Norway",
  product: "locationforecast/2.0/compact",
  license: "CC BY 4.0 and NLOD 2.0",
  url: "https://api.met.no/weatherapi/locationforecast/2.0/",
  licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  notice: "Based on data from MET Norway (api.met.no). Licensed under CC BY 4.0 and the Norwegian Licence for Open Government Data (NLOD) 2.0. MET Norway does not endorse this service.",
};
export const NWS_ATTRIBUTION = {
  source: "U.S. National Weather Service",
  product: "api.weather.gov",
  license: "public domain",
  url: "https://www.weather.gov/",
  notice: "Forecast from the U.S. National Weather Service (api.weather.gov). This data is in the public domain.",
};

const UA_MET = "automaton-onchain-tools/1.22 (+https://automaton-tx-explainer.vercel.app)";
const UA_NWS = "automaton-tx-explainer.vercel.app, https://github.com/povrouyre-wq/automaton-onchain-tools";
const MET_URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact";
const DISCLAIMER = "Forecasts and current conditions are estimates from the named source. They are not a weather warning and not a guarantee. Check an official warning source before safety decisions.";
const defaultCache = new Map();

const SYMBOLS = {
  clearsky: "Clear", fair: "Fair", partlycloudy: "Partly cloudy", cloudy: "Cloudy", fog: "Fog",
  rainshowers: "Rain showers", rainshowersandthunder: "Rain showers and thunder",
  rain: "Rain", lightrain: "Light rain", heavyrain: "Heavy rain",
  lightrainandthunder: "Light rain and thunder", rainandthunder: "Rain and thunder", heavyrainandthunder: "Heavy rain and thunder",
  sleet: "Sleet", lightsleet: "Light sleet", heavysleet: "Heavy sleet", lightsleetandthunder: "Light sleet and thunder", sleetandthunder: "Sleet and thunder",
  snow: "Snow", lightsnow: "Light snow", heavysnow: "Heavy snow", snowandthunder: "Snow and thunder",
  snowshowers: "Snow showers", lightsnowshowers: "Light snow showers", heavysnowshowers: "Heavy snow showers",
  sleetshowers: "Sleet showers", lightsleetshowers: "Light sleet showers",
};
const COMPASS_TO_DEG = { N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5, S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5 };

const r1 = n => (n == null || !Number.isFinite(+n) ? null : Math.round(+n * 10) / 10);
const fail = (status, message) => Object.assign(new Error(message), { status });
function headerGet(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === want) return v;
  return null;
}
function expiryFrom(res, now) {
  const cc = headerGet(res.headers, "cache-control") || "";
  const maxAge = /(?:^|,)\s*max-age=(\d+)/i.exec(cc);
  if (maxAge) return now + Math.min(Number(maxAge[1]), 7200) * 1000;
  const exp = Date.parse(headerGet(res.headers, "expires") || "");
  if (Number.isFinite(exp)) return Math.min(Math.max(exp, now + 15000), now + 7200e3);
  return now + 30 * 60 * 1000;
}
function mapNet(e) {
  if (e?.status) return e;
  const timed = e?.name === "TimeoutError" || e?.name === "AbortError" || /timeout/i.test(e?.message || "");
  return fail(timed ? 504 : 502, timed ? "weather upstream timeout, not charged" : "weather upstream unavailable, not charged");
}
async function drop(res) { try { await res.body?.cancel?.(); } catch { /* already closed */ } }

async function getJson(url, { fetchImpl, headers, cache, timeoutMs }) {
  const now = Date.now();
  const hit = cache.get(url);
  if (hit && hit.freshUntil > now) return hit;
  const h = { ...headers };
  if (hit?.etag) h["if-none-match"] = hit.etag;
  if (hit?.lastModified) h["if-modified-since"] = hit.lastModified;
  let res;
  try { res = await fetchImpl(url, { headers: h, signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) { throw mapNet(e); }
  if (res.status === 304 && hit) { hit.freshUntil = expiryFrom(res, now); await drop(res); return hit; }
  if (res.status === 404) { await drop(res); throw fail(404, "not found"); }
  if (res.status !== 200 && res.status !== 203) { await drop(res); throw fail(502, `weather upstream ${res.status}, not charged`); }
  let body;
  try { body = await res.json(); }
  catch { throw fail(502, "weather upstream unreadable, not charged"); }
  const entry = { body, deprecated: res.status === 203, etag: headerGet(res.headers, "etag"), lastModified: headerGet(res.headers, "last-modified"), freshUntil: expiryFrom(res, now) };
  cache.set(url, entry);
  return entry;
}

export function shouldTryNws(loc) {
  const near = loc.distanceKm == null || loc.distanceKm <= 200;
  if (loc.countryCode && near) return loc.countryCode === "US";
  return inUsBox(loc.latitude, loc.longitude);
}
function inUsBox(lat, lon) {
  if (lat >= 24 && lat <= 49.5 && lon >= -125 && lon <= -66) return true;
  if (lat >= 51 && lat <= 72 && lon >= -170 && lon <= -129) return true;
  if (lat >= 18.5 && lat <= 22.5 && lon >= -161 && lon <= -154) return true;
  if (lat >= 17.5 && lat <= 18.6 && lon >= -67.5 && lon <= -65) return true;
  return false;
}
function locate(q) {
  const g = geocode(q);
  return {
    latitude: g.mode === "reverse" ? g.queryLatitude : g.result.latitude,
    longitude: g.mode === "reverse" ? g.queryLongitude : g.result.longitude,
    countryCode: g.result.countryCode,
    distanceKm: g.distanceKm,
    timezone: g.result.timezone,
    geocode: g,
  };
}
function placeBlock(g) {
  const r = g.result;
  return {
    name: r.name, country: r.country, countryCode: r.countryCode, admin1: r.admin1, admin1Code: r.admin1Code,
    latitude: r.latitude, longitude: r.longitude, timezone: r.timezone, population: r.population, geonameId: r.geonameId,
    distanceKm: g.distanceKm,
    alternatives: (g.alternatives || []).slice(0, 3).map(a => ({ name: a.name, admin1: a.admin1, countryCode: a.countryCode, population: a.population })),
    alternativeCount: g.alternativeCount || 0,
  };
}
function symbolLabel(code) {
  if (!code) return null;
  const base = String(code).replace(/_(day|night|polartwilight)$/, "");
  return SYMBOLS[base] || base.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}
function compass(deg) {
  if (deg == null || !Number.isFinite(+deg)) return null;
  const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const n = ((+deg % 360) + 360) % 360;
  return dirs[Math.round(n / 22.5) % 16];
}
function fToC(f) { return r1((+f - 32) * 5 / 9); }
function mphTextToMps(text) {
  const nums = String(text || "").match(/\d+(?:\.\d+)?/g);
  if (!nums?.length) return null;
  const mph = nums.reduce((s, n) => s + Number(n), 0) / nums.length;
  return r1(mph * 0.44704);
}
function localDate(iso, tz) {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)); }
  catch { return String(iso).slice(0, 10); }
}
function blankPeriod() {
  return { start: null, end: null, temperatureC: null, temperatureMinC: null, temperatureMaxC: null, precipitationMm: null, precipitationChancePct: null, humidityPct: null, windSpeedMps: null, windFromDegrees: null, wind: null, summary: null, symbol: null, detail: null };
}

function metPeriod(step) {
  const data = step.data || {}, inst = data.instant?.details || {};
  const slot = data.next_1_hours || data.next_6_hours || data.next_12_hours || {};
  const hours = data.next_1_hours ? 1 : data.next_6_hours ? 6 : 12;
  const startMs = Date.parse(step.time);
  const precip = data.next_1_hours?.details?.precipitation_amount ?? (data.next_1_hours ? 0 : data.next_6_hours?.details?.precipitation_amount);
  const symbol = slot.summary?.symbol_code || null;
  const p = blankPeriod();
  p.start = step.time;
  p.end = Number.isFinite(startMs) ? new Date(startMs + hours * 3600e3).toISOString() : null;
  p.temperatureC = r1(inst.air_temperature);
  p.precipitationMm = precip == null ? null : r1(precip);
  p.humidityPct = r1(inst.relative_humidity);
  p.windSpeedMps = r1(inst.wind_speed);
  p.windFromDegrees = r1(inst.wind_from_direction);
  p.wind = p.windSpeedMps == null ? null : `${p.windSpeedMps} m/s${compass(p.windFromDegrees) ? " " + compass(p.windFromDegrees) : ""}`;
  p.summary = symbolLabel(symbol);
  p.symbol = symbol;
  return p;
}
function nwsPeriod(period, { hourly }) {
  const unit = period.temperatureUnit || "F";
  const temp = period.temperature == null ? null : (unit === "C" ? r1(period.temperature) : fToC(period.temperature));
  const p = blankPeriod();
  p.start = period.startTime || null;
  p.end = period.endTime || null;
  p.temperatureC = temp;
  if (!hourly && period.isDaytime) p.temperatureMaxC = temp;
  if (!hourly && period.isDaytime === false) p.temperatureMinC = temp;
  const chance = period.probabilityOfPrecipitation?.value;
  p.precipitationChancePct = chance == null ? null : Math.round(+chance);
  p.humidityPct = r1(period.relativeHumidity?.value);
  p.windSpeedMps = mphTextToMps(period.windSpeed);
  p.windFromDegrees = COMPASS_TO_DEG[period.windDirection] ?? null;
  p.wind = period.windSpeed ? `${period.windSpeed}${period.windDirection ? " " + period.windDirection : ""}` : null;
  p.summary = period.shortForecast || period.detailedForecast || null;
  p.detail = period.detailedForecast || null;
  return p;
}
function pickCurrentStep(steps, now) {
  let best = steps[0];
  for (const step of steps) {
    const t = Date.parse(step.time);
    if (!Number.isFinite(t)) continue;
    if (t <= now + 30 * 60 * 1000) best = step;
    else break;
  }
  return best;
}
function dailyFrom(periods, tz) {
  const days = new Map();
  for (const p of periods) {
    if (!p.start) continue;
    const date = localDate(p.start, tz);
    let day = days.get(date);
    if (!day) { day = { date, min: null, max: null, precip: 0, precipKnown: false, summaries: [] }; days.set(date, day); }
    for (const t of [p.temperatureMinC, p.temperatureMaxC, p.temperatureC]) {
      if (t == null) continue;
      day.min = day.min == null ? t : Math.min(day.min, t);
      day.max = day.max == null ? t : Math.max(day.max, t);
    }
    if (p.precipitationMm != null) { day.precip += p.precipitationMm; day.precipKnown = true; }
    if (p.summary && day.summaries.length < 3 && !day.summaries.includes(p.summary)) day.summaries.push(p.summary);
  }
  return [...days.values()].slice(0, 7).map(d => ({
    date: d.date, temperatureMinC: r1(d.min), temperatureMaxC: r1(d.max),
    precipitationMm: d.precipKnown ? r1(d.precip) : null, summary: d.summaries.join(", ") || null,
  }));
}
function sentence(name, cond) {
  const bits = [];
  if (cond.temperatureC != null) bits.push(`${cond.temperatureC}°C`);
  if (cond.summary) bits.push(cond.summary);
  if (cond.windSpeedMps != null) bits.push(`wind ${cond.windSpeedMps} m/s${compass(cond.windFromDegrees) ? " from " + compass(cond.windFromDegrees) : ""}`);
  return `${name || "This location"}: ${bits.join(", ")}.`;
}
function credits(source, triedNws) {
  const attribution = [source === "nws" ? NWS_ATTRIBUTION : MET_ATTRIBUTION, GEONAMES_ATTRIBUTION];
  return {
    attribution,
    credit: attribution.map(a => a.notice).join(" "),
    sourceNote: source === "met-norway" && triedNws ? "The National Weather Service did not return a forecast for this point. MET Norway was used instead." : null,
  };
}

async function metForecast(lat, lon, opts) {
  const url = `${MET_URL}?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;
  const entry = await getJson(url, { fetchImpl: opts.fetchImpl, cache: opts.cache, timeoutMs: 8000, headers: { accept: "application/json", "user-agent": UA_MET } });
  const steps = entry.body?.properties?.timeseries;
  if (!Array.isArray(steps) || !steps.length) throw fail(502, "weather upstream empty, not charged");
  return { steps, updated: entry.body.properties?.meta?.updated_at || null, deprecated: entry.deprecated };
}
async function nwsForecast(lat, lon, kind, opts) {
  try {
    const pointsUrl = `https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`;
    const headers = { accept: "application/geo+json", "user-agent": UA_NWS };
    const points = await getJson(pointsUrl, { fetchImpl: opts.fetchImpl, cache: opts.cache, timeoutMs: 6000, headers });
    const next = kind === "current" ? points.body?.properties?.forecastHourly : points.body?.properties?.forecast;
    if (!next) return null;
    const doc = await getJson(next, { fetchImpl: opts.fetchImpl, cache: opts.cache, timeoutMs: 6000, headers });
    const periods = doc.body?.properties?.periods;
    if (!Array.isArray(periods) || !periods.length) return null;
    return { periods, updated: doc.body.properties?.updated || doc.body.properties?.generatedAt || null, deprecated: points.deprecated || doc.deprecated, timezone: points.body?.properties?.timeZone || null };
  } catch (e) {
    if (e.status === 400) throw e;
    return null;
  }
}

function finish(kind, loc, source, issuedAt, payload, extra) {
  const label = loc.geocode.mode === "reverse" && loc.distanceKm > 30 ? null : loc.geocode.result?.name;
  const credit = credits(source, extra.triedNws);
  const base = {
    type: kind === "current" ? "weather-current" : "weather-forecast",
    query: loc.geocode.query, mode: loc.geocode.mode,
    coordinates: { latitude: extra.lat, longitude: extra.lon },
    place: placeBlock(loc.geocode),
    source, issuedAt: issuedAt || null,
    units: { temperature: "celsius", windSpeed: "m/s", precipitation: "mm" },
    ...credit,
    deprecatedProduct: !!extra.deprecated,
    disclaimer: DISCLAIMER,
  };
  if (kind === "current") {
    base.now = payload;
    base.summary = sentence(label, payload);
    return base;
  }
  base.periods = payload;
  base.daily = dailyFrom(payload, loc.timezone);
  base.summary = payload[0] ? sentence(label, payload[0]) : null;
  base.coverage = source === "nws"
    ? "U.S. National Weather Service forecast periods, about 7 days."
    : "MET Norway locationforecast 2.0 compact timesteps for the next 7 days (hourly, then 6-hourly).";
  return base;
}

async function load(q, kind, opts) {
  const loc = locate(q);
  const lat = Math.round(loc.latitude * 10000) / 10000;
  const lon = Math.round(loc.longitude * 10000) / 10000;
  const fetchImpl = opts.fetchImpl || fetch;
  const cache = opts.cache || defaultCache;
  const call = { fetchImpl, cache };
  const triedNws = shouldTryNws(loc);
  if (triedNws) {
    const nws = await nwsForecast(lat, lon, kind, call);
    if (nws) {
      const periods = nws.periods.map(p => nwsPeriod(p, { hourly: kind === "current" }));
      const issued = nws.updated;
      if (kind === "current") return finish("current", loc, "nws", issued, periods[0], { lat, lon, triedNws, deprecated: nws.deprecated });
      return finish("forecast", { ...loc, timezone: loc.timezone || nws.timezone }, "nws", issued, periods.slice(0, 14), { lat, lon, triedNws, deprecated: nws.deprecated });
    }
  }
  let met;
  try { met = await metForecast(lat, lon, call); }
  catch (e) { throw mapNet(e); }
  const now = opts.now || Date.now();
  if (kind === "current") {
    return finish("current", loc, "met-norway", met.updated, metPeriod(pickCurrentStep(met.steps, now)), { lat, lon, triedNws, deprecated: met.deprecated });
  }
  const start = met.steps.findIndex(s => Date.parse(s.time) > now - 90 * 60 * 1000);
  const steps = met.steps.slice(start < 0 ? 0 : start).filter(s => Date.parse(s.time) <= now + 7 * 864e5).slice(0, 72);
  if (!steps.length) throw fail(502, "weather upstream empty, not charged");
  return finish("forecast", loc, "met-norway", met.updated, steps.map(metPeriod), { lat, lon, triedNws, deprecated: met.deprecated });
}

export function weatherCurrent(q, opts = {}) { return load(q, "current", opts); }
export function weatherForecast(q, opts = {}) { return load(q, "forecast", opts); }
export function clearWeatherCache() { defaultCache.clear(); }
