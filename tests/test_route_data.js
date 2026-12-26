// Unit tests for site/route-data.js: Route's pure photo index and steps.
// Run: node --test tests/test_route_data.js

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  foldTag,
  buildRouteData,
  coordsText,
  proseText,
  shorten,
  fmtNum,
} from "../site/route-data.js";

const A = "a".repeat(64);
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

// A set shaped like setOf's result.
const setLike = (arr) => ({ arr, set: new Set(arr), size: arr.length });

test("1. buildRouteData sorts newest first and indexes ids", () => {
  const shuffled = ["p4", "p6", "p1", "p3", "p5", "p2"].map((id) => F.find((p) => p.id === id));
  const D = buildRouteData(shuffled, CATALOG);
  assert.equal(D.N, 6);
  assert.deepEqual(D.P.map((p) => p.id), ["p1", "p2", "p3", "p4", "p5", "p6"]);
  assert.equal(D.idx.get("p3"), 2);
});

test("2. setOf returns ascending Everything positions, set and size", () => {
  const D = buildRouteData(F, CATALOG);
  const alps = D.setOf("t:alps");
  const snow = D.setOf("t:snow");
  const coll = D.setOf("c:c1");
  assert.deepEqual(alps && alps.arr, [0, 1, 3]);
  assert.deepEqual(snow && snow.arr, [1, 2, 5]);
  assert.deepEqual(coll && coll.arr, [0, 3]);
  assert.equal(alps && alps.size, 3);
  assert.equal(snow && snow.size, 3);
  assert.equal(coll && coll.size, 2);
  assert.equal(D.setOf("t:nope"), null);
});

test("3. tags fold diacritics and case into one key named by the newest spelling", () => {
  const photos = [
    api(1, "q1", { tags: ["Café"] }),
    api(2, "q2", { tags: ["cafe"] }),
  ];
  const D = buildRouteData(photos, null);
  assert.deepEqual(D.keysOfPhoto(0), ["t:cafe"]);
  const s = D.setOf("t:cafe");
  assert.equal(s && s.size, 2);
  assert.equal(D.stepName("t:cafe"), "Café");
});

test("4. keysOfPhoto lists tag keys then the collection key (no geo for non-hex ids)", () => {
  const D = buildRouteData(F, CATALOG);
  assert.deepEqual(D.keysOfPhoto(0), ["t:alps", "c:c1"]);
  assert.deepEqual(D.keysOfPhoto(1), ["t:alps", "t:snow"]);
});

test("5. G2 b2 offers the 1 km and 25 km clusters, represented by the newest member", () => {
  const D = buildRouteData(G2, null);
  assert.deepEqual(D.keysOfPhoto(1), ["t:n", "g:" + A + "@1", "g:" + A + "@25"]);
  const s1 = D.setOf("g:" + A + "@1");
  const s25 = D.setOf("g:" + A + "@25");
  assert.equal(s1 && s1.size, 2);
  assert.equal(s25 && s25.size, 7);
});

test("6. G1 b1 does not offer a 25 km cluster of only 3 photos", () => {
  const D = buildRouteData(G1, null);
  assert.deepEqual(D.keysOfPhoto(1), ["t:alps", "g:" + A + "@1"]);
});

test("7. step names and text helpers", () => {
  const D = buildRouteData(F, CATALOG);
  const D2 = buildRouteData(F, null);
  const DG = buildRouteData(G2, null);
  assert.equal(D.stepName("t:alps"), "Alps");
  assert.equal(D.stepName("c:c1"), "Alpine journal");
  assert.equal(D2.stepName("c:c1"), "Collection");
  assert.equal(DG.stepName("g:" + A + "@1"), "In the vicinity");
  assert.equal(DG.stepName("g:" + A + "@25"), "In the area");
  assert.equal(coordsText(47.2692, 11.4041), "47.27° N 11.40° E");
  assert.equal(coordsText(-33.861, -151.2), "33.86° S 151.20° W");
  assert.equal(fmtNum(1247), "1,247");
});

test("8. sameSet merges near-duplicate sets only", () => {
  const D = buildRouteData(F, CATALOG);
  assert.equal(D.sameSet(setLike([0, 1, 2, 3, 4, 5, 6]), setLike([0, 1, 2, 3, 4, 5])), true);
  assert.equal(D.sameSet(setLike([0, 1]), setLike([0, 1, 2])), false);
});

test("9. proseText strips hashtags and shorten cuts at a word boundary", () => {
  assert.equal(proseText("Hut at dawn #alps"), "Hut at dawn");
  assert.equal(shorten("Alpine journal of the long winter", 22), "Alpine journal of…");
  assert.equal(shorten("Alps", 22), "Alps");
});

