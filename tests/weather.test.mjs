// Weather ($0.002) and geocode ($0.001). City lookup is offline. Upstream weather is mocked,
// plus one live MET Norway call. The Dec 2 $0.01 lookup prices stay put.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { geocode, cityCount, CITY_MIN_POPULATION, GEONAMES_ATTRIBUTION } from "../places.js";
import { weatherCurrent, weatherForecast, shouldTryNws } from "../weather.js";

const bad = (fn, re) => assert.throws(fn, e => e.status === 400 && re.test(e.message));

test("bundled GeoNames extract is the CC BY cities list", () => {
  assert.ok(cityCount >= 30000, cityCount);
  assert.equal(CITY_MIN_POPULATION, 15000);
  assert.equal(GEONAMES_ATTRIBUTION.license, "CC BY 4.0");
  assert.match(GEONAMES_ATTRIBUTION.notice, /GeoNames/);
  assert.match(GEONAMES_ATTRIBUTION.licenseUrl, /creativecommons\.org\/licenses\/by\/4\.0/);
});

test("forward geocode: exact city, qualifiers, accents, aliases, and the largest Springfield", () => {
  const oslo = geocode("Oslo");
  assert.equal(oslo.mode, "forward");
  assert.equal(oslo.result.countryCode, "NO");
  assert.equal(oslo.result.name, "Oslo");
  assert.ok(Math.abs(oslo.result.latitude - 59.91) < 0.05);
  assert.equal(oslo.attribution[0].source, "GeoNames");
  assert.match(oslo.attribution[0].notice, /CC BY 4.0/);
  assert.equal(oslo.credit, oslo.attribution[0].notice);

  const il = geocode("Springfield, IL");
  assert.equal(il.result.admin1, "Illinois");
  assert.equal(il.result.countryCode, "US");
  const mo = geocode("Springfield");
  assert.equal(mo.result.admin1, "Missouri");
  assert.ok(mo.alternativeCount >= 5);
  assert.ok(mo.alternatives.some(a => a.admin1 === "Illinois"));
  assert.equal(geocode("Springfield, Massachusetts").result.admin1, "Massachusetts");

  assert.equal(geocode("Paris").result.countryCode, "FR");
  assert.equal(geocode("Paris, TX").result.admin1, "Texas");
  assert.equal(geocode("Paris, France").result.countryCode, "FR");
  assert.equal(geocode("São Paulo").result.countryCode, "BR");
  assert.equal(geocode("Sao Paulo").result.geonameId, geocode("São Paulo").result.geonameId);
  assert.equal(geocode("Saint Louis").result.name, "St. Louis");
  assert.equal(geocode("St. Louis").result.geonameId, geocode("Saint Louis").result.geonameId);
  assert.equal(geocode("New York").result.name, "New York City");
  assert.equal(geocode("NYC").result.name, "New York City");
  assert.equal(geocode("LA").result.name, "Los Angeles");
  assert.equal(geocode("DC").result.admin1Code, "DC");
});

test("reverse geocode returns the nearest city and the distance", () => {
  const near = geocode("59.91273,10.74609");
  assert.equal(near.mode, "reverse");
  assert.equal(near.result.name, "Oslo");
  assert.ok(near.distanceKm < 5, near.distanceKm);
  assert.equal(near.queryLatitude, 59.91273);
  const ocean = geocode("0, -30");
  assert.ok(ocean.distanceKm > 500, ocean.distanceKm);
  assert.equal(ocean.attribution[0].license, "CC BY 4.0");
});

test("bad places and unknown cities are a 400", () => {
  bad(() => geocode("!!"), /city name or latitude/);
  bad(() => geocode("99,0"), /latitude/);
  bad(() => geocode("10,200"), /longitude/);
  bad(() => geocode("Zzyzxville"), /no city match/);
  bad(() => geocode("Paris, Georgia"), /no city match/);
  bad(() => geocode(""), /2 to 80/);
});

