// Rebuild assets/geonames-cities.json.gz from the GeoNames dumps (CC BY 4.0).
// Source: https://download.geonames.org/export/dump/ (cities15000, admin1CodesASCII, countryInfo).
// Not used at runtime. Run: node scripts/build-geonames.mjs
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = path.join(root, ".cache", "geonames");
const out = path.join(root, "assets", "geonames-cities.json.gz");
const BASE = "https://download.geonames.org/export/dump";

// Keep in sync with fold() in places.js. Stored alias keys are already folded.
function fold(s) {
  return String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’.]/g, "").replace(/[-_]/g, " ").replace(/\s+/g, " ").trim();
}

const EXTRA = {
  "united states of america": "US",
  "great britain": "GB",
  britain: "GB",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  holland: "NL",
  uae: "AE",
  "united arab emirates": "AE",
  "south korea": "KR",
  "north korea": "KP",
  russia: "RU",
  vietnam: "VN",
  czechia: "CZ",
  "czech republic": "CZ",
  "ivory coast": "CI",
  "cote divoire": "CI",
};

async function fetchTo(url, dest) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} ${r.status}`);
  await writeFile(dest, Buffer.from(await r.arrayBuffer()));
}

await mkdir(tmp, { recursive: true });
await fetchTo(`${BASE}/cities15000.zip`, path.join(tmp, "cities15000.zip"));
await fetchTo(`${BASE}/admin1CodesASCII.txt`, path.join(tmp, "admin1CodesASCII.txt"));
await fetchTo(`${BASE}/countryInfo.txt`, path.join(tmp, "countryInfo.txt"));
await exec("unzip", ["-o", path.join(tmp, "cities15000.zip"), "-d", tmp]);

const admin1 = {};
for (const line of (await readFile(path.join(tmp, "admin1CodesASCII.txt"), "utf8")).split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [code, name] = line.split("\t");
  if (code && name) admin1[code] = name;
}

const countryNames = {};
const countryAlias = {};
function addAlias(label, iso) {
  const k = fold(label);
  if (!k || !iso) return;
  if (countryAlias[k] && countryAlias[k] !== iso) return;
  countryAlias[k] = iso;
}
for (const line of (await readFile(path.join(tmp, "countryInfo.txt"), "utf8")).split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const c = line.split("\t");
  const iso = c[0], iso3 = c[1], fips = c[3], name = c[4];
  if (!iso || !name) continue;
  countryNames[iso] = name;
  addAlias(iso, iso);
  addAlias(iso3, iso);
  addAlias(fips, iso);
  addAlias(name, iso);
}
for (const [label, iso] of Object.entries(EXTRA)) addAlias(label, iso);

const cities = [];
for (const line of (await readFile(path.join(tmp, "cities15000.txt"), "utf8")).split("\n")) {
  if (!line) continue;
  const c = line.split("\t");
  const lat = Number(c[4]), lon = Number(c[5]), pop = Number(c[14]);
  if (!c[0] || !c[1] || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
  const name = c[1], ascii = c[2] && c[2] !== name ? c[2] : "";
  cities.push([Number(c[0]), name, ascii, Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5, c[8] || "", c[10] || "", Number.isFinite(pop) ? pop : 0, c[17] || ""]);
}
cities.sort((a, b) => a[0] - b[0]);

const doc = {
  source: "GeoNames",
  url: "https://www.geonames.org/",
  license: "CC BY 4.0",
  licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  dump: "cities15000",
  minPopulation: 15000,
  notice: "City names and coordinates are from GeoNames (https://www.geonames.org/), licensed under CC BY 4.0. This extract is populated places with a reported population of at least 15000.",
  downloaded: new Date().toISOString().slice(0, 10),
  cities,
  admin1,
  countryNames,
  countryAlias,
};
const gz = gzipSync(Buffer.from(JSON.stringify(doc)), { level: 9 });
await writeFile(out, gz);
const back = JSON.parse(gunzipSync(gz).toString());
console.log(`wrote ${out} cities=${back.cities.length} bytes=${gz.length} aliases=${Object.keys(countryAlias).length}`);
