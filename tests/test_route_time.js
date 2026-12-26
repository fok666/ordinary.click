// Route time steps: "drill into" the day / week / month around a photo (docs/specs/time-forks.md D5a).
// Run: node --test tests/test_route_time.js

process.env.TZ = "Pacific/Kiritimati"; // takenAt is a zone-less wall time: no day shift

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { restoreLanes, buildRouteHash } from "../site/route-hash.js";
import { forksFor, mapCandidates, startsList } from "../site/route-forks.js";
import { groupLabel } from "../site/route-lanes.js";
import { panelHtml } from "../site/route-panel.js";
import { psheetHtml } from "../site/route-phone.js";
import { timeForks, photosInWindow, windowAround } from "../site/time-forks.js";

const photo = (id, n, takenAt, tags = []) => ({
  id, url: `/images/${id}.jpg`, thumb: `/thumbs/${id}.jpg`, width: 1500, height: 1000, tags,
  createdAt: 1765000000 - n, ...(takenAt ? { takenAt } : {}),
});

// w1–w3 same day, w4 in the week, w5 in the month, x far away; u has no (or a bad) takenAt.
const PHOTOS = [
  photo("w1", 1, "2024-05-10T08:00", ["alps"]),
  photo("w2", 2, "2024-05-10T09:00", ["alps"]),
  photo("w3", 3, "2024-05-10T23:59"),
  photo("w4", 4, "2024-05-13T00:00"),
  photo("w5", 5, "2024-05-25T10:00"),
  photo("x", 6, "2023-01-01T10:00"),
  photo("u", 7),
  photo("bad", 8, "2024-05-10T25:00"),
];

const ids = (D, key) => D.setOf(key).arr.map((j) => D.P[j].id).sort();
const timeKeysOf = (D, id) => D.keysOfPhoto(D.idx.get(id)).filter((k) => k.startsWith("d:"));

test("day and week steps match timeForks and photosInWindow (spec D2, D3, D6)", () => {
  const D = buildRouteData(PHOTOS, null);
  for (const p of D.P) {
    const date = p.takenAt.slice(0, 10);
    const want = p.takenAt
      ? timeForks(PHOTOS, date).filter((f) => f.unit !== "month").map((f) => `d:${date},${f.unit}`) : [];
    assert.deepEqual(D.keysOfPhoto(p.i).filter((k) => /^d:.*,(day|week)$/.test(k)), want, p.id);
    for (const key of want) {
      const win = photosInWindow(PHOTOS, windowAround(date, key.split(",")[1]));
      assert.deepEqual(ids(D, key), win.map((x) => x.id).sort(), key);
    }
  }
  assert.deepEqual(timeKeysOf(D, "w1"), ["d:2024-05-10,day", "d:2024-05-10,week", "d:2024-05-01,month"]);
  assert.equal(D.setOf("d:2024-02-30,day"), null);
  assert.equal(D.setOf("d:2024-05-10,year"), null);
});

test("the month step is the calendar month: one key per month, and it may be smaller than the week", () => {
  // Nov 30: the week (Nov 27 - Dec 3) reaches into December, the month is November only.
  const D = buildRouteData([
    photo("n1", 1, "2026-11-30T10:00"), photo("n2", 2, "2026-11-30T11:00"), photo("n3", 3, "2026-11-30T12:00"),
    photo("n4", 4, "2026-11-02T10:00"), photo("d1", 5, "2026-12-01T10:00"), photo("d2", 6, "2026-12-03T10:00"),
    photo("o1", 7, "2026-10-31T23:59"),
  ], null);
  assert.deepEqual(timeKeysOf(D, "n1"), ["d:2026-11-30,day", "d:2026-11-30,week", "d:2026-11-01,month"]);
  assert.deepEqual(ids(D, "d:2026-11-30,week"), ["d1", "d2", "n1", "n2", "n3"]);
  assert.deepEqual(ids(D, "d:2026-11-01,month"), ["n1", "n2", "n3", "n4"]);
  assert.deepEqual(timeKeysOf(D, "n4").filter((k) => k.endsWith("month")), ["d:2026-11-01,month"]); // same lane
  // Any date in the month restores the same set (a hand-edited or older hash).
  assert.deepEqual(ids(D, "d:2026-11-17,month"), ["n1", "n2", "n3", "n4"]);
  // The month is dropped when it is the same set as the day (D3), even though it is not nested.
  const E = buildRouteData([photo("a", 1, "2026-11-30T10:00"), photo("b", 2, "2026-11-30T11:00"),
    photo("c", 3, "2026-11-30T12:00"), photo("z", 4, "2026-12-01T10:00")], null);
  assert.deepEqual(timeKeysOf(E, "a"), ["d:2026-11-30,day", "d:2026-11-30,week"]);
});