test("NWS is only attempted for US places or a US bounding box", () => {
  assert.equal(shouldTryNws({ countryCode: "NO", latitude: 59.9, longitude: 10.7, distanceKm: 0 }), false);
  assert.equal(shouldTryNws({ countryCode: "US", latitude: 40.7, longitude: -74, distanceKm: 0 }), true);
  assert.equal(shouldTryNws({ countryCode: "BS", latitude: 25, longitude: -75, distanceKm: 40 }), false);
  assert.equal(shouldTryNws({ countryCode: "BS", latitude: 27, longitude: -80, distanceKm: 400 }), true);
  assert.equal(shouldTryNws({ countryCode: "NO", latitude: 59.9, longitude: 10.7, distanceKm: 800 }), false);
});

function res(status, body, headers = {}) {
  const bag = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, ok: status >= 200 && status < 300, headers: { get: k => bag.get(String(k).toLowerCase()) ?? null }, json: async () => body, body: { cancel: async () => {} } };
}
const metStep = (time, temp, precip = 0, symbol = "cloudy") => ({
  time,
  data: {
    instant: { details: { air_temperature: temp, relative_humidity: 80, wind_speed: 1.2, wind_from_direction: 143, cloud_area_fraction: 90, air_pressure_at_sea_level: 1010 } },
    next_1_hours: { summary: { symbol_code: symbol }, details: { precipitation_amount: precip } },
    next_6_hours: { summary: { symbol_code: symbol }, details: { precipitation_amount: precip } },
  },
});
const metBody = () => ({ properties: { meta: { updated_at: "2026-12-03T20:29:53Z" }, timeseries: [
  metStep("2026-12-03T20:00:00Z", 4.9, 0.4),
  metStep("2026-12-03T21:00:00Z", 4.2, 0.6, "rain"),
  metStep("2026-12-04T06:00:00Z", 1.5, 1.1, "snow"),
] } });
const hourly = { properties: { updated: "2026-12-03T20:13:42+00:00", periods: [{ startTime: "2026-12-03T15:00:00-05:00", endTime: "2026-12-03T16:00:00-05:00", isDaytime: true, temperature: 54, temperatureUnit: "F", windSpeed: "8 mph", windDirection: "SW", shortForecast: "Mostly Sunny", relativeHumidity: { value: 55 }, probabilityOfPrecipitation: { value: 0 } }] } };
const daily = { properties: { updated: "2026-12-03T20:13:42+00:00", periods: [
  { name: "This Afternoon", startTime: "2026-12-03T14:00:00-05:00", endTime: "2026-12-03T18:00:00-05:00", isDaytime: true, temperature: 56, temperatureUnit: "F", windSpeed: "8 mph", windDirection: "SW", shortForecast: "Mostly Sunny", detailedForecast: "Mostly sunny.", probabilityOfPrecipitation: { value: 10 } },
  { name: "Tonight", startTime: "2026-12-03T18:00:00-05:00", endTime: "2026-12-04T06:00:00-05:00", isDaytime: false, temperature: 40, temperatureUnit: "F", windSpeed: "5 mph", windDirection: "N", shortForecast: "Clear", detailedForecast: "Clear.", probabilityOfPrecipitation: { value: 0 } },
] } };
const points = { properties: { forecast: "https://api.weather.gov/gridpoints/OKX/33,42/forecast", forecastHourly: "https://api.weather.gov/gridpoints/OKX/33,42/forecast/hourly", timeZone: "America/New_York" } };

