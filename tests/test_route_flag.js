// Unit tests for the routeHome feature flag (site/flags.js).
// Run: node --test tests/test_route_flag.js

import test from "node:test";
import assert from "node:assert/strict";

import { Flags, DEFAULT_FLAGS, FLAG_DEFINITIONS } from "../site/flags.js";

function createMockStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

test("routeHome: definition is registered with label, category, default true and descriptive strings", () => {
  const def = Flags.getDefinitions().routeHome;
  assert.ok(def, "routeHome must be defined");
  assert.equal(def.id, "routeHome");
  assert.equal(def.label, "Route Home");
  assert.equal(def.category, "Discovery & Navigation");
  assert.equal(def.default, true);
  assert.ok(typeof def.purpose === "string" && def.purpose.length > 10);
  assert.equal(
    def.impact,
    "When off, #/ and every hash Route would claim render the chronological stream with the site shell, as #/stream does; turning the default off and deploying site/ reverts the home for everyone."
  );
  assert.equal(FLAG_DEFINITIONS.routeHome, def);
  assert.equal(DEFAULT_FLAGS.routeHome, true);
});

test("routeHome: isEnabled is true without an override, false with ?flag:routeHome=0 and true with ?flag:routeHome=1", () => {
  globalThis.localStorage = createMockStorage();
  try {
    globalThis.window = { location: { search: "" } };
    assert.equal(Flags.isEnabled("routeHome"), true);
    globalThis.window = { location: { search: "?flag:routeHome=0" } };
    assert.equal(Flags.isEnabled("routeHome"), false);
    globalThis.window = { location: { search: "?flag:routeHome=1" } };
    assert.equal(Flags.isEnabled("routeHome"), true);
  } finally {
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});
