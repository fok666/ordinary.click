// Unit tests for site/route-forks.js: Route's pure fork candidates and "Start from" list.
// Run: node --test tests/test_route_forks.js

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { makeLane } from "../site/route-lanes.js";
import { MAX_DEPTH, forksFor, countText, startsList } from "../site/route-forks.js";

const hex = (c) => c.repeat(64);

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

// Fixture G1.
const G1 = [
  api(1, hex("a"), { tags: ["alps"], latitude: 47.2692, longitude: 11.4041 }),
  api(2, hex("b"), { tags: ["alps"], latitude: 47.271, longitude: 11.406 }),
  api(3, hex("c"), { tags: ["x"], latitude: 47.35, longitude: 11.45 }),
];

// Fixture G2.
const G2 = [
  api(1, hex("a"), { tags: ["m"], latitude: 47.2692, longitude: 11.4041 }),
  api(2, hex("b"), { tags: ["n"], latitude: 47.271, longitude: 11.406 }),
  api(3, hex("c"), { tags: ["o"], latitude: 47.4, longitude: 11.4 }),
  api(4, hex("d"), { tags: ["o"], latitude: 47.41, longitude: 11.4 }),
  api(5, hex("e"), { tags: ["o"], latitude: 47.42, longitude: 11.4 }),
  api(6, hex("f"), { tags: ["o"], latitude: 47.43, longitude: 11.4 }),
  api(7, hex("9"), { tags: ["o"], latitude: 47.44, longitude: 11.4 }),
];

const labels = (fs) => fs.map((f) => f.label);

test("0. MAX_DEPTH is 6", () => {
  assert.equal(MAX_DEPTH, 6);
});

test("1. forksFor at the root for p1 ranks the collection before the tag, with counts", () => {
  const D = buildRouteData(F, CATALOG);
  const root = makeLane(D, [], null, null);
  const fs = forksFor(D, root, D.idx.get("p1"));
  assert.equal(fs.length, 2);
  assert.equal(fs[0].label, "Alpine journal");
  assert.equal(countText(fs[0]), "2 in all");
  assert.equal(fs[1].label, "Alps");
  assert.equal(countText(fs[1]), "3 in all");
});

test("2. forksFor in the Alps lane for p2 offers only Snow with here and total", () => {
  const D = buildRouteData(F, CATALOG);
  const p2 = D.idx.get("p2");
  const Alps = makeLane(D, ["t:alps"], p2, null);
  const fs = forksFor(D, Alps, p2);
  assert.equal(fs.length, 1);
  assert.equal(fs[0].label, "Snow");
  assert.equal(fs[0].here, 1);
  assert.equal(fs[0].total, 5);
  assert.equal(countText(fs[0]), "1 here · 5 in all");
});

test("3. forksFor for b2 in G2 offers the 1 km and 25 km clusters with the representative's coordinates", () => {
  const D = buildRouteData(G2, null);
  const root = makeLane(D, [], null, null);
  const fs = forksFor(D, root, D.idx.get(hex("b")));
  assert.equal(fs.length, 2);
  assert.equal(fs[0].label, "Within 1 km");
  assert.equal(fs[0].sub, "47.27° N 11.40° E");
  assert.equal(countText(fs[0]), "2 in all");
  assert.equal(fs[1].label, "Within 25 km");
  assert.equal(fs[1].sub, "47.27° N 11.40° E");
  assert.equal(countText(fs[1]), "7 in all");
});

test("4. forksFor merges a near-duplicate tag into the geo fork without a coordinate sub", () => {
  const D = buildRouteData(G1, null);
  const root = makeLane(D, [], null, null);
  const fs = forksFor(D, root, D.idx.get(hex("b")));
  assert.equal(fs.length, 1);
  assert.equal(fs[0].label, "Within 1 km / Alps");
  assert.equal(fs[0].sub, "");
  assert.equal(countText(fs[0]), "2 in all");
});

test("5. forksFor lists forks at depth 5 but none at depth 6", () => {
  // Fixture Q: h0 carries a1..a7; h1..h7 carry one each; h8, h9 untagged.
  const Q = [
    api(1, "h0", { tags: ["a1", "a2", "a3", "a4", "a5", "a6", "a7"] }),
    api(2, "h1", { tags: ["a1"] }),
    api(3, "h2", { tags: ["a2"] }),
    api(4, "h3", { tags: ["a3"] }),
    api(5, "h4", { tags: ["a4"] }),
    api(6, "h5", { tags: ["a5"] }),
    api(7, "h6", { tags: ["a6"] }),
    api(8, "h7", { tags: ["a7"] }),
    api(9, "h8"),
    api(10, "h9"),
  ];
  const D = buildRouteData(Q, null);
  const h0 = D.idx.get("h0");
  const L5 = makeLane(D, ["t:a1", "t:a2", "t:a3", "t:a4", "t:a5"], h0, h0);
  const L6 = makeLane(D, ["t:a1", "t:a2", "t:a3", "t:a4", "t:a5", "t:a6"], h0, h0);
  assert.equal(L5.setN, 6);
  assert.equal(L6.setN, 7);
  assert.deepEqual(labels(forksFor(D, L5, h0)), ["A6", "A7"]);
  assert.deepEqual(labels(forksFor(D, L6, h0)), []);
});

test("6. forksFor orders by larger add first, then label A to Z", () => {
  const D = buildRouteData(F, CATALOG);
  const root = makeLane(D, [], null, null);
  assert.deepEqual(labels(forksFor(D, root, D.idx.get("p6"))), ["Snow", "City"]);
  assert.deepEqual(labels(forksFor(D, root, D.idx.get("p2"))), ["Alps", "Snow"]);
});