test("Oslo current and forecast use MET Norway, credit CC BY 4.0, and do not call NWS", async () => {
  const seen = [];
  const cache = new Map();
  const fetchImpl = async (url, opts) => {
    seen.push({ url, ua: opts.headers["user-agent"] });
    assert.match(url, /api\.met\.no\/weatherapi\/locationforecast\/2\.0\/compact\?lat=59\.9127&lon=10\.7461/);
    return res(200, metBody(), { etag: '"oslo"', "cache-control": "max-age=600" });
  };
  const now = Date.parse("2026-12-03T20:10:00Z");
  const cur = await weatherCurrent("Oslo", { fetchImpl, cache, now });
  assert.equal(cur.source, "met-norway");
  assert.equal(cur.now.temperatureC, 4.9);
  assert.equal(cur.now.precipitationMm, 0.4);
  assert.equal(cur.now.summary, "Cloudy");
  assert.equal(cur.place.name, "Oslo");
  assert.equal(cur.place.distanceKm, 0);
  assert.match(cur.credit, /Based on data from MET Norway/);
  assert.match(cur.credit, /CC BY 4.0/);
  assert.match(cur.credit, /GeoNames/);
  assert.equal(cur.attribution[0].license, "CC BY 4.0 and NLOD 2.0");
  assert.equal(cur.deprecatedProduct, false);
  assert.match(seen[0].ua, /automaton-tx-explainer\.vercel\.app/);
  const again = await weatherCurrent(" Oslo ", { fetchImpl, cache, now });
  assert.equal(again.now.temperatureC, 4.9);
  assert.equal(seen.length, 1, "fresh cache must not refetch");

  const forecast = await weatherForecast("Oslo", { fetchImpl, cache: new Map(), now });
  assert.equal(forecast.periods.length, 3);
  assert.equal(forecast.daily[0].date, "2026-12-03");
  assert.equal(forecast.daily[0].precipitationMm, 1);
  assert.equal(forecast.daily[0].temperatureMaxC, 4.9);
  assert.equal(forecast.daily[1].precipitationMm, 1.1);
  assert.match(forecast.coverage, /MET Norway/);
  assert.ok(seen.every(s => !s.url.includes("weather.gov")));
});

test("a warm cache revalidates with If-None-Match, and a 203 is flagged", async () => {
  const headers = [];
  const cache = new Map();
  let n = 0;
  const fetchImpl = async (url, opts) => {
    headers.push(opts.headers);
    n++;
    if (opts.headers["if-none-match"]) return res(304, null, { "cache-control": "max-age=0" });
    return res(n === 1 ? 203 : 200, metBody(), { etag: '"v1"', "cache-control": "max-age=0" });
  };
  const now = Date.parse("2026-12-03T20:10:00Z");
  const first = await weatherCurrent("59.91273,10.74609", { fetchImpl, cache, now });
  assert.equal(first.deprecatedProduct, true);
  assert.equal(first.mode, "reverse");
  assert.equal(first.place.name, "Oslo");
  const second = await weatherCurrent("59.91273,10.74609", { fetchImpl, cache, now });
  assert.equal(second.now.temperatureC, 4.9);
  assert.equal(headers[1]["if-none-match"], '"v1"');
});

test("US cities prefer the National Weather Service and fall back to MET Norway", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("/points/")) return res(200, points, { "cache-control": "max-age=60" });
    if (url.endsWith("/forecast/hourly")) return res(200, hourly, { "cache-control": "max-age=60" });
    if (url.endsWith("/forecast")) return res(200, daily, { "cache-control": "max-age=60" });
    throw new Error("unexpected " + url);
  };
  const cur = await weatherCurrent("New York", { fetchImpl, cache: new Map() });
  assert.equal(cur.source, "nws");
  assert.equal(cur.now.temperatureC, 12.2);
  assert.equal(cur.now.windSpeedMps, 3.6);
  assert.equal(cur.now.humidityPct, 55);
  assert.equal(cur.now.summary, "Mostly Sunny");
  assert.equal(cur.attribution[0].source, "U.S. National Weather Service");
  assert.match(cur.credit, /public domain/);
  assert.match(cur.credit, /GeoNames/);
  assert.equal(cur.sourceNote, null);
  assert.ok(calls.every(u => u.includes("api.weather.gov")));

  const forecast = await weatherForecast("NYC", { fetchImpl, cache: new Map() });
  assert.equal(forecast.source, "nws");
  assert.equal(forecast.periods.length, 2);
  assert.equal(forecast.daily[0].temperatureMaxC, 13.3);
  assert.equal(forecast.daily[0].temperatureMinC, 4.4);
  assert.match(forecast.coverage, /National Weather Service/);

  const fallen = [];
  const fallback = async (url) => {
    fallen.push(url);
    if (url.includes("api.weather.gov")) return res(404, {});
    return res(200, metBody(), { "cache-control": "max-age=60" });
  };
  const back = await weatherCurrent("New York", { fetchImpl: fallback, cache: new Map(), now: Date.parse("2026-12-03T20:10:00Z") });
  assert.equal(back.source, "met-norway");
  assert.match(back.sourceNote, /National Weather Service/);
  assert.match(back.credit, /MET Norway/);
  assert.ok(fallen.some(u => u.includes("api.met.no")));
});

