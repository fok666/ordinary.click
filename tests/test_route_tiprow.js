// Unit tests for site/route-tiprow.js: Route's pure, measured tip-row layout.
// Run: node --test tests/test_route_tiprow.js

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { restoreLanes } from "../site/route-hash.js";
import { mapModel } from "../site/route-geometry.js";
import { mapCandidates, countText } from "../site/route-forks.js";
import { tickLayout, placeBranches, noteHtml } from "../site/route-tiprow.js";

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

const GX1 = 1096;

// The tests' canvas fake: width = characters x font px x 0.6.
const fake = (text, font) => text.length * (font === "mono" ? 10.5 : 12) * 0.6;

// Numbers compare within eps; everything else strictly. Only the keys of `expected` are checked.
function near(actual, expected, eps = 0.001, path = "value") {
  assert.equal(typeof actual, "number", `${path} should be a number, got ${JSON.stringify(actual)}`);
  assert.ok(Math.abs(actual - expected) <= eps, `${path}: expected ${expected}, got ${actual}`);
}

function matches(actual, expected, eps = 0.001, path = "value") {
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

const D = buildRouteData(F, CATALOG);
const model = (hash, visible) => mapModel({ D, lanes: restoreLanes(D, hash), visible, open: true, vw: 1440, vh: 900 });

const snowModel = () => model("/r/t%3Aalps~p2/t%3Asnow~p2?at=p1", [0, 1]);
const alpsModel = () => model("/r/t%3Aalps~p2?at=p2", [0]);
const rootModel = () => model("/?at=p1", []);

const candsOf = (M) => mapCandidates(D, M.lanes[M.d]);
const textsOf = (layout) => layout.labels.map((l) => l.text);

test("1. tickLayout on the Snow lane reserves the note area first and fits each tick label against it", () => {
  const M = snowModel();
  assert.equal(M.top, 652);
  const lay = tickLayout(M, fake, null);
  assert.equal(lay.hovered, null);
  assert.deepEqual(lay.obstacles[0], { x1: GX1 - 270, x2: GX1 + 4, y1: 652, y2: 670 });
  assert.deepEqual(lay.obstacles[0], { x1: 826, x2: 1100, y1: 652, y2: 670 });
  matches(lay.labels, [
    { mi: 0, text: "Snow in Alps · 1" },
    { mi: 1, text: "More Snow · 2" },
    { mi: 2, text: "Rest of Alps" },
  ]);
  assert.equal(lay.labels.length, 3);
  // Note area, then the join (no label: maxW -10), then ticks 0..2, each tick box then its label box.
  matches(lay.obstacles, [
    { x1: 826, x2: 1100, y1: 652, y2: 670 },
    { x1: 1094, x2: 1098, y1: 652, y2: 688 },
    { x1: 194, x2: 198, y1: 652, y2: 688 },
    { x1: 199, x2: 304.8, y1: 654, y2: 668 },
    { x1: 374, x2: 378, y1: 652, y2: 688 },
    { x1: 379, x2: 376 + 13 * 6.3 + 8 - 0, y1: 654, y2: 668 },
    { x1: 734, x2: 738, y1: 652, y2: 688 },
    { x1: 739, x2: 736 + 75.6 + 8, y1: 654, y2: 668 },
  ]);
});

test("2. tickLayout on the Alps lane falls back from the join's full label to Everything", () => {
  const M = alpsModel();
  assert.equal(M.top, 685);
  const lay = tickLayout(M, fake, null);
  matches(lay.labels, [{ mi: 0, join: true, text: "Everything" }]);
  assert.equal(lay.labels.length, 1);
});

test("3. a hovered tick floats its full label, leaves the obstacles alone and moves no branch", () => {
  const M = snowModel();
  const rest = tickLayout(M, fake, null);
  const hov = tickLayout(M, fake, 1);
  matches(hov.hovered, {
    mi: 1,
    text: "More Snow · 2",
    lx: 381,
    ly: 665,
    box: { x1: 377, x2: 466.9, y1: 653, y2: 669 },
  });
  assert.deepEqual(
    hov.labels.map((l) => l.mi),
    [0, 2],
  );
  assert.ok(textsOf(hov).includes("Snow in Alps · 1"));
  assert.deepEqual(hov.obstacles, rest.obstacles);
  const cands = candsOf(M);
  const a = placeBranches(M, cands, fake, hov.obstacles, D.N);
  const b = placeBranches(M, cands, fake, rest.obstacles, D.N);
  assert.deepEqual(a, b);
  assert.equal(a.placed.length, 1);
});

test("4. a hovered join shows 'Back into Everything' at the first place on the tip row", () => {
  const M = alpsModel();
  const lay = tickLayout(M, fake, 0);
  matches(lay.hovered, {
    mi: 0,
    join: true,
    text: "Back into Everything",
    lx: 741,
    ly: 698,
    box: { x1: 737, x2: 889, y1: 686, y2: 702 },
  });
});

test("5. a hovered group tick left of the join label goes left when the right place meets the join box", () => {
  const M0 = alpsModel();
  const M = { ...M0, ticks: [...M0.ticks, { mi: 1, x: 700, join: false, label: "Rest of Alps", n: 2, maxW: 26 }] };
  const lay = tickLayout(M, fake, 1);
  matches(lay.hovered, { text: "Rest of Alps · 2", lx: 594.2, ly: 698 });
});

test("6. a hovered group tick drops under the row when both tip-row places meet the join box", () => {
  const M0 = alpsModel();
  const M = { ...M0, ticks: [...M0.ticks, { mi: 1, x: 760, join: false, label: "More Snow", n: 2, maxW: 26 }] };
  const lay = tickLayout(M, fake, 1);
  matches(lay.hovered, { text: "More Snow · 2", lx: 765, ly: 729 });
});

test("7. an index naming no tick hovers nothing and changes no label", () => {
  const M = snowModel();
  const lay = tickLayout(M, fake, 9);
  assert.equal(lay.hovered, null);
  assert.deepEqual(lay.labels, tickLayout(M, fake, null).labels);
  assert.equal(lay.labels.length, 3);
});

test("8. placeBranches on the root lane places Alps, Snow and City and drops the collection", () => {
  const M = rootModel();
  assert.equal(M.top, 760);
  const cands = candsOf(M);
  const { placed, dropped } = placeBranches(M, cands, fake, tickLayout(M, fake, null).obstacles, 6);
  assert.deepEqual(
    placed.map((p) => p.key),
    ["t:alps", "t:snow", "t:city"],
  );
  matches(placed[0], {
    key: "t:alps",
    label: "Alps",
    total: 3,
    geo: false,
    xs: 196,
    row: 806,
    side: 1,
    lx: 203,
    w: 47.1,
    lane: 0,
    i: D.idx.get("p1"),
    lineW: 2.4556,
    hit: { x1: 193, x2: 253.1, y1: 794, y2: 812 },
  });
  matches(placed[1], { xs: 376, lx: 383 });
  matches(placed[2], { xs: 916, lx: 923 });
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].key, "c:c1");
  assert.equal(dropped[0].label, "Alpine journal");
});

