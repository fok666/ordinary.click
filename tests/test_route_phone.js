// Unit tests for site/route-phone.js: Route's pure phone layout parts (column geometry, focus line,
// scroll target, hint text, lead / box / strip / sheet HTML, parent-strip layout).
// Real route-data/lanes/hash/forks/panel modules; no DOM.
// Run: node --test tests/test_route_phone.js

// Pin the local time zone before any date is built (Node applies a runtime TZ change).
process.env.TZ = "UTC";

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData, shorten } from "../site/route-data.js";
import { restoreLanes } from "../site/route-hash.js";
import { laneName } from "../site/route-lanes.js";
import { leadHtml } from "../site/route-panel.js";
import {
  FOCUS_LINE,
  phoneColumn,
  phoneFocus,
  phoneScrollTop,
  phoneHint,
  pleadHtml,
  pboxHtml,
  pstripHtml,
  psheetHtml,
  stripRow,
  nearestStrip,
} from "../site/route-phone.js";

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
const fixtureF = () => [
  api(1, "p1", { tags: ["alps"], collectionId: "c1", latitude: 47.2692, longitude: 11.4041, description: "Hut at dawn #alps" }),
  api(2, "p2", { tags: ["alps", "snow"], latitude: 47.27, longitude: 11.405 }),
  api(3, "p3", { tags: ["snow"] }),
  api(4, "p4", { tags: ["alps"], collectionId: "c1" }),
  api(5, "p5", { tags: ["city"] }),
  api(6, "p6", { tags: ["snow", "city"] }),
];
const CATALOG = { collections: [{ id: "c1", title: "alpine journal" }] };

// Fixture FP: fixture F with every photo 750 x 1000.
const fixtureFP = () => fixtureF().map((p) => ({ ...p, width: 750, height: 1000 }));

// Fixture M: x1 has eight forks T1..T8 (each "2 in all"); x10 is untagged.
function fixtureM() {
  const out = [];
  for (let n = 1; n <= 10; n++) {
    let tags = [];
    if (n === 1) tags = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => "t" + k);
    else if (n <= 9) tags = ["t" + (n - 1)];
    out.push(api(n, "x" + n, { tags }));
  }
  return out;
}

// Fixture G2 (as tests/test_route_panel.js).
const G2 = [
  api(1, hex("a"), { tags: ["m"], latitude: 47.2692, longitude: 11.4041 }),
  api(2, hex("b"), { tags: ["n"], latitude: 47.271, longitude: 11.406 }),
  api(3, hex("c"), { tags: ["o"], latitude: 47.4, longitude: 11.4 }),
  api(4, hex("d"), { tags: ["o"], latitude: 47.41, longitude: 11.4 }),
  api(5, hex("e"), { tags: ["o"], latitude: 47.42, longitude: 11.4 }),
  api(6, hex("f"), { tags: ["o"], latitude: 47.43, longitude: 11.4 }),
  api(7, hex("9"), { tags: ["o"], latitude: 47.44, longitude: 11.4 }),
];

const SNOW = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p2";
const ALPS = "/r/t%3Aalps~p2?at=p2";

const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 0.01, `${msg || ""} ${a} vs ${b}`);
const nearAll = (got, want, msg) => {
  assert.equal(got.length, want.length, msg);
  want.forEach((w, q) => near(got[q], w, `${msg} [${q}]`));
};

const D = buildRouteData(fixtureF(), CATALOG);
const cur = (lanes) => lanes[lanes.length - 1];

// Strip tags until none are left, so a tag split by an inner tag (e.g. "<scr<b>ipt>") cannot survive.
const stripTags = (s) => {
  let prev;
  do {
    prev = s;
    s = s.replace(/<[^>]*>/g, "");
  } while (s !== prev);
  return s;
};