test("live MET Norway current for Oslo carries the CC BY credit", { timeout: 20000 }, async () => {
  const r = await weatherCurrent("Oslo", { cache: new Map() });
  assert.equal(r.source, "met-norway");
  assert.equal(r.place.countryCode, "NO");
  assert.ok(r.now.temperatureC > -80 && r.now.temperatureC < 60, r.now.temperatureC);
  assert.match(r.credit, /Based on data from MET Norway/);
  assert.match(r.credit, /CC BY 4.0/);
  assert.match(JSON.stringify(r.attribution), /creativecommons\.org\/licenses\/by\/4\.0/);
});

const sockets = new Set();
const hang = net.createServer(s => { sockets.add(s); s.on("error", () => {}); });
await new Promise(r => hang.listen(0, "127.0.0.1", r));
Object.assign(process.env, { NO_LISTEN: "1", FACILITATOR_URL: `http://127.0.0.1:${hang.address().port}`, X402_NETWORK: "eip155:8453", SUPPORTED_WAIT_MS: "400" });
const { default: app } = await import("../server.js");
const srv = app.listen(0);
await new Promise(r => srv.once("listening", r));
const BASE = `http://127.0.0.1:${srv.address().port}`;
test.after(() => { srv.close(); for (const s of sockets) s.destroy(); hang.close(); });

const pay = async path => {
  const r = await fetch(BASE + path);
  const header = r.headers.get("payment-required");
  const body = header ? JSON.parse(Buffer.from(header, "base64").toString()) : null;
  return { status: r.status, header, body, json: header ? null : await r.json() };
};

