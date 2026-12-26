// Unit tests for site/route-lanes.js: Route's pure lane construction and texts.
// Run: node --test tests/test_route_lanes.js

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import {
  makeLane,
  validChild,
  groupLabel,
  laneName,
  laneTitle,
  posText,
  holdsFocus,
  jointOf,
} from "../site/route-lanes.js";

const hex = (c) => c.repeat(64);
const A = hex("a");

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

const ids = (D, arr) => arr.map((i) => D.P[i].id);
const joinFalse = (marks) => marks.map((m) => ({ k: m.k, n: m.n, label: m.label, join: !!m.join }));

// Lanes [root, Alps, Snow] over fixture F, built fresh per call.
function braided() {
  const D = buildRouteData(F, CATALOG);
  const p2 = D.idx.get("p2");
  const root = makeLane(D, [], null, null);
  const Alps = makeLane(D, ["t:alps"], p2, null);
  const Snow = makeLane(D, ["t:alps", "t:snow"], p2, Alps.rootJ);
  return { D, root, Alps, Snow };
}

test("1. makeLane forks Alps from p2: fork photo first, then the set, then a join mark", () => {
  const D = buildRouteData(F, CATALOG);
  const p2 = D.idx.get("p2");
  const L = makeLane(D, ["t:alps"], p2, null);
  assert.equal(L.arr.length, 6);
  assert.deepEqual(ids(D, L.arr), ["p2", "p1", "p4", "p3", "p5", "p6"]);
  assert.equal(L.setN, 3);
  assert.equal(L.rootJ, p2);
  assert.equal(L.focus, 0);
  assert.deepEqual(L.marks, [{ k: 3, n: 0, label: "Back into Everything", join: true }]);
});

test("2. makeLane braids Snow inside Alps with group labels and a join mark", () => {
  const { D, Alps, Snow } = braided();
  assert.equal(Snow.arr.length, 6);
  assert.deepEqual(ids(D, Snow.arr), ["p2", "p3", "p6", "p1", "p4", "p5"]);
  assert.equal(Snow.setN, 5);
  assert.equal(Snow.rootJ, Alps.rootJ);
  assert.deepEqual(joinFalse(Snow.marks), [
    { k: 0, n: 1, label: "Snow in Alps", join: false },
    { k: 1, n: 2, label: "More Snow", join: false },
    { k: 3, n: 2, label: "Rest of Alps", join: false },
    { k: 5, n: 0, label: "Back into Everything", join: true },
  ]);
});

test("3. makeLane forked from Start-from has no fork photo: set first, rootJ is the first set photo", () => {
  const D = buildRouteData(F, CATALOG);
  const L = makeLane(D, ["t:city"], null, null);
  assert.equal(L.arr.length, 6);
  assert.deepEqual(ids(D, L.arr), ["p5", "p6", "p1", "p2", "p3", "p4"]);
  assert.equal(L.rootJ, D.idx.get("p5"));
  assert.equal(L.marks.length, 1);
  assert.equal(L.marks[0].k, 2);
  assert.equal(L.marks[0].join, true);
});

test("4. makeLane of the root path lists Everything in order with no marks", () => {
  const D = buildRouteData(F, CATALOG);
  const L = makeLane(D, [], null, null);
  assert.equal(L.arr.length, 6);
  assert.deepEqual(ids(D, L.arr), ["p1", "p2", "p3", "p4", "p5", "p6"]);
  assert.equal(L.setN, 6);
  assert.equal(L.total, 6);
  assert.deepEqual(L.marks, []);
  assert.equal(L.rootJ, null);
});

test("5. groupLabel names several bits, dropping geo steps and counting further names", () => {
  const D = buildRouteData(G2, null);
  assert.equal(groupLabel(D, ["g:" + A + "@25", "t:m"], 3), "M");
  assert.equal(groupLabel(D, ["t:o", "t:n", "t:m"], 7), "M in N +1");
});

test("6. validChild accepts a strictly smaller set and refuses an equal one", () => {
  const { D, root, Alps } = braided();
  const snowFromRoot = makeLane(D, ["t:snow"], null, null);
  assert.equal(validChild(D, root, snowFromRoot), true);
  const collFromAlps = makeLane(D, ["t:alps", "c:c1"], D.idx.get("p1"), Alps.rootJ);
  assert.equal(validChild(D, Alps, collFromAlps), false);
});

