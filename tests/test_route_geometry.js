// Unit tests for site/route-geometry.js: Route's pure map model, strand layout and main-lane track.
// Run: node --test tests/test_route_geometry.js

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { makeLane } from "../site/route-lanes.js";
import { restoreLanes } from "../site/route-hash.js";
import {
  GX0,
  RGT,
  PANEL,
  HEAD,
  deskScale,
  jhOf,
  ehOf,
  mapRows,
  mainGeom,
  strandLayout,
  mapModel,
  stubEnds,
  growH,
  restIndex,
  magnify,
  junctionH,
  hoverModel,
  mainTrack,
  trackFocus,
  scrollFocus,
  trackScroll,
} from "../site/route-geometry.js";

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

const buildF = () => buildRouteData(F, CATALOG);

// Numbers compare within eps; everything else strictly. Only the keys of `expected` are checked.
function near(actual, expected, eps = 0.01, path = "value") {
  assert.equal(typeof actual, "number", `${path} should be a number, got ${JSON.stringify(actual)}`);
  assert.ok(Math.abs(actual - expected) <= eps, `${path}: expected ${expected}, got ${actual}`);
}

function matches(actual, expected, eps = 0.01, path = "value") {
  if (typeof expected === "number") return near(actual, expected, eps, path);
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${path} should be an array, got ${JSON.stringify(actual)}`);
    assert.equal(actual.length, expected.length, `${path}.length`);
    expected.forEach((e, i) => matches(actual[i], e, eps, `${path}[${i}]`));
    return;
  }
  if (expected && typeof expected === "object") {
    assert.ok(actual && typeof actual === "object", `${path} should be an object, got ${JSON.stringify(actual)}`);
    for (const key of Object.keys(expected)) matches(actual[key], expected[key], eps, `${path}.${key}`);
    return;
  }
  assert.equal(actual, expected, path);
}

function nearAll(actual, expected, eps = 0.01, path = "value") {
  assert.equal(actual.length, expected.length, `${path}.length`);
  expected.forEach((e, i) => near(actual[i], e, eps, `${path}[${i}]`));
}

test("0. module constants keep the contract values", () => {
  assert.equal(GX0, 196);
  assert.equal(RGT, 44);
  assert.equal(PANEL, 300);
  assert.equal(HEAD, 64);
});

test("1. deskScale gives the 1440x900 and 1280x720 desks", () => {
  matches(deskScale(1440, 900), { short: false, botpad: 20, mainRow: 56, gx0: 196, gx1: 1096, gw: 900 });
  matches(deskScale(1280, 720), { short: true, botpad: 16, mainRow: 50, gx0: 196, gx1: 936, gw: 740 });
});

test("2. jhOf and ehOf follow the strand and echo height tables", () => {
  const jh = [1, 2, 3, 4, 5, 6, 7, 8].map((g) => jhOf(g));
  assert.deepEqual(jh, [42, 31, 23, 17, 13, 11, 10, 10]);
  const eh = [42, 31, 23, 10, 4].map((h) => ehOf(h));
  assert.deepEqual(eh, [26, 19, 14, 10, 4]);
});

test("3. mapRows open stacks strands from the nearest parent down", () => {
  matches(mapRows(3, [0, 1, 2], true, 56), {
    rows: [
      { q: 2, g: 1, jh: 42, c: 85 },
      { q: 1, g: 2, jh: 31, c: 123.5 },
      { q: 0, g: 3, jh: 23, c: 154.5 },
    ],
    maph: 188,
  });
  matches(mapRows(3, [0, 2], true, 56), {
    rows: [
      { q: 2, g: 1, jh: 42, c: 85 },
      { q: 0, g: 3, jh: 23, c: 119.5 },
    ],
    maph: 153,
  });
  matches(mapRows(1, [0], true, 50), { rows: [{ q: 0, g: 1, jh: 42, c: 79 }], maph: 125 });
  matches(mapRows(0, [], true, 56), { rows: [], maph: 56 });
});

test("4. mapRows closed packs strands as 4 px rows 12 px apart", () => {
  const M = mapRows(3, [0, 1, 2], false, 56);
  assert.equal(M.rows.length, 3);
  assert.deepEqual(
    M.rows.map((r) => [r.q, r.jh, r.c]),
    [
      [2, 4, 62],
      [1, 4, 74],
      [0, 4, 86],
    ],
  );
  near(M.maph, 94);
});

test("5. mainGeom splits the viewport into lane area and main lane", () => {
  const maphs = [56, 131, 164, 188, 153];
  const mainPh = [730, 655, 622, 598, 633];
  maphs.forEach((m, i) => {
    const g = mainGeom(900, m);
    near(g.H, 816, 0.01, `H@${m}`);
    near(g.mainPh, mainPh[i], 0.01, `mainPh@${m}`);
  });
  near(mainGeom(720, 50).mainPh, 560);
  const tiny = mainGeom(300, 56);
  near(tiny.layTop, 164);
  near(tiny.mainH, 160);
  near(tiny.mainPh, 138);
});

test("6. strandLayout lays out the Alps strand with its entry echo", () => {
  const D = buildF();
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1");
  const sc = deskScale(1440, 900);
  const S = strandLayout(D, lanes, 1, 42, sc);
  assert.equal(S.q, 1);
  assert.equal(S.s, 0);
  assert.equal(S.entry, D.idx.get("p2"));
  near(S.XE, 496);
  near(S.XJ, 796);
  near(S.EH, 26);
  near(S.minX, 512.4);
  assert.equal(S.items.length, 6);
  assert.deepEqual(
    S.items.map((it) => it.k),
    [0, 1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    S.items.map((it) => D.P[it.i].id),
    ["p2", "p1", "p4", "p3", "p5", "p6"],
  );
  nearAll(S.items.map((it) => it.x), [796, 854.03, 882.56, 889.56, 896.56, 903.56], 0.01, "x");
  nearAll(S.items.map((it) => it.h), [42, 26.04, 4, 4, 4, 4], 0.01, "h");
  nearAll(S.items.map((it) => it.w), [63, 39.06, 4, 4, 4, 4], 0.01, "w");
  nearAll(S.items.map((it) => it.alpha), [1, 1, 0.7159, 0.6406, 0.5732, 0.5129], 0.0001, "alpha");
});

test("7. strandLayout lays out the Everything strand with no entry", () => {
  const D = buildF();
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1");
  const sc = deskScale(1440, 900);
  const S = strandLayout(D, lanes, 0, 31, sc);
  assert.equal(S.s, 1);
  assert.equal(S.entry, null);
  near(S.XJ, 496);
  near(S.minX, 196);
  assert.equal(S.items.length, 6);
  assert.deepEqual(
    S.items.map((it) => it.k),
    [0, 1, 2, 3, 4, 5],
  );
  nearAll(S.items.map((it) => it.x), [451.335, 496, 540.665, 564.08, 571.08, 578.08], 0.01, "x");
  nearAll(S.items.map((it) => it.h), [19.22, 31, 19.22, 4, 4, 4], 0.01, "h");
  nearAll(S.items.map((it) => it.alpha), [1, 1, 1, 0.7159, 0.6406, 0.5732], 0.0001, "alpha");
});

test("8. strandLayout leaves out an entry photo that is not the junction", () => {
  const D = buildF();
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6");
  const sc = deskScale(1440, 900);
  const S = strandLayout(D, lanes, 2, 42, sc);
  assert.equal(S.entry, D.idx.get("p2"));
  near(S.XE, 646);
  near(S.XJ, 871);
  near(S.minX, 662.4);
  assert.equal(S.items.length, 5);
  assert.deepEqual(
    S.items.map((it) => it.k),
    [1, 2, 3, 4, 5],
  );
  nearAll(S.items.map((it) => it.x), [812.97, 871, 929.03, 957.56, 964.56], 0.01, "x");
  const junction = S.items.find((it) => it.k === 2);
  assert.ok(junction, "junction item present");
  assert.equal(D.P[junction.i].id, "p6");
  near(junction.x, 871);
});

test("9. strandLayout draws only items whose centre is inside the strand's span", () => {
  const photos = [];
  for (let n = 1; n <= 150; n++) {
    const id = "q" + String(n).padStart(3, "0");
    photos.push(api(n, id, n === 101 || n === 102 ? { tags: ["z"] } : {}));
  }
  const D = buildRouteData(photos, null);
  const root = makeLane(D, [], null, null);
  root.focus = 100;
  const Z = makeLane(D, ["t:z"], 100, null);
  const sc = deskScale(1440, 900);
  const S = strandLayout(D, [root, Z], 0, 42, sc);
  assert.equal(S.items.length, 99);
  const ks = S.items.map((it) => it.k);
  assert.equal(ks[0], 46);
  assert.equal(ks[ks.length - 1], 144);
  for (let k = 36; k <= 45; k++) assert.ok(!ks.includes(k), `k ${k} is left of the map`);
  const junction = S.items.find((it) => it.k === 100);
  assert.ok(junction, "junction item present");
  near(junction.x, 646);
  near(S.items[0].x, 195.44);
  near(S.items[S.items.length - 1].alpha, 0.05, 0.0001);
});

test("10. mapModel with the Alps strand shown reads rows, steps, ticks and tip", () => {
  const D = buildF();
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1");
  const M = mapModel({ D, lanes, visible: [0, 1], open: true, vw: 1440, vh: 900 });
  assert.equal(M.lanes, lanes);
  assert.equal(M.d, 2);
  near(M.maph, 164);
  near(M.top, 652);
  near(M.tipY, 680);
  near(M.entryX, 796);
  near(M.posX, 736);
  assert.equal(M.strands.length, 2);
  matches(M.strands, [
    { q: 1, g: 1, jh: 42, y: 737, lineW: 1.5, frame: true, label: { name: "Alps", count: "3", from: "Everything", alpha: 1 } },
    { q: 0, g: 2, jh: 31, y: 775.5, lineW: 1.3, frame: false, label: { name: "Everything", count: "6", from: null, alpha: 1 } },
  ]);
  assert.equal(M.strands[0].layout.q, 1);
  assert.equal(M.strands[1].layout.q, 0);
  assert.equal(M.steps.length, 2);
  matches(M.steps, [
    { from: 1, x1: 796, y1: 714, x2: 796, y2: 683, dashed: false, straight: false },
    { from: 0, x1: 496, y1: 758, x2: 496, y2: 754, dashed: false, straight: false },
  ]);
  assert.equal(M.markers.length, 0);
  assert.equal(M.ticks.length, 4);
  matches(M.ticks, [
    { mi: 0, x: 196, join: false, label: "Snow in Alps", maxW: 170 },
    { mi: 1, x: 376, join: false, label: "More Snow", maxW: 350 },
    { mi: 2, x: 736, join: false, label: "Rest of Alps", maxW: 350 },
    { mi: 3, x: 1096, join: true, label: "Back into Everything", maxW: -10 },
  ]);
  assert.equal(M.photoTicks.length, 6);
  assert.deepEqual(
    M.photoTicks.map((t) => t.past),
    [false, false, false, false, false, true],
  );
  matches(M.tip, { name: "Snow", count: "5" });
});

test("11. mapModel folds a hidden parent into a dashed straight step with markers", () => {
  const D = buildF();
  const idxP2 = D.idx.get("p2");
  const b = mapModel({
    D,
    lanes: restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p3"),
    visible: [0],
    open: true,
    vw: 1440,
    vh: 900,
  });
  near(b.maph, 120);
  near(b.top, 696);
  near(b.tipY, 724);
  assert.equal(b.strands.length, 1);
  matches(b.strands, [{ q: 0, y: 775.5 }]);
  assert.equal(b.steps.length, 1);
  matches(b.steps, [{ from: 0, x1: 496, y1: 758, x2: 496, y2: 724, dashed: true, straight: true }]);
  assert.equal(b.markers.length, 1);
  matches(b.markers, [{ x: 514, y: 741, lane: 1, k: 0, i: idxP2 }]);

  const c = mapModel({
    D,
    lanes: restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p5"),
    visible: [0],
    open: true,
    vw: 1440,
    vh: 900,
  });
  assert.equal(c.strands.length, 1);
  assert.equal(c.strands[0].label, null);
  matches(c.tip, { name: "Everything", count: "6" });

  const n = mapModel({
    D,
    lanes: restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p3"),
    visible: [0],
    open: true,
    vw: 560,
    vh: 900,
  });
  assert.equal(n.markers.length, 1);
  near(n.markers[0].x, 184.67);
});

test("12. mapModel with a folded middle strand curves the Everything step and marks lane 1", () => {
  const D = buildF();
  const M = mapModel({
    D,
    lanes: restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6"),
    visible: [0, 2],
    open: true,
    vw: 1440,
    vh: 900,
  });
  near(M.maph, 153);
  near(M.top, 663);
  assert.equal(M.strands.length, 2);
  matches(M.strands, [
    { q: 2, g: 1, y: 748, frame: true },
    { q: 0, g: 3, y: 782.5, lineW: 1.1, label: { name: "Everything", count: "6", from: null } },
  ]);
  assert.equal(M.steps.length, 2);
  const s0 = M.steps.find((s) => s.from === 0);
  const s2 = M.steps.find((s) => s.from === 2);
  assert.ok(s0 && s2, "a step per strand");
  matches(s0, { x1: 421, y1: 769, x2: 646, y2: 765, dashed: true, straight: false });
  matches(s2, { x1: 871, y1: 725, x2: 871, y2: 694, dashed: false, straight: false });
  assert.equal(M.markers.length, 1);
  matches(M.markers, [{ x: 533.5, y: 767, lane: 1, k: 0, i: D.idx.get("p2") }]);
});

test("13. mainTrack lays out photos, dividers and labels; trackFocus and trackScroll read it", () => {
  const D = buildF();
  const Snow = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1")[2];
  const root = restoreLanes(D, "/")[0];

  const T = mainTrack(Snow, 622, 1100, false);
  nearAll(T.px, [28, 1003, 1950, 2925, 3872, 4847], 0.01, "px");
  assert.equal(T.pw.length, 6);
  T.pw.forEach((w, i) => near(w, 933, 0.01, `pw[${i}]`));
  nearAll(T.mx, [0, 975, 2897, 4819], 0.01, "mx");
  near(T.totalW, 5834);
  assert.deepEqual(T.fits, [true, true, true, true]);
  assert.equal(trackFocus(T, 1000, 1100), 1);
  near(trackScroll(T, 3, 1100, false), 2841.5);

  const T2 = mainTrack(Snow, 20, 1100, false);
  assert.deepEqual(T2.fits, [false, true, false, false]);

  const rootT = mainTrack(root, 400, 1400, true);
  assert.ok(rootT.px.length > 0, "root track has photos");
  near(rootT.px[0], 520);
  const rootT2 = mainTrack(root, 400, 1000, true);
  assert.ok(rootT2.px.length > 0, "narrow root track has photos");
  // the 400 px lead floor: 1000 - 600 - 12 = 388 is lifted to 400
  near(rootT2.px[0], 400);
  near(trackScroll(rootT, 0, 1400, true), 0);
});

// Photos with distinct aspect ratios, newest first: wide 2:1, portrait 1:2, square 1:1.
const buildAr = () =>
  buildRouteData(
    [api(1, "w1", { width: 2000, height: 1000 }), api(2, "t2", { width: 1000, height: 2000 }), api(3, "s3", { width: 1000, height: 1000 })],
    null,
  );

test("14. mainTrack widths follow each photo's real aspect ratio when D is passed", () => {
  const D = buildAr();
  const root = restoreLanes(D, "/")[0];
  assert.deepEqual(
    root.arr.map((i) => D.P[i].id),
    ["w1", "t2", "s3"],
  );
  const T = mainTrack(root, 400, 1000, true, D);
  nearAll(T.pw, [800, 200, 400], 0.01, "pw");
  // 1000 - 400 * 2 - 12 = 188 is lifted to the 400 px lead floor
  nearAll(T.px, [400, 1214, 1428], 0.01, "px");
  near(T.totalW, 1882);
  // without D every photo takes the default 1.5 ratio
  const T0 = mainTrack(root, 400, 1000, true);
  nearAll(T0.pw, [600, 600, 600], 0.01, "pw default");
  near(T0.px[0], 400);
});

test("15. strandLayout item widths and spacing follow each photo's real aspect ratio", () => {
  const D = buildAr();
  const root = restoreLanes(D, "/")[0];
  root.focus = 1;
  const S = strandLayout(D, [root], 0, 42, deskScale(1440, 900));
  assert.deepEqual(
    S.items.map((it) => D.P[it.i].id),
    ["w1", "t2"], // the square's dot lies right of the map edge
  );
  nearAll(S.items.map((it) => it.h), [26.04, 42], 0.01, "h");
  nearAll(S.items.map((it) => it.w), [52.08, 21], 0.01, "w");
  // centre spacing is half of each neighbour's width plus a 7 px gap
  nearAll(S.items.map((it) => it.x), [1052.46, 1096], 0.01, "x");
});

// ---- Deep routes, fades, culling and edge cases ----

// Twelve photos, newest first. Tag a covers photos 1-2, b covers 2-3, ... h covers 8-9; photos 10-12 carry no tag.
const DEEP_TAGS = { a: [1, 2], b: [2, 3], c: [3, 4], d: [4, 5], e: [5, 6], f: [6, 7], g: [7, 8], h: [8, 9] };
const buildDeep = () =>
  buildRouteData(
    Array.from({ length: 12 }, (_, j) => {
      const n = j + 1;
      return api(n, "p" + n, { tags: Object.keys(DEEP_TAGS).filter((t) => DEEP_TAGS[t].includes(n)) });
    }),
    null,
  );
// Six forks below the root: seven lanes, so strand generations g = 1..6.
const DEEP_HASH = "/r/t%3Aa~p2/t%3Ab~p2/t%3Ac~p3/t%3Ad~p4/t%3Ae~p5/t%3Af~p6?at=p7";
// Eight forks (nine lanes) are beyond the hash limit, so chain the lanes by hand: g reaches 8.
function chainDeep(D) {
  const lanes = [makeLane(D, [], null, null)];
  for (const t of "abcdefgh") {
    const base = lanes[lanes.length - 1];
    lanes.push(makeLane(D, base.path.concat(["t:" + t]), base.arr[base.focus], base.path.length ? base.rootJ : null));
  }
  return lanes;
}

test("16. deskScale switches to the short desk below 800 px and not at 800", () => {
  assert.equal(deskScale(1440, 799).short, true);
  assert.equal(deskScale(1440, 799).mainRow, 50);
  assert.equal(deskScale(1440, 800).short, false);
  assert.equal(deskScale(1440, 800).mainRow, 56);
  assert.equal(deskScale(1440, 800).botpad, 20);
  assert.equal(mainGeom(799, 56).H, 719);
  assert.equal(mainGeom(800, 56).H, 716);
});

test("17. ehOf rounds the echo height to the nearest pixel", () => {
  assert.equal(ehOf(17), 11); // 0.62 * 17 = 10.54
  assert.equal(ehOf(13), 10); // 8.06 is lifted to the 10 px floor
  assert.equal(ehOf(23), 14); // 14.26
  assert.equal(ehOf(31), 19); // 19.22
});

test("18. mapRows stacks five open strands: +2 gap only for g 2 and 3, small last row", () => {
  matches(mapRows(5, [0, 1, 2, 3, 4], true, 56), {
    rows: [
      { q: 4, g: 1, jh: 42, c: 85 },
      { q: 3, g: 2, jh: 31, c: 123.5 },
      { q: 2, g: 3, jh: 23, c: 154.5 },
      { q: 1, g: 4, jh: 17, c: 178 },
      { q: 0, g: 5, jh: 13, c: 198 },
    ],
    maph: 218.5, // 198 + 13 / 2 + 4 + 10: a last row under 20 px keeps no label room
  });
});

test("19. strandLayout fades only right-hand dots beyond the first and cuts the right edge", () => {
  const photos = [];
  for (let n = 1; n <= 150; n++) {
    const id = "q" + String(n).padStart(3, "0");
    photos.push(api(n, id, n === 101 || n === 102 ? { tags: ["z"] } : {}));
  }
  const D = buildRouteData(photos, null);
  const root = makeLane(D, [], null, null);
  root.focus = 100;
  const Z = makeLane(D, ["t:z"], 100, null);
  const sc = deskScale(1000, 900); // gx1 656: the strand's right edge is reached
  near(sc.gx1, 656);

  const wide = strandLayout(D, [root, Z], 0, 42, sc);
  near(wide.XJ, 426);
  assert.equal(wide.items.length, 45);
  const first = wide.items[0];
  const last = wide.items[wide.items.length - 1];
  assert.equal(first.k, 78);
  assert.equal(last.k, 122);
  near(first.x, 199.44);
  near(last.x, 652.56);
  // left edge: the dot before the first one would sit under minX - w / 2 = 194
  assert.ok(first.x >= 194 && first.x - 7 < 194, "left cut");
  // right edge: the next dot (7 px on) would sit past gx1 + w / 2 = 658
  assert.ok(last.x <= 658 && last.x + 7 > 658, "right cut");
  wide.items.forEach((it) => {
    if (it.side < 0) near(it.alpha, 1, 0.0001, `left dot k ${it.k} keeps full alpha`);
    if (it.dist <= 1) near(it.alpha, 1, 0.0001, `k ${it.k} next to the junction keeps full alpha`);
  });
  const byK = (S, k) => S.items.find((it) => it.k === k);
  near(byK(wide, 98).alpha, 1, 0.0001);
  near(byK(wide, 102).alpha, 0.7159, 0.0001);
  near(byK(wide, 110).alpha, 0.8 * Math.exp(-9 / 9), 0.0001);
  near(last.alpha, 0.8 * Math.exp(-21 / 9), 0.0001);

  // A small junction makes the dist-1 neighbour a dot too (8 px high, under the 10 px floor): still no fade.
  const small = strandLayout(D, [root, Z], 0, 13, sc);
  assert.equal(small.items.length, 63);
  assert.equal(small.items[0].k, 69);
  assert.equal(small.items[small.items.length - 1].k, 131);
  near(small.items[small.items.length - 1].x, 654.75);
  near(small.items[small.items.length - 1].alpha, 0.05, 0.0001);
  const next = byK(small, 101);
  near(next.h, 8.06, 0.01);
  near(next.w, 4);
  near(next.alpha, 1, 0.0001);
  near(byK(small, 99).alpha, 1, 0.0001);
  near(byK(small, 103).alpha, 0.8 * Math.exp(-2 / 9), 0.0001);
});

test("20. strandLayout echoes the root junction when the lane has no fork photo of its own", () => {
  const D = buildF();
  // The Alps step was picked from the start list: no fork photo, the root junction p1 stands in.
  const lanes = restoreLanes(D, "/r/t%3Aalps/t%3Asnow~p2?at=p3");
  assert.equal(lanes[1].J, null);
  assert.equal(lanes[1].rootJ, D.idx.get("p1"));
  const S = strandLayout(D, lanes, 1, 42, deskScale(1440, 900));
  assert.equal(S.entry, D.idx.get("p1"));
  assert.equal(S.s, 1);
  near(S.XE, 496);
  near(S.XJ, 796);
  // the entry photo p1 is no longer the junction (p2), so it is left out of the strand
  assert.deepEqual(
    S.items.map((it) => D.P[it.i].id),
    ["p2", "p4", "p3", "p5", "p6"],
  );
  assert.deepEqual(
    S.items.map((it) => it.k),
    [1, 2, 3, 4, 5],
  );
  near(S.items[0].x, 796);
});

test("21. mapModel on a six-fork route: generations 4-6 are thin, the last row has no label room", () => {
  const D = buildDeep();
  const lanes = restoreLanes(D, DEEP_HASH);
  assert.equal(lanes.length, 7);
  const M = mapModel({ D, lanes, visible: [0, 1, 2, 3, 4, 5], open: true, vw: 1440, vh: 900 });
  assert.equal(M.d, 6);
  near(M.maph, 236); // 216.5 + 11 / 2 + 4 + 10
  near(M.top, 580);
  near(M.tipY, 608);
  matches(M.strands, [
    { q: 5, g: 1, jh: 42, c: 85, y: 665, lineW: 1.5, frame: true, label: { name: "E", count: "6", from: "D", alpha: 1 } },
    { q: 4, g: 2, jh: 31, c: 123.5, y: 703.5, lineW: 1.3, frame: false, label: { name: "D", count: "5", from: "C", alpha: 1 } },
    { q: 3, g: 3, jh: 23, c: 154.5, y: 734.5, lineW: 1.1, frame: false, label: { name: "C", count: "4", from: null, alpha: 1 } },
    { q: 2, g: 4, jh: 17, c: 178, y: 758, lineW: 1, frame: false, label: { name: "B", count: "3", from: null, alpha: 1 } },
    { q: 1, g: 5, jh: 13, c: 198, y: 778, lineW: 1, frame: false, label: { name: "A", count: "2", from: null, alpha: 1 } },
    { q: 0, g: 6, jh: 11, c: 216.5, y: 796.5, lineW: 1, frame: false, label: { name: "Everything", count: "12", from: null, alpha: 1 } },
  ]);
  assert.equal(M.markers.length, 0);
  assert.equal(M.steps.length, 6);
  matches(M.steps[0], { from: 5, x1: 967.43, y1: 642, x2: 967.43, y2: 611, dashed: false, straight: false });
  matches(M.steps[5], { from: 0, x1: 324.57, y1: 789, x2: 324.57, y2: 787, dashed: false, straight: false });
  matches(M.tip, { name: "F", count: "7" });
});

test("22. mapModel with seven hidden lanes spaces the markers 10 px apart and fades small labels", () => {
  const D = buildDeep();
  const lanes = chainDeep(D);
  assert.equal(lanes.length, 9);
  const M = mapModel({ D, lanes, visible: [0], open: true, vw: 1440, vh: 900 });
  near(M.maph, 88); // 69 + 10 / 2 + 4 + 10
  near(M.top, 728);
  near(M.tipY, 756);
  matches(M.strands, [{ q: 0, g: 8, jh: 10, c: 69, y: 797, lineW: 1, label: { name: "Everything", count: "12", from: null, alpha: 0.8333 } }]);
  matches(M.steps, [{ from: 0, x1: 296, y1: 790, x2: 296, y2: 756, dashed: true, straight: true }]);
  assert.equal(M.markers.length, 7);
  // the dir + 1 side: marker i sits 18 + 10 (i - 1) px right of the junction, halfway down the step
  matches(
    M.markers,
    [1, 2, 3, 4, 5, 6, 7].map((lane, n) => ({ x: 314 + 10 * n, y: 773, lane })),
  );
  matches(M.tip, { name: "H", count: "9" });

  const three = mapModel({ D, lanes: restoreLanes(D, "/r/t%3Aa~p2/t%3Ab~p2/t%3Ac~p3?at=p3"), visible: [0], open: true, vw: 1440, vh: 900 });
  near(three.maph, 109);
  matches(three.steps, [{ from: 0, x1: 421, y1: 769, x2: 421, y2: 735, dashed: true, straight: true }]);
  matches(three.markers, [
    { x: 439, y: 752, lane: 1 },
    { x: 449, y: 752, lane: 2 },
  ]);
});

test("23. mapModel puts the markers right of the junction up to the edge and left of it past it", () => {
  const D = buildDeep();
  const hash = "/r/t%3Aa~p2/t%3Ab~p2?at=p3";
  // junction 207 + 18 + 4 = 229 = gx1: the right-hand side still fits
  const fits = mapModel({ D, lanes: restoreLanes(D, hash), visible: [0], open: true, vw: 573, vh: 900 });
  near(fits.sc.gx1, 229);
  matches(fits.markers, [{ x: 225, lane: 1 }]);
  // one pixel narrower: 206.67 + 22 > 228
  const over = mapModel({ D, lanes: restoreLanes(D, hash), visible: [0], open: true, vw: 572, vh: 900 });
  near(over.sc.gx1, 228);
  matches(over.markers, [{ x: 188.67, lane: 1 }]);
});

test("24. mapModel at the root lane has no strands, steps or markers and reads Everything", () => {
  const D = buildF();
  const M = mapModel({ D, lanes: restoreLanes(D, "/"), visible: [], open: true, vw: 1440, vh: 900 });
  assert.equal(M.d, 0);
  near(M.maph, 56);
  near(M.top, 760);
  near(M.tipY, 788);
  near(M.entryX, 196);
  near(M.posX, 196);
  assert.deepEqual([M.strands.length, M.steps.length, M.markers.length, M.ticks.length], [0, 0, 0, 0]);
  nearAll(M.photoTicks.map((t) => t.x), [196, 376, 556, 736, 916, 1096], 0.01, "photoTicks x");
  assert.deepEqual(
    M.photoTicks.map((t) => t.past),
    [false, false, false, false, false, false],
  );
  matches(M.tip, { name: "Everything", count: "6" });
});

test("25. mapModel with a single photo keeps its positions finite", () => {
  const D = buildRouteData([api(1, "only")], null);
  const M = mapModel({ D, lanes: restoreLanes(D, "/"), visible: [], open: true, vw: 1440, vh: 900 });
  assert.equal(M.photoTicks.length, 1);
  near(M.photoTicks[0].x, 196);
  near(M.posX, 196);
  matches(M.tip, { name: "Everything", count: "1" });
});

// Portrait 1:2 first, then wide 2:1, newest first.
const buildPortraitFirst = () =>
  buildRouteData([api(1, "t1", { width: 1000, height: 2000 }), api(2, "w2", { width: 2000, height: 1000 })], null);

test("26. mainTrack caps the root lead by the first photo's real width and floors photo width at 6 px", () => {
  const D = buildPortraitFirst();
  const root = restoreLanes(D, "/")[0];
  assert.deepEqual(
    root.arr.map((i) => D.P[i].id),
    ["t1", "w2"],
  );
  // lead = min(520, 1000 - 400 * 0.5 - 12): the cap does not bite for a portrait first photo
  const T = mainTrack(root, 400, 1000, true, D);
  nearAll(T.pw, [200, 800], 0.01, "pw");
  nearAll(T.px, [520, 734], 0.01, "px");
  near(T.totalW, 1588);
  // a narrower track pulls the lead in (500 - 200 - 12 = 288) but never below the 400 px floor
  near(mainTrack(root, 400, 500, true, D).px[0], 400);
  // without D the first photo would be taken as 1.5 wide: 388, lifted to the 400 px floor
  near(mainTrack(root, 400, 1000, true).px[0], 400);
  // not a root lane: no lead at all
  nearAll(mainTrack(root, 400, 1000, false, D).px, [0, 214], 0.01, "px non-root");
  // photos never get narrower than 6 px
  const thin = mainTrack(root, 8, 1000, false, D);
  nearAll(thin.pw, [6, 16], 0.01, "pw thin");
  nearAll(thin.px, [0, 20], 0.01, "px thin");
  near(thin.totalW, 90);
});

// ---- Echo width follows the entry photo's own aspect ratio ----

// Fixture F with the fork photo p2 (the Alps strand's entry echo) given its own size.
const buildEntryAr = (width, height) => buildRouteData(F.map((p) => (p.id === "p2" ? { ...p, width, height } : p)), CATALOG);
const alpsStrand = (D, jh) => strandLayout(D, restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1"), 1, jh, deskScale(1440, 900));

test("27. strandLayout's echo width EW is EH times the entry photo's own aspect ratio", () => {
  const portrait = alpsStrand(buildEntryAr(1000, 1500), 42); // 2:3
  near(portrait.EH, 26);
  near(portrait.EW, 26 * (2 / 3)); // 17.33, not the 3:2 default 39
  const pano = alpsStrand(buildEntryAr(3000, 1000), 42); // 3:1
  near(pano.EH, 26);
  near(pano.EW, 78);
  near(alpsStrand(buildF(), 42).EW, 39); // 3:2 stays 39
});

test("28. strandLayout's echo is a 4 px dot below EH 10, whatever the aspect ratio, and 0 without an echo", () => {
  const D = buildEntryAr(1000, 1500);
  const dot = alpsStrand(D, 4);
  near(dot.EH, 4);
  near(dot.EW, 4);
  near(alpsStrand(buildEntryAr(3000, 1000), 4).EW, 4);
  // EH 10 is the smallest framed echo and takes the real ratio
  const small = alpsStrand(D, 10);
  near(small.EH, 10);
  near(small.EW, 10 * (2 / 3));
  // the root strand has no entry echo
  const S0 = strandLayout(D, restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1"), 0, 42, deskScale(1440, 900));
  assert.equal(S0.entry, null);
  assert.equal(S0.EW, 0);
});

// ---- Lead width rule and scroll focus (route-home-finish) ----
// Fixture FP: fixture F with every photo 750 x 1000.
const FP = F.map((p) => ({ ...p, width: 750, height: 1000 }));
const buildFP = () => buildRouteData(FP, CATALOG);
const SNOW_PATH = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1";

test("29. mainTrack on the root lane starts the first photo at x0 = 400 when the old rule gave -11", () => {
  const D = buildF();
  const root = restoreLanes(D, "/")[0];
  const T = mainTrack(root, 730, 1096, true, D);
  near(T.x0, 400);
  near(T.px[0], 400);
  near(T.pw[0], 1095);
});

test("30. mainTrack x0 is max(400, min(520, tw - first photo - 12)) for both fixtures", () => {
  const DF = buildF();
  const DP = buildFP();
  const rootF = restoreLanes(DF, "/")[0];
  const rootP = restoreLanes(DP, "/")[0];
  const cases = [
    [DP, rootP, 560, 936, 504],
    [DP, rootP, 730, 1096, 520],
    [DP, rootP, 608, 680, 400],
    [DF, rootF, 560, 936, 400],
    [DF, rootF, 608, 680, 400],
    [DF, rootF, 910, 1576, 400],
  ];
  for (const [D, root, ph, tw, want] of cases) {
    const T = mainTrack(root, ph, tw, true, D);
    near(T.x0, want, 0.01, `x0 at ${ph}/${tw}`);
    near(T.px[0], want, 0.01, `px[0] at ${ph}/${tw}`);
  }
});

test("31. mainTrack on a forked lane has x0 0 and keeps its px, pw and mx", () => {
  const D = buildF();
  const Snow = restoreLanes(D, SNOW_PATH)[2];
  const T = mainTrack(Snow, 622, 1096, false, D);
  near(T.x0, 0);
  nearAll(T.px, [28, 1003, 1950, 2925, 3872, 4847], 0.01, "px");
  T.pw.forEach((w, i) => near(w, 933, 0.01, `pw[${i}]`));
  nearAll(T.mx, [0, 975, 2897, 4819], 0.01, "mx");
});

test("32. mainTrack lifts every short root lead to 400 px", () => {
  const Dar = buildAr();
  const T1 = mainTrack(restoreLanes(Dar, "/")[0], 400, 1000, true, Dar);
  near(T1.px[0], 400);
  nearAll(T1.px, [400, 1214, 1428], 0.01, "px");
  near(T1.totalW, 1882);
  near(mainTrack(restoreLanes(Dar, "/")[0], 400, 1000, true).px[0], 400);
  const Dp = buildPortraitFirst();
  near(mainTrack(restoreLanes(Dp, "/")[0], 400, 500, true, Dp).px[0], 400);
});

test("33. scrollFocus at scrollLeft 0 and 1 keeps a focus of 0 on the Snow track", () => {
  const D = buildFP();
  const Snow = restoreLanes(D, SNOW_PATH)[2];
  const T = mainTrack(Snow, 622, 1096, false, D);
  assert.equal(trackFocus(T, 0, 1096), 1);
  assert.equal(scrollFocus(T, 0, 1096, 0, false), 0);
  assert.equal(scrollFocus(T, 1, 1096, 0, false), 0);
});

test("34. scrollFocus keeps a focus wholly in view at the end of the scroll range", () => {
  const D = buildFP();
  const Snow = restoreLanes(D, SNOW_PATH)[2];
  const T = mainTrack(Snow, 622, 1096, false, D);
  near(T.totalW, 3035);
  assert.equal(trackFocus(T, 1939, 1096), 4);
  assert.equal(scrollFocus(T, 1939, 1096, 5, false), 5);
});

test("39. scrollFocus at the end of the scroll range drops a focus that is not wholly in view on the left", () => {
  const D = buildFP();
  const Snow = restoreLanes(D, SNOW_PATH)[2];
  const T = mainTrack(Snow, 622, 1096, false, D);
  assert.equal(trackFocus(T, 1939, 1096), 4);
  assert.equal(scrollFocus(T, 1939, 1096, 0, false), 4);
});

test("40. scrollFocus keeps a focus within 1 px of the end of the scroll range but not beyond", () => {
  const D = buildFP();
  const Snow = restoreLanes(D, SNOW_PATH)[2];
  const T = mainTrack(Snow, 622, 1096, false, D);
  const end = T.totalW - 1096;
  assert.equal(trackFocus(T, end - 0.5, 1096), 4);
  assert.equal(scrollFocus(T, end - 0.5, 1096, 5, false), 5);
  assert.equal(trackFocus(T, end - 1.5, 1096), 4);
  assert.equal(scrollFocus(T, end - 1.5, 1096, 5, false), 4);
});

test("35. scrollFocus away from the ends decides by nearest centre", () => {
  const D = buildFP();
  const Alps = restoreLanes(D, SNOW_PATH)[1];
  const T = mainTrack(Alps, 655, 1096, false, D);
  assert.equal(scrollFocus(T, 300, 1096, 0, false), 1);
});

test("36. scrollFocus drops a focus that is not wholly in view at scrollLeft 0", () => {
  const D = buildFP();
  const Alps = restoreLanes(D, SNOW_PATH)[1];
  const T = mainTrack(Alps, 655, 1096, false, D);
  assert.equal(scrollFocus(T, 0, 1096, 2, false), 1);
});

test("37. scrollFocus does not keep a wholly visible focus away from both ends", () => {
  const D = buildFP();
  const Alps = restoreLanes(D, SNOW_PATH)[1];
  const T = mainTrack(Alps, 655, 1096, false, D);
  assert.equal(scrollFocus(T, 420, 1096, 2, false), 1);
});

test("38. scrollFocus on the root lane at scrollLeft 0 returns photo 0 through the general rules", () => {
  const D = buildF();
  const root = restoreLanes(D, "/")[0];
  const T = mainTrack(root, 608, 680, true, D);
  near(T.pw[0], 912);
  assert.equal(scrollFocus(T, 0, 680, 0, true), 0);
});

// Fixture H (F plus 'hut' on p2 and p5, then p7, p8, p9).
const H = [
  api(1, "p1", { tags: ["alps"], collectionId: "c1", latitude: 47.2692, longitude: 11.4041, description: "Hut at dawn #alps" }),
  api(2, "p2", { tags: ["alps", "snow", "hut"], latitude: 47.27, longitude: 11.405 }),
  api(3, "p3", { tags: ["snow"] }),
  api(4, "p4", { tags: ["alps"], collectionId: "c1" }),
  api(5, "p5", { tags: ["city", "hut"] }),
  api(6, "p6", { tags: ["snow", "city"] }),
  api(7, "p7", { tags: ["city", "lake"] }),
  api(8, "p8", { tags: ["lake", "moss"] }),
  api(9, "p9", { tags: ["moss"] }),
];

const buildH = () => buildRouteData(H, CATALOG);
const MOSS_HASH = "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6/t%3Alake~p7/t%3Amoss~p8?at=p9";
const strandOf = (M, q) => M.strands.find((s) => s.q === q);

test("41. mapModel gives the open Everything strand one Snow stub and the Alps strand none", () => {
  const D = buildF();
  const lanes = restoreLanes(D, SNOW_PATH);
  const M = mapModel({ D, lanes, visible: [0, 1], open: true, vw: 1440, vh: 900 });
  const every = strandOf(M, 0);
  assert.equal(every.stubs.length, 1);
  assert.equal(every.stubs[0].key, "t:snow");
  assert.equal(every.stubs[0].label, "Snow");
  assert.equal(every.stubs[0].total, 3);
  assert.deepEqual(strandOf(M, 1).stubs, []);
});

test("42. mapModel gives no stubs on a closed map or on strands whose rest jh is under 20", () => {
  const D = buildF();
  const closed = mapModel({ D, lanes: restoreLanes(D, SNOW_PATH), visible: [0, 1], open: false, vw: 1440, vh: 900 });
  assert.equal(closed.strands.length, 2);
  for (const S of closed.strands) {
    assert.equal(S.jh, 4);
    assert.deepEqual(S.stubs, []);
  }
  const DH = buildH();
  const moss = mapModel({ D: DH, lanes: restoreLanes(DH, MOSS_HASH), visible: [0, 1, 2, 3, 4], open: true, vw: 1440, vh: 900 });
  near(strandOf(moss, 1).jh, 17);
  near(strandOf(moss, 0).jh, 13);
  assert.deepEqual(strandOf(moss, 1).stubs, []);
  assert.deepEqual(strandOf(moss, 0).stubs, []);
});

test("43. stubEnds places the Everything strand's Snow stub under its junction", () => {
  const D = buildF();
  const lanes = restoreLanes(D, SNOW_PATH);
  const M = mapModel({ D, lanes, visible: [0, 1], open: true, vw: 1440, vh: 900 });
  const every = strandOf(M, 0);
  assert.deepEqual(stubEnds(every, 31), [
    { j: 0, key: "t:snow", label: "Snow", count: "3 in all", geo: false, jx: 496, by: 793, ex: 496, ey: 804 },
  ]);
  assert.deepEqual(stubEnds(strandOf(M, 1), 42), []);
});

test("44. stubEnds on fixture H fans two stubs 12 px apart and moves with the junction height", () => {
  const D = buildH();
  const M = mapModel({ D, lanes: restoreLanes(D, SNOW_PATH), visible: [0, 1], open: true, vw: 1440, vh: 900 });
  const every = strandOf(M, 0);
  const alps = strandOf(M, 1);
  const e = stubEnds(every, 31);
  assert.equal(e.length, 2);
  assert.deepEqual(e.map((x) => x.label), ["Snow", "Hut"]);
  matches(e, [
    { j: 0, label: "Snow", ex: 490, ey: 804 },
    { j: 1, label: "Hut", ex: 502, ey: 804 },
  ]);
  const a42 = stubEnds(alps, 42);
  assert.equal(a42.length, 1);
  matches(a42, [{ label: "Hut", jx: 796, by: 760, ex: 796, ey: 771 }]);
  const a64 = stubEnds(alps, 64);
  assert.equal(a64.length, 1);
  matches(a64, [{ label: "Hut", jx: 796, by: 771, ex: 796, ey: 782 }]);
});

const STUB_DEEP_HASH = "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Ahut~p2?at=p2";

test("45. mapModel keeps stubs on a strand at rest jh 23 and drops them at jh 17", () => {
  const D = buildH();
  const M = mapModel({ D, lanes: restoreLanes(D, STUB_DEEP_HASH), visible: [0, 1, 2], open: true, vw: 1440, vh: 900 });
  const third = strandOf(M, 0);
  near(third.jh, 23);
  assert.deepEqual(third.stubs.map((f) => f.key), ["t:snow", "t:hut"]);
  const moss = mapModel({ D, lanes: restoreLanes(D, MOSS_HASH), visible: [0, 1, 2, 3, 4], open: true, vw: 1440, vh: 900 });
  near(strandOf(moss, 2).jh, 23);
  near(strandOf(moss, 1).jh, 17);
  assert.deepEqual(strandOf(moss, 1).stubs, []);
});

test("46. stubEnds length is round(0.35 * rest jh) clamped to 5..11, not a constant", () => {
  const D = buildH();
  const M = mapModel({ D, lanes: restoreLanes(D, STUB_DEEP_HASH), visible: [0, 1, 2], open: true, vw: 1440, vh: 900 });
  const S = strandOf(M, 0);
  const lenAt = (jh, h) => {
    const [e] = stubEnds({ ...S, jh }, h);
    return e.ey - e.by;
  };
  assert.equal(lenAt(23, 23), 8);
  assert.equal(stubEnds(S, 23)[0].ey - stubEnds(S, 23)[0].by, 8);
  // The length follows S.jh (rest), not the drawn height h.
  assert.equal(lenAt(23, 64), 8);
  assert.equal(lenAt(20, 20), 7);
  assert.equal(lenAt(21, 21), 7);
  assert.equal(lenAt(22, 22), 8);
  assert.equal(lenAt(25, 25), 9);
  assert.equal(lenAt(28, 28), 10);
  assert.equal(lenAt(31, 31), 11);
  assert.equal(lenAt(42, 42), 11);
  assert.equal(lenAt(14, 14), 5);
  assert.equal(lenAt(10, 10), 5);
  near(stubEnds(S, 23)[0].by, S.y + 23 / 2 + 2);
});

// Magnification (spec Interfaces, Magnification).
const ALPS_SNOW = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1";
const alpsLayout = () => {
  const D = buildF();
  return strandLayout(D, restoreLanes(D, ALPS_SNOW), 1, 42, deskScale(1440, 900));
};

test("47. growH grows a junction to 46..64 px and leaves 4.5 and below alone", () => {
  const jh = [42, 31, 23, 17, 13, 11, 10, 4.5, 4];
  nearAll(jh.map(growH), [64, 49.6, 46, 46, 46, 46, 46, 4.5, 4], 0.001, "growH");
});

test("48. strandLayout lists every position of the strand with rest and grown heights", () => {
  const layout = alpsLayout();
  assert.ok(Array.isArray(layout.list), "layout.list should be an array");
  assert.equal(layout.list.length, 6);
  assert.equal(layout.ju, 0);
  assert.deepEqual(
    layout.list.map((e) => e.k),
    layout.items.map((it) => it.k),
  );
  nearAll(layout.list.map((e) => e.x), layout.items.map((it) => it.x), 0.001, "list x");
  nearAll(layout.list.map((e) => e.h), [42, 26.04, 4, 4, 4, 4], 0.01, "list h");
  nearAll(layout.list.map((e) => e.hGrow), [64, 44.8, 25.6, 25.6, 25.6, 25.6], 0.01, "list hGrow");
  assert.deepEqual(
    layout.list.map((e) => e.dist),
    [0, 1, 2, 3, 4, 5],
  );
  near(layout.gx1, 1096, 0.001, "gx1");
});

test("49. restIndex reads x over the list's rest centres", () => {
  const layout = alpsLayout();
  const at = (x) => restIndex(layout, x);
  near(at(700), 0, 0.0001, "x 700");
  near(at(830), 0.5859, 0.0001, "x 830");
  near(at(854.03), 1, 0.0001, "x 854.03");
  near(at(883), 2.0629, 0.0001, "x 883");
  near(at(1000), 5, 0.0001, "x 1000");
});

test("50. magnify at u 1 grows the junction and its neighbours around the pointer", () => {
  const layout = alpsLayout();
  const m = magnify(layout, 1);
  near(m.u, 1, 0.0001, "u");
  near(m.jh, 56.503, 0.01, "jh");
  near(m.jw, 84.755, 0.01, "jw");
  assert.deepEqual(
    m.items.map((it) => it.k),
    [0, 1, 2, 3, 4, 5],
  );
  nearAll(m.items.map((it) => it.x), [796, 878.977, 933.257, 955.937, 962.937, 969.937], 0.01, "x");
  nearAll(m.items.map((it) => it.h), [56.503, 44.8, 18.24, 8.08, 4.508, 4.027], 0.01, "h");
  nearAll(m.items.map((it) => it.w), [84.755, 67.2, 27.359, 4, 4, 4], 0.01, "w");
  nearAll(m.items.map((it) => it.alpha), [1, 1, 1, 0.6406, 0.5732, 0.5129], 0.0001, "alpha");
});

test("51. hoverModel on the Alps lane grows the Everything junction to 64 under the pointer", () => {
  const D = buildF();
  const M = mapModel({ D, lanes: restoreLanes(D, "/r/t%3Aalps~p2?at=p2"), visible: [0], open: true, vw: 1440, vh: 900 });
  const H1 = hoverModel(M, { q: 0, x: 646 });
  assert.notEqual(H1, M, "a hovered strand gives a new model");
  matches(H1.hov, { q: 0, x: 646, u: 1 }, 0.0001);
  const S = strandOf(H1, 0);
  matches(S.grown, { jh: 64 });
  const byId = (id) => S.grown.items.find((it) => D.P[it.i].id === id);
  matches(byId("p1"), { x: 562.19, w: 57.61, h: 38.41 });
  matches(byId("p2"), { x: 646, w: 96, h: 64 });
  matches(byId("p3"), { x: 729.81, w: 57.61, h: 38.41 });
  near(junctionH(S), 64);
  near(junctionH(strandOf(M, 0)), 42);
  near(H1.top, 685);
  assert.equal(H1.maph, M.maph);
  assert.equal(H1.sc, M.sc);
  assert.equal(S.layout, strandOf(M, 0).layout);
  assert.equal(S.layout.items, strandOf(M, 0).layout.items);
  assert.equal(M.hov, undefined);
  assert.equal(strandOf(M, 0).grown, undefined);
});

test("52. hoverModel moves the hovered strand's step start with the grown junction", () => {
  const D = buildF();
  const M = mapModel({ D, lanes: restoreLanes(D, ALPS_SNOW), visible: [0, 1], open: true, vw: 1440, vh: 900 });
  const H1 = hoverModel(M, { q: 1, x: 854.03 });
  assert.notEqual(H1, M, "a hovered strand gives a new model");
  const s1 = H1.steps.find((s) => s.from === 1);
  const s0 = H1.steps.find((s) => s.from === 0);
  matches(s1, { x1: 796, x2: 796, y1: 706.75, y2: 683 });
  matches(s0, { y1: 758 });
  near(junctionH(strandOf(H1, 1)), 56.503);
  near(junctionH(strandOf(H1, 0)), 31);
  assert.equal(strandOf(H1, 0), strandOf(M, 0), "an unhovered strand is the same object");
  near(H1.maph, 164);
  near(H1.top, 652);
});

test("53. hoverModel moves a fold marker with the grown junction", () => {
  const D = buildF();
  const M = mapModel({
    D,
    lanes: restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6"),
    visible: [0, 2],
    open: true,
    vw: 1440,
    vh: 900,
  });
  const H1 = hoverModel(M, { q: 0, x: 421 });
  assert.notEqual(H1, M, "a hovered strand gives a new model");
  matches(H1.steps.find((s) => s.from === 0), { y1: 757.5 });
  matches(H1.steps.find((s) => s.from === 2), { y1: 725 });
  assert.equal(H1.markers.length, 1);
  matches(H1.markers, [{ x: 533.5, y: 761.25, lane: 1, k: 0, i: D.idx.get("p2") }]);
});

test("54. hoverModel on a closed map keeps the grown layout at rest; null and unknown strands return M", () => {
  const D = buildF();
  const M = mapModel({ D, lanes: restoreLanes(D, ALPS_SNOW), visible: [0, 1], open: false, vw: 1440, vh: 900 });
  const H1 = hoverModel(M, { q: 1, x: 854 });
  const S = strandOf(H1, 1);
  assert.ok(S.grown, "the hovered strand carries a grown layout");
  near(S.grown.jh, 4);
  nearAll(S.grown.items.map((it) => it.x), [796, 803, 810, 817, 824, 831], 0.01, "x");
  nearAll(S.grown.items.map((it) => it.h), [4, 4, 4, 4, 4, 4], 0.01, "h");
  assert.equal(hoverModel(M, null), M);
  assert.equal(hoverModel(M, { q: 5, x: 0 }), M);
});

test("55. magnify draws only items whose grown centre lies within [minX - w/2, gx1 + w/2]", () => {
  const D = buildH();
  const M = mapModel({ D, lanes: restoreLanes(D, MOSS_HASH), visible: [0, 1, 2, 3, 4], open: true, vw: 1440, vh: 900 });
  const ks = (layout, u) => magnify(layout, u).items.map((it) => it.k);

  // Right cull: the 8-item Moss-lane strand (q 4, gx1 1096) grows past the right edge around u 1.
  const right = strandOf(M, 4).layout;
  assert.equal(right.list.length, 8);
  assert.deepEqual(ks(right, 0), [1, 2, 3, 4, 5, 6, 7], "u 0 pushes the last dot past gx1 + w/2");
  assert.deepEqual(ks(right, 1), [1, 2, 3], "u 1 pushes k 4..8 (first at x 1105.94, w 4) past gx1 + w/2");
  // The cut sits at gx1 + w/2: k 4 at x 1105.937 with w 4 is drawn from gx1 1104 and dropped at 1103.
  assert.deepEqual(ks({ ...right, gx1: 1103 }, 1), [1, 2, 3]);
  assert.deepEqual(ks({ ...right, gx1: 1104 }, 1), [1, 2, 3, 4]);

  // Left cull: the 8-item strand q 3 has an item left of its junction (k 1 at x 730.51, w 52.08 at u 0).
  const left = strandOf(M, 3).layout;
  assert.equal(left.list.length, 8);
  assert.deepEqual(ks(left, 0), [1, 2, 3, 4, 5, 6, 7, 8], "real minX 659.6 keeps every item");
  // The cut sits at minX - w/2: dropped once minX - 26.04 passes 730.51.
  assert.deepEqual(ks({ ...left, minX: 756 }, 0), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(ks({ ...left, minX: 757 }, 0), [2, 3, 4, 5, 6, 7, 8]);
});