test("10. foldTag is imported by site/app.js from route-data.js, not redeclared", () => {
  const src = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8");
  assert.match(src, /import\s*\{[^}]*\bfoldTag\b[^}]*\}\s*from\s*"\.\/route-data\.js"/);
  assert.equal(src.includes("const foldTag ="), false);
  const inputs = ["Café", "ÉCOLE", "Naïve Ünïcode", "", undefined];
  const expected = ["cafe", "ecole", "naive unicode", "", ""];
  assert.deepEqual(inputs.map((s) => foldTag(s)), expected);
});

// ---- Photo records, filtering and ordering (spec Data) ----

test("11. photos that are not ready are left out of the index", () => {
  const D = buildRouteData(
    [api(1, "r1", { ready: false }), api(2, "r2", { ready: true }), api(3, "r3")],
    null,
  );
  assert.equal(D.N, 2);
  assert.deepEqual(D.P.map((p) => p.id), ["r2", "r3"]);
  assert.equal(D.idx.get("r1"), undefined);
});

test("12. photos created at the same time are ordered by id ascending", () => {
  const D = buildRouteData(
    [
      api(1, "b", { createdAt: 100 }),
      api(1, "c", { createdAt: 200 }),
      api(1, "a", { createdAt: 100 }),
    ],
    null,
  );
  assert.deepEqual(D.P.map((p) => p.id), ["c", "a", "b"]);
  assert.equal(D.idx.get("a"), 1);
});

test("13. each photo record carries the spec fields", () => {
  const D = buildRouteData(F, CATALOG);
  assert.deepEqual(D.P[0], {
    i: 0,
    id: "p1",
    url: "/images/p1.jpg",
    thumb: "/thumbs/p1.jpg",
    w: 1500,
    h: 1000,
    ar: 1.5,
    tags: ["alps"],
    coll: "c1",
    desc: "Hut at dawn",
    t: at(1),
    takenAt: "",
    lat: 47.2692,
    lng: 11.4041,
    gps: true,
  });
  assert.equal(D.coordsOf(0), "47.27° N 11.40° E");
});

test("14. a photo without coordinates has no GPS and no coordinates text", () => {
  const D = buildRouteData(
    [api(1, "n1"), api(2, "n2", { latitude: 47.2 }), api(3, "n3", { latitude: "", longitude: "" })],
    null,
  );
  for (let i = 0; i < 3; i++) {
    assert.equal(D.P[i].gps, false);
    assert.equal(Number.isFinite(D.P[i].lat), false);
    assert.equal(Number.isFinite(D.P[i].lng), false);
    assert.equal(D.coordsOf(i), "");
  }
});

test("15. aspect ratio is width/height and falls back to 1.5 without dimensions", () => {
  const D = buildRouteData(
    [
      api(1, "w1", { width: 1000, height: 500 }),
      api(2, "w2", { width: undefined, height: undefined }),
      api(3, "w3", { width: 1000, height: undefined }),
    ],
    null,
  );
  assert.deepEqual(D.P.map((p) => p.ar), [2, 1.5, 1.5]);
});

test("16. tags fall back to categories and are folded, trimmed and unique", () => {
  const D = buildRouteData(
    [
      api(1, "k1", { tags: undefined, categories: ["Alps"] }),
      api(2, "k2", { tags: ["Alps", " ALPS ", "alps"] }),
    ],
    null,
  );
  assert.deepEqual(D.P[0].tags, ["alps"]);
  assert.deepEqual(D.P[1].tags, ["alps"]);
  assert.equal(D.setOf("t:alps").size, 2);
});

test("17. a photo without a description has an empty desc", () => {
  const D = buildRouteData([api(1, "d1"), api(2, "d2", { description: "#alps #snow" })], null);
  assert.deepEqual(D.P.map((p) => p.desc), ["", ""]);
});

// ---- Geo clusters (spec Interfaces: Geo clusters) ----

const h = (i) => i.toString(16).padStart(64, "0");
const geo = (list) =>
  list.map(([lat, lng], k) => api(k + 1, h(k), { latitude: lat, longitude: lng, tags: [] }));