test("7. posText gives the position in the set and past the join in Everything", () => {
  const { D, Snow } = braided();
  assert.equal(posText(D, Snow, 1), "No. 2 / 5");
  assert.equal(posText(D, Snow, 5), "Everything · No. 5 / 6");
});

test("8. laneTitle names the lane, its origin and count, and flows on past the join", () => {
  const { D, root, Alps, Snow } = braided();
  assert.deepEqual(laneTitle(D, Alps, 0, 0), { name: "Alps", sub: "from Everything", count: "3 photographs" });
  assert.deepEqual(laneTitle(D, Snow, 0, 1), {
    name: "Snow",
    sub: "from Alps",
    count: "5 photographs · 1 fork out of view",
  });
  assert.deepEqual(laneTitle(D, Snow, 5, 0), {
    name: "Everything",
    sub: "flowing on from Snow",
    count: "6 photographs",
  });
  assert.deepEqual(laneTitle(D, root, 0, 0), { name: "", sub: "", count: "" });
});

test("9. holdsFocus is true for strand 0 and for each ancestor whose set holds the focus", () => {
  const cases = [
    [3, [true, true]], // p1 is in Alps
    [1, [true, false]], // p3 is in Snow but not Alps
    [5, [true, false]], // p5 is past the join
  ];
  for (const [focus, want] of cases) {
    const { root, Alps, Snow } = braided();
    Snow.focus = focus;
    assert.deepEqual(holdsFocus([root, Alps, Snow]), want, `focus ${focus}`);
  }
});

test("10. jointOf gives the position in lane q where lane q+1 forked", () => {
  const { D, root, Alps, Snow } = braided();
  const City = makeLane(D, ["t:city"], null, null);
  assert.equal(jointOf([root, Alps, Snow], 0), 1);
  assert.equal(jointOf([root, Alps, Snow], 1), 0);
  assert.equal(jointOf([root, City], 0), 4);
});

// Lanes [root, Alps4, Snow4]: Alps forked at p4, then Snow forked at p3 (outside the top key group,
// and a different photo from the depth-1 fork photo).
function deep() {
  const D = buildRouteData(F, CATALOG);
  const root = makeLane(D, [], null, null);
  const Alps4 = makeLane(D, ["t:alps"], D.idx.get("p4"), null);
  const Snow4 = makeLane(D, ["t:alps", "t:snow"], D.idx.get("p3"), Alps4.rootJ);
  return { D, root, Alps4, Snow4 };
}

test("11. makeLane flows on from the photo after the root junction, wrapping around Everything", () => {
  const D = buildRouteData(F, CATALOG);
  const L = makeLane(D, ["t:snow"], D.idx.get("p3"), null);
  assert.equal(L.arr.length, 6);
  assert.deepEqual(ids(D, L.arr), ["p3", "p2", "p6", "p4", "p5", "p1"]);
  assert.equal(L.setN, 3);
  assert.equal(L.rootJ, D.idx.get("p3"));
});

test("12. a deeper lane inherits the parent's root junction and focuses its own fork photo", () => {
  const { D, Alps4, Snow4 } = deep();
  assert.equal(Alps4.rootJ, D.idx.get("p4"));
  assert.equal(Snow4.arr.length, 6);
  assert.deepEqual(ids(D, Snow4.arr), ["p2", "p3", "p6", "p1", "p4", "p5"]);
  assert.equal(Snow4.setN, 5);
  assert.equal(Snow4.rootJ, D.idx.get("p4"));
  assert.notEqual(Snow4.rootJ, Snow4.arr[0]);
  assert.equal(Snow4.focus, 1);
  assert.equal(ids(D, [Snow4.arr[Snow4.focus]])[0], "p3");
  assert.deepEqual(joinFalse(Snow4.marks), [
    { k: 0, n: 1, label: "Snow in Alps", join: false },
    { k: 1, n: 2, label: "More Snow", join: false },
    { k: 3, n: 2, label: "Rest of Alps", join: false },
    { k: 5, n: 0, label: "Back into Everything", join: true },
  ]);
});