test("9. placeBranches on the Snow lane places City on the lower row and drops nothing", () => {
  const M = snowModel();
  const { placed, dropped } = placeBranches(M, candsOf(M), fake, tickLayout(M, fake, null).obstacles, 6);
  assert.equal(placed.length, 1);
  matches(placed[0], { key: "t:city", xs: 556, row: 698, side: 1, lx: 563, i: D.idx.get("p6") });
  assert.deepEqual(dropped, []);
});

test("10. placeBranches drops every candidate, in order, when the obstacles cover the row", () => {
  const M = rootModel();
  const cands = candsOf(M);
  const { placed, dropped } = placeBranches(M, cands, fake, [{ x1: 0, x2: 2000, y1: 0, y2: 2000 }], 6);
  assert.deepEqual(placed, []);
  assert.deepEqual(
    dropped.map((c) => c.key),
    ["t:alps", "t:snow", "c:c1", "t:city"],
  );
});

test("11. placeBranches measures a geo fork's label in mono and marks it geo", () => {
  const M = rootModel();
  const geo = { key: "g:" + "a".repeat(64) + "@25", label: "Within 25 km", total: 3, here: 3, first: 0, geo: true };
  const { placed } = placeBranches(M, [geo], fake, tickLayout(M, fake, null).obstacles, 6);
  assert.equal(placed.length, 1);
  assert.equal(placed[0].geo, true);
  near(placed[0].lw, 75.6);
  near(placed[0].w, 93.9);
  near(placed[0].lx, 203);
});

