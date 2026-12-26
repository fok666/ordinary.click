// Unit tests for site/route-panel.js: Route's pure escaped HTML for the info panel,
// the root lead and the title bar.
// Run: node --test tests/test_route_panel.js

// Pin the local time zone before any date is built (Node applies a runtime TZ change).
process.env.TZ = "UTC";

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { makeLane } from "../site/route-lanes.js";
import { restoreLanes } from "../site/route-hash.js";
import { esc, fitSize, groupForkRows, panelHtml, leadHtml, titleHtml } from "../site/route-panel.js";

const LEGEND = "here = top group of the new lane · in all = its set";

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

const text = (html) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const idx = (D, id) => D.idx.get(id);
const buttons = (html, cls) => html.match(new RegExp(`<button type="button" class="${cls}"[^>]*>.*?</button>`, "g")) || [];
const forkKeys = (html) => [...html.matchAll(/data-fork="([^"]*)"/g)].map((m) => m[1]);

test("1. panelHtml at the root for p1 shows date, coordinates, prose and the two forks", () => {
  const D = buildRouteData(F, CATALOG);
  const lanes = restoreLanes(D, "/");
  const html = panelHtml(D, lanes, { lane: 0, i: idx(D, "p1") });
  const t = text(html);
  assert.ok(t.includes("No. 1 / 6"), t);
  assert.ok(t.includes("December 6, 2025"), t);
  assert.ok(t.includes("47.27° N 11.40° E"), t);
  assert.ok(html.includes('<p class="pdesc">Hut at dawn</p>'), html);
  assert.ok(!html.includes("#alps"), html);
  assert.ok(t.includes("More"), t);
  assert.ok(!t.includes("Drill into"), t);
  assert.ok(!html.includes('class="legend"'), html);
  assert.ok(
    html.includes(
      `<div class="exh"><span>More</span><button type="button" class="legend-tip" aria-label="${LEGEND}" data-tip="${LEGEND}">?</button></div>`,
    ),
    html,
  );
  assert.deepEqual(forkKeys(html), ["c:c1", "t:alps"]);
  const bs = buttons(html, "exit");
  assert.equal(bs.length, 2);
  assert.equal(text(bs[0]), "Alpine journal 2 in all");
  assert.equal(text(bs[1]), "Alps 3 in all");
  for (const b of bs) {
    assert.ok(b.includes('data-li="0"'), b);
    assert.ok(b.includes('data-i="0"'), b);
  }
  assert.ok(!html.includes('class="pin"'), html);
});

test("2. panelHtml for p2 in the Alps lane offers Snow with a here count", () => {
  const D = buildRouteData(F, CATALOG);
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2?at=p2");
  const html = panelHtml(D, lanes, { lane: 1, i: idx(D, "p2") });
  assert.ok(text(html).includes("No. 1 / 3"), text(html));
  assert.equal(forkKeys(html).length, 1);
  const bs = buttons(html, "exit");
  assert.equal(bs.length, 1);
  assert.ok(bs[0].includes('data-fork="t:snow" data-li="1" data-i="1"'), bs[0]);
  assert.equal(text(bs[0]), "Snow 1 here · 5 in all");
  assert.ok(!html.includes('class="pin"'), html);
});

test("3. panelHtml describes a photo against its own lane: pin, position and flow-on", () => {
  const D = buildRouteData(F, CATALOG);
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1");
  const a = panelHtml(D, lanes, { lane: 1, i: idx(D, "p1") });
  assert.ok(a.includes('<div class="pin">in Alps</div>'), a);
  assert.ok(text(a).includes("No. 2 / 3"), text(a));
  const b = panelHtml(D, lanes, { lane: 2, i: idx(D, "p3") });
  assert.ok(text(b).includes("No. 2 / 5"), text(b));
  assert.ok(!b.includes('class="coord"'), b);
  assert.ok(!b.includes('class="pin"'), b);
  const c = panelHtml(D, lanes, { lane: 2, i: idx(D, "p5") });
  assert.ok(text(c).includes("Everything · No. 5 / 6"), text(c));
});