test("1. phoneColumn gives the 339 px column: heights from the aspect ratio, tops with the mark gaps", () => {
  const snow = cur(restoreLanes(D, SNOW));
  const alps = cur(restoreLanes(D, ALPS));
  const s = phoneColumn(D, snow, 375);
  assert.equal(s.W, 339);
  assert.deepEqual(s.hk, [226, 226, 226, 226, 226, 226]);
  assert.deepEqual(s.py, [34, 354, 640, 960, 1246, 1566]);
  assert.equal(s.height, 1852);
  const a = phoneColumn(D, alps, 375);
  assert.deepEqual(a.py, [0, 286, 572, 892, 1178, 1464]);
  const DP = buildRouteData(fixtureFP(), CATALOG);
  const root = phoneColumn(DP, restoreLanes(DP, "/")[0], 375);
  assert.equal(root.W, 339);
  assert.deepEqual(root.hk, [452, 452, 452, 452, 452, 452]);
});

test("2. phoneFocus returns the last photo whose top is at or above the line", () => {
  const py = [0, 286, 572, 892, 1178, 1464];
  assert.equal(phoneFocus(py, 286.56), 1);
  assert.equal(phoneFocus(py, 285.9), 0);
  assert.equal(phoneFocus(py, -5), 0);
  assert.equal(phoneFocus(py, 5000), 5);
});

test("3. phoneScrollTop puts the photo top on the 0.38 focus line, rounded up, or 0 for the root's first", () => {
  assert.equal(FOCUS_LINE, 0.38);
  const py = [0, 286, 572, 892, 1178, 1464];
  const snowPy = [34, 354, 640, 960, 1246, 1566];
  assert.equal(phoneScrollTop(264, py, 1, 812, false), 242);
  assert.equal(phoneScrollTop(500, snowPy, 2, 812, false), 832);
  assert.equal(phoneScrollTop(264, py, 0, 812, true), 0);
});

test("4. phoneHint names the lane and position, 'Everything' past the join", () => {
  assert.equal(phoneHint(D, restoreLanes(D, "/")[0]), "Everything · 1 of 6");
  assert.equal(phoneHint(D, cur(restoreLanes(D, SNOW))), "Snow · 1 of 5");
  assert.equal(phoneHint(D, cur(restoreLanes(D, "/r/t%3Aalps~p2?at=p1"))), "Alps · 2 of 3");
  assert.equal(phoneHint(D, cur(restoreLanes(D, "/r/t%3Aalps~p2?at=p6"))), "Everything · 6 of 6");
  // Past the join the number is the photo's place in Everything, not its place in the lane.
  assert.equal(phoneHint(D, cur(restoreLanes(D, "/r/t%3Aalps~p2?at=p3"))), "Everything · 3 of 6"); // lane position 4, first flow-on photo
  assert.equal(phoneHint(D, cur(restoreLanes(D, "/r/t%3Aalps~p2?at=p4"))), "Alps · 3 of 3"); // last photo of the set stays in the lane
  assert.equal(phoneHint(D, cur(restoreLanes(D, "/r/t%3Acity~p5?at=p1"))), "Everything · 1 of 6"); // lane position 3
  assert.equal(phoneHint(D, cur(restoreLanes(D, "/r/t%3Acity~p5?at=p2"))), "Everything · 2 of 6");
  assert.equal(phoneHint(D, cur(restoreLanes(D, "/r/t%3Asnow~p3?at=p1"))), "Everything · 1 of 6"); // flow-on wraps past the end
});

