// Unit tests for the recent-locations storage rules (oc.recent-locations).
// Run: node --test tests/test_admin_recent_locations.js

import test from "node:test";
import assert from "node:assert/strict";

import { RECENT_KEY, RECENT_MAX, loadRecents, pushRecent } from "../site/admin/recent-locations.js";

function fakeStorage(initial) {
  const map = new Map();
  if (initial !== undefined) map.set(RECENT_KEY, initial);
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

const key = (e) => `${Number(e.lat).toFixed(5)},${Number(e.lng).toFixed(5)}`;

function tenEntries() {
  return Array.from({ length: 10 }, (_, i) => ({ name: `Place ${i}`, lat: 10 + i, lng: 20 + i }));
}

test("constants match the spec", () => {
  assert.equal(RECENT_KEY, "oc.recent-locations");
  assert.equal(RECENT_MAX, 10);
});

test("loadRecents returns stored entries unchanged", () => {
  const s = fakeStorage('[{"name":"Zürich <City>","lat":47.3769,"lng":8.5417}]');
  assert.deepEqual(loadRecents(s), [{ name: "Zürich <City>", lat: 47.3769, lng: 8.5417 }]);
});

test("loadRecents returns [] for missing, corrupt, non-array or throwing storage", () => {
  assert.deepEqual(loadRecents(fakeStorage()), []);
  assert.deepEqual(loadRecents(fakeStorage("{bad")), []);
  assert.deepEqual(loadRecents(fakeStorage('{"a":1}')), []);
  const throwing = { getItem() { throw new Error("denied"); }, setItem() {} };
  assert.deepEqual(loadRecents(throwing), []);
});

test("loadRecents drops null and non-finite-coordinate entries", () => {
  const s = fakeStorage('[null,{"name":"x","lat":"abc","lng":1},{"name":"Geneva","lat":46.2044,"lng":6.1432}]');
  assert.deepEqual(loadRecents(s), [{ name: "Geneva", lat: 46.2044, lng: 6.1432 }]);
});

test("pushRecent dedups by 5-decimal key, moves to front and keeps order of the rest", () => {
  const orig = tenEntries();
  orig[4] = { name: "Old Zurich", lat: 47.376901, lng: 8.541702 };
  const s = fakeStorage(JSON.stringify(orig));
  pushRecent(s, { name: "Zürich Center", lat: 47.376904, lng: 8.541701 });
  const stored = JSON.parse(s.getItem(RECENT_KEY));
  assert.equal(stored.length, 10);
  assert.deepEqual(stored[0], { name: "Zürich Center", lat: 47.376904, lng: 8.541701 });
  assert.equal(stored.filter((e) => key(e) === "47.37690,8.54170").length, 1);
  const others = orig.filter((_, i) => i !== 4);
  assert.deepEqual(stored.slice(1), others);
});

test("pushRecent caps at 10 and drops the oldest entry", () => {
  const orig = tenEntries();
  const s = fakeStorage(JSON.stringify(orig));
  pushRecent(s, { name: "New", lat: 1, lng: 2 });
  const stored = JSON.parse(s.getItem(RECENT_KEY));
  assert.equal(stored.length, 10);
  assert.deepEqual(stored[0], { name: "New", lat: 1, lng: 2 });
  assert.deepEqual(stored.slice(1), orig.slice(0, 9));
  assert.ok(!stored.some((e) => e.name === "Place 9"));
});

test("pushRecent falls back to a coordinate label for blank names", () => {
  for (const name of ["", "   "]) {
    const s = fakeStorage("[]");
    pushRecent(s, { name, lat: 46.519653, lng: 6.632273 });
    assert.deepEqual(JSON.parse(s.getItem(RECENT_KEY)), [
      { name: "46.5197, 6.6323", lat: 46.519653, lng: 6.632273 },
    ]);
  }
});

test("pushRecent keeps entries that differ at the 5th decimal as separate entries", () => {
  const prior = { name: "Near A", lat: 47.37691, lng: 8.54171 };
  const s = fakeStorage(JSON.stringify([prior]));
  pushRecent(s, { name: "Near B", lat: 47.37694, lng: 8.54171 });
  assert.deepEqual(JSON.parse(s.getItem(RECENT_KEY)), [
    { name: "Near B", lat: 47.37694, lng: 8.54171 },
    prior,
  ]);
});