const rootCand = (key) => candsOf(rootModel()).find((c) => c.key === key);

test("12. noteHtml renders the closed button, the open list and nothing without dropped forks", () => {
  const L = rootModel().lanes[0];
  const dropped = [rootCand("c:c1")];
  assert.equal(
    noteHtml(dropped, false, 0, L),
    '<button type="button" class="route-note" data-fnote="1" aria-expanded="false">Alpine journal 2 · all forks</button>',
  );
  assert.equal(
    noteHtml(dropped, true, 0, L),
    '<button type="button" class="route-note" data-fnote="1" aria-expanded="true">Alpine journal 2 · hide</button>' +
      '<div class="route-fmore"><button type="button" class="route-fitem" data-fork="c:c1" data-li="0" data-i="0">Alpine journal<span>2 in all</span></button></div>',
  );
  assert.equal(noteHtml([], false, 0, L), "");
});

test("13. noteHtml names the first dropped fork and counts the rest", () => {
  const L = rootModel().lanes[0];
  const dropped = [rootCand("t:snow"), rootCand("t:city"), rootCand("c:c1")];
  assert.equal(
    noteHtml(dropped, false, 0, L),
    '<button type="button" class="route-note" data-fnote="1" aria-expanded="false">Snow 3 and 2 more · all forks</button>',
  );
});

test("14. noteHtml escapes the label and key of a dropped fork", () => {
  const L = rootModel().lanes[0];
  const dropped = [{ key: "t:<b>", label: "<b>", total: 2, here: 2, first: 0 }];
  assert.equal(countText(dropped[0]), "2 in all");
  const html = noteHtml(dropped, true, 0, L);
  assert.equal(
    html,
    '<button type="button" class="route-note" data-fnote="1" aria-expanded="true">&lt;b&gt; 2 · hide</button>' +
      '<div class="route-fmore"><button type="button" class="route-fitem" data-fork="t:&lt;b&gt;" data-li="0" data-i="0">&lt;b&gt;<span>2 in all</span></button></div>',
  );
  assert.ok(!html.includes("<b>"));
});

// ---- Review-panel additions: edge, obstacle and bound coverage ----

// Root lane: top 760, tip 788, rows 806 / 772; xs = 196 + 180 * first; "Alps" 1 has w 47.1.
const cand = (first, label = "Alps", total = 1) => ({ key: "t:" + label + first, label, total, here: total, first });
const placeOne = (c, obstacles) => placeBranches(rootModel(), [c], fake, obstacles, 6);
const box = (x1, x2, y1, y2) => ({ x1, x2, y1, y2 });

test("15. placeBranches flips a branch at the right edge to the left side and places nothing out of bounds", () => {
  const { placed } = placeOne(cand(5), []);
  assert.equal(placed.length, 1);
  matches(placed[0], { xs: 1096, row: 806, side: -1, lx: 1096 - 7 - 47.1, w: 47.1 });
  matches(placed[0].hit, { x1: 1096 - 7 - 47.1 - 3, x2: 1099, y1: 794, y2: 812 });
  // With the left place blocked the right place is out of the gutter: dropped.
  const blocked = placeOne(cand(5), [box(900, 1093, 700, 900)]);
  assert.deepEqual(blocked.placed, []);
  assert.equal(blocked.dropped.length, 1);
});