test("13. jointOf resolves the child's fork photo J, not its root junction, and the last lane's focus", () => {
  const { D, root, Alps4, Snow4 } = deep();
  const lanes = [root, Alps4, Snow4];
  assert.equal(jointOf(lanes, 0), D.idx.get("p4")); // Alps forked at p4, whose Everything position is 3
  assert.equal(jointOf(lanes, 0), 3);
  assert.equal(jointOf(lanes, 1), Alps4.pos[D.idx.get("p3")]); // Snow forked at p3, not at its root junction p4
  assert.equal(jointOf(lanes, 1), 5);
  assert.equal(jointOf(lanes, 2), 1); // last lane: its own focus (Snow4 focuses p3 at position 1)
});

test("14. jointOf falls back to the lane's focus when the fork photo is not in that lane", () => {
  const parent = { focus: 7, pos: Int32Array.of(-1, 2) };
  assert.equal(jointOf([parent, { J: 0, rootJ: 1 }], 0), 7); // J absent from the parent: focus, not -1
  assert.equal(jointOf([parent, { J: null, rootJ: 1 }], 0), 2); // no J: the root junction
  assert.equal(jointOf([parent, { J: null, rootJ: null }], 0), 7);
});

test("15. validChild refuses a child set of 0 or 1 photos and one covering every photo", () => {
  const { D, root } = braided();
  assert.equal(validChild(D, root, makeLane(D, ["t:city"], null, null)), true); // 2 of 6
  assert.equal(validChild(D, root, makeLane(D, ["t:nope"], null, null)), false); // 0 photos
  const G = buildRouteData(G2, null);
  const groot = makeLane(G, [], null, null);
  const one = makeLane(G, ["t:m"], null, null);
  assert.equal(one.setN, 1);
  assert.equal(validChild(G, groot, one), false); // 1 photo, although 1 < 7
  const all = makeLane(D, ["t:alps", "t:snow", "t:city"], null, null);
  assert.equal(all.setN, 6);
  assert.equal(validChild(D, root, all), false); // as many photos as Everything
});

test("16. groupLabel lower-cases a geo step except at the start, and shortens a long context name", () => {
  const D = buildRouteData(G2, null);
  const geo = "g:" + A + "@25";
  const geo1 = "g:" + A + "@1";
  assert.equal(groupLabel(D, ["t:m", geo], 2), "More in the area");
  assert.equal(groupLabel(D, [geo, "t:m"], 1), "Rest in the area");
  assert.equal(groupLabel(D, ["t:m", geo], 3), "In the area in M");
  assert.equal(groupLabel(D, ["t:m", geo1], 2), "More in the vicinity");
  assert.equal(groupLabel(D, [geo1, "t:m"], 1), "Rest in the vicinity");

  const long = "Supercalifragilisticexpialidocious";
  const LONG = buildRouteData([api(1, "x1", { tags: [long, "short"] }), api(2, "x2", { tags: [long] })], null);
  assert.equal(groupLabel(LONG, ["t:" + long.toLowerCase(), "t:short"], 3), "Short in Supercalifragilistice\u2026");
});

test("17. laneTitle counts several hidden forks in the plural, with en-US grouping", () => {
  const { D, Snow } = braided();
  assert.equal(laneTitle(D, Snow, 0, 3).count, "5 photographs \u00b7 3 forks out of view");
  assert.equal(laneTitle(D, Snow, 0, 2).count, "5 photographs \u00b7 2 forks out of view");
  assert.equal(laneTitle(D, Snow, 0, 1234).count, "5 photographs \u00b7 1,234 forks out of view");
  assert.equal(laneTitle(D, Snow, 0, 0).count, "5 photographs");
});

test("18. laneTitle names a geo parent with its coordinates", () => {
  const D = buildRouteData(G2, null);
  const geo = "g:" + A + "@25";
  const L = makeLane(D, [geo, "t:m"], D.idx.get(A), null);
  assert.deepEqual(laneTitle(D, L, 0, 0), {
    name: "M",
    sub: "from In the area \u00b7 47.27\u00b0 N 11.40\u00b0 E",
    count: "7 photographs",
  });
  assert.equal(D.capName(geo), "In the area \u00b7 47.27\u00b0 N 11.40\u00b0 E");
  assert.equal(D.capName("t:m"), "M");
});
