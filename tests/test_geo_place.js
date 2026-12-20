// Unit tests for cheap geo coordinate -> city name resolution (site/geo-place.js).
// Run: node --test tests/test_geo_place.js

import test from "node:test";
import assert from "node:assert/strict";

import {
  CACHE_KEY,
  NOMINATIM_REVERSE,
  cellKey,
  nearestBuiltinCity,
  nominatimReverseUrl,
  extractCityName,
  createCityResolver,
} from "../site/geo-place.js";

function fakeStorage(initial) {
  const map = new Map();
  if (initial !== undefined) map.set(CACHE_KEY, initial);
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    dump: () => JSON.parse(map.get(CACHE_KEY) || "{}"),
  };
}

test("cellKey rounds valid coordinates to 0.02° grid cells and rejects invalid input", () => {
  assert.equal(cellKey(47.3769, 8.5417), "47.38,8.54");
  assert.equal(cellKey(47.374, 8.543), "47.38,8.54");
  assert.equal(cellKey(-33.8688, 151.2093), "-33.86,151.20");
  assert.equal(cellKey(91, 0), null);
  assert.equal(cellKey(0, -181), null);
  assert.equal(cellKey("bad", 8.5), null);
});

test("nearestBuiltinCity resolves major cities offline within 25 km and returns null far away", () => {
  assert.equal(nearestBuiltinCity(47.3769, 8.5417), "Zürich");
  assert.equal(nearestBuiltinCity(52.52, 13.405), "Berlin");
  assert.equal(nearestBuiltinCity(35.68, 139.65), "Tokyo");
  assert.equal(nearestBuiltinCity(47.141, 9.5209), "Vaduz");
  // Middle of the Atlantic Ocean -> null
  assert.equal(nearestBuiltinCity(30.0, -40.0), null);
  // Out-of-range -> null
  assert.equal(nearestBuiltinCity(95, 10), null);
});

test("nominatimReverseUrl builds the expected zoom=10 reverse geocode URL", () => {
  const url = nominatimReverseUrl(46.8, 9.8);
  assert.ok(url.startsWith(`${NOMINATIM_REVERSE}?`));
  const params = new URL(url).searchParams;
  assert.equal(params.get("format"), "jsonv2");
  assert.equal(params.get("lat"), "46.8");
  assert.equal(params.get("lon"), "9.8");
  assert.equal(params.get("zoom"), "10");
  assert.equal(params.get("addressdetails"), "1");
});

test("extractCityName prefers city, then town, village, municipality, and ignores blank values", () => {
  assert.equal(extractCityName({ address: { city: "Zürich", town: "Other" } }), "Zürich");
  assert.equal(extractCityName({ address: { town: "Davos" } }), "Davos");
  assert.equal(extractCityName({ address: { village: "Grindelwald" } }), "Grindelwald");
  assert.equal(extractCityName({ address: { municipality: "Schaan" } }), "Schaan");
  assert.equal(extractCityName({ name: "Fallback Place" }), "Fallback Place");
  assert.equal(extractCityName({ address: {} }), null);
  assert.equal(extractCityName(null), null);
});

test("createCityResolver answers built-in cities and persisted cache with zero network calls", async () => {
  let fetches = 0;
  const storage = fakeStorage(JSON.stringify({ "46.80,9.84": "Davos" }));
  const resolver = createCityResolver({
    fetchFn: async () => {
      fetches += 1;
      return { ok: true, json: async () => ({ address: { city: "ShouldNotFetch" } }) };
    },
    storage,
  });

  assert.equal(resolver.getCached(47.3769, 8.5417), "Zürich");
  assert.equal(await resolver.resolve(47.3769, 8.5417), "Zürich");
  assert.equal(resolver.getCached(46.801, 9.839), "Davos");
  assert.equal(await resolver.resolve(46.801, 9.839), "Davos");
  assert.equal(fetches, 0);
});

test("createCityResolver reverse-geocodes uncached coordinates once, deduplicates in-flight, and caches in storage", async () => {
  const calls = [];
  const storage = fakeStorage();
  let t = 0;
  const resolver = createCityResolver({
    fetchFn: async (url) => {
      calls.push(url);
      return { ok: true, json: async () => ({ address: { town: "Davos" } }) };
    },
    storage,
    now: () => t,
    setTimer: (fn) => {
      fn();
      return 1;
    },
  });

  // Two coordinates in the same 0.02° cell (remote from built-in cities) share one request
  const [a, b] = await Promise.all([
    resolver.resolve(60.601, 15.639),
    resolver.resolve(60.604, 15.641),
  ]);
  assert.equal(a, "Davos");
  assert.equal(b, "Davos");
  assert.equal(calls.length, 1);
  assert.equal(storage.dump()["60.60,15.64"], "Davos");
  assert.equal(resolver.getCached(60.602, 15.64), "Davos");
});

test("createCityResolver caches negative/failed lookups in memory without polluting storage", async () => {
  let fetches = 0;
  const storage = fakeStorage();
  const resolver = createCityResolver({
    fetchFn: async () => {
      fetches += 1;
      return { ok: false, status: 429 };
    },
    storage,
  });

  assert.equal(await resolver.resolve(30.0, -40.0), null);
  assert.equal(await resolver.resolve(30.0, -40.0), null);
  assert.equal(fetches, 1);
  assert.deepEqual(storage.dump(), {});
});

test("createCityResolver enforces 1 req/s rate limit across distinct cells", async () => {
  let clock = 1000;
  const scheduled = [];
  const calls = [];
  const resolver = createCityResolver({
    fetchFn: async (url) => {
      calls.push({ url, at: clock });
      return { ok: true, json: async () => ({ address: { village: `Place ${calls.length}` } }) };
    },
    storage: fakeStorage(),
    now: () => clock,
    setTimer: (fn, ms) => {
      scheduled.push({ fn, ms });
      return scheduled.length;
    },
  });

  const p1 = resolver.resolve(30.0, -40.0);
  const p2 = resolver.resolve(31.0, -40.0);
  assert.equal(await p1, "Place 1");
  await Promise.resolve();
  assert.equal(calls.length, 1);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 1000);

  clock += 1000;
  scheduled[0].fn();
  assert.equal(await p2, "Place 2");
  assert.equal(calls.length, 2);
});
