// Unit tests for site/route-hash.js: Route's pure hash grammar and lane restore.
// Run: node --test tests/test_route_hash.js

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { makeLane } from "../site/route-lanes.js";
import { isRouteHash, buildRouteHash, restoreLanes } from "../site/route-hash.js";

// n-th photo listed (1-based) is created 86400 s before the previous one.
const at = (n) => 1765000000 - 86400 * (n - 1);

function api(n, id, extra) {
  return {
    id,
    url: `/images/${id}.jpg`,
    thumb: `/thumbs/${id}.jpg`,
    width: 1500,
    height: 1000,
    tags: [],
    createdAt: at(n),
    ...extra,
  };
}

// Fixture F (spec Interfaces, Fixtures), newest first.
const F = [
  api(1, "p1", { tags: ["alps"], collectionId: "c1", latitude: 47.2692, longitude: 11.4041, description: "Hut at dawn #alps" }),
  api(2, "p2", { tags: ["alps", "snow"], latitude: 47.27, longitude: 11.405 }),
  api(3, "p3", { tags: ["snow"] }),
  api(4, "p4", { tags: ["alps"], collectionId: "c1" }),
  api(5, "p5", { tags: ["city"] }),
  api(6, "p6", { tags: ["snow", "city"] }),
];
const CATALOG = { collections: [{ id: "c1", title: "alpine journal" }] };

const build = () => buildRouteData(F, CATALOG);
const paths = (lanes) => lanes.map((l) => l.path);
const focusedId = (D, L) => D.P[L.arr[L.focus]].id;

test("1. buildRouteHash writes each segment's step and fork photo and the focused photo", () => {
  const D = build();
  const p2 = D.idx.get("p2");
  const root = makeLane(D, [], null, null);
  const Alps = makeLane(D, ["t:alps"], p2, null);
  const Snow = makeLane(D, ["t:alps", "t:snow"], p2, Alps.rootJ);
  Snow.focus = 1;
  assert.equal(focusedId(D, Snow), "p3");
  assert.equal(buildRouteHash(D, [root, Alps, Snow]), "#/r/t%3Aalps~p2/t%3Asnow~p2?at=p3");
});

test("2. buildRouteHash writes the root as #/?at=<id> and an empty fork photo for a Start-from lane", () => {
  const D = build();
  const root = makeLane(D, [], null, null);
  const City = makeLane(D, ["t:city"], null, null);
  assert.equal(buildRouteHash(D, [root]), "#/?at=p1");
  assert.equal(buildRouteHash(D, [root, City]), "#/r/t%3Acity~?at=p5");
});

test("3. restoreLanes rebuilds the lanes, fork photos and focus of a valid hash", () => {
  const D = build();
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p3");
  assert.equal(lanes.length, 3);
  assert.deepEqual(paths(lanes), [[], ["t:alps"], ["t:alps", "t:snow"]]);
  assert.equal(lanes[1].focus, 0);
  assert.equal(focusedId(D, lanes[1]), "p2");
  assert.equal(focusedId(D, lanes[2]), "p3");
});

test("4. restoreLanes skips an unresolved step and falls back to the first photo for an unknown at", () => {
  const D = build();
  const lanes = restoreLanes(D, "/r/t%3Anope~p9/t%3Asnow~?at=zz");
  assert.equal(lanes.length, 2);
  assert.deepEqual(lanes[1].path, ["t:snow"]);
  assert.equal(focusedId(D, lanes[1]), "p2");
});

test("5. restoreLanes skips a repeated step, an undecodable segment and an invalid child", () => {
  const D = build();
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2/t%3Aalps~p2/%E0%A4%A~p1/c%3Ac1~p1");
  assert.equal(lanes.length, 2);
  assert.deepEqual(paths(lanes), [[], ["t:alps"]]);
  assert.equal(focusedId(D, lanes[1]), "p2");
});