test("16. placeBranches never places a label left of the gutter", () => {
  const { placed, dropped } = placeOne(cand(0), [box(200, 330, 700, 900)]);
  assert.deepEqual(placed, []);
  assert.equal(dropped.length, 1);
});

test("17. placeBranches takes the left side when only the right label place is taken", () => {
  const { placed } = placeOne(cand(3), [box(740, 800, 795, 811)]);
  assert.equal(placed.length, 1);
  matches(placed[0], { xs: 736, row: 806, side: -1, lx: 736 - 7 - 47.1 });
});

test("18. placeBranches moves to the upper row when the lower row's label place is taken", () => {
  const { placed } = placeOne(cand(0), [box(200, 330, 795, 811)]);
  assert.equal(placed.length, 1);
  matches(placed[0], { row: 772, side: 1, lx: 203 });
  matches(placed[0].labelBox, { y1: 761, y2: 777 });
});

test("19. placeBranches tests the label box and the stem box against obstacles with their margins", () => {
  const upper = (o, why) => {
    const { placed } = placeOne(cand(0), [o]);
    assert.equal(placed.length, 1, why);
    matches(placed[0], { row: 772, side: 1, lx: 203 }, 0.001, why);
  };
  // Label box {193, 253.1, 795, 811}; stem box at row 806 {194, 198, 786, 808}.
  upper(box(210, 220, 810, 812), "label bottom margin (row + 5)");
  upper(box(199, 201, 809, 811), "label left margin (lx - 3)");
  upper(box(251, 253, 809, 811), "label right margin (lx + w + 3)");
  upper(box(197.5, 199, 790, 793), "stem right half-width (xs + 2)");
  upper(box(193.5, 194.5, 790, 793), "stem left half-width (xs - 2)");
});

test("20. an earlier placed branch's label box is an obstacle for the next candidates", () => {
  const long = { key: "t:long", label: "A".repeat(30), total: 1, here: 1, first: 0 };
  const short = cand(1, "Bb");
  const { placed, dropped } = placeBranches(rootModel(), [long, short], fake, [], 6);
  assert.deepEqual(dropped, []);
  matches(placed[0], { key: "t:long", row: 806, side: 1, lx: 203 });
  matches(placed[1], { key: "t:Bb1", xs: 376, row: 772, side: 1, lx: 383 });
});

test("21. placeBranches records the lane and the photo index of a candidate's first photo", () => {
  const M = snowModel();
  const L = M.lanes[M.d];
  const { placed } = placeBranches(M, [cand(2, "City")], fake, [], 6);
  assert.equal(placed[0].lane, M.d);
  assert.equal(placed[0].i, L.arr[2]);
  assert.notEqual(L.arr[2], 2);
  assert.equal(placed[0].xs, 196 + (900 * 2) / (L.total - 1));
});

test("22. noteHtml counts exactly two dropped forks as 'and 1 more' and forwards the lane and photo of each item", () => {
  const L = { arr: [10, 11, 12, 13, 14, 15] };
  const dropped = [
    { ...rootCand("c:c1"), first: 2 },
    { ...rootCand("t:snow"), first: 3 },
  ];
  const closed = noteHtml(dropped, false, 3, L);
  assert.ok(closed.includes(">Alpine journal 2 and 1 more · all forks</button>"), closed);
  const open = noteHtml(dropped, true, 3, L);
  assert.ok(open.includes('data-fork="c:c1" data-li="3" data-i="12"'), open);
  assert.ok(open.includes('data-fork="t:snow" data-li="3" data-i="13"'), open);
});

// Alps-lane model with the given ticks (top 685, tip 713, gutter 196..1096).
const withTicks = (ticks) => ({ ...alpsModel(), ticks });
const group = (mi, x, label, maxW, n = 2) => ({ mi, x, join: false, label, n, maxW });
const join = (mi, x, maxW) => ({ mi, x, join: true, label: "Back into Everything", n: 0, maxW });

