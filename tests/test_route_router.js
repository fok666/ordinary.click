// Unit tests for the Route router claim table and hashchange decision (site/route-router.js).
// Run: node --test tests/test_route_router.js

import test from "node:test";
import assert from "node:assert/strict";

import { routeClaims, hashAction } from "../site/route-router.js";

const DEFAULTS = {
  routeHome: true,
  spatialHome: false,
  tagCloud: true,
  randomRoute: true,
  latestRoute: true,
  recentRoute: true,
  favorites: true,
  instantSearch: true,
};

function flags(overrides = {}) {
  const set = { ...DEFAULTS, ...overrides };
  return (name) => Boolean(set[name]);
}

test("routeClaims: '/', Route hashes with a query and unknown paths are claimed, '/stream' is not", () => {
  const isEnabled = flags();
  assert.equal(routeClaims("/", isEnabled), true);
  assert.equal(routeClaims("/?at=p1", isEnabled), true);
  assert.equal(routeClaims("/r/t%3Aalps~p2/t%3Asnow~p2?at=p3", isEnabled), true);
  assert.equal(routeClaims("/nope", isEnabled), true);
  assert.equal(routeClaims("/stream", isEnabled), false);
});

test("routeClaims: paths owned by the existing ladder are not claimed; '/spatial' depends on spatialHome", () => {
  const isEnabled = flags();
  const owned = [
    "/tags",
    "/categories",
    "/collections",
    "/map",
    "/t/alps",
    "/c/alps",
    "/collection/c1",
    "/near/47.27,11.40,25",
    "/when/2024-05-18,week",
    "/when/2024-12-31,day",
    "/tags?x=1",
  ];
  for (const h of owned) {
    assert.equal(routeClaims(h, isEnabled), false, `${h} must not be claimed`);
  }
  assert.equal(routeClaims("/spatial", flags({ spatialHome: false })), true);
  assert.equal(routeClaims("/spatial", flags({ spatialHome: true })), false);
});

test("routeClaims: flag-gated paths are claimed only when their flag is off; routeHome off claims nothing", () => {
  const gated = {
    "/cloud": "tagCloud",
    "/random": "randomRoute",
    "/latest": "latestRoute",
    "/recent": "recentRoute",
    "/favorites": "favorites",
    "/search": "instantSearch",
  };
  for (const [path, flag] of Object.entries(gated)) {
    assert.equal(routeClaims(path, flags({ [flag]: true })), false, `${path} with ${flag} on`);
    assert.equal(routeClaims(path, flags({ [flag]: false })), true, `${path} with ${flag} off`);
  }
  const off = flags({ routeHome: false });
  assert.equal(routeClaims("/", off), false);
  assert.equal(routeClaims("/r/t%3Aalps~", off), false);
  assert.equal(routeClaims("/nope", off), false);
});

test("hashAction: hands off between Route hashes while Route is shown, renders otherwise", () => {
  const isEnabled = flags();
  assert.equal(hashAction({ routeShown: true, fullHash: "/r/t%3Aalps~p2?at=p2", isEnabled }), "handoff");
  assert.equal(hashAction({ routeShown: true, fullHash: "/", isEnabled }), "handoff");
  assert.equal(hashAction({ routeShown: false, fullHash: "/r/t%3Aalps~p2?at=p2", isEnabled }), "render");
  assert.equal(hashAction({ routeShown: true, fullHash: "/cloud", isEnabled }), "render");
  assert.equal(
    hashAction({ routeShown: true, fullHash: "/", isEnabled: flags({ routeHome: false }) }),
    "render"
  );
});