test("7. forksFor merges three identical tags into 'X / Y +1' with no sub", () => {
  const photos = [
    api(1, "h1", { tags: ["x", "y", "z"] }),
    api(2, "h2", { tags: ["x", "y", "z"] }),
    api(3, "h3", { tags: ["w"] }),
  ];
  const D = buildRouteData(photos, null);
  const root = makeLane(D, [], null, null);
  const fs = forksFor(D, root, D.idx.get("h1"));
  assert.equal(fs.length, 1);
  assert.equal(fs[0].label, "X / Y +1");
  assert.equal(fs[0].sub, "");
  assert.equal(fs[0].total, 2);
});

test("8. startsList for F lists the collection first, then tags by size and name", () => {
  const D = buildRouteData(F, CATALOG);
  const ss = startsList(D);
  assert.equal(ss.length, 4);
  assert.deepEqual(
    ss.map((s) => [s.label, s.total]),
    [
      ["Alpine journal", 2],
      ["Alps", 3],
      ["Snow", 3],
      ["City", 2],
    ],
  );
  assert.equal(ss[0].rank, 2);
});

test("9. startsList keeps only the first 12 tags", () => {
  const photos = [];
  for (let n = 0; n < 20; n++) {
    const tags = [];
    for (let k = 0; k <= 13; k++) if (n === k || n === k + 1) tags.push("t" + String(k).padStart(2, "0"));
    photos.push(api(n + 1, "x" + n, { tags }));
  }
  const D = buildRouteData(photos, null);
  const ss = startsList(D);
  assert.equal(ss.length, 12);
  assert.deepEqual(
    ss.map((s) => s.label),
    Array.from({ length: 12 }, (_, k) => "T" + String(k).padStart(2, "0")),
  );
});

test("10. forksFor counts 'here' only for photos inside every step of a depth-2 lane", () => {
  // a = h0 h1 h2, b = h0 h1 h3, c = h0..h4; the lane is a then b (set h0..h3, size 4).
  const H = [
    api(1, "h0", { tags: ["a", "b", "c"] }),
    api(2, "h1", { tags: ["a", "b", "c"] }),
    api(3, "h2", { tags: ["a", "c"] }),
    api(4, "h3", { tags: ["b", "c"] }),
    api(5, "h4", { tags: ["c"] }),
    api(6, "h5"),
    api(7, "h6"),
  ];
  const D = buildRouteData(H, null);
  const h0 = D.idx.get("h0");
  const L = makeLane(D, ["t:a", "t:b"], h0, h0);
  assert.equal(L.setN, 4);
  const fs = forksFor(D, L, h0);
  assert.equal(fs.length, 1);
  assert.equal(fs[0].label, "C");
  assert.equal(fs[0].here, 2);
  assert.equal(fs[0].total, 5);
  assert.equal(countText(fs[0]), "2 here · 5 in all");
});

test("11. forksFor breaks equal-add ties by label even when the photo lists the tags in reverse order", () => {
  const photos = [
    api(1, "h1", { tags: ["zeta", "alpha"] }),
    api(2, "h2", { tags: ["zeta"] }),
    api(3, "h3", { tags: ["alpha"] }),
    api(4, "h4"),
  ];
  const D = buildRouteData(photos, null);
  const root = makeLane(D, [], null, null);
  assert.deepEqual(labels(forksFor(D, root, D.idx.get("h1"))), ["Alpha", "Zeta"]);
});

test("12. forksFor leaves out a step whose photos all lie inside the lane's set", () => {
  const D = buildRouteData(F, CATALOG);
  const p1 = D.idx.get("p1");
  const Alps = makeLane(D, ["t:alps"], p1, null);
  // c1 = {p1, p4} is wholly inside Alps = {p1, p2, p4}, so it adds nothing.
  assert.deepEqual(labels(forksFor(D, Alps, p1)), []);
});

test("13. forksFor leaves out a step that is a near-duplicate of a step already in the lane's path", () => {
  // a = m0..m9, b = m0..m8 + m10: size ratio 1, overlap 0.9, so same set; b still adds m10.
  const photos = [];
  for (let n = 0; n < 9; n++) photos.push(api(n + 1, "m" + n, { tags: ["a", "b"] }));
  photos.push(api(10, "m9", { tags: ["a"] }));
  photos.push(api(11, "m10", { tags: ["b"] }));
  photos.push(api(12, "m11"));
  photos.push(api(13, "m12"));
  const D = buildRouteData(photos, null);
  const m0 = D.idx.get("m0");
  const L = makeLane(D, ["t:a"], m0, null);
  assert.deepEqual(labels(forksFor(D, L, m0)), []);
});

test("14. startsList drops one-photo and all-photo tags and merges near-duplicate tags", () => {
  const photos = [api(1, "s0", { tags: ["all", "solo", "x", "y"] })];
  for (let n = 1; n < 4; n++) photos.push(api(n + 1, "s" + n, { tags: ["all", "x", "y"] }));
  for (let n = 4; n < 8; n++) photos.push(api(n + 1, "s" + n, { tags: ["all"] }));
  const D = buildRouteData(photos, null);
  const ss = startsList(D);
  assert.equal(ss.length, 1);
  assert.equal(ss[0].label, "X / Y");
  assert.equal(ss[0].total, 4);
  assert.equal(ss[0].rank, 3);
});