test("5. pleadHtml is the phone lead at the root and a title block in a lane", () => {
  const root = restoreLanes(D, "/")[0];
  const lead = pleadHtml(D, root);
  assert.equal(lead, leadHtml(D, { phone: true }));
  assert.ok(lead.startsWith('<section class="lead ph">'), lead);
  assert.equal(
    pleadHtml(D, cur(restoreLanes(D, SNOW))),
    '<div class="pttl"><h1>Snow</h1><div class="lm">5 photographs · from Alps</div></div>',
  );
  assert.equal(
    pleadHtml(D, cur(restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p5"))),
    '<div class="pttl"><h1>Everything</h1><div class="lm">6 photographs · flowing on from Snow</div></div>',
  );
});

test("6. pboxHtml renders dividers, figures and escaped captions", () => {
  const snow = cur(restoreLanes(D, SNOW));
  const col = phoneColumn(D, snow, 375);
  assert.equal(
    pboxHtml(D, snow, col, 0, 2),
    '<div class="pdv"><span>Snow in Alps</span><i></i><b>1</b></div>' +
      '<figure class="pv" data-k="0"><img src="/images/p2.jpg" width="1500" height="1000" alt="" loading="lazy" decoding="async" style="height:226px"><figcaption class="pc"></figcaption></figure>' +
      '<div class="pdv"><span>More Snow</span><i></i><b>2</b></div>' +
      '<figure class="pv" data-k="1"><img src="/images/p3.jpg" width="1500" height="1000" alt="" loading="lazy" decoding="async" style="height:226px"><figcaption class="pc"></figcaption></figure>',
  );
  const join = pboxHtml(D, snow, col, 5, 6);
  assert.ok(join.startsWith('<div class="pdv jo"><span>Back into Everything</span><i></i></div><figure class="pv" data-k="5">'), join);
  const rootL = restoreLanes(D, "/")[0];
  const rootCol = phoneColumn(D, rootL, 375);
  assert.ok(pboxHtml(D, rootL, rootCol, 0, 1).includes('<figcaption class="pc">Hut at dawn</figcaption>'));
  const V = buildRouteData(fixtureF().map((p) => (p.id === "p1" ? { ...p, description: "<b>x</b> #tag" } : p)), CATALOG);
  const vL = restoreLanes(V, "/")[0];
  const vh = pboxHtml(V, vL, phoneColumn(V, vL, 375), 0, 1);
  assert.ok(vh.includes("&lt;b&gt;x&lt;/b&gt;"), vh);
  assert.ok(!vh.includes("#tag"), vh);
  assert.ok(!vh.includes("<b>x"), vh);
});

test("6b. pboxHtml leaves width and height off the img unless both are positive; the column falls back to 3:2", () => {
  const mk = (w, h) => buildRouteData(fixtureF().map((p) => (p.id === "p1" ? { ...p, width: w, height: h } : p)), CATALOG);
  const imgOf = (Dx) => {
    const l = restoreLanes(Dx, "/")[0];
    return pboxHtml(Dx, l, phoneColumn(Dx, l, 375), 0, 1);
  };
  const none = '<img src="/images/p1.jpg" alt="" loading="lazy" decoding="async" style="height:226px">';
  for (const [w, h] of [[undefined, undefined], [0, 0], [1500, 0], [0, 1000], [1500, undefined], [undefined, 1000]]) {
    const Dx = mk(w, h);
    assert.ok(imgOf(Dx).includes(none), `${w} x ${h}: ${imgOf(Dx)}`);
    assert.equal(phoneColumn(Dx, restoreLanes(Dx, "/")[0], 375).hk[0], 226, `${w} x ${h}`); // 339 / 1.5
  }
  assert.ok(imgOf(mk(1500, 1000)).includes('<img src="/images/p1.jpg" width="1500" height="1000" alt="" '), imgOf(mk(1500, 1000)));
});

test("6c. every builder escapes user text: names, labels, keys, urls and prose", () => {
  const at6 = (n) => 1765000000 - 86400 * (n - 1);
  const ph = (n, id, extra) => ({ id, url: `/images/${id}.jpg`, width: 1500, height: 1000, tags: [], createdAt: at6(n), ...extra });
  const E = [
    ph(1, "e1", { url: '/i/"<.jpg', tags: ["<b>&'", "z"], collectionId: "cx", description: '<u>&" here' }),
    ph(2, "e2", { tags: ["<b>&'"], collectionId: "cx" }),
    ph(3, "e3", { tags: ["<b>&'", "z"] }),
    ph(4, "e4", { tags: ["z"] }),
    ph(5, "e5"),
  ];
  const DE = buildRouteData(E, { collections: [{ id: "cx", title: '<i>&"' }] });
  const TAG = "&lt;b&gt;&amp;&#39;"; // the tag "<b>&'"
  const COLL = "&lt;i&gt;&amp;&quot;"; // the collection '<i>&"'
  const lanes = restoreLanes(DE, "/r/c%3Acx~e1/t%3A" + encodeURIComponent("<b>&'") + "~e1/t%3Az~e1?at=e1");
  assert.equal(lanes.length, 4);
  const L = cur(lanes);
  assert.equal(
    pleadHtml(DE, lanes[2]),
    `<div class="pttl"><h1>${TAG}</h1><div class="lm">3 photographs · from ${COLL}</div></div>`,
  );
  assert.equal(
    pleadHtml(DE, L),
    `<div class="pttl"><h1>Z</h1><div class="lm">4 photographs · from ${TAG}</div></div>`,
  );
  const box = pboxHtml(DE, L, phoneColumn(DE, L, 375), 0, L.total);
  assert.ok(box.includes(`<div class="pdv"><span>${TAG} in ${COLL}</span>`), box);
  assert.ok(box.includes(`<div class="pdv"><span>Z in ${TAG} +1</span>`), box);
  assert.ok(box.includes('<img src="/i/&quot;&lt;.jpg" '), box);
  assert.ok(box.includes('<figcaption class="pc">&lt;u&gt;&amp;&quot; here</figcaption>'), box);
  assert.ok(pstripHtml(DE, lanes).includes(`<b>${TAG} · 3</b>`), pstripHtml(DE, lanes));
  const sheet = psheetHtml(DE, lanes, { earlier: true });
  assert.ok(sheet.includes('<p class="pdesc">&lt;u&gt;&amp;&quot; here</p>'), sheet);
  assert.ok(sheet.includes(`data-ret="1">${COLL}<span>2</span>`), sheet);
  const root = psheetHtml(DE, [lanes[0]]);
  assert.ok(root.includes(`data-fork="t:${TAG}"`), root);
  assert.ok(root.includes(`>${TAG}<span>3</span></button>`), root);
  assert.ok(root.includes(`data-fork="c:cx"`) && root.includes(`>${COLL}<span>2</span></button>`), root);
});

test("7. pstripHtml shows the parent label, canvas and the earlier button by depth", () => {
  assert.equal(pstripHtml(D, restoreLanes(D, "/")), "");
  const label = (name) => `<div class="pslab"><span>Parent · tap to return</span><b>${name}</b></div><canvas class="pcv" id="route-pcv"></canvas>`;
  assert.equal(pstripHtml(D, restoreLanes(D, ALPS)), label("Everything · 6"));
  assert.equal(pstripHtml(D, restoreLanes(D, SNOW)), label("Alps · 3") + '<button type="button" class="pmore">1 earlier</button>');
  const DL = buildRouteData(fixtureF(), { collections: [{ id: "c1", title: "alpine journal of the long winter" }] });
  const lanes = restoreLanes(DL, "/r/c%3Ac1~p1/t%3Aalps~p1?at=p1");
  assert.equal(lanes.length, 3);
  const name = shorten(laneName(DL, lanes[1]), 26);
  assert.ok(name.endsWith("…"), name);
  assert.ok(pstripHtml(DL, lanes).includes(`<b>${name} · ${lanes[1].setN}</b>`), pstripHtml(DL, lanes));
});

test("8. psheetHtml gives the head, prose and forks of the focused photo", () => {
  assert.equal(
    psheetHtml(D, restoreLanes(D, SNOW)),
    '<div class="shead"><span>No. 1 / 5</span><span>December 5, 2025</span></div><p class="none">Nothing further to open from this photo.</p>',
  );
  assert.equal(
    psheetHtml(D, restoreLanes(D, "/")),
    '<div class="shead"><span>No. 1 / 6</span><span>December 6, 2025</span></div><p class="pdesc">Hut at dawn</p><div class="chips">' +
      '<button type="button" class="chip" data-fork="c:c1" data-li="0" data-i="0" style="font-size:15px">Alpine journal<span>2</span></button>' +
      '<button type="button" class="chip" data-fork="t:alps" data-li="0" data-i="0" style="font-size:15px">Alps<span>3</span></button></div>',
  );
  const G = buildRouteData(G2, null);
  const html = psheetHtml(G, restoreLanes(G, "/?at=" + hex("b")));
  const first = html.match(/<button type="button" class="chip[^"]*"[^>]*>.*?<\/button>/)[0];
  assert.ok(first.startsWith('<button type="button" class="chip geo"'), first);
  assert.equal(stripTags(first), "In the vicinity2");
});

test("8b. psheetHtml pairs day and week into a chip-pair with counts below each part and counts it as one row under SHOWN", () => {
  const photos = [
    api(1, "t1", { takenAt: "2024-05-10T08:00", tags: ["a1", "a2", "a3", "a4", "a5", "a6"] }),
    api(2, "t2", { takenAt: "2024-05-10T09:00", tags: ["a1"] }),
    api(3, "t3", { takenAt: "2024-05-10T10:00", tags: ["a2"] }),
    api(4, "t4", { takenAt: "2024-05-13T10:00", tags: ["a3"] }),
    api(5, "t5", { tags: ["a4"] }),
    api(6, "t6", { tags: ["a5"] }),
    api(7, "t7", { tags: ["a6"] }),
  ];
  const DT = buildRouteData(photos, null);
  const t1 = DT.idx.get("t1");
  const lanes = restoreLanes(DT, "/?at=t1");
  const capped = psheetHtml(DT, lanes);
  assert.ok(
    capped.includes(
      '<span class="chip chip-pair"><span class="chip-pair-pre">around that</span>' +
      `<button type="button" class="chip-part" data-fork="d:2024-05-10,day" data-li="0" data-i="${t1}" aria-label="around that day">` +
      '<span class="en">day</span><span class="ec">3</span></button>' +
      '<span class="chip-pair-sep" aria-hidden="true">/</span>' +
      `<button type="button" class="chip-part" data-fork="d:2024-05-10,week" data-li="0" data-i="${t1}" aria-label="around that week">` +
      '<span class="en">week</span><span class="ec">4</span></button></span>',
    ),
    capped,
  );
  // 1 pair + 6 tag forks = 7 rows -> capped at 6 rows + "+1 more".
  assert.ok(capped.includes('<button type="button" class="chip more" data-more="1">+1 more</button>'), capped);
  assert.equal((capped.match(/data-fork=/g) || []).length, 7); // 2 in the pair + 5 single tags
  const all = psheetHtml(DT, lanes, { more: true });
  assert.equal((all.match(/data-fork=/g) || []).length, 8);
  assert.ok(!all.includes("chip more"), all);

  // Solo day stays a plain chip.
  const DS = buildRouteData([
    api(1, "s1", { takenAt: "2024-05-10T08:00" }),
    api(2, "s2", { takenAt: "2024-05-10T09:00" }),
    api(3, "s3", { takenAt: "2024-05-10T10:00" }),
  ], null);
  const solo = psheetHtml(DS, restoreLanes(DS, "/"));
  assert.ok(!solo.includes("chip-pair"), solo);
  assert.ok(solo.includes('class="chip" data-fork="d:2024-05-10,day"'), solo);
});

test("9. psheetHtml adds the earlier chips and caps the forks at six unless more", () => {
  const city = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6");
  assert.equal(city.length, 4);
  const withEarlier = psheetHtml(D, city, { earlier: true });
  const ret =
    '<div class="chips"><button type="button" class="chip" data-ret="1">Alps<span>3</span></button><button type="button" class="chip" data-ret="0">Everything<span>6</span></button></div>';
  assert.ok(withEarlier.includes(ret), withEarlier);
  const forkAt = withEarlier.search(/data-fork=|class="none"/);
  assert.ok(forkAt < 0 || withEarlier.indexOf(ret) < forkAt, withEarlier);
  assert.ok(!psheetHtml(D, city).includes("data-ret"));
  const alps = restoreLanes(D, ALPS);
  assert.ok(!psheetHtml(D, alps, { earlier: true }).includes("data-ret"));
  assert.ok(!psheetHtml(D, alps).includes("data-ret"));

  const M = buildRouteData(fixtureM(), { collections: [] });
  const ml = restoreLanes(M, "/");
  const few = psheetHtml(M, ml, {});
  assert.equal((few.match(/data-fork=/g) || []).length, 6);
  assert.ok(few.includes('<button type="button" class="chip more" data-more="1">+2 more</button>'), few);
  const all = psheetHtml(M, ml, { more: true });
  assert.equal((all.match(/data-fork=/g) || []).length, 8);
  assert.ok(!all.includes("chip more"), all);
});

test("10. stripRow lays the parent photos out as a row around the joint, with the tick", () => {
  const snow = stripRow(D, restoreLanes(D, SNOW), 339);
  assert.deepEqual(snow.items.map((x) => x.k), [0, 1, 2, 3, 4, 5]);
  nearAll(snow.items.map((x) => x.x), [86.61, 171.59, 240.27, 286.99, 316.52, 333.0], "x");
  nearAll(snow.items.map((x) => x.h), [56, 49.31, 34.26, 20.05, 11.31, 4], "h");
  assert.equal(snow.items[0].w, 84);
  assert.equal(snow.items[5].w, 4);
  assert.equal(snow.yc, 38);
  near(snow.tick.x, 86.11, "tick x");
  near(snow.tick.y, 2, "tick y");
  const alps = stripRow(D, restoreLanes(D, ALPS), 339);
  assert.deepEqual(alps.items.map((x) => x.k), [0, 1, 2, 3]);
  near(alps.items[1].x, 125.96, "alps x[1]");
  near(alps.items[1].h, 56, "alps h[1]");
  assert.deepEqual(stripRow(D, restoreLanes(D, "/"), 339), { items: [], tick: null, yc: 38 });
  near(alps.tick.x, 125.46, "alps tick x");
  near(alps.tick.y, 2, "alps tick y");
  // A lane forked without a photo ticks the parent photo it flows from (rootJ).
  const noJ = restoreLanes(D, "/r/t%3Aalps?at=p2");
  assert.equal(cur(noJ).J, null);
  const flow = stripRow(D, noJ, 339);
  assert.deepEqual(flow.items.map((x) => x.k), [0, 1, 2, 3, 4, 5]);
  near(flow.tick.x, 86.11, "rootJ tick x");
  near(flow.tick.y, 2, "rootJ tick y");
});

// Fixture LONG: 400 photos l001..l400 (newest first, all 3:2); "x" on the last two, "m" on l200 and l201.
function fixtureLong() {
  const out = [];
  for (let n = 1; n <= 400; n++) {
    const tags = n >= 399 ? ["x"] : n === 200 || n === 201 ? ["m"] : [];
    out.push(api(n, "l" + String(n).padStart(3, "0"), { tags }));
  }
  return out;
}

test("10b. stripRow on a long parent: right edge rebalanced, row limited to what fits", () => {
  const DLong = buildRouteData(fixtureLong(), null);
  // Joint on the last photo: the row is pushed right until its end meets the right margin.
  const end = stripRow(DLong, restoreLanes(DLong, "/r/t%3Ax~l400?at=l400"), 339);
  assert.deepEqual(end.items.map((x) => x.k), [390, 391, 392, 393, 394, 395, 396, 397, 398, 399]);
  const last = end.items[9];
  near(last.x, 293, "end x");
  near(last.w, 84, "end w");
  near(last.x + last.w / 2, 335, "end right edge");
  near(end.items[0].x, 6.61, "end first x");
  near(end.tick.x, 292.5, "end tick x");
  near(end.tick.y, 2, "end tick y");
  // Joint in the middle of 400: no rebalance, only the photos that fit between the margins.
  const mid = restoreLanes(DLong, "/r/t%3Am~l201");
  const row = stripRow(DLong, mid, 339);
  assert.deepEqual(row.items.map((x) => x.k), [199, 200, 201]);
  near(row.items[1].x, 169.5, "mid x");
  // A wider strip reaches the margins: nothing is kept closer than 4 px to either edge.
  const wide = stripRow(DLong, mid, 360);
  assert.deepEqual(wide.items.map((x) => x.k), [199, 200, 201]);
  for (const r of wide.items) assert.ok(r.x - r.w / 2 >= 4 && r.x + r.w / 2 <= 356, `${r.k}: ${r.x}`);
});

test("11. nearestStrip picks the item whose centre is closest, null without items", () => {
  const row = stripRow(D, restoreLanes(D, SNOW), 339);
  assert.equal(nearestStrip(row, 240), 2);
  assert.equal(nearestStrip(row, 0), 0);
  assert.equal(nearestStrip(row, 335), 5);
  assert.equal(nearestStrip({ items: [], tick: null, yc: 38 }, 100), null);
});