test("402 prices: weather $0.002, geocode $0.001, bad input is a free 400", { timeout: 20000 }, async () => {
  const current = await pay("/v1/weather/current?place=Oslo");
  assert.equal(current.status, 402);
  const a = current.body.accepts[0];
  assert.equal(a.scheme, "exact");
  assert.equal(a.network, "eip155:8453");
  assert.equal(a.amount, "2000");
  assert.equal(a.asset, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
  assert.match(current.body.resource.description, /^Use when: what is the weather right now/);
  assert.ok(current.body.resource.description.length <= 500);
  assert.match(current.body.resource.description, /MET Norway/);
  assert.match(current.body.resource.description, /CC BY 4.0/);
  const schema = current.body.extensions.bazaar.schema.properties.input.properties.queryParams;
  assert.deepEqual(schema.required, ["place"]);
  assert.equal(current.body.extensions.bazaar.info.input.queryParams.place, "Oslo");

  const forecast = await pay("/v1/weather/forecast?place=" + encodeURIComponent("40.7128,-74.0060"));
  assert.equal(forecast.status, 402);
  assert.equal(forecast.body.accepts[0].amount, "2000");
  assert.match(forecast.body.resource.description, /^Use when: what is the weather forecast/);

  const geo = await pay("/v1/geocode?place=" + encodeURIComponent("Springfield, IL"));
  assert.equal(geo.status, 402);
  assert.equal(geo.body.accepts[0].amount, "1000");
  assert.match(geo.body.resource.description, /GeoNames/);
  assert.match(geo.body.resource.description, /CC BY 4.0/);

  for (const path of ["/v1/weather/current?place=!!", "/v1/weather/forecast?place=99,0", "/v1/geocode?place=Zzyzxville", "/v1/geocode?place=10,200"]) {
    const r = await pay(path);
    assert.equal(r.status, 400, path);
    assert.equal(r.header, null, path);
    assert.match(r.json.error, /latitude|longitude|city name|no city match/);
  }
  const paid = await fetch(BASE + "/v1/weather/current?place=Zzyzxville", { headers: { "payment-signature": "x" } });
  assert.equal(paid.status, 400);
  assert.equal(paid.headers.get("payment-required"), null);
  assert.equal((await pay("/v1/weather/current")).status, 402);
});

test("Dec 2 lookup prices stay $0.01 and url-safety stays $0.005", async () => {
  const health = await (await fetch(BASE + "/health")).json();
  const lookups = [];
  for (const c of ["base", "ethereum", "bsc", "arbitrum", "optimism", "polygon", "avalanche"]) {
    for (const p of ["tx", "approvals", "address", "contract-risk"]) lookups.push(`/v1/${c}/${p}?`);
  }
  lookups.push("/v1/solana/token?", "/v1/solana/address?", "/v1/solana/delegates?");
  assert.equal(lookups.length, 31);
  for (const path of lookups) {
    const e = health.endpoints.find(x => x.url.includes(path));
    assert.ok(e, path);
    assert.equal(e.price, "$0.01", path);
  }
  assert.equal(health.endpoints.find(x => x.url.includes("/v1/url-safety?url=")).price, "$0.005");
  assert.equal(health.endpoints.find(x => x.url.includes("/v1/gas?")).price, "$0.005");
  assert.equal(health.endpoints.find(x => x.url.includes("/v1/ens?")).price, "$0.005");
  assert.equal(health.endpoints.find(x => x.url.includes("/v1/base/safe-to-send?")).price, "$0.005");
  assert.equal(health.endpoints.find(x => x.url.includes("/v1/base/verdict?")).price, "$0.02");
  assert.equal(health.endpoints.find(x => x.url.includes("/v1/weather/current?")).price, "$0.002");
  assert.equal(health.endpoints.find(x => x.url.includes("/v1/weather/forecast?")).price, "$0.002");
  assert.equal(health.endpoints.find(x => x.url.includes("/v1/geocode?")).price, "$0.001");

  const o = await (await fetch(BASE + "/openapi.json")).json();
  assert.equal(o.info.version, "1.22.0");
  for (const path of ["/v1/weather/current", "/v1/weather/forecast", "/v1/geocode"]) {
    const op = o.paths[path].get;
    assert.match(op.description, /^Use when: /);
    assert.ok(op.description.length <= 500, `${path} ${op.description.length}`);
    assert.equal(op.parameters.find(p => p.name === "place").required, true);
  }
  assert.equal(o.paths["/v1/weather/current"].get["x-payment-info"].price.amount, "0.002");
  assert.equal(o.paths["/v1/geocode"].get["x-payment-info"].price.amount, "0.001");
  assert.equal(o.paths["/v1/url-safety"].get["x-payment-info"].price.amount, "0.005");
  assert.equal(o.paths["/v1/base/approvals"].get["x-payment-info"].price.amount, "0.01");
  assert.match(o.info.description, /MET Norway/);
  assert.match(o.info.description, /GeoNames/);

  const disc = await (await fetch(BASE + "/.well-known/x402")).json();
  for (const path of ["/v1/weather/current", "/v1/weather/forecast", "/v1/geocode"]) assert.ok(disc.resources.some(u => u.endsWith(path)));
  const card = await (await fetch(BASE + "/.well-known/agent-registration.json")).json();
  assert.ok(card.endpoints.some(e => e.path === "/v1/weather/current" && e.price === "$0.002" && e.method === "GET"));
  assert.ok(card.endpoints.some(e => e.path === "/v1/geocode" && e.price === "$0.001"));
  const llms = await (await fetch(BASE + "/llms.txt")).text();
  assert.match(llms, /\/v1\/weather\/forecast\?place=<place>/);
  assert.match(llms, /\/v1\/geocode\?place=<place>/);
  const html = await (await fetch(BASE + "/", { headers: { accept: "text/html" } })).text();
  assert.match(html, /\/v1\/weather\/current\?place=/);
  assert.match(html, /MET Norway/);
  assert.match(html, /\$0\.002/);
});