test("6. restoreLanes forks from the base lane's focused photo when the fork photo is unknown", () => {
  const D = build();
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p9?at=p3");
  assert.equal(lanes.length, 3);
  assert.equal(lanes[2].J, D.idx.get("p2"));
  assert.equal(focusedId(D, lanes[2]), "p3");
});

test("7. isRouteHash accepts only the root and Route's own grammar", () => {
  const got = ["", "/", "/?at=p1", "/r/t%3Aalps~", "/stream", "/tags", "/rx"].map(isRouteHash);
  assert.deepEqual(got, [true, true, true, true, false, false, false]);
});

test("8. buildRouteHash omits ?at when the lane has no photos", () => {
  for (const photos of [[], null]) {
    const D = buildRouteData(photos, CATALOG);
    const root = makeLane(D, [], null, null);
    assert.equal(root.total, 0);
    assert.equal(buildRouteHash(D, [root]), "#/");
    const lanes = restoreLanes(D, "/");
    assert.equal(lanes.length, 1);
    assert.equal(buildRouteHash(D, lanes), "#/");
  }
});

test("9. restoreLanes reads at most 6 segments", () => {
  const D = build();
  const junk = (n) => Array.from({ length: n }, (_, i) => `t%3Anope${i}~`);
  // A valid 7th segment is past the cap and ignored.
  const past = restoreLanes(D, "/r/" + [...junk(6), "t%3Aalps~p2"].join("/"));
  assert.deepEqual(paths(past), [[]]);
  // The same segment as the 6th is read.
  const within = restoreLanes(D, "/r/" + [...junk(5), "t%3Aalps~p2"].join("/"));
  assert.deepEqual(paths(within), [[], ["t:alps"]]);
});

test("10. restoreLanes focuses the last lane's first photo when at is absent or not in the lane", () => {
  const D = build();
  // p3 is the fork photo, so makeLane focuses it (position 1); the spec focus is the lane's first photo, p2.
  for (const hash of ["/r/t%3Aalps~p2/t%3Asnow~p3", "/r/t%3Aalps~p2/t%3Asnow~p3?at=p9"]) {
    const lanes = restoreLanes(D, hash);
    assert.equal(lanes.length, 3);
    assert.equal(lanes[2].focus, 0);
    assert.equal(focusedId(D, lanes[2]), "p2");
  }
  // p4 forks Alps and p3 forks Snow; Snow's first photo is p2.
  const lanes = restoreLanes(D, "/r/t%3Aalps~p4/t%3Asnow~p3");
  assert.equal(lanes.length, 3);
  assert.equal(focusedId(D, lanes[2]), "p2");
  // An at that is in the lane still wins.
  assert.equal(focusedId(D, restoreLanes(D, "/r/t%3Aalps~p4/t%3Asnow~p3?at=p6")[2]), "p6");
});

test("11. restoreLanes orders a deeper lane's flow-on from the base lane's root junction", () => {
  // Eight photos; step a = {p2, p5}, step b = {p5, p6}. Snow-style lane b holds p5, p6, p2 and flows on over p1, p3, p4, p7, p8.
  const ids = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"];
  const tagsOf = { p2: ["a"], p5: ["a", "b"], p6: ["b"] };
  const D = buildRouteData(ids.map((id, i) => api(i + 1, id, { tags: tagsOf[id] || [] })), null);
  const lanes = restoreLanes(D, "/r/t%3Aa~p2/t%3Ab~p5");
  assert.equal(lanes.length, 3);
  assert.deepEqual(paths(lanes), [[], ["t:a"], ["t:a", "t:b"]]);
  const order = lanes[2].arr.map((i) => D.P[i].id);
  // Flow-on starts after the Alps-style lane's root junction p2 (not after p5, the new lane's first photo).
  assert.deepEqual(order, ["p5", "p6", "p2", "p3", "p4", "p7", "p8", "p1"]);
  assert.equal(D.P[lanes[2].rootJ].id, "p2");
});
