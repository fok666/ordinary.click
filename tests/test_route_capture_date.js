// Route home and map order and date photos by capture time (takenAt), not upload time.
// Run: node --test tests/test_route_capture_date.js

// A zone far from UTC: takenAt is a zone-less wall time and must not shift a day.
process.env.TZ = "Pacific/Kiritimati"; // UTC+14

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { restoreLanes } from "../site/route-hash.js";
import { panelHtml, leadHtml } from "../site/route-panel.js";

const photo = (id, createdAt, takenAt) => ({
  id, url: `/images/${id}.jpg`, thumb: `/thumbs/${id}.jpg`, width: 1500, height: 1000, tags: [],
  createdAt, ...(takenAt ? { takenAt } : {}),
});

// Uploaded newest-first a, b, c; taken in the opposite order. d has no takenAt.
const PHOTOS = [
  photo("a", 1765000000, "2019-03-01T23:30"),
  photo("b", 1764900000, "2021-06-15T12:00"),
  photo("c", 1764800000, "2024-12-31T23:59"),
  photo("d", 1600000000), // upload 2020-09-13, no takenAt
];

test("buildRouteData orders by takenAt, falling back to upload time", () => {
  const D = buildRouteData(PHOTOS, null);
  assert.deepEqual(D.P.map((p) => p.id), ["c", "b", "d", "a"]);
  assert.equal(D.P[0].t, Date.UTC(2024, 11, 31, 23, 59) / 1000);
  assert.equal(D.P[2].t, 1600000000);
});

test("panel shows the capture day without a time-zone shift, lead spans capture years", () => {
  const D = buildRouteData(PHOTOS, null);
  const lanes = restoreLanes(D, "/");
  const text = (h) => h.replace(/<[^>]*>/g, " ");
  assert.ok(text(panelHtml(D, lanes, { lane: 0, i: D.idx.get("c") })).includes("December 31, 2024"));
  assert.ok(text(panelHtml(D, lanes, { lane: 0, i: D.idx.get("a") })).includes("March 1, 2019"));
  assert.ok(text(leadHtml(D, {})).includes("2019–2024"));
});

test("panel and phone sheet offer around that day / week / month for a dated photo only", async () => {
  const { psheetHtml } = await import("../site/route-phone.js");
  const D = buildRouteData([
    photo("w1", 1, "2024-05-10T08:00"),
    photo("w2", 2, "2024-05-10T09:00"),
    photo("w3", 3, "2024-05-10T10:00"),
    photo("w4", 4, "2024-05-12T10:00"),
    photo("w5", 5, "2024-05-20T10:00"),
    photo("u", 6), // no takenAt: never counts, gets no row
  ], null);
  const lanes = restoreLanes(D, "/");
  const html = panelHtml(D, lanes, { lane: 0, i: D.idx.get("w1") });
  assert.match(html, /<div class="when">around <a href="#\/when\/2024-05-10,day">that day \(3\)<\/a> · <a href="#\/when\/2024-05-10,week">that week \(4\)<\/a> · <a href="#\/when\/2024-05-10,month">that month \(5\)<\/a><\/div>/);
  assert.ok(!panelHtml(D, lanes, { lane: 0, i: D.idx.get("u") }).includes('class="when"'));
  lanes[0].focus = lanes[0].pos[D.idx.get("w1")];
  assert.ok(psheetHtml(D, lanes).includes('href="#/when/2024-05-10,day"'));
});
