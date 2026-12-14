// Unit tests for site/route-hit.js: Route's single hit test over the map model (hover and click alike).
// Run: node --test tests/test_route_hit.js

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { restoreLanes } from "../site/route-hash.js";
import { mapModel, hoverModel } from "../site/route-geometry.js";
import { hitTest, panelTarget, returnTarget, cursorFor, scrubAt, forkTarget } from "../site/route-hit.js";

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
const D = buildRouteData(F, CATALOG);
const idx = (id) => D.idx.get(id);

const build = (hash, visible) => mapModel({ D, lanes: restoreLanes(D, hash), visible, open: true, vw: 1440, vh: 900 });
const buildM2a = () => build("/r/t%3Aalps~p2/t%3Asnow~p2?at=p1", [0, 1]);
const buildM2b = () => build("/r/t%3Aalps~p2/t%3Asnow~p2?at=p3", [0]);
const buildM3 = () => build("/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6", [0, 2]);

// Exact key set; numbers within eps, everything else strictly.
function hitIs(actual, expected, eps = 0.01) {
  assert.ok(actual && typeof actual === "object", `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `keys of ${JSON.stringify(actual)}`);
  for (const key of Object.keys(expected)) {
    if (typeof expected[key] === "number") {
      assert.equal(typeof actual[key], "number", `${key} in ${JSON.stringify(actual)}`);
      assert.ok(Math.abs(actual[key] - expected[key]) <= eps, `${key}: expected ${expected[key]}, got ${actual[key]}`);
    } else {
      assert.equal(actual[key], expected[key], key);
    }
  }
}

test("1. a click on a strand photo returns to that photo, and hover describes it against its lane", () => {
  // The hit is the drawn item of the grown layout around the pointer (E42): x 883 is over p1 now, not the rest item p4.
  const M = buildM2a();
  const hit = hitTest(M, 883, 737);
  hitIs(hit, { kind: "photo", strand: 1, lane: 1, k: 1, i: idx("p1") });
  assert.deepEqual(returnTarget(M.lanes, hit), { lane: 1, k: 1 });
  assert.deepEqual(panelTarget(hit), { lane: 1, i: idx("p1") });
  assert.equal(cursorFor(hit), "pointer");
});

test("2. a strand row hit needs the pointer near its row; the tip row is no strand", () => {
  const M = buildM2a();
  const hit = hitTest(M, 854, 737);
  hitIs(hit, { kind: "photo", strand: 1, lane: 1, k: 1, i: idx("p1") });
  assert.deepEqual(returnTarget(M.lanes, hit), { lane: 1, k: 1 });
  // 19 px from the Alps row and 19.5 px from the Everything row, beyond max(6, 30 / 2).
  assert.equal(hitTest(M, 854, 756), null);
  // Inside the tip row, no divider tick within 6 px.
  assert.equal(hitTest(M, 854, 700), null);
});

test("3. the entry echo returns to the parent lane at the fork photo", () => {
  const M = buildM2a();
  const hit = hitTest(M, 496, 737);
  hitIs(hit, { kind: "echo", strand: 1, lane: 0, k: 1, i: idx("p2") });
  assert.deepEqual(returnTarget(M.lanes, hit), { lane: 0, k: 1 });
  assert.deepEqual(panelTarget(hit), { lane: 0, i: idx("p2") });
  assert.equal(cursorFor(hit), "pointer");
});

test("4. a fold marker returns to and describes the photo where the next lane forked; the nearest marker wins", () => {
  const M3 = buildM3();
  const hit = hitTest(M3, 534, 766);
  hitIs(hit, { kind: "marker", lane: 1, k: 0, i: idx("p2"), x: 533.5, y: 767 });
  assert.deepEqual(panelTarget(hit), { lane: 1, i: idx("p2") });
  assert.deepEqual(returnTarget(M3.lanes, hit), { lane: 1, k: 0 });
  assert.equal(cursorFor(hit), "pointer");

  const M2b = buildM2b();
  const hit2 = hitTest(M2b, 515, 742);
  assert.ok(hit2, "marker of the folded Alps lane");
  assert.equal(hit2.kind, "marker");
  assert.equal(hit2.lane, 1);
  assert.equal(hit2.k, 0);
  assert.equal(hit2.i, idx("p2"));

  M3.markers.push({ x: 540, y: 767, lane: 2, k: 2, i: idx("p6") });
  const a = hitTest(M3, 536, 767);
  assert.ok(a, "two markers in range, 536");
  assert.equal(a.kind, "marker");
  assert.equal(a.lane, 1);
  const b = hitTest(M3, 538, 767);
  assert.ok(b, "two markers in range, 538");
  assert.equal(b.kind, "marker");
  assert.equal(b.lane, 2);
});

test("5. a divider tick hits nothing the panel or a return can use; a fold marker wins over it", () => {
  const M = buildM2a();
  const tick = hitTest(M, 378, 670);
  hitIs(tick, { kind: "tick", mi: 1 });
  assert.equal(panelTarget(tick), null);
  assert.equal(returnTarget(M.lanes, tick), null);
  assert.equal(cursorFor(tick), "default");

  M.markers.push({ x: 376, y: 670, lane: 0, k: 1, i: idx("p2") });
  hitIs(hitTest(M, 378, 670), { kind: "marker", lane: 0, k: 1, i: idx("p2"), x: 376, y: 670 });
});

test("6. an entry echo wins over a strand photo under it", () => {
  const M = buildM2a();
  M.strands[0].layout.XE = 883; // the Alps echo moved onto p4
  hitIs(hitTest(M, 883, 737), { kind: "echo", strand: 1, lane: 0, k: 1, i: idx("p2") });
});

test("7. the strand's left gutter returns to its lane's focus; hover shows nothing; between gutter and items is empty", () => {
  const M = buildM2a();
  const hit = hitTest(M, 100, 737);
  hitIs(hit, { kind: "gutter", lane: 1 });
  assert.equal(panelTarget(hit), null);
  assert.equal(cursorFor(hit), "default");
  assert.deepEqual(returnTarget(M.lanes, hit), { lane: 1, k: 0 });
  // Between gx0 - 4 and minX (512.4), and past gx1.
  assert.equal(hitTest(M, 300, 737), null);
  assert.equal(hitTest(M, 1100, 737), null);
});

test("7b. a gutter click returns to the strand lane's own focus, not position 0", () => {
  const M = buildM2a();
  assert.deepEqual(M.lanes.map((l) => l.focus), [1, 0, 3]); // Everything is focused at 1, Alps at 0
  const hit = hitTest(M, 100, 775);
  hitIs(hit, { kind: "gutter", lane: 0 });
  assert.equal(panelTarget(hit), null);
  assert.equal(cursorFor(hit), "default");
  assert.deepEqual(returnTarget(M.lanes, hit), { lane: 0, k: 1 });
});

test("7c. the gutter ends 4 px left of gx0", () => {
  const M = buildM2a();
  hitIs(hitTest(M, 191, 737), { kind: "gutter", lane: 1 });
  assert.equal(hitTest(M, 192, 737), null);
});

test("10. no hit (the common hover) gives no panel, no return and the default cursor", () => {
  const M = buildM2a();
  const hit = hitTest(M, 854, 756);
  assert.equal(hit, null);
  assert.equal(panelTarget(hit), null);
  assert.equal(returnTarget(M.lanes, hit), null);
  assert.equal(cursorFor(hit), "default");
});

test("11. a fold marker needs the pointer within 7 px in both directions", () => {
  const M3 = buildM3(); // marker at (533.5, 767)
  const isMarker = (x, y) => hitTest(M3, x, y)?.kind === "marker";
  assert.ok(isMarker(540, 767), "6.5 px right");
  assert.ok(isMarker(527, 767), "6.5 px left");
  assert.ok(isMarker(534, 773), "6 px below");
  assert.ok(isMarker(534, 761), "6 px above");
  assert.ok(!isMarker(541, 767), "7.5 px right");
  assert.ok(!isMarker(526, 767), "7.5 px left");
  assert.ok(!isMarker(534, 774.5), "7.5 px below");
  assert.ok(!isMarker(534, 759.5), "7.5 px above");
  assert.ok(!isMarker(534, 790), "far below, same x");
});

test("12. a divider tick needs the pointer within 6 px; the nearest tick wins", () => {
  const M = buildM2a(); // tick mi 1 at x 376
  hitIs(hitTest(M, 381, 670), { kind: "tick", mi: 1 });
  assert.equal(hitTest(M, 383, 670), null);
  assert.equal(hitTest(M, 369, 670), null);
  M.ticks.push({ mi: 9, x: 381, join: false, label: "x", n: 1, maxW: 10 });
  hitIs(hitTest(M, 377, 670), { kind: "tick", mi: 1 });
  hitIs(hitTest(M, 379, 670), { kind: "tick", mi: 9 });
});

test("13. an entry echo needs the pointer within its box plus 3 px", () => {
  const M = buildM2a(); // echo at XE 496, strand y 737, EH 26 (half width 19.5 for a 3:2 photo)
  const isEcho = (x, y) => hitTest(M, x, y)?.kind === "echo";
  assert.ok(isEcho(474, 737), "22 px left");
  assert.ok(isEcho(518, 737), "22 px right");
  assert.ok(isEcho(496, 753), "16 px below");
  assert.ok(isEcho(496, 721), "16 px above");
  assert.equal(hitTest(M, 473, 737), null, "23 px left, left of the first photo");
  assert.equal(hitTest(M, 496, 754), null, "17 px below, outside the strand row");
  assert.ok(!isEcho(496, 719), "18 px above");
});

test("8. scrubAt maps the tip row to a position of the current lane", () => {
  const M = buildM2a(); // current lane Snow, 6 positions, top 652, mainRow 56
  assert.equal(scrubAt(M, 556, 680), 2);
  assert.equal(scrubAt(M, 1103, 680), 5);
  assert.equal(scrubAt(M, 188, 680), 0);
  assert.equal(scrubAt(M, 1105, 680), null);
  assert.equal(scrubAt(M, 556, 708), null);
  assert.equal(scrubAt(M, 556, 651), null);
});

test("8b. scrubAt rounds to the nearest position and its left edge is gx0 - 8", () => {
  const M = buildM2a(); // 6 positions, gx0 196, gw 900
  assert.equal(scrubAt(M, 500, 680), 2, "1.69 rounds up");
  assert.equal(scrubAt(M, 400, 680), 1, "1.13 rounds down");
  assert.equal(scrubAt(M, 187, 680), null, "9 px left of gx0");
  assert.equal(scrubAt(M, 188, 680), 0, "8 px left of gx0");
});

test("14. an entry echo whose photo is not in the parent lane is not hit", () => {
  const M = buildM2a();
  hitIs(hitTest(M, 496, 737), { kind: "echo", strand: 1, lane: 0, k: 1, i: idx("p2") });
  const parent = M.lanes[0];
  M.lanes[0] = { ...parent, arr: parent.arr.filter((i) => i !== idx("p2")) };
  assert.equal(hitTest(M, 496, 737), null);
});

test("15. a model without strands has no strand row to hit", () => {
  const M = build("/r/t%3Aalps~p2/t%3Asnow~p2?at=p1", []);
  assert.equal(M.strands.length, 0);
  assert.equal(hitTest(M, 500, M.top + M.sc.mainRow + 5), null);
  assert.equal(hitTest(M, 100, M.top + M.sc.mainRow + 5), null);
});

test("16. the strand row reach shrinks to half the gap to the next strand (closed map, rows 12 px apart)", () => {
  const M = mapModel({ D, lanes: restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1"), visible: [0, 1], open: false, vw: 1440, vh: 900 });
  assert.equal(M.strands.length, 2);
  const [alps, all] = M.strands;
  assert.ok(Math.abs(all.y - alps.y - 12) < 0.01, "rows 12 px apart");
  assert.ok(alps.layout.items.length > 0 && all.layout.items.length > 0, "both rows have items");
  const x = all.layout.items[0].x;
  const hit = hitTest(M, x, all.y + 6);
  assert.ok(hit && hit.kind === "photo" && hit.lane === 0, "6 px below the bottom row hits it");
  assert.equal(hitTest(M, x, all.y + 7), null, "7 px below the bottom row is beyond the reach");
  assert.equal(hitTest(M, x, all.y + 10), null, "10 px below would hit if the reach were the 15 px cap");
});

test("9. hover and click agree: every hit's panel photo is the photo its return lands on", () => {
  const M = buildM3();
  const lanes = M.lanes;
  let markers = 0;
  let echoes = 0;
  let photos = 0;
  let checked = 0;
  for (let y = 663; y <= 816; y++) {
    for (let x = 0; x <= 1440; x++) {
      const hit = hitTest(M, x, y);
      if (!hit) continue;
      if (hit.kind === "marker") markers++;
      else if (hit.kind === "echo") echoes++;
      else if (hit.kind === "photo") photos++;
      const p = panelTarget(hit);
      if (!p) continue;
      const r = returnTarget(lanes, hit);
      assert.ok(r, `return target at (${x}, ${y}) for ${hit.kind}`);
      assert.equal(r.lane, p.lane, `lane at (${x}, ${y})`);
      assert.equal(lanes[r.lane].arr[r.k], p.i, `photo at (${x}, ${y})`);
      checked++;
    }
  }
  assert.ok(markers > 0, "a marker hit occurs");
  assert.ok(echoes > 0, "an echo hit occurs");
  assert.ok(photos > 0, "a photo hit occurs");
  assert.ok(checked > 0, "panel targets were compared");
});

// Fixture F with the fork photo p2 (the Alps strand's entry echo) given its own size.
function buildEntryAr(width, height) {
  const data = buildRouteData(F.map((p) => (p.id === "p2" ? { ...p, width, height } : p)), CATALOG);
  const hash = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1";
  return mapModel({ D: data, lanes: restoreLanes(data, hash), visible: [0, 1], open: true, vw: 1440, vh: 900 });
}

test("17. an entry echo's hit box is as wide as its own photo: narrow for a portrait, wide for a panorama", () => {
  // echo at XE 496, strand y 737, EH 26: a 2:3 photo is 17.33 wide (hit half width 11.67), a 3:1 photo 78 wide (42)
  const portrait = buildEntryAr(1000, 1500);
  assert.equal(portrait.strands[0].layout.XE, 496);
  const isEcho = (M, x) => hitTest(M, x, 737)?.kind === "echo";
  assert.ok(isEcho(portrait, 496 + 11), "portrait: 11 px right is inside");
  assert.ok(isEcho(portrait, 496 - 11), "portrait: 11 px left is inside");
  assert.ok(!isEcho(portrait, 496 + 13), "portrait: 13 px right is outside (a 3:2 box would reach 22.5)");
  assert.ok(!isEcho(portrait, 496 - 13), "portrait: 13 px left is outside");
  assert.ok(!isEcho(portrait, 496 + 20), "portrait: 20 px right is outside");

  const pano = buildEntryAr(3000, 1000);
  assert.ok(isEcho(pano, 496 + 41), "panorama: 41 px right is inside (a 3:2 box stops at 22.5)");
  assert.ok(isEcho(pano, 496 - 41), "panorama: 41 px left is inside");
  assert.ok(isEcho(pano, 496 + 30), "panorama: 30 px right is inside");
  assert.ok(!isEcho(pano, 496 + 43), "panorama: 43 px right is outside");
  assert.ok(!isEcho(pano, 496 - 43), "panorama: 43 px left is outside");
  hitIs(hitTest(pano, 496 + 41, 737), { kind: "echo", strand: 1, lane: 0, k: 1, i: pano.lanes[0].arr[1] });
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
const DH = buildRouteData(H, CATALOG);
const idxH = (id) => DH.idx.get(id);
const SNOW_HASH = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1";
const buildH = () => mapModel({ D: DH, lanes: restoreLanes(DH, SNOW_HASH), visible: [0, 1], open: true, vw: 1440, vh: 900 });

test("18. a junction stub is a hit that names its fork lane and photo; it gives no panel, no return, a pointer and a fork target", () => {
  const M = buildM2a();
  const hit = hitTest(M, 496, 804);
  hitIs(hit, { kind: "stub", strand: 0, lane: 0, j: 0, i: idx("p2"), key: "t:snow" });
  assert.equal(panelTarget(hit), null);
  assert.equal(returnTarget(M.lanes, hit), null);
  assert.equal(cursorFor(hit), "pointer");
  assert.deepEqual(forkTarget(hit), { lane: 0, i: idx("p2"), key: "t:snow" });
});

test("19. a closed map has no stub hits anywhere around its Everything row", () => {
  const D0 = buildRouteData(F, CATALOG);
  const M = mapModel({ D: D0, lanes: restoreLanes(D0, SNOW_HASH), visible: [0, 1], open: false, vw: 1440, vh: 900 });
  const all = M.strands.find((S) => S.q === 0);
  for (let x = 480; x <= 512; x++) {
    for (let y = Math.floor(all.y); y <= Math.ceil(all.y) + 20; y++) {
      const hit = hitTest(M, x, y);
      assert.notEqual(hit && hit.kind, "stub", `stub hit at (${x}, ${y})`);
    }
  }
});

test("20. a stub's box is cut at the midpoint to the strand below", () => {
  const M = buildH();
  const inside = hitTest(M, 796, 773);
  hitIs(inside, { kind: "stub", strand: 1, lane: 1, j: 0, i: idxH("p2"), key: "t:hut" });
  // The Alps stub ends at y 771; the Everything row is at 775.5, so the box stops at 773.25.
  const below = hitTest(M, 796, 774);
  hitIs(below, { kind: "photo", strand: 0, lane: 0, k: 8, i: idxH("p9") });
});

test("21. a tip-row branch box is a hit that names its fork lane and photo; no branches, no hit", () => {
  const M = build("/?at=p1", []);
  const branches = [{ key: "t:alps", i: idx("p1"), lane: 0, x1: 193, x2: 253.1, y1: 794, y2: 812 }];
  const hit = hitTest(M, 220, 806, { branches });
  hitIs(hit, { kind: "branch", lane: 0, i: idx("p1"), key: "t:alps" });
  assert.equal(panelTarget(hit), null);
  assert.equal(returnTarget(M.lanes, hit), null);
  assert.equal(cursorFor(hit), "pointer");
  assert.deepEqual(forkTarget(hit), { lane: 0, i: idx("p1"), key: "t:alps" });
  assert.equal(hitTest(M, 260, 806, { branches }), null);
  assert.equal(hitTest(M, 220, 806), null);
});

test("22. hit priority: stub over fold marker over branch over divider tick", () => {
  const M = buildM2a();
  const branches = [{ key: "t:city", i: idx("p6"), lane: 2, x1: 360, x2: 400, y1: 660, y2: 680 }];
  hitIs(hitTest(M, 378, 670, { branches }), { kind: "branch", lane: 2, i: idx("p6"), key: "t:city" });

  M.markers.push({ x: 378, y: 670, lane: 0, k: 1, i: idx("p2") });
  hitIs(hitTest(M, 378, 670, { branches }), { kind: "marker", lane: 0, k: 1, i: idx("p2"), x: 378, y: 670 });

  M.markers.push({ x: 496, y: 804, lane: 0, k: 1, i: idx("p2") });
  hitIs(hitTest(M, 496, 804, { branches }), { kind: "stub", strand: 0, lane: 0, j: 0, i: idx("p2"), key: "t:snow" });
});

const isStub = (hit) => Boolean(hit) && hit.kind === "stub";

test("23. a stub's box spans exactly 9 px each way around its end and no further", () => {
  // Fixture F's only stub ends at (496, 804) with no strand below, so its box is [487, 505] x [795, 813].
  const M = buildM2a();
  for (const [x, y] of [[496, 804], [487, 804], [505, 804], [496, 795], [496, 813], [487, 795], [505, 813]]) {
    assert.ok(isStub(hitTest(M, x, y)), `stub expected at (${x}, ${y})`);
  }
  for (const [x, y] of [[486, 804], [506, 804], [496, 794], [496, 814], [486, 794], [506, 814]]) {
    assert.ok(!isStub(hitTest(M, x, y)), `no stub expected at (${x}, ${y})`);
  }
});

test("24. a stub's box bottom is its end plus 9 when the strand below is far, the midpoint when it is near, and uncut when it is not below", () => {
  const stubAt = (M, y) => isStub(hitTest(M, 796, y));
  // Alps stub ends at y 771, box [762, 780] unless cut by the strand below.
  const far = buildH();
  far.strands[1].y = 900;
  assert.ok(stubAt(far, 780), "far below: bottom edge ey + 9 hits");
  assert.ok(!stubAt(far, 781), "far below: nothing past ey + 9");
  assert.ok(stubAt(far, 762), "top edge ey - 9 hits");
  assert.ok(!stubAt(far, 761), "nothing above ey - 9");
  const near = buildH();
  near.strands[1].y = 775.5;
  assert.ok(stubAt(near, 773.25), "near below: bottom edge is the midpoint");
  assert.ok(!stubAt(near, 773.5), "near below: nothing past the midpoint");
  const mid = buildH();
  mid.strands[1].y = 785;
  assert.ok(stubAt(mid, 778), "midpoint 778 is nearer than ey + 9 = 780");
  assert.ok(!stubAt(mid, 778.5), "nothing past the midpoint 778");
  const notBelow = buildH();
  notBelow.strands[1].y = 700;
  assert.ok(stubAt(notBelow, 780), "a strand not below does not cut the box");
  assert.ok(!stubAt(notBelow, 781), "uncut box still ends at ey + 9");
});

test("25. a branch box holds its own edges and nothing outside them", () => {
  const M = build("/?at=p1", []);
  const branches = [{ key: "t:alps", i: idx("p1"), lane: 0, x1: 193, x2: 253, y1: 794, y2: 812 }];
  const isBranch = (x, y) => {
    const hit = hitTest(M, x, y, { branches });
    return Boolean(hit) && hit.kind === "branch";
  };
  for (const [x, y] of [[193, 794], [253, 794], [193, 812], [253, 812], [193, 803], [253, 803], [220, 794], [220, 812]]) {
    assert.ok(isBranch(x, y), `branch expected at (${x}, ${y})`);
  }
  for (const [x, y] of [[192.5, 803], [253.5, 803], [220, 793.5], [220, 812.5]]) {
    assert.ok(!isBranch(x, y), `no branch expected at (${x}, ${y})`);
  }
});

// Hit priority and the hovered strand (D31, D32): the hovered state travels in the model (M.hov, S.grown).
const MOSS_HASH = "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6/t%3Alake~p7/t%3Amoss~p8?at=p9";
const buildMoss = () => mapModel({ D: DH, lanes: restoreLanes(DH, MOSS_HASH), visible: [0, 1, 2, 3, 4], open: true, vw: 1440, vh: 900 });
const photoH = (strand, k, id) => ({ kind: "photo", strand, lane: strand, k, i: idxH(id) });

test("26. a strand photo hit is the drawn item of the grown layout whose centre is nearest the pointer, hovered or not", () => {
  // Fixture F, Snow lane: p1's rest centre is 854.03 and p2's 830; the grown layout moves the neighbours' centres around the pointer.
  const M = buildM2a();
  hitIs(hitTest(M, 883, 737), { kind: "photo", strand: 1, lane: 1, k: 1, i: idx("p1") });
  hitIs(hitTest(M, 830, 737), { kind: "photo", strand: 1, lane: 1, k: 0, i: idx("p2") });
  hitIs(hitTest(M, 838, 737), { kind: "photo", strand: 1, lane: 1, k: 0, i: idx("p2") });
  hitIs(hitTest(M, 838.5, 737), { kind: "photo", strand: 1, lane: 1, k: 1, i: idx("p1") });
  hitIs(hitTest(M, 890, 737), { kind: "photo", strand: 1, lane: 1, k: 2, i: idx("p4") });
  // The same x on the hovered model reads the same grown layout.
  const Mh = hoverModel(M, { q: 1, x: 883 });
  hitIs(hitTest(Mh, 883, 737), { kind: "photo", strand: 1, lane: 1, k: 1, i: idx("p1") });
});

test("27. the hovered strand keeps the pointer below its row: sticky reach growH(jh) / 2 + 3, which a plain model does not have", () => {
  // Alps q 1 at y 737, jh 42 -> grown 64 px, reach 35; the Everything row below is at 775.5, so y <= 769.5.
  const M = buildM2a();
  const hovered = hitTest(hoverModel(M, { q: 1, x: 854.03 }), 854.03, 760);
  hitIs(hovered, { kind: "photo", strand: 1, lane: 1, k: 1, i: idx("p1") });
  assert.equal(hitTest(M, 854.03, 760), null);
});

test("28. a hovered strand wins over the nearer row below until 790, then the strand below takes over", () => {
  // Alps q 1 at y 775.5 (jh 17, grown 46: reach 26); Everything q 0 at y 795.5 is 6 px below the limit 789.5.
  const M = buildMoss();
  const Mh = hoverModel(M, { q: 1, x: 496 });
  hitIs(hitTest(Mh, 496, 789), photoH(1, 0, "p2"));
  hitIs(hitTest(Mh, 496, 789.5), photoH(1, 0, "p2"));
  hitIs(hitTest(Mh, 496, 790), photoH(0, 8, "p9"));
  hitIs(hitTest(M, 496, 789), photoH(0, 8, "p9"));
});

test("29. a hovered strand never reaches within 6 px of the strand row above it", () => {
  // Alps q 1 at 775.5 with q 2 at y 752 above: the hovered reach stops at 752 + 6 = 758.
  const M = buildMoss();
  const Mh = hoverModel(M, { q: 1, x: 540 });
  hitIs(hitTest(Mh, 540, 758), photoH(1, 1, "p1"));
  hitIs(hitTest(Mh, 540, 757), photoH(2, 1, "p3"));
  hitIs(hitTest(M, 540, 758), photoH(2, 1, "p3"));
});

test("30. a hovered strand's row reach starts at the end of the tip row, and stops 6 px short of the strand below", () => {
  // Moss lane: top 597.5, mainRow 56 -> tip row ends at 653.5; q 4 at y 682.5 (jh 42, grown 64, reach 35) with q 3 at 721 below.
  const M = buildMoss();
  const Mh = hoverModel(M, { q: 4, x: 946 });
  assert.equal(hitTest(Mh, 946, 653), null);
  hitIs(hitTest(Mh, 946, 653.5), photoH(4, 1, "p8"));
  hitIs(hitTest(Mh, 946, 715), photoH(4, 1, "p8"));
  hitIs(hitTest(Mh, 946, 716), photoH(3, 8, "p9"));
  assert.equal(hitTest(M, 946, 653.5), null);
  hitIs(hitTest(M, 946, 715), photoH(3, 8, "p9"));
});

test("31. a grown strand's own stub hangs under its grown junction and does not match within 6 px of the strand row below", () => {
  // Alps (q 1, y 737): stub 'Hut' ends at (796, 771) at rest and (796, 782) under the 64 px junction; Everything is at y 775.5.
  const M = buildH();
  const Mh = hoverModel(M, { q: 1, x: 796 });
  hitIs(hitTest(Mh, 796, 776), photoH(0, 8, "p9"));
  hitIs(hitTest(Mh, 796, 781.5), photoH(0, 8, "p9"));
  const stub = { kind: "stub", strand: 1, lane: 1, j: 0, i: idxH("p2"), key: "t:hut" };
  hitIs(hitTest(Mh, 796, 782), stub);
  hitIs(hitTest(Mh, 796, 785), stub);
  hitIs(hitTest(M, 796, 773), stub);
  hitIs(hitTest(M, 796, 785), photoH(0, 8, "p9"));
});

test("32. a hovered strand's grown photo wins over a stub of another strand; outside the photo's box the stub is hit", () => {
  // Strand q 2 (y 752, jh 23, junction p6) gets three literal fork stubs; its stub 't:a' ends at (634, 773.5).
  // The hovered Alps strand (q 1, y 775.5) draws grown p9 at x 618.6, 27.6 x 18.4 over it.
  const M = buildMoss();
  const fork = (c) => ({ key: `t:${c}`, label: c.toUpperCase(), total: 2, here: 2, geo: false });
  M.strands.find((S) => S.q === 2).stubs.push(fork("a"), fork("b"), fork("c"));
  const Mh = hoverModel(M, { q: 1, x: 628 });
  const stub = { kind: "stub", strand: 2, lane: 2, j: 0, i: idxH("p6"), key: "t:a" };
  hitIs(hitTest(Mh, 628, 770), photoH(1, 8, "p9"));
  hitIs(hitTest(M, 628, 770), stub);
  hitIs(hitTest(Mh, 640, 770), stub);
  // The photo's vertical extent is y 766.3..784.7: inside x but above it, the stub (box y 764.5..774.5) is hit.
  hitIs(hitTest(Mh, 628, 765), stub);
  hitIs(hitTest(Mh, 628, 767), photoH(1, 8, "p9"));
});

test("33. a hovered strand's row reach is bounded by growH(jh) / 2 + 3 when no neighbour caps it", () => {
  // Everything q 0 at y 795.5 (jh 13, grown 46: reach 26) is the last strand: the reach ends at 821.5.
  const M = buildMoss();
  const Mh = hoverModel(M, { q: 0, x: 500 });
  hitIs(hitTest(Mh, 500, 821), photoH(0, 8, "p9"));
  hitIs(hitTest(Mh, 500, 821.5), photoH(0, 8, "p9"));
  assert.equal(hitTest(Mh, 500, 822), null);
  assert.equal(hitTest(Mh, 500, 840), null);
  assert.equal(hitTest(M, 500, 821), null);
});