test("23. a tick label narrower than maxW is chosen, else the shorter fallback, else none", () => {
  const lab = (t) => tickLayout(withTicks([t]), fake, null).labels;
  // 'Rest of Alps · 2' is 100.8 wide: too wide for 100, so the bare name (75.6) is used.
  matches(lab(group(0, 300, "Rest of Alps", 100)), [{ mi: 0, text: "Rest of Alps" }]);
  matches(lab(group(0, 300, "Rest of Alps", 101)), [{ mi: 0, text: "Rest of Alps · 2" }]);
  // The join: 'Back into Everything' is 144 wide, 'Everything' 72.
  matches(lab(join(0, 300, 100)), [{ mi: 0, join: true, text: "Everything" }]);
  matches(lab(join(0, 300, 144)), [{ mi: 0, join: true, text: "Back into Everything" }]);
  assert.deepEqual(lab(join(0, 300, 60)), []);
});

test("24. a tick label is skipped when maxW is under 40 and kept at exactly 40", () => {
  const lab = (maxW) => tickLayout(withTicks([group(0, 300, "Ab", maxW)]), fake, null).labels;
  assert.deepEqual(lab(39), []);
  matches(lab(40), [{ mi: 0, text: "Ab · 2" }]);
  // Even though the full label would fit 39 px, the minimum applies.
  assert.deepEqual(lab(39.9), []);
});

test("25. a hovered label near the right edge of the gutter goes to the left of its tick", () => {
  const lay = tickLayout(withTicks([group(0, 1090, "More Snow", 350)]), fake, 0);
  matches(lay.hovered, { text: "More Snow · 2", lx: 1090 - 5 - 81.9, ly: 698 });
});

test("26. a hovered label never floats left of the gutter, even when only the join box blocks the right", () => {
  // The join's box {213, 367} blocks the right place on the tip row; the left place starts left of 196.
  const lay = tickLayout(withTicks([join(0, 210, 350), group(1, 200, "More Snow", 350)]), fake, 1);
  matches(lay.hovered, { text: "More Snow · 2", lx: 205, ly: 729 });
});

test("27. a hovered label that fits nowhere floats left of its tick on the tip row", () => {
  const label = "A".repeat(100);
  const lay = tickLayout(withTicks([group(0, 600, label, 350)]), fake, 0);
  const w = 104 * 6.3;
  matches(lay.hovered, { lx: 600 - 5 - w, ly: 698, w });
});

test("28. the hovered label's box displaces a neighbouring tick label it overlaps", () => {
  const ticks = [group(0, 300, "Ab", 200), group(1, 310, "Cd", 200)];
  matches(tickLayout(withTicks(ticks), fake, null).labels, [{ mi: 0, text: "Ab · 2" }]);
  const lay = tickLayout(withTicks(ticks), fake, 1);
  matches(lay.hovered, { mi: 1, lx: 315, ly: 698 });
  assert.deepEqual(lay.labels, []);
});

test("29. the hovered tick's own unhovered label is not drawn alongside its floating label", () => {
  // The join label is too narrow to draw but its box still blocks both tip-row places.
  const ticks = [join(0, 500, 10), group(1, 520, "More Snow", 350)];
  const lay = tickLayout(withTicks(ticks), fake, 1);
  matches(lay.hovered, { mi: 1, lx: 525, ly: 729 });
  assert.deepEqual(lay.labels, []);
  matches(tickLayout(withTicks(ticks), fake, null).labels, [{ mi: 1, text: "More Snow · 2" }]);
});

test("30. a hovered label near the right edge drops under the row, left of its tick, when the join box blocks the tip row", () => {
  // Right places leave the gutter; the left place on the tip row meets the join box {853, 1007}.
  const lay = tickLayout(withTicks([join(0, 850, 350), group(1, 1010, "More Snow", 350)]), fake, 1);
  matches(lay.hovered, { mi: 1, text: "More Snow · 2", lx: 1010 - 5 - 81.9, ly: 729 });
});
