// Offline city lookup over a bundled GeoNames cities15000 extract (CC BY 4.0).
// https://www.geonames.org/ — credit is required on every response that uses it.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const pack = JSON.parse(gunzipSync(readFileSync(new URL("./assets/geonames-cities.json.gz", import.meta.url))));
const admin1 = pack.admin1 || {};
const countryNames = pack.countryNames || {};
const countryAlias = pack.countryAlias || {};

// fold() must match scripts/build-geonames.mjs. expand() is query-time only.
function fold(s) {
  return String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’.]/g, "").replace(/[-_]/g, " ").replace(/\s+/g, " ").trim();
}
function expand(s) {
  return fold(s).replace(/\bst\b/g, "saint").replace(/\bmt\b/g, "mount").replace(/\bft\b/g, "fort");
}

const cities = (pack.cities || []).map(([id, name, ascii, lat, lon, cc, a1, pop, tz]) => ({ id, name, ascii: ascii || "", lat, lon, cc, a1, pop, tz }));
const index = new Map();
function addKey(key, city) {
  if (!key) return;
  let arr = index.get(key);
  if (!arr) index.set(key, arr = []);
  if (!arr.includes(city)) arr.push(city);
}
for (const city of cities) {
  addKey(expand(city.name), city);
  if (city.ascii) addKey(expand(city.ascii), city);
}

// Short names agents actually type. Applied only when the name itself is not already a city key.
const ALIASES = { nyc: "new york city", sf: "san francisco", la: "los angeles", dc: "washington" };

export const GEONAMES_ATTRIBUTION = {
  source: "GeoNames",
  license: "CC BY 4.0",
  url: "https://www.geonames.org/",
  licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  notice: pack.notice,
};
export const CITY_MIN_POPULATION = pack.minPopulation || 15000;
export const cityCount = cities.length;

const bad = message => Object.assign(new Error(message), { status: 400 });

export function parsePlace(q) {
  if (typeof q !== "string") throw bad("place must be a city name or latitude,longitude");
  const text = q.trim();
  if (text.length < 2 || text.length > 80) throw bad("place must be 2 to 80 characters");
  if (/[\u0000-\u001f]/.test(text)) throw bad("place has invalid characters");
  const coord = text.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (coord) {
    const lat = Number(coord[1]), lon = Number(coord[2]);
    if (lat < -90 || lat > 90) throw bad("latitude must be between -90 and 90");
    if (lon < -180 || lon > 180) throw bad("longitude must be between -180 and 180");
    return { mode: "reverse", lat, lon, text };
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .,'’-]{0,79}$/u.test(text)) throw bad("place must be a city name or latitude,longitude");
  return { mode: "forward", text };
}

function adminLabel(city) {
  return admin1[`${city.cc}.${city.a1}`] || null;
}
function present(city, distanceKm) {
  return {
    name: city.name,
    asciiName: city.ascii || city.name,
    latitude: city.lat,
    longitude: city.lon,
    country: countryNames[city.cc] || city.cc,
    countryCode: city.cc,
    admin1: adminLabel(city),
    admin1Code: city.a1 || null,
    population: city.pop,
    timezone: city.tz || null,
    geonameId: city.id,
    ...(distanceKm == null ? {} : { distanceKm }),
  };
}
function matchesAdmin(city, token) {
  const t = fold(token);
  if (!t) return false;
  if (t === String(city.a1 || "").toLowerCase()) return true;
  const name = fold(adminLabel(city) || "");
  return !!name && t === name;
}
function matchesCountry(city, token) {
  const t = fold(token);
  if (!t) return false;
  if (countryAlias[t] === city.cc) return true;
  return fold(countryNames[city.cc] || "") === t;
}
function bySize(a, b) { return b.pop - a.pop || a.id - b.id; }
function lookupName(name) {
  const key = expand(name);
  const keys = [key];
  if (ALIASES[key]) keys.push(ALIASES[key]);
  if (!key.endsWith(" city")) keys.push(`${key} city`);
  for (const k of keys) {
    const hits = index.get(k);
    if (hits?.length) return hits;
  }
  return [];
}
function noMatch(text, region) {
  const where = region ? ` in that region` : "";
  return bad(`no city match for "${text}"${where}. This list is GeoNames places with population >= ${CITY_MIN_POPULATION}. Pass latitude,longitude to skip it.`);
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const p = Math.PI / 180, dLat = (lat2 - lat1) * p, dLon = (lon2 - lon1) * p;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(dLon / 2) ** 2;
  return Math.round(6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a))) * 10) / 10;
}

export function geocode(q) {
  const parsed = parsePlace(q);
  if (parsed.mode === "reverse") {
    let best = null, bestD = Infinity;
    for (const city of cities) {
      const d = distanceKm(parsed.lat, parsed.lon, city.lat, city.lon);
      if (d < bestD || (d === bestD && best && (city.pop > best.pop || (city.pop === best.pop && city.id < best.id)))) { best = city; bestD = d; }
    }
    if (!best) throw bad("city list is empty");
    const result = present(best, bestD);
    return {
      type: "geocode", query: parsed.text, mode: "reverse",
      queryLatitude: parsed.lat, queryLongitude: parsed.lon, distanceKm: bestD,
      result, alternatives: [], alternativeCount: 0,
      attribution: [GEONAMES_ATTRIBUTION], credit: GEONAMES_ATTRIBUTION.notice,
    };
  }
  const parts = parsed.text.split(",").map(s => s.trim()).filter(Boolean);
  const name = parts[0], qualifiers = parts.slice(1);
  let hits = lookupName(name).slice();
  if (!hits.length) throw noMatch(parsed.text, false);
  for (const token of qualifiers) {
    const adminHits = hits.filter(c => matchesAdmin(c, token));
    if (adminHits.length) { hits = adminHits; continue; }
    const countryHits = hits.filter(c => matchesCountry(c, token));
    if (countryHits.length) { hits = countryHits; continue; }
    throw noMatch(parsed.text, true);
  }
  hits.sort(bySize);
  const [top, ...rest] = hits;
  return {
    type: "geocode", query: parsed.text, mode: "forward",
    queryLatitude: top.lat, queryLongitude: top.lon, distanceKm: 0,
    result: present(top),
    alternatives: rest.slice(0, 5).map(c => present(c)),
    alternativeCount: rest.length,
    attribution: [GEONAMES_ATTRIBUTION], credit: GEONAMES_ATTRIBUTION.notice,
  };
}