test("4. panelHtml shows the none line without forks, and omits a prose-less description", () => {
  const D = buildRouteData(F, CATALOG);
  const lanes = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1");
  const a = panelHtml(D, lanes, { lane: 2, i: idx(D, "p2") });
  assert.ok(a.includes('<p class="none">Nothing further to open from this photo.</p>'), a);
  assert.ok(!a.includes('<div class="exh">'), a);
  assert.ok(!a.includes("legend-tip"), a);
  assert.ok(!a.includes("Drill into"), a);
  assert.ok(!a.includes('class="pdesc"'), a);
  const F3 = F.map((p) => (p.id === "p3" ? { ...p, description: "#snow !" } : p));
  const D3 = buildRouteData(F3, CATALOG);
  const b = panelHtml(D3, restoreLanes(D3, "/"), { lane: 0, i: idx(D3, "p3") });
  assert.ok(!b.includes('class="pdesc"'), b);
});

test("5. panelHtml lists the first 6 forks then +n more, and all of them with more", () => {
  const photos = [];
  for (let n = 0; n < 10; n++) {
    const tags = n === 0 ? [1, 2, 3, 4, 5, 6, 7, 8].map((k) => "t" + k) : n <= 8 ? ["t" + n] : [];
    photos.push(api(n + 1, "h" + n, { tags }));
  }
  const D = buildRouteData(photos, null);
  const lanes = restoreLanes(D, "/");
  const view = { lane: 0, i: idx(D, "h0") };
  const label = (b) => text(b.match(/<span class="en"[^>]*>.*?<\/span>/)[0]);
  const first = panelHtml(D, lanes, view);
  assert.deepEqual(buttons(first, "exit").map(label), ["T1", "T2", "T3", "T4", "T5", "T6"]);
  assert.ok(first.includes('<span class="en" style="font-size:16px">T1</span>'), first);
  assert.ok(first.includes('</div><button type="button" class="more" data-more="1">+2 more</button>'), first);
  const all = panelHtml(D, lanes, view, { more: true });
  assert.deepEqual(buttons(all, "exit").map(label), ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"]);
  assert.ok(!all.includes("data-more"), all);
});

test("6. panelHtml marks geo forks with a ring and the coordinates sub", () => {
  const D = buildRouteData(G2, null);
  const lanes = restoreLanes(D, "/");
  const html = panelHtml(D, lanes, { lane: 0, i: idx(D, hex("b")) });
  const bs = buttons(html, "exit geo");
  assert.equal(bs.length, 2);
  assert.equal(buttons(html, "exit").length, 0);
  assert.ok(bs[0].includes('<span class="en" style="font-size:16px"><i class="ring"></i>In the vicinity</span>'), bs[0]);
  assert.ok(bs[1].includes('<span class="en" style="font-size:16px"><i class="ring"></i>In the area</span>'), bs[1]);
  assert.ok(bs[0].includes(`<span class="ec" title="${LEGEND}">47.27° N 11.40° E · 2 in all</span>`), bs[0]);
  assert.equal(text(bs[0].match(/<span class="ec"[^>]*>.*?<\/span>/)[0]), "47.27° N 11.40° E · 2 in all");
  assert.equal(text(bs[1].match(/<span class="ec"[^>]*>.*?<\/span>/)[0]), "47.27° N 11.40° E · 7 in all");
  assert.equal(forkKeys(html).length, 2);
});

test("7. leadHtml states the totals and lists the Start from buttons", () => {
  const D = buildRouteData(F, CATALOG);
  const html = leadHtml(D);
  assert.ok(text(html).startsWith("6 photographs · 2025–2025 Everything Start from"), text(html));
  assert.ok(html.includes("<h2>Everything</h2>"), html);
  assert.deepEqual(forkKeys(html), ["c:c1", "t:alps", "t:snow", "t:city"]);
  const bs = buttons(html, "start");
  assert.deepEqual(bs.map(text), ["Collection Alpine journal 2", "Alps 3", "Snow 3", "City 2"]);
  assert.ok(bs[0].includes('<span class="pre">Collection</span>'), bs[0]);
  for (const b of bs) {
    assert.ok(b.includes('data-li="0"'), b);
    assert.ok(b.includes('data-i=""'), b);
  }
});

test("8. titleHtml renders name, sub and count for a lane, and nothing for the root", () => {
  const D = buildRouteData(F, CATALOG);
  const lanes2a = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1");
  const lanes2c = restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p5");
  assert.equal(
    titleHtml(D, lanes2a[2], 1),
    '<div class="t" style="min-width: 0; flex-shrink: 0">Snow</div><div class="sub">from Alps</div><div class="c">5 photographs · 1 fork out of view</div>',
  );
  assert.equal(
    titleHtml(D, lanes2c[2], 0),
    '<div class="t">Everything</div><div class="sub">flowing on from Snow</div><div class="c">6 photographs</div>',
  );
  assert.equal(titleHtml(D, lanes2a[0], 0), "");
});

test("9. user-authored strings are escaped in the panel, lead and title", () => {
  const photos = [
    api(1, "e1", { tags: ["<img onerror=x>"], collectionId: "k1", description: '<script>alert(1)</script> & "q"' }),
    api(2, "e2", { tags: ["<img onerror=x>"], collectionId: "k1" }),
    api(3, "e3", { tags: ["other"] }),
  ];
  const D = buildRouteData(photos, { collections: [{ id: "k1", title: "<b>Trip</b>" }] });
  const rootLanes = restoreLanes(D, "/");
  const Lt = makeLane(D, ["t:<img onerror=x>"], idx(D, "e1"), null);
  const panel = panelHtml(D, rootLanes, { lane: 0, i: idx(D, "e1") });
  const lead = leadHtml(D);
  const title = titleHtml(D, Lt, 0);
  for (const out of [panel, lead, title]) {
    assert.ok(!out.includes("<script"), out);
    assert.ok(!out.includes("<b>"), out);
    assert.ok(!out.includes("<img"), out);
  }
  assert.ok(panel.includes("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot;"), panel);
  assert.ok(panel.includes("&lt;b&gt;Trip&lt;/b&gt;"), panel);
  assert.ok(lead.includes("&lt;b&gt;Trip&lt;/b&gt;"), lead);
  assert.ok(title.includes("&lt;img onerror=x&gt;"), title);
});

test("10. esc escapes the five HTML characters and maps nullish to empty", () => {
  assert.equal(esc('<a href="x">Tom & Jerry\'s</a>'), "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;");
  assert.equal(esc(""), "");
  assert.equal(esc(null), "");
  assert.equal(esc(undefined), "");
  assert.equal(esc(0), "0");
});

test("11. every sink escapes and formats: fork keys and titles, pin lane name, title sub, year range, thousands", () => {
  // 1010 photos newest first, spanning 2023-2025. Tags A and B hold the same 1003 photos (one merged
  // fork, not set-equal to a collection), tag C the first 5 (nested lane), tag R the rest.
  const A = '<i a="1">&';
  const B = "<u>'";
  const C = "<s>";
  const photos = [];
  for (let n = 1; n <= 1010; n++) {
    const tags = n <= 1003 ? [A, B] : ["rest"];
    if (n <= 5) tags.push(C);
    photos.push(api(n, "h" + n, { tags }));
  }
  const D = buildRouteData(photos, { collections: [] });
  const eA = "&lt;i a=&quot;1&quot;&gt;&amp;";
  const eAB = eA + " / &lt;u&gt;&#39;";

  // Lead: year range, thousands separators, escaped start key and label.
  const lead = leadHtml(D);
  assert.ok(text(lead).startsWith("1,010 photographs · 2023–2025 Everything Start from"), text(lead));
  assert.ok(
    lead.includes(
      `<button type="button" class="start" data-fork="t:${eA}" data-li="0" data-i="" title="${eAB}"><span class="lbl">${eAB}</span> <span class="ec">1,003</span></button>`,
    ),
    lead,
  );

  // Panel on the root lane: the merged fork has an escaped key, label and "A / B" title attribute.
  const root = restoreLanes(D, "/");
  const panel = panelHtml(D, root, { lane: 0, i: idx(D, "h1") });
  assert.ok(
    panel.includes(
      `<button type="button" class="exit" data-fork="t:${eA}" data-li="0" data-i="0" title="${eAB}"><span class="en" style="font-size:16px">${eAB}</span> <span class="ec" title="${LEGEND}">1,003 in all</span></button>`,
    ),
    panel,
  );

  // Nested lane: the pin names the parent lane, escaped; the title's sub names it too.
  const lanes = [root[0], makeLane(D, ["t:" + A], idx(D, "h1"), null), makeLane(D, ["t:" + A, "t:" + C], idx(D, "h1"), null)];
  const pin = panelHtml(D, lanes, { lane: 1, i: idx(D, "h1") });
  assert.ok(pin.includes(`<div class="no">No. 1 / 1,003</div><div class="pin">in ${eA}</div>`), pin);
  assert.equal(
    titleHtml(D, lanes[2], 0),
    `<div class="t" style="min-width: 0; flex-shrink: 0">&lt;s&gt;</div><div class="sub">from ${eA}</div><div class="c">1,003 photographs</div>`,
  );
  assert.equal(
    titleHtml(D, lanes[1], 2),
    `<div class="t">${eA}</div><div class="sub">from Everything</div><div class="c">1,003 photographs · 2 forks out of view</div>`,
  );
});

test("12. fitSize shrinks a label by its longest word, between 11 px and the base size", () => {
  const long31 = "Herkomerkonkurrenzlandsberg2026";
  assert.equal(long31.length, 31);
  assert.equal(fitSize("Alps"), 16);
  assert.equal(fitSize(long31), 13);
  assert.equal(fitSize("x".repeat(40)), 11);
  assert.equal(fitSize(long31, 300, 15), 15);
});

test("13. panelHtml sizes each fork label with fitSize, a ring inside geo forks", () => {
  const photos = F.map((p) => (p.id === "p1" || p.id === "p2" ? { ...p, tags: [...p.tags, "herkomerkonkurrenzlandsberg2026"] } : p));
  const D = buildRouteData(photos, CATALOG);
  const html = panelHtml(D, restoreLanes(D, "/"), { lane: 0, i: idx(D, "p1") });
  const bs = buttons(html, "exit");
  assert.equal(bs.length, 3);
  assert.deepEqual(bs.map((b) => text(b.match(/<span class="en"[^>]*>.*?<\/span>/)[0])), ["Alpine journal", "Alps", "Herkomerkonkurrenzlandsberg2026"]);
  assert.ok(bs[1].includes('<span class="en" style="font-size:16px">Alps</span>'), bs[1]);
  assert.ok(bs[2].includes('<span class="en" style="font-size:13px">Herkomerkonkurrenzlandsberg2026</span>'), bs[2]);
  const G = buildRouteData(G2, null);
  const geo = panelHtml(G, restoreLanes(G, "/"), { lane: 0, i: idx(G, hex("b")) });
  assert.ok(buttons(geo, "exit geo")[0].includes('<span class="en" style="font-size:16px"><i class="ring"></i>In the vicinity</span>'), geo);
});

test("14. leadHtml carries the given width on the section and none without it", () => {
  const D = buildRouteData(F, CATALOG);
  assert.ok(leadHtml(D, { width: 400 }).startsWith('<section class="lead" style="width:400px"><div class="lm">'));
  assert.ok(leadHtml(D).startsWith('<section class="lead"><div class="lm">'));
});

test("15. leadHtml titles every start button with its full label, collections prefixed and escaped", () => {
  const D = buildRouteData(F, { collections: [{ id: "c1", title: "<b>Trip</b>" }] });
  const html = leadHtml(D);
  assert.ok(html.includes('data-fork="c:c1" data-li="0" data-i="" title="Collection &lt;b&gt;Trip&lt;/b&gt;"'), html);
  assert.ok(html.includes('data-fork="t:alps" data-li="0" data-i="" title="Alps"'), html);
});

test("16. leadHtml with phone opens the phone section, without a width style, otherwise as the desktop lead", () => {
  const D = buildRouteData(F, CATALOG);
  const open = '<section class="lead ph"><div class="lm">';
  const a = leadHtml(D, { phone: true });
  const b = leadHtml(D, { phone: true, width: 400 });
  assert.ok(a.startsWith(open), a);
  assert.ok(b.startsWith(open), b);
  assert.equal(a, b);
  const tail = (h) => h.slice(h.indexOf(">") + 1);
  assert.equal(tail(a), tail(leadHtml(D)));
  assert.ok(leadHtml(D, { width: 400 }).startsWith('<section class="lead" style="width:400px"><div class="lm">'));
});

const SHORT = '<div class="t" style="min-width: 0; flex-shrink: 0">';

const SHORT_FIXTURE = () => buildRouteData([
  api(1, "s1", { tags: ["adi"] }),
  api(2, "s2", { tags: ["insects"] }),
  api(3, "s3", { tags: ["muenchen"] }),
], { collections: [] });

test("17. titleHtml styles the title div of a 3-character name", () => {
  const D = SHORT_FIXTURE();
  const lane = (key, id) => makeLane(D, [key], idx(D, id), null);
  const adi = titleHtml(D, lane("t:adi", "s1"), 0);
  assert.ok(adi.startsWith(SHORT + 'Adi</div><div class="sub">from Everything</div>'), adi);
});

test("18. titleHtml styles a 7-character name and keeps an 8-character one plain", () => {
  const D = SHORT_FIXTURE();
  const lane = (key, id) => makeLane(D, [key], idx(D, id), null);
  assert.ok(titleHtml(D, lane("t:insects", "s2"), 0).startsWith(SHORT + "Insects</div>"));
  assert.ok(titleHtml(D, lane("t:muenchen", "s3"), 0).startsWith('<div class="t">Muenchen</div>'));
});

test("19. titleHtml keeps the plain title div for a long geo name", () => {
  const G = buildRouteData(G2, null);
  const L = makeLane(G, ["g:" + hex("a") + "@25"], idx(G, hex("a")), null);
  assert.ok(titleHtml(G, L, 0).startsWith('<div class="t">In the area</div>'), titleHtml(G, L, 0));
});

test("20. groupForkRows pairs adjacent matching day and week forks and keeps all others single", () => {
  const day = { key: "d:2024-05-10,day", label: "around that day" };
  const week = { key: "d:2024-05-10,week", label: "around that week" };
  const otherWeek = { key: "d:2024-05-11,week", label: "around that week" };
  const month = { key: "d:2024-05-01,month", label: "More from May 2024" };
  const tag = { key: "t:alps", label: "Alps" };
  assert.deepEqual(groupForkRows([day, week, month, tag]), [
    { kind: "time-pair", day, week },
    { kind: "single", fork: month },
    { kind: "single", fork: tag },
  ]);
  assert.deepEqual(groupForkRows([day, month]), [
    { kind: "single", fork: day },
    { kind: "single", fork: month },
  ]);
  assert.deepEqual(groupForkRows([week, month]), [
    { kind: "single", fork: week },
    { kind: "single", fork: month },
  ]);
  assert.deepEqual(groupForkRows([day, otherWeek]), [
    { kind: "single", fork: day },
    { kind: "single", fork: otherWeek },
  ]);
});

test("21. panelHtml pairs day and week forks into one .exit-pair row with counts below each part, including here counts", () => {
  const D = buildRouteData([
    api(1, "d1", { takenAt: "2024-05-10T08:00", tags: ["alps"] }),
    api(2, "d2", { takenAt: "2024-05-10T09:00", tags: ["alps"] }),
    api(3, "d3", { takenAt: "2024-05-10T10:00" }),
    api(4, "d4", { takenAt: "2024-05-13T10:00" }),
  ], null);
  const root = restoreLanes(D, "/");
  const d1 = idx(D, "d1");
  const rootHtml = panelHtml(D, root, { lane: 0, i: d1 });
  assert.ok(
    rootHtml.includes(
      '<div class="exit exit-pair">' +
      '<span class="exit-pair-pre">around that</span>' +
      `<button type="button" class="exit-part" data-fork="d:2024-05-10,day" data-li="0" data-i="${d1}" title="around that day" aria-label="around that day"><span class="en">day</span><span class="ec" title="${LEGEND}">3 in all</span></button>` +
      '<span class="exit-pair-sep" aria-hidden="true">/</span>' +
      `<button type="button" class="exit-part" data-fork="d:2024-05-10,week" data-li="0" data-i="${d1}" title="around that week" aria-label="around that week"><span class="en">week</span><span class="ec" title="${LEGEND}">4 in all</span></button></div>`,
    ),
    rootHtml,
  );

  // Inside the Alps lane, both day and week carry "here · in all" counts.
  const alps = restoreLanes(D, "/r/t%3Aalps~d1?at=d1");
  const alpsHtml = panelHtml(D, alps, { lane: 1, i: idx(D, "d1") });
  assert.ok(alpsHtml.includes('<span class="en">day</span><span class="ec" title="' + LEGEND + '">2 here · 3 in all</span>'), alpsHtml);
  assert.ok(alpsHtml.includes('<span class="en">week</span><span class="ec" title="' + LEGEND + '">2 here · 4 in all</span>'), alpsHtml);
});

test("22. panelHtml keeps a solo day or solo week as a single .exit button and counts a pair as one row under SHOWN", () => {
  const soloDay = buildRouteData([
    api(1, "s1", { takenAt: "2024-05-10T08:00" }),
    api(2, "s2", { takenAt: "2024-05-10T09:00" }),
    api(3, "s3", { takenAt: "2024-05-10T10:00" }),
  ], null);
  const soloHtml = panelHtml(soloDay, restoreLanes(soloDay, "/"), { lane: 0, i: 0 });
  assert.ok(!soloHtml.includes("exit-pair"), soloHtml);
  assert.ok(soloHtml.includes('class="exit" data-fork="d:2024-05-10,day"'), soloHtml);

  const soloWeek = buildRouteData([
    api(1, "w1", { takenAt: "2024-05-10T08:00" }),
    api(2, "w2", { takenAt: "2024-05-11T09:00" }),
    api(3, "w3", { takenAt: "2024-05-12T10:00" }),
  ], null);
  const weekHtml = panelHtml(soloWeek, restoreLanes(soloWeek, "/"), { lane: 0, i: idx(soloWeek, "w1") });
  assert.ok(!weekHtml.includes("exit-pair"), weekHtml);
  assert.ok(weekHtml.includes('class="exit" data-fork="d:2024-05-10,week"'), weekHtml);

  // 1 pair (2 forks) + 6 tag forks = 7 rows (8 fork targets). Initial render caps at 6 rows + "+1 more".
  const photos = [];
  for (let n = 0; n < 8; n++) {
    const tags = n === 0 ? [1, 2, 3, 4, 5, 6].map((k) => "t" + k) : n <= 6 ? ["t" + n] : [];
    const takenAt = n <= 2 ? "2024-05-10T08:00" : n === 3 ? "2024-05-13T08:00" : "";
    photos.push(api(n + 1, "r" + n, { tags, ...(takenAt ? { takenAt } : {}) }));
  }
  const D = buildRouteData(photos, null);
  const lanes = restoreLanes(D, "/");
  const capped = panelHtml(D, lanes, { lane: 0, i: idx(D, "r0") });
  assert.equal((capped.match(/class="exit(?:\s|")/g) || []).length, 6);
  assert.ok(capped.includes("exit-pair"), capped);
  assert.ok(capped.includes('</div><button type="button" class="more" data-more="1">+1 more</button>'), capped);
  const all = panelHtml(D, lanes, { lane: 0, i: idx(D, "r0") }, { more: true });
  assert.equal((all.match(/class="exit(?:\s|")/g) || []).length, 7);
  assert.equal(forkKeys(all).length, 8);
  assert.ok(!all.includes("data-more"), all);
});