test("More reads from the photo; the opened lane and its dividers carry the date", () => {
  const D = buildRouteData(PHOTOS, null);
  assert.equal(D.forkName("d:2024-05-10,day"), "around that day");
  assert.equal(D.forkName("d:2024-05-10,week"), "around that week");
  assert.equal(D.forkName("d:2024-05-01,month"), "More from May 2024");
  assert.equal(D.forkName("t:alps"), "Alps");
  assert.equal(D.stepName("d:2024-05-10,day"), "May 10, 2024");
  assert.equal(D.stepName("d:2024-05-10,week"), "Week of May 10, 2024");
  assert.equal(D.stepName("d:2024-05-01,month"), "May 2024");
  assert.equal(groupLabel(D, ["t:alps", "d:2024-05-10,week"], 0b11), "Week of May 10, 2024 in Alps");
  assert.equal(groupLabel(D, ["t:alps", "d:2024-05-10,week"], 0b10), "More week of May 10, 2024");
  assert.equal(groupLabel(D, ["t:alps", "d:2024-05-01,month"], 0b10), "More May 2024");
});

test("the panel and phone sheet offer the windows as paired More forks that open a lane", () => {
  const D = buildRouteData(PHOTOS, null);
  const lanes = restoreLanes(D, "/");
  const i = D.idx.get("w1");
  const forks = forksFor(D, lanes[0], i).map((f) => [f.key, f.label, f.total]);
  assert.deepEqual(forks.filter(([k]) => k.startsWith("d:")), [
    ["d:2024-05-10,day", "around that day", 3],
    ["d:2024-05-10,week", "around that week", 4],
    ["d:2024-05-01,month", "More from May 2024", 5],
  ]);
  const html = panelHtml(D, lanes, { lane: 0, i });
  assert.ok(html.includes('class="exit exit-pair"'), html);
  assert.ok(html.includes('class="exit-part" data-fork="d:2024-05-10,day"'), html);
  assert.ok(html.includes('class="exit-part" data-fork="d:2024-05-10,week"'), html);
  assert.ok(html.includes('<span class="en">day</span><span class="ec"'), html);
  assert.ok(html.includes('<span class="en">week</span><span class="ec"'), html);
  assert.ok(html.includes('class="exit" data-fork="d:2024-05-01,month"'), html); // plain, not drawn as geo
  lanes[0].focus = lanes[0].pos[i];
  const sheet = psheetHtml(D, lanes);
  assert.ok(sheet.includes('class="chip chip-pair"'), sheet);
  assert.ok(sheet.includes('data-fork="d:2024-05-10,day"'), sheet);
  assert.ok(sheet.includes('data-fork="d:2024-05-10,week"'), sheet);

  // Open the week lane from w1, then the lane survives a reload via its hash.
  const week = restoreLanes(D, "/r/" + encodeURIComponent("d:2024-05-10,week") + "~w1?at=w1");
  assert.equal(week.length, 2);
  assert.deepEqual(week[1].arr.slice(0, week[1].setN).map((j) => D.P[j].id).sort(), ["w1", "w2", "w3", "w4"]);
  assert.equal(buildRouteHash(D, week), "#/r/d%3A2024-05-10%2Cweek~w1?at=w1");
});

test("undated photos get no time fork; time steps stay off the start list and the tip row", () => {
  const D = buildRouteData(PHOTOS, null);
  for (const id of ["u", "bad", "x"]) assert.ok(!D.keysOfPhoto(D.idx.get(id)).some((k) => k.startsWith("d:")), id);
  assert.ok(!startsList(D).some((s) => s.key.startsWith("d:")));
  assert.ok(!mapCandidates(D, restoreLanes(D, "/")[0]).some((c) => c.key.startsWith("d:")));
});

test("an equal week is dropped (D3), forks order place, time, collection, and a one-day album keeps its fork", () => {
  const hex = (c) => c.repeat(64);
  const geo = { latitude: 47.27, longitude: 11.4 };
  const D = buildRouteData([
    { ...photo(hex("a"), 1, "2024-05-10T08:00", ["snow"]), ...geo, collectionId: "trip" },
    { ...photo(hex("b"), 2, "2024-05-10T09:00", ["snow"]), ...geo, collectionId: "trip" },
    { ...photo(hex("c"), 3, "2024-05-10T10:00"), ...geo },
  ], { collections: [{ id: "trip", title: "Summer trip" }] });
  const i = D.idx.get(hex("a"));
  // Day and week both hold the same 3 photos: only the day is offered.
  assert.deepEqual(D.keysOfPhoto(i).filter((k) => k.startsWith("d:")), ["d:2024-05-10,day"]);
  // The day window holds the album plus one more photo: a near-duplicate, yet both forks stay.
  // (Snow is the album's exact set, so it joins the album fork as before.)
  const forks = forksFor(D, restoreLanes(D, "/")[0], i).map((f) => [f.key, f.label]);
  assert.deepEqual(forks, [
    [`g:${hex("c")}@1`, "In the vicinity"], // a cluster is keyed by its newest photo
    ["d:2024-05-10,day", "around that day"],
    ["c:trip", "Summer trip / Snow"],
  ]);
});