test("18. the 25 km key needs 1.5x the 1 km cluster size", () => {
  // 11 photos within 1 km of each other plus 5 spread 2+ km apart ~11-20 km away:
  // n1 = 11, n25 = 16: 16 >= 11 + 5 but 16 < 1.5 * 11.
  const near = Array.from({ length: 11 }, (_, k) => [47.2 + k * 0.0005, 11.4]);
  const far = Array.from({ length: 5 }, (_, k) => [47.3 + k * 0.02, 11.4]);
  const D = buildRouteData(geo([...near, ...far]), null);
  assert.equal(D.setOf("g:" + h(0) + "@1").size, 11);
  assert.equal(D.setOf("g:" + h(0) + "@25").size, 16);
  assert.deepEqual(D.keysOfPhoto(0), ["g:" + h(0) + "@1"]);
});

test("19. the 25 km key needs at least 5 more photos than the 1 km cluster", () => {
  // 2 photos within 1 km plus 4 far apart (2+ km spacing): n1 = 2, n25 = 6.
  const near = [[47.2, 11.4], [47.201, 11.4]];
  const far = Array.from({ length: 4 }, (_, k) => [47.3 + k * 0.02, 11.4]);
  const D = buildRouteData(geo([...near, ...far]), null);
  assert.equal(D.setOf("g:" + h(0) + "@25").size, 6);
  assert.deepEqual(D.keysOfPhoto(1), ["g:" + h(0) + "@1"]);
  // a far singleton: n1 = 1, n25 = 6 = n1 + 5 exactly, so the 25 km key is offered.
  assert.deepEqual(D.keysOfPhoto(2), ["g:" + h(2) + "@1", "g:" + h(0) + "@25"]);
});

test("20. photos 1.5 km apart are not in one 1 km cluster; photos 30 km apart not in one 25 km cluster", () => {
  // a-b 1.50 km, b-c 28.5 km, a-c 30 km.
  const D = buildRouteData(
    geo([[47.2, 11.4], [47.2135, 11.4], [47.4698, 11.4]]),
    null,
  );
  assert.deepEqual(D.setOf("g:" + h(0) + "@1").arr, [0]);
  assert.deepEqual(D.setOf("g:" + h(1) + "@1").arr, [1]);
  assert.deepEqual(D.setOf("g:" + h(0) + "@25").arr, [0, 1]);
  assert.equal(D.setOf("g:" + h(2) + "@25").size, 1);
});

test("21. clusters are single-link: a chain of 19 km hops is one 25 km cluster", () => {
  // a-b 18.9 km, b-c 18.9 km, a-c 37.8 km.
  const D = buildRouteData(geo([[47.2, 11.4], [47.37, 11.4], [47.54, 11.4]]), null);
  const s = D.setOf("g:" + h(0) + "@25");
  assert.deepEqual(s && s.arr, [0, 1, 2]);
});

test("22. setOf returns null for geo keys that do not name a cluster", () => {
  const D = buildRouteData(geo([[47.2, 11.4], [47.2005, 11.4], [47.5, 11.4]]), null);
  // unknown representative id
  assert.equal(D.setOf("g:" + h(99) + "@1"), null);
  // known photo that is not the newest member of its cluster
  assert.equal(D.setOf("g:" + h(1) + "@1"), null);
  // representative is a known photo but the id is not a geo key
  assert.equal(D.setOf("g:xyz@1"), null);
  assert.equal(D.setOf("g:" + h(0) + "@2"), null);
  // the proper key still resolves
  assert.deepEqual(D.setOf("g:" + h(0) + "@1").arr, [0, 1]);
  // a photo without GPS cannot represent a cluster
  const DN = buildRouteData([api(1, h(5))], null);
  assert.equal(DN.setOf("g:" + h(5) + "@1"), null);
});

test("23. capName adds the representative's coordinates to geo steps only", () => {
  const D = buildRouteData(G2, CATALOG);
  assert.equal(D.capName("g:" + A + "@1"), "In the vicinity · 47.27° N 11.40° E");
  assert.equal(D.capName("g:" + A + "@25"), "In the area · 47.27° N 11.40° E");
  assert.equal(D.capName("g:" + hex("7") + "@1"), "In the vicinity");
  assert.equal(D.capName("t:o"), "O");
  assert.equal(buildRouteData(F, CATALOG).capName("c:c1"), "Alpine journal");
});

test("24. startKeys lists tag and collection keys, never geo keys", () => {
  const DG = buildRouteData(G2, null);
  DG.setOf("g:" + A + "@1"); // materialise a geo step
  DG.setOf("g:" + A + "@25");
  assert.deepEqual(DG.startKeys().sort(), ["t:m", "t:n", "t:o"]);
  const D = buildRouteData(F, CATALOG);
  assert.deepEqual(D.startKeys().sort(), ["c:c1", "t:alps", "t:city", "t:snow"]);
});
