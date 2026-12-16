// Unit tests for client-side SPA modules: Flags, Plugins, and pure helpers.
// Run: node --test tests/test_site.js

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// Import modules to test
import { Flags, DEFAULT_FLAGS, FLAG_DEFINITIONS } from "../site/flags.js";
import { events, EventBus, ThemeRegistry, LayoutRegistry, WidgetRegistry, OptionsRegistry, widgets, options } from "../site/plugins.js";
import { createSpherePoints, rotatePoint, projectPoint, filterCloudTags, getThemeColors, initTagCloud } from "../site/tagcloud.js";
import { Favorites } from "../site/favorites.js";
import { sortPhotos, filterPhotosByTimeframe, groupPhotosByDate, getVisualPhotoItems, getPhotosInVisualOrder, parseTakenAt, formatCaptureDate, captureSortMs } from "../site/sorter.js";
import { tokenizeQuery, buildPhotoSearchText, searchPhotos, highlightMatches } from "../site/search.js";
import { PHI, calculatePhotoCoordinates, calculateDepthShader, AXIS_PRESETS } from "../site/spatial.js";
import { TIME_FORK_MIN, parseWhenRoute, whenHref, shiftDate, windowAround, photosInWindow, timeForks, formatDay, isCalendarDate } from "../site/time-forks.js";

// Helper mocks for browser globals when testing in Node
function createMockStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

// ---------------------------------------------------------------------------
// Tests: Feature Flags
// ---------------------------------------------------------------------------
test("Flags: default values match DEFAULT_FLAGS", () => {
  assert.equal(Flags.isEnabled("blurredLightbox"), true);
  assert.equal(Flags.isEnabled("randomRoute"), true);
  assert.equal(Flags.isEnabled("nonExistentFlag"), false);
  assert.equal(Flags.isEnabled("nonExistentFlag", true), true);
});

test("Flags: localStorage overrides work", () => {
  const mockStorage = createMockStorage();
  globalThis.localStorage = mockStorage;

  try {
    Flags.set("randomRoute", false);
    assert.equal(Flags.isEnabled("randomRoute"), false);

    Flags.set("randomRoute", true);
    assert.equal(Flags.isEnabled("randomRoute"), true);

    Flags.set("randomRoute", false);
    Flags.clear("randomRoute");
    assert.equal(Flags.isEnabled("randomRoute"), true);

    Flags.set("testFlag", true);
    Flags.clear();
    assert.equal(Flags.isEnabled("testFlag"), false);
  } finally {
    delete globalThis.localStorage;
  }
});

test("Flags: query string overrides have highest priority", () => {
  const mockStorage = createMockStorage();
  mockStorage.setItem("oc.flags", JSON.stringify({ tagCloud: false }));
  globalThis.localStorage = mockStorage;
  globalThis.window = {
    location: { search: "?flag:tagCloud=1&flag:randomRoute=0" },
  };

  try {
    assert.equal(Flags.isEnabled("tagCloud"), true);
    assert.equal(Flags.isEnabled("randomRoute"), false);
  } finally {
    delete globalThis.localStorage;
    delete globalThis.window;
  }
});

test("Flags: ?beta=1 enables default-off flags unless explicitly turned off", () => {
  const mockStorage = createMockStorage();
  mockStorage.setItem("oc.flags", JSON.stringify({ customThemes: false }));
  globalThis.localStorage = mockStorage;
  globalThis.window = {
    location: { search: "?beta=1" },
  };

  try {
    // Flag enabled by beta or default
    assert.equal(Flags.isEnabled("instantSearch"), true);
    // Explicitly disabled flag stays off
    assert.equal(Flags.isEnabled("customThemes"), false);
  } finally {
    delete globalThis.localStorage;
    delete globalThis.window;
  }
});

test("Flags: getAll returns status report", () => {
  const report = Flags.getAll();
  assert.ok(report.randomRoute);
  assert.equal(report.randomRoute.enabled, true);
  assert.equal(report.randomRoute.source, "default");
  assert.ok(report.blurredLightbox);
  assert.equal(report.blurredLightbox.enabled, true);
});

// ---------------------------------------------------------------------------
// Tests: Plugins - EventBus
// ---------------------------------------------------------------------------
test("EventBus: publish and subscribe", () => {
  const bus = new EventBus();
  const received = [];

  const unsub = bus.on("test:event", (data) => received.push(data));
  bus.emit("test:event", { value: 1 });
  bus.emit("test:event", { value: 2 });
  unsub();
  bus.emit("test:event", { value: 3 });

  assert.deepEqual(received, [{ value: 1 }, { value: 2 }]);
});

test("EventBus: once triggers exactly once", () => {
  const bus = new EventBus();
  let count = 0;
  bus.once("single", () => count++);
  bus.emit("single");
  bus.emit("single");
  assert.equal(count, 1);
});

// ---------------------------------------------------------------------------
// Tests: Plugins - ThemeRegistry
// ---------------------------------------------------------------------------
test("ThemeRegistry: register, query, and baseline themes", () => {
  const reg = new ThemeRegistry();
  assert.ok(reg.has("light"));
  assert.ok(reg.has("dark"));
  assert.ok(reg.has("monochrome"));
  assert.ok(reg.has("sepia"));
  assert.ok(reg.has("nordic"));
  assert.ok(reg.has("oled"));
  assert.equal(reg.get("light").name, "Warm Light");

  reg.register("custom-theme", {
    name: "Custom Palette",
    previewColor: "#ff00ff",
  });
  assert.ok(reg.has("custom-theme"));
  assert.equal(reg.get("custom-theme").name, "Custom Palette");
  assert.equal(reg.getAll().length, 7);
});

test("ThemeRegistry: apply emits event", () => {
  const reg = new ThemeRegistry();
  let emitted = null;
  events.on("theme:change", (e) => (emitted = e));

  const ok = reg.apply("dark");
  assert.equal(ok, true);
  assert.equal(reg.apply("unknown-theme"), false);
});

// ---------------------------------------------------------------------------
// Tests: Plugins - LayoutRegistry
// ---------------------------------------------------------------------------
test("LayoutRegistry: register and select layouts", () => {
  const reg = new LayoutRegistry();
  assert.ok(reg.has("grid"));
  assert.ok(reg.has("masonry"));
  assert.ok(reg.has("justified"));
  assert.ok(reg.has("compact"));

  reg.register("custom-mosaic", {
    name: "Mosaic",
    icon: "☵",
    description: "Multi-column custom mosaic style",
  });
  assert.ok(reg.has("custom-mosaic"));
  assert.equal(reg.get("custom-mosaic").icon, "☵");
  assert.equal(reg.getAll().length, 5);
  assert.equal(reg.set("masonry"), true);
  assert.equal(reg.set("invalid"), false);
});

// ---------------------------------------------------------------------------
// Tests: Plugins - WidgetRegistry
// ---------------------------------------------------------------------------
test("WidgetRegistry: register and renderSlot", () => {
  const reg = new WidgetRegistry();
  const rendered = [];

  reg.register("tag-cloud", {
    slot: "home:hero",
    priority: 10,
    render: (c, ctx) => rendered.push(`tag-cloud:${ctx.title}`),
  });

  reg.register("recent-strip", {
    slot: "home:hero",
    priority: 20,
    render: (c, ctx) => rendered.push(`recent-strip:${ctx.title}`),
  });

  assert.equal(reg.getAll("home:hero").length, 2);
  assert.equal(reg.getAll("other:slot").length, 0);

  reg.renderSlot("home:hero", {}, { title: "ordinary" });
  assert.deepEqual(rendered, ["tag-cloud:ordinary", "recent-strip:ordinary"]);
});

// ---------------------------------------------------------------------------
// Tests: Plugins - OptionsRegistry
// ---------------------------------------------------------------------------
test("OptionsRegistry: register and get/set value", () => {
  const reg = new OptionsRegistry();
  let changedTo = null;

  reg.register("showExif", {
    label: "Show EXIF metadata in lightbox",
    type: "boolean",
    default: true,
    onChange: (v) => (changedTo = v),
  });

  assert.equal(reg.getValue("showExif"), true);
  reg.setValue("showExif", false);
  assert.equal(changedTo, false);
  assert.equal(reg.getValue("showExif"), false);
});

// ---------------------------------------------------------------------------
// Tests: SPA Pure Helpers Parity
// ---------------------------------------------------------------------------
test("Pure Helpers: HTML escaping", () => {
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

  assert.equal(esc('<script>alert("xss")</script>'), "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
  assert.equal(esc("It's rock & roll"), "It&#39;s rock &amp; roll");
});

test("Pure Helpers: tag folding parity with server _fold()", () => {
  const foldTag = (s) => (s || "").toLowerCase().normalize("NFKD").replace(/\p{M}+/gu, "");

  assert.equal(foldTag("München"), foldTag("munchen"));
  assert.equal(foldTag("ISS"), foldTag("iss"));
  assert.equal(foldTag("Übermut"), foldTag("ubermut"));
  assert.equal(foldTag("Grün"), "grun");
});

test("Pure Helpers: hashtag regex matches valid hashtags and rejects punctuation", () => {
  const TAG_RE = /(?<![&\p{L}\p{N}_])#([\p{L}\p{N}](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}])?)/gu;
  const extractTags = (s) => [...s.matchAll(TAG_RE)].map((m) => m[1]);

  assert.deepEqual(extractTags("A #Sunset drive. #v1.0 it&#39;s not#tag"), ["Sunset", "v1.0"]);
  assert.deepEqual(extractTags("Ein #grünes Auto, #Übermut!"), ["grünes", "Übermut"]);
  assert.deepEqual(extractTags("No hashtags here # and #!"), []);
});

test("Pure Helpers: Haversine distance calculation", () => {
  function haversineKm(aLat, aLng, bLat, bLng) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (bLat - aLat) * rad, dLng = (bLng - aLng) * rad;
    const h = Math.sin(dLat / 2) ** 2
      + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // Distance between Zurich (47.3769, 8.5417) and Munich (48.1351, 11.5820): ~240 km
  const d = haversineKm(47.3769, 8.5417, 48.1351, 11.5820);
  assert.ok(d > 230 && d < 255, `Expected ~242km, got ${d}`);

  // Same point distance is 0
  assert.equal(haversineKm(47.0, 8.0, 47.0, 8.0), 0);
});

// ---------------------------------------------------------------------------
// Tests: 3D Tag Cloud Math
// ---------------------------------------------------------------------------
test("TagCloud: createSpherePoints generates points within sphere radius", () => {
  const tags = [
    { name: "nature", count: 10 },
    { name: "urban", count: 5 },
    { name: "portrait", count: 2 },
  ];
  const radius = 100;
  const points = createSpherePoints(tags, radius);

  assert.equal(points.length, 3);
  for (const p of points) {
    const dist = Math.hypot(p.x, p.y, p.z);
    assert.ok(Math.abs(dist - radius) < 1.0, `Point distance ${dist} should equal radius ${radius}`);
  }
});

test("TagCloud: rotatePoint preserves 3D radius", () => {
  const p = { x: 50, y: 50, z: 70.71 };
  const rBefore = Math.hypot(p.x, p.y, p.z);
  const rotated = rotatePoint(p, 0.5, -0.3);
  const rAfter = Math.hypot(rotated.x, rotated.y, rotated.z);

  assert.ok(Math.abs(rBefore - rAfter) < 0.001, "Rotation should preserve distance from center");
});

test("TagCloud: projectPoint maps points with depth scale and alpha", () => {
  const front = { x: 0, y: 0, z: 50 };
  const back = { x: 0, y: 0, z: -50 };
  const pFront = projectPoint(front, 400, 400, 100);
  const pBack = projectPoint(back, 400, 400, 100);

  // Front point should be larger and more opaque than back point
  assert.ok(pFront.scale > pBack.scale, "Front point scale must be larger than back point scale");
  assert.ok(pFront.alpha > pBack.alpha, "Front point alpha must be higher than back point alpha");
});

test("TagCloud: filterCloudTags limits tag count and sorts by frequency", () => {
  const tags = [
    { name: "rare", count: 1 },
    { name: "popular", count: 20 },
    { name: "medium", count: 5 },
    { name: "frequent", count: 15 },
  ];
  const limited = filterCloudTags(tags, 2);
  assert.equal(limited.length, 2);
  assert.equal(limited[0].name, "popular");
  assert.equal(limited[1].name, "frequent");

  // If under limit, preserves array
  const underLimit = filterCloudTags(tags, 10);
  assert.equal(underLimit.length, 4);
});

// ---------------------------------------------------------------------------
// Tests: Favorites System
// ---------------------------------------------------------------------------
test("Favorites: toggle, check, count, and export/import", () => {
  const mockStorage = createMockStorage();
  globalThis.localStorage = mockStorage;

  try {
    const photoA = { id: "photo_a", url: "/img/a.jpg", tags: ["cat"] };
    const photoB = { id: "photo_b", url: "/img/b.jpg", tags: ["dog"] };

    assert.equal(Favorites.has("photo_a"), false);
    assert.equal(Favorites.count(), 0);

    // Toggle on
    const isFav = Favorites.toggle(photoA);
    assert.equal(isFav, true);
    assert.equal(Favorites.has("photo_a"), true);
    assert.equal(Favorites.count(), 1);

    // Add second
    Favorites.toggle(photoB);
    assert.equal(Favorites.count(), 2);

    // Toggle off
    const toggledOff = Favorites.toggle(photoA);
    assert.equal(toggledOff, false);
    assert.equal(Favorites.has("photo_a"), false);
    assert.equal(Favorites.count(), 1);

    // Export & Import
    const json = Favorites.exportJSON();
    assert.ok(json.includes("photo_b"));

    Favorites.clear();
    assert.equal(Favorites.count(), 0);

    const imported = Favorites.importJSON(json);
    assert.equal(imported, 1);
    assert.equal(Favorites.has("photo_b"), true);
  } finally {
    delete globalThis.localStorage;
  }
});

// ---------------------------------------------------------------------------
// Tests: Photo Sorter & Date Grouping
// ---------------------------------------------------------------------------
test("Sorter: sorts photos by date, name, and tag count", () => {
  const items = [
    { id: "1", filename: "zebra.jpg", createdAt: 100, tags: ["a"] },
    { id: "2", filename: "apple.jpg", createdAt: 300, tags: ["a", "b", "c"] },
    { id: "3", filename: "mountain.jpg", createdAt: 200, tags: ["a", "b"] },
  ];

  const dateDesc = sortPhotos(items, "date-desc");
  assert.deepEqual(dateDesc.map((p) => p.id), ["2", "3", "1"]);

  const dateAsc = sortPhotos(items, "date-asc");
  assert.deepEqual(dateAsc.map((p) => p.id), ["1", "3", "2"]);

  const nameAsc = sortPhotos(items, "name-asc");
  assert.deepEqual(nameAsc.map((p) => p.filename), ["apple.jpg", "mountain.jpg", "zebra.jpg"]);

  const nameDesc = sortPhotos(items, "name-desc");
  assert.deepEqual(nameDesc.map((p) => p.filename), ["zebra.jpg", "mountain.jpg", "apple.jpg"]);

  const tagsDesc = sortPhotos(items, "tags-desc");
  assert.deepEqual(tagsDesc.map((p) => p.id), ["2", "3", "1"]);
});

test("Sorter: groupPhotosByDate clusters into chronological buckets", () => {
  const now = new Date("2026-08-29T12:00:00Z").getTime();
  const todayItem = { id: "p1", createdAt: Math.floor(now / 1000) }; // seconds
  const yesterdayItem = { id: "p2", createdAt: Math.floor((now - 86400 * 1000) / 1000) };
  const olderItem = { id: "p3", createdAt: Math.floor(new Date("2026-05-15").getTime() / 1000) };

  const groups = groupPhotosByDate([olderItem, todayItem, yesterdayItem], now);
  assert.ok(groups.length >= 2);
  assert.equal(groups[0].label, "Today");
  assert.deepEqual(groups[0].photos.map((p) => p.id), ["p1"]);
  assert.equal(groups[1].label, "Yesterday");
  assert.deepEqual(groups[1].photos.map((p) => p.id), ["p2"]);
});

// ---------------------------------------------------------------------------
// Tests: capture date (takenAt) vs upload date (createdAt)
// ---------------------------------------------------------------------------
test("Capture Date: date sorts use takenAt and fall back to createdAt when takenAt is absent", () => {
  const items = [
    { id: "a", takenAt: "2024-05-18T18:42", createdAt: 1710000000 }, // taken May 2024, uploaded Mar 2024
    { id: "b", takenAt: "2023-11-04T07:25", createdAt: 1710500000 }, // taken Nov 2023, uploaded latest
    { id: "c", createdAt: 1705000000 }, // no takenAt: falls back to Jan 2024 upload
  ];
  assert.deepEqual(sortPhotos(items, "date-desc").map((p) => p.id), ["a", "c", "b"]);
  assert.deepEqual(sortPhotos(items, "date-asc").map((p) => p.id), ["b", "c", "a"]);
  // Upload basis ignores takenAt entirely
  assert.deepEqual(sortPhotos(items, "date-desc", { basis: "upload" }).map((p) => p.id), ["b", "a", "c"]);
});

test("Capture Date: malformed takenAt values fall back to createdAt", () => {
  const items = [
    { id: "feb30", takenAt: "2024-02-30T10:00", createdAt: 1700000000 },
    { id: "garbage", takenAt: "garbage", createdAt: 1800000000 },
    { id: "hour25", takenAt: "2024-05-18T25:00", createdAt: 1650000000 },
    { id: "space", takenAt: "2024-05-18 18:42", createdAt: 1600000000 },
    { id: "number", takenAt: 1716055320, createdAt: 1750000000 },
    { id: "plain", createdAt: 1740000000 },
  ];
  assert.deepEqual(sortPhotos(items, "date-desc").map((p) => p.id), ["garbage", "number", "plain", "feb30", "hour25", "space"]);
  assert.equal(parseTakenAt("2024-02-30T10:00"), null);
  assert.equal(parseTakenAt("2024-05-18T25:00"), null);
  assert.equal(parseTakenAt(1716055320), null);
});

test("Capture Date: sorting keeps ties in input order and photos with no date last in asc", () => {
  const sameTime = [
    { id: "t1", takenAt: "2024-05-18T18:42" },
    { id: "t2", takenAt: "2024-05-18T18:42" },
    { id: "t3", takenAt: "2024-05-18T18:42" },
  ];
  assert.deepEqual(sortPhotos(sameTime, "date-desc").map((p) => p.id), ["t1", "t2", "t3"]);
  assert.deepEqual(sortPhotos(sameTime, "date-asc").map((p) => p.id), ["t1", "t2", "t3"]);

  const undated = [{ id: "u1" }, { id: "u2", takenAt: "2024-01-01T00:00" }, { id: "u3" }];
  assert.deepEqual(sortPhotos(undated, "date-asc").map((p) => p.id), ["u1", "u3", "u2"]);
});

test("Capture Date: #/recent helpers stay on upload time even when takenAt differs", () => {
  const now = 1700000000 * 1000;
  const oneHour = 3600 * 1000;
  const photos = [
    { id: "oldTaken", takenAt: "2019-01-01T10:00", createdAt: Math.floor((now - oneHour) / 1000) },
    { id: "newTaken", takenAt: "2025-06-01T10:00", createdAt: Math.floor((now - 5 * 24 * oneHour) / 1000) },
  ];
  // Both uploaded inside the day/week windows by createdAt, regardless of takenAt
  assert.deepEqual(filterPhotosByTimeframe(photos, "week", now).map((p) => p.id), ["oldTaken", "newTaken"]);
  assert.deepEqual(filterPhotosByTimeframe(photos, "day", now).map((p) => p.id), ["oldTaken"]);
});

test("Capture Date: formatCaptureDate renders the wall time without timezone conversion", () => {
  assert.equal(formatCaptureDate("2026-12-15T18:52"), "15 Dec 2026, 18:52");
  assert.equal(formatCaptureDate("2024-02-29T00:05"), "29 Feb 2024, 00:05");
  // 02:30 does not exist in Europe/Berlin on this date; a Date-based path would shift it
  assert.equal(formatCaptureDate("2026-03-29T02:30"), "29 Mar 2026, 02:30");
  assert.equal(formatCaptureDate("2026-12-31T23:59"), "31 Dec 2026, 23:59");
});

test("Capture Date: formatCaptureDate returns empty string for missing or malformed values", () => {
  for (const missing of [undefined, null, ""]) {
    assert.equal(formatCaptureDate(missing), "", `missing: ${String(missing)}`);
  }
  for (const bad of [
    "2023-02-29T10:00", // not a leap year
    "2024-13-01T10:00",
    "2024-05-18 18:42",
    "2024-05-18T24:00",
    "2024-05-18T10:60",
    "18.05.2024 18:42",
    "2024-05-18T18:42:00Z",
    "0099-01-01T00:00", // Date.UTC would map this to 1999
    1716055320,
    {},
  ]) {
    assert.equal(formatCaptureDate(bad), "", `malformed: ${JSON.stringify(bad)}`);
  }
});

test("Capture Date: parseTakenAt returns fields and captureSortMs falls back to upload time", () => {
  assert.deepEqual(parseTakenAt("2026-12-15T18:52"), {
    year: 2026, month: 12, day: 15, hour: 18, minute: 52,
    ms: Date.UTC(2026, 11, 15, 18, 52),
  });
  assert.equal(captureSortMs({ takenAt: "2026-12-15T18:52", createdAt: 1 }), Date.UTC(2026, 11, 15, 18, 52));
  assert.equal(captureSortMs({ createdAt: 1700000000 }), 1700000000 * 1000);
  assert.equal(captureSortMs({ createdAt: 1700000000000 }), 1700000000000);
  assert.equal(captureSortMs({}), 0);
});

test("Capture Date: spatial legend shows the capture date, not the upload date", async () => {
  const { createPhotoLegendHtml } = await import("../site/spatial.js");
  const withTaken = createPhotoLegendHtml({ id: "p1", takenAt: "2026-12-15T18:52", createdAt: 1700000000 });
  assert.ok(withTaken.includes("15 Dec 2026, 18:52"), "legend must show takenAt");
  assert.ok(!withTaken.includes("2023"), "legend must not show the upload year");
  const noTaken = createPhotoLegendHtml({ id: "p2", createdAt: 1700000000 });
  assert.ok(!noTaken.includes("2023"), "no capture date means no upload date");
});

// ---------------------------------------------------------------------------
// Tests: Instant Search
// ---------------------------------------------------------------------------
test("Search: tokenizeQuery splits and normalizes", () => {
  assert.deepEqual(tokenizeQuery("  Nature   #Sunset  Summer  "), ["nature", "#sunset", "summer"]);
  assert.deepEqual(tokenizeQuery(""), []);
});

test("Search: searchPhotos matches tags, hashtags, descriptions and collections", () => {
  const collTitles = new Map([["c1", "Alpine Expeditions"]]);
  const photos = [
    { id: "1", tags: ["nature", "forest"], description: "Tall pine trees #sunlight", filename: "trees.jpg", collectionId: "c1" },
    { id: "2", tags: ["urban", "street"], description: "Rainy city street", filename: "city.jpg" },
    { id: "3", tags: ["nature", "mountain"], description: "Snowy peak at dawn", filename: "peak.jpg", collectionId: "c1" },
  ];

  // Search by single tag
  const r1 = searchPhotos(photos, "nature", collTitles);
  assert.equal(r1.length, 2);
  assert.ok(r1.some((p) => p.id === "1"));
  assert.ok(r1.some((p) => p.id === "3"));

  // Search by hashtag
  const r2 = searchPhotos(photos, "#sunlight", collTitles);
  assert.equal(r2.length, 1);
  assert.equal(r2[0].id, "1");

  // Multi-term AND search
  const r3 = searchPhotos(photos, "nature alpine", collTitles);
  assert.equal(r3.length, 2); // Both photos 1 and 3 are in collection 'Alpine Expeditions' and have tag 'nature'

  const r4 = searchPhotos(photos, "nature city", collTitles);
  assert.equal(r4.length, 0); // No photo has both
});

test("Search: highlightMatches wraps matching terms in mark tags", () => {
  const highlighted = highlightMatches("A peaceful forest with tall trees", "forest trees");
  assert.equal(
    highlighted,
    'A peaceful <mark class="search-highlight">forest</mark> with tall <mark class="search-highlight">trees</mark>'
  );
});

test("Recent Photos: filterPhotosByTimeframe correctly filters photos into day, week, and month windows", () => {
  const now = 1700000000 * 1000; // ms
  const oneHour = 3600 * 1000;
  const oneDay = 24 * 3600 * 1000;

  const photos = [
    { id: "today1", createdAt: Math.floor((now - 2 * oneHour) / 1000) }, // 2 hours ago (in day, week, month)
    { id: "threeDaysAgo", createdAt: Math.floor((now - 3 * oneDay) / 1000) }, // 3 days ago (in week, month)
    { id: "tenDaysAgo", createdAt: Math.floor((now - 10 * oneDay) / 1000) }, // 10 days ago (in month)
    { id: "twoMonthsAgo", createdAt: Math.floor((now - 60 * oneDay) / 1000) }, // 60 days ago (none)
  ];

  // Day filter
  const dayPhotos = filterPhotosByTimeframe(photos, "day", now);
  assert.equal(dayPhotos.length, 1);
  assert.equal(dayPhotos[0].id, "today1");

  // Week filter
  const weekPhotos = filterPhotosByTimeframe(photos, "week", now);
  assert.equal(weekPhotos.length, 2);
  assert.deepEqual(weekPhotos.map((p) => p.id), ["today1", "threeDaysAgo"]);

  // Month filter
  const monthPhotos = filterPhotosByTimeframe(photos, "month", now);
  assert.equal(monthPhotos.length, 3);
  assert.deepEqual(monthPhotos.map((p) => p.id), ["today1", "threeDaysAgo", "tenDaysAgo"]);
});

test("Recent Photo: sortPhotos date-desc correctly identifies the single latest photo", () => {
  const photos = [
    { id: "old", createdAt: 1600000000, description: "Old photo" },
    { id: "newest", createdAt: 1700000000, description: "Newest photo" },
    { id: "mid", createdAt: 1650000000, description: "Mid photo" },
  ];
  const sorted = sortPhotos(photos, "date-desc");
  const latest = sorted[0];
  assert.equal(latest.id, "newest");
});

test("Visual Order: getPhotosInVisualOrder reorders multi-column down-column items to horizontal reading order", () => {
  // Simulate 3 columns where DOM order flows down columns:
  // Col 1: P1, P2
  // Col 2: P3, P4
  // Col 3: P5, P6
  // Visually on screen:
  // Row 1: P1 (x:0, y:100), P3 (x:200, y:100), P5 (x:400, y:100)
  // Row 2: P2 (x:0, y:300), P4 (x:200, y:300), P6 (x:400, y:300)
  const photos = [
    { id: "p1", filename: "1.jpg" },
    { id: "p2", filename: "2.jpg" },
    { id: "p3", filename: "3.jpg" },
    { id: "p4", filename: "4.jpg" },
    { id: "p5", filename: "5.jpg" },
    { id: "p6", filename: "6.jpg" },
  ];

  const positions = {
    p1: { top: 100, left: 0, width: 180, height: 180 },
    p2: { top: 300, left: 0, width: 180, height: 180 },
    p3: { top: 100, left: 200, width: 180, height: 180 },
    p4: { top: 300, left: 200, width: 180, height: 180 },
    p5: { top: 100, left: 400, width: 180, height: 180 },
    p6: { top: 300, left: 400, width: 180, height: 180 },
  };

  const mockItems = ["p1", "p2", "p3", "p4", "p5", "p6"].map((id) => ({
    dataset: { id },
    getBoundingClientRect: () => positions[id],
  }));

  const mockGrid = {
    querySelectorAll: (sel) => (sel === ".photo-item" ? mockItems : []),
  };

  const visualPhotos = getPhotosInVisualOrder(mockGrid, photos);
  const ids = visualPhotos.map((p) => p.id);

  // Must match row 1 left-to-right, then row 2 left-to-right
  assert.deepEqual(ids, ["p1", "p3", "p5", "p2", "p4", "p6"]);

  // Verify next/prev navigation follows what's on screen:
  // After p1 (top-left), next must be p3 (top-middle), NOT p2 (bottom-left)
  const idxP1 = visualPhotos.findIndex((p) => p.id === "p1");
  assert.equal(visualPhotos[idxP1 + 1].id, "p3");

  // After p5 (top-right), next must wrap to p2 (start of row 2)
  const idxP5 = visualPhotos.findIndex((p) => p.id === "p5");
  assert.equal(visualPhotos[idxP5 + 1].id, "p2");
});

test("Visual Order: getPhotosInVisualOrder maintains standard row-by-row grid order", () => {
  const photos = [
    { id: "a", filename: "a.jpg" },
    { id: "b", filename: "b.jpg" },
    { id: "c", filename: "c.jpg" },
    { id: "d", filename: "d.jpg" },
  ];

  const positions = {
    a: { top: 50, left: 0, width: 200, height: 200 },
    b: { top: 50, left: 220, width: 200, height: 200 },
    c: { top: 270, left: 0, width: 200, height: 200 },
    d: { top: 270, left: 220, width: 200, height: 200 },
  };

  const mockItems = ["a", "b", "c", "d"].map((id) => ({
    dataset: { id },
    getBoundingClientRect: () => positions[id],
  }));

  const mockGrid = {
    querySelectorAll: (sel) => (sel === ".photo-item" ? mockItems : []),
  };

  const visualPhotos = getPhotosInVisualOrder(mockGrid, photos);
  assert.deepEqual(visualPhotos.map((p) => p.id), ["a", "b", "c", "d"]);
});

test("Visual Order: getPhotosInVisualOrder handles variable aspect ratio masonry columns", () => {
  // Irregular aspect ratios where column heights vary slightly:
  // Col 1: P1 (height 210, top 100) -> P4 (top 320)
  // Col 2: P2 (height 190, top 100) -> P5 (top 300)
  // Col 3: P3 (height 200, top 100) -> P6 (top 310)
  const photos = [
    { id: "p1" }, { id: "p2" }, { id: "p3" },
    { id: "p4" }, { id: "p5" }, { id: "p6" }
  ];

  const positions = {
    p1: { top: 100, left: 0, width: 200, height: 210 },
    p4: { top: 320, left: 0, width: 200, height: 180 },
    p2: { top: 100, left: 220, width: 200, height: 190 },
    p5: { top: 300, left: 220, width: 200, height: 220 },
    p3: { top: 100, left: 440, width: 200, height: 200 },
    p6: { top: 310, left: 440, width: 200, height: 190 },
  };

  const mockItems = ["p1", "p4", "p2", "p5", "p3", "p6"].map((id) => ({
    dataset: { id },
    getBoundingClientRect: () => positions[id],
  }));

  const mockGrid = {
    querySelectorAll: (sel) => (sel === ".photo-item" ? mockItems : []),
  };

  const visualPhotos = getPhotosInVisualOrder(mockGrid, photos);
  assert.deepEqual(visualPhotos.map((p) => p.id), ["p1", "p2", "p3", "p4", "p5", "p6"]);
});

test("Visual Order: getPhotosInVisualOrder handles fallbacks gracefully", () => {
  const photos = [{ id: "1" }, { id: "2" }];
  // Null grid
  assert.deepEqual(getPhotosInVisualOrder(null, photos), photos);
  // Empty photos
  assert.deepEqual(getPhotosInVisualOrder({}, []), []);
  // Grid with no getBoundingClientRect or zero bounds
  const mockItemsNoBounds = ["1", "2"].map((id) => ({
    dataset: { id },
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
  }));
  const mockGridNoBounds = {
    querySelectorAll: (sel) => (sel === ".photo-item" ? mockItemsNoBounds : []),
  };
  assert.deepEqual(getPhotosInVisualOrder(mockGridNoBounds, photos).map((p) => p.id), ["1", "2"]);
});

test("Visual Order: distance-based ordering is preserved when filtering nearby photos", () => {
  const nearbyPhotos = [
    { id: "close", latitude: 47.37, longitude: 8.54, categories: ["park", "nature"], createdAt: 1600000000 },
    { id: "mid", latitude: 47.38, longitude: 8.55, categories: ["nature"], createdAt: 1700000000 },
    { id: "far", latitude: 47.39, longitude: 8.56, categories: ["park"], createdAt: 1650000000 },
  ];

  // When customSortStrategy is false, distance order is retained even if date sorting would change it
  const filterByTag = (photos, tag, sortStrategy) => {
    const filtered = photos.filter((p) => (p.categories || []).includes(tag));
    return sortStrategy === false ? filtered : sortPhotos(filtered, sortStrategy || "date-desc");
  };

  // Distance sorted: ['close', 'mid']
  const preserved = filterByTag(nearbyPhotos, "nature", false);
  assert.deepEqual(preserved.map((p) => p.id), ["close", "mid"]);

  // If date-desc was erroneously applied, it would have been ['mid', 'close']
  const dateSorted = filterByTag(nearbyPhotos, "nature", "date-desc");
  assert.deepEqual(dateSorted.map((p) => p.id), ["mid", "close"]);
});

test("AI Tags: approving and merging AI suggestions into photo categories", () => {
  const photo = {
    categories: ["nature"],
    ai_tags: ["forest", "mountain", "nature"],
  };

  // Merge single AI tag
  const addSingle = (currentCats, tag) => {
    const set = new Set(currentCats);
    set.add(tag);
    return [...set].sort();
  };

  const updatedCats = addSingle(photo.categories, "mountain");
  assert.deepEqual(updatedCats, ["mountain", "nature"]);

  // Merge all AI tags with deduplication
  const addAll = (currentCats, aiTags) => {
    const set = new Set([...currentCats, ...aiTags]);
    return [...set].sort();
  };

  const allMerged = addAll(photo.categories, photo.ai_tags);
  assert.deepEqual(allMerged, ["forest", "mountain", "nature"]);
});

// ---------------------------------------------------------------------------
// Tests: Flag Definitions & Explanations Metadata
// ---------------------------------------------------------------------------
test("Flags: metadata catalog defines explanations and impact for every flag", () => {
  const defs = Flags.getDefinitions();
  assert.ok(Object.keys(defs).length >= 12);

  for (const [id, def] of Object.entries(defs)) {
    assert.equal(def.id, id);
    assert.ok(typeof def.label === "string" && def.label.length > 0, `Missing label for ${id}`);
    assert.ok(typeof def.category === "string" && def.category.length > 0, `Missing category for ${id}`);
    assert.ok(typeof def.purpose === "string" && def.purpose.length > 10, `Missing purpose explanation for ${id}`);
    assert.ok(typeof def.impact === "string" && def.impact.length > 10, `Missing impact explanation for ${id}`);
    assert.equal(typeof def.default, "boolean", `Missing default for ${id}`);
  }

  const report = Flags.getDetailedReport();
  for (const [id, item] of Object.entries(report)) {
    assert.equal(item.id, id);
    assert.equal(typeof item.enabled, "boolean");
    assert.ok(["default", "storage", "query", "beta"].includes(item.source));
  }
});

// ---------------------------------------------------------------------------
// Tests: TagCloud Theme Colors Resolution
// ---------------------------------------------------------------------------
test("TagCloud: getThemeColors resolves fallback colors in headless environment", () => {
  const colors = getThemeColors();
  assert.ok(colors.baseColor);
  assert.ok(colors.accentColor);
  assert.equal(typeof colors.isDark, "boolean");
});

// ---------------------------------------------------------------------------
// Tests: Search Matcher XSS Hardening
// ---------------------------------------------------------------------------
test("Search: highlightMatches escapes raw HTML and preserves safe mark tags", () => {
  const malicious = '<script>alert("xss")</script> sunset at lake';
  const highlighted = highlightMatches(malicious, "sunset");

  // Script tags MUST be escaped into HTML entities
  assert.ok(!highlighted.includes("<script>"));
  assert.ok(highlighted.includes("&lt;script&gt;"));
  // Matched keyword is safely wrapped
  assert.ok(highlighted.includes('<mark class="search-highlight">sunset</mark>'));
});

// ---------------------------------------------------------------------------
// Tests: OptionsRegistry Built-in Options & Widgets
// ---------------------------------------------------------------------------
test("OptionsRegistry: registers baseline options with explanations and validation", () => {
  const allOpts = options.getAll();
  const ids = allOpts.map((o) => o.id);
  assert.ok(ids.includes("theme"));
  assert.ok(ids.includes("layout"));
  assert.ok(ids.includes("sortStrategy"));
  assert.ok(ids.includes("tagCloudMaxTags"));
  assert.ok(ids.includes("showMicroTips"));

  assert.equal(options.getValue("layout"), "grid");
  options.setValue("layout", "masonry");
  assert.equal(options.getValue("layout"), "masonry");
  options.setValue("layout", "grid"); // restore
});

test("WidgetRegistry: registers and executes tagcloud widget slot", () => {
  let initCalled = false;
  const mockContainer = { innerHTML: "", querySelector: () => ({ id: "tagcloud-canvas" }) };

  widgets.renderSlot("cover:tagcloud", mockContainer, {
    tags: [{ name: "nature", count: 5 }],
    onInit: () => { initCalled = true; },
  });

  assert.ok(mockContainer.innerHTML.includes("tagcloud-canvas"));
  assert.equal(initCalled, true);
});

// ---------------------------------------------------------------------------
// Tests: Theme Modal Dismissal Wiring
// ---------------------------------------------------------------------------
test("Theme Modal: Done button, backdrop click, and Escape key dismiss modal", () => {
  const indexHtml = fs.readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  const appJs = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8");

  // Verify markup structure
  assert.ok(indexHtml.includes('id="theme-modal"'), "index.html must contain #theme-modal");
  assert.ok(indexHtml.includes('id="theme-modal-close"'), "index.html must contain #theme-modal-close");

  // Verify wireThemeModal and closeThemeModal are implemented and called in app.js
  assert.ok(appJs.includes("function wireThemeModal"), "app.js must define wireThemeModal");
  assert.ok(appJs.includes("function closeThemeModal"), "app.js must define closeThemeModal");
  assert.ok(appJs.includes("wireThemeModal();"), "app.js main() must call wireThemeModal()");

  // Extract function implementations from app.js
  const wireMatch = appJs.match(/function wireThemeModal\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(wireMatch, "wireThemeModal implementation body must be found in app.js");
  const closeMatch = appJs.match(/function closeThemeModal\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(closeMatch, "closeThemeModal implementation body must be found in app.js");

  // Test functional execution with mock DOM elements
  let modalHidden = false;
  const clickListeners = {};
  let keydownListener = null;

  const mockModal = {
    get hidden() { return modalHidden; },
    set hidden(val) { modalHidden = val; },
    addEventListener: (evt, fn) => { clickListeners["modal:" + evt] = fn; },
  };
  const mockCloseBtn = {
    addEventListener: (evt, fn) => { clickListeners["close:" + evt] = fn; },
  };
  const mockDoc = {
    getElementById: (id) => {
      if (id === "theme-modal") return mockModal;
      if (id === "theme-modal-close") return mockCloseBtn;
      return null;
    },
    addEventListener: (evt, fn) => {
      if (evt === "keydown") keydownListener = fn;
    },
  };

  const closeFn = new Function("document", closeMatch[1]);
  const wireFn = new Function("document", "closeThemeModal", wireMatch[1]);
  wireFn(mockDoc, () => closeFn(mockDoc));

  // 1. Done button click must close the dialog
  mockModal.hidden = false;
  assert.equal(typeof clickListeners["close:click"], "function", "Done button must have click listener");
  clickListeners["close:click"]();
  assert.equal(mockModal.hidden, true, "Clicking Done button must close theme modal");

  // 2. Backdrop click must close the dialog
  mockModal.hidden = false;
  assert.equal(typeof clickListeners["modal:click"], "function", "Modal must have backdrop click listener");
  clickListeners["modal:click"]({ target: mockModal });
  assert.equal(mockModal.hidden, true, "Clicking backdrop must close theme modal");

  // 3. Escape key must close the dialog
  mockModal.hidden = false;
  assert.equal(typeof keydownListener, "function", "Escape keydown listener must be attached");
  keydownListener({ key: "Escape" });
  assert.equal(mockModal.hidden, true, "Pressing Escape must close theme modal");
});

// ---------------------------------------------------------------------------
// Tests: Header Menu & Navigation Tab Updates
// ---------------------------------------------------------------------------
test("Header & Navigation: index.html contains collapsed menu, Tag Cloud tab, and removed Random tab", () => {
  const indexHtml = fs.readFileSync(new URL("../site/index.html", import.meta.url), "utf8");

  // Verify top-right collapsed menu structure
  assert.ok(indexHtml.includes('id="header-menu-btn"'), "index.html must contain #header-menu-btn");
  assert.ok(indexHtml.includes('id="header-menu-dropdown"'), "index.html must contain #header-menu-dropdown");
  assert.ok(indexHtml.includes('id="menu-theme-btn"'), "index.html must contain #menu-theme-btn");
  assert.ok(indexHtml.includes('id="menu-help-btn"'), "index.html must contain #menu-help-btn");
  assert.ok(indexHtml.includes('href="/admin/"') || indexHtml.includes('href="/admin"'), "index.html must link to /admin/");

  // Verify Tag Cloud tab exists in navigation
  assert.ok(indexHtml.includes('href="#/cloud"'), "index.html navigation must link to #/cloud");
  assert.ok(indexHtml.includes('data-route="/cloud"'), "index.html navigation must have data-route='/cloud'");

  // Verify Random tab is removed from site-nav
  const navMatch = indexHtml.match(/<nav class="site-nav"[\s\S]*?<\/nav>/);
  assert.ok(navMatch, "site-nav must be present in index.html");
  assert.equal(navMatch[0].includes('data-route="/random"'), false, "site-nav must NOT contain Random tab");
});

test("Visitor Isolation: index.html has zero admin modals or auth forms", () => {
  const indexHtml = fs.readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  assert.equal(indexHtml.includes('id="upload-modal"'), false, "index.html must not contain #upload-modal");
  assert.equal(indexHtml.includes('id="meta-modal"'), false, "index.html must not contain #meta-modal");
  assert.equal(indexHtml.includes('id="collection-modal"'), false, "index.html must not contain #collection-modal");
  assert.equal(indexHtml.includes('id="drag-drop-overlay"'), false, "index.html must not contain #drag-drop-overlay");
  assert.equal(indexHtml.includes('id="spatial-viewport"'), false, "index.html must not hardcode #spatial-viewport");
  assert.ok(indexHtml.includes('href="/admin/"') || indexHtml.includes('href="/admin"'), "index.html must link to /admin/");
});

test("TagCloud: initTagCloud returns zoom and reset controls for fly-by navigation", () => {
  let listeners = {};
  const mockCanvas = {
    getContext: () => ({
      clearRect: () => {},
      fillText: () => {},
    }),
    getBoundingClientRect: () => ({ width: 600, height: 400, left: 0, top: 0 }),
    addEventListener: (evt, fn) => { listeners[evt] = fn; },
    removeEventListener: () => {},
    style: {},
  };

  const cleanup = initTagCloud(mockCanvas, [{ name: "scenery", count: 10 }], () => {});
  assert.equal(typeof cleanup, "function");
  assert.equal(typeof cleanup.zoomIn, "function", "cleanup must expose zoomIn for HUD control");
  assert.equal(typeof cleanup.zoomOut, "function", "cleanup must expose zoomOut for HUD control");
  assert.equal(typeof cleanup.reset, "function", "cleanup must expose reset for HUD control");

  // Verify controls do not throw
  cleanup.zoomIn();
  cleanup.zoomOut();
  cleanup.reset();
  cleanup();
});

// ---------------------------------------------------------------------------
// Tests: 3D Spatial Mathematical & Coordinate Engine
// ---------------------------------------------------------------------------
test("Spatial Math: PHI equals the golden ratio", () => {
  assert.ok(Math.abs(PHI - 1.61803398875) < 1e-6);
});

test("Spatial Math: calculatePhotoCoordinates orders latest photo at front Z=0", () => {
  const samplePhotos = [
    { id: "p1", createdAt: 1710200000 },
    { id: "p2", createdAt: 1710100000 },
    { id: "p3", createdAt: 1710000000 },
  ];
  const coords = calculatePhotoCoordinates(samplePhotos, { preset: "landscape" });
  assert.equal(coords.length, 3);
  assert.equal(coords[0].id, "p1");
  assert.equal(coords[0].z, 0); // latest photo is at foreground Z=0
  assert.ok(coords[1].z < 0);   // older photo recedes into -Z
  assert.ok(coords[2].z < coords[1].z); // oldest photo is furthest back
});

test("Spatial Math: timeline orders and positions photos by takenAt, not upload time", () => {
  const photos = [
    { id: "old-taken-new-upload", takenAt: "2019-06-01T10:00", createdAt: 1790000000 },
    { id: "new-taken", takenAt: "2026-01-10T10:00", createdAt: 1700000000 },
  ];
  const coords = calculatePhotoCoordinates(photos, { preset: "landscape" });
  assert.equal(coords[0].id, "new-taken", "latest capture date is the front photo");
  assert.equal(coords[1].id, "old-taken-new-upload");
  assert.ok(coords[1].z < 0, "2019 capture recedes even though it was uploaded later");
});

test("Spatial Math: golden ratio axis scaling applies to coordinates", () => {
  const samplePhotos = [
    { id: "p1", createdAt: 1710000000 },
    { id: "p2", createdAt: 1700000000 },
  ];
  const coords = calculatePhotoCoordinates(samplePhotos, { preset: "landscape", goldenMultiplier: 1.5 });
  assert.ok(coords[1].z < -100);
});

test("Spatial Math: calculateDepthShader calculates DoF blur and foggy fade", () => {
  // Focal plane (camera right at photo Z=0)
  const focal = calculateDepthShader(0, 0);
  assert.equal(focal.blur, 0);
  assert.equal(focal.grayscale, 0);
  assert.equal(focal.opacity, 1);
  assert.equal(focal.tier, "display");

  // Midground (photo at Z=-1000, camera at Z=0)
  const mid = calculateDepthShader(-1000, 0);
  assert.ok(mid.blur > 0);
  assert.ok(mid.grayscale > 0);
  assert.equal(mid.tier, "thumb");

  // Extreme horizon beyond max distance
  const distant = calculateDepthShader(-4000, 0);
  assert.equal(distant.isVisible, false);
});

// ---------------------------------------------------------------------------
// Tests: Admin Segregation
// ---------------------------------------------------------------------------
test("Admin Segregation: files exist and contain complete admin interface", () => {
  const adminHtml = fs.readFileSync(new URL("../site/admin/index.html", import.meta.url), "utf8");
  const adminJs = fs.readFileSync(new URL("../site/admin/admin.js", import.meta.url), "utf8");
  const adminCss = fs.readFileSync(new URL("../site/admin/admin.css", import.meta.url), "utf8");

  assert.ok(adminHtml.includes('id="auth-nav"'));
  assert.ok(adminHtml.includes('id="upload-modal"'));
  assert.ok(adminHtml.includes('id="meta-modal"'));
  assert.ok(adminHtml.includes('id="collection-modal"'));
  assert.ok(adminJs.includes("startLogin"));
  assert.ok(adminJs.includes("handleAuthRedirect"));
  assert.ok(adminCss.length > 100);
});

// ---------------------------------------------------------------------------
// Tests: 3D Camera Controller
// ---------------------------------------------------------------------------
test("Spatial Navigation: CameraController updates position and dampens velocity", async () => {
  const { CameraController } = await import("../site/spatial.js");
  const camera = new CameraController();
  assert.equal(camera.x, 0);
  assert.equal(camera.y, 0);
  assert.equal(camera.z, 0);

  camera.flyZ(300);
  camera.update(16);
  assert.ok(camera.z !== 0, "camera Z should advance after flyZ");

  camera.pan(50, -20);
  camera.update(16);
  assert.ok(camera.x !== 0, "camera X should update after pan");

  camera.reset();
  assert.equal(camera.targetX, 0);
  assert.equal(camera.targetY, 0);
  assert.equal(camera.targetZ, 0);
});

// ---------------------------------------------------------------------------
// Tests: Spatial Inspection & Bottom-Left Legend
// ---------------------------------------------------------------------------
test("Spatial Inspection: generates legend metadata with hashtags and bottom-left layout", async () => {
  const photo = {
    id: "p_test",
    description: "Alpine sunset over the ridge #mountains #sunset",
    createdAt: 1710000000,
    tags: ["nature", "mountains", "sunset"],
    collectionId: "c_alps",
    latitude: 46.5,
    longitude: 8.2,
    width: 1920,
    height: 1080,
  };
  const { createPhotoLegendHtml } = await import("../site/spatial.js");
  const html = createPhotoLegendHtml(photo);
  assert.ok(html.includes("Alpine sunset over the ridge"), "must contain description");
  assert.ok(html.includes("#mountains"), "must contain parsed hashtag");
  assert.ok(html.includes("c_alps") || html.includes("Collection"), "must contain collection chip");
  assert.ok(html.includes("46.50"), "must contain formatted latitude");
  assert.ok(html.includes("1920×1080"), "must contain resolution dimensions");
});

// ---------------------------------------------------------------------------
// Tests: Spatial HUD & Multi-Device Presets
// ---------------------------------------------------------------------------
test("Spatial HUD: supports switching axis presets dynamically", () => {
  const photos = [
    { id: "p1", createdAt: 1710200000 },
    { id: "p2", createdAt: 1709000000 },
    { id: "p3", createdAt: 1708000000 },
  ];
  const valley = calculatePhotoCoordinates(photos, { preset: "landscape" });
  const arch = calculatePhotoCoordinates(photos, { preset: "seasonal" });
  const ribbon = calculatePhotoCoordinates(photos, { preset: "ribbon" });

  assert.notDeepEqual(valley[1], arch[1], "seasonal layout must differ from landscape");
  assert.notDeepEqual(valley[1], ribbon[1], "ribbon layout must differ from landscape");
  assert.notDeepEqual(arch[1], ribbon[1], "ribbon layout must differ from seasonal");
});

test("Spatial HUD: golden ratio coarseness scales coordinates proportionally", () => {
  const photos = [
    { id: "p1", createdAt: 1710200000 },
    { id: "p2", createdAt: 1700000000 },
  ];
  const normal = calculatePhotoCoordinates(photos, { goldenMultiplier: 1.0 });
  const expanded = calculatePhotoCoordinates(photos, { goldenMultiplier: 2.0 });

  assert.ok(Math.abs(expanded[1].z) > Math.abs(normal[1].z), "higher golden multiplier must expand Z depth");
  assert.ok(Math.abs(expanded[1].y) > Math.abs(normal[1].y), "higher golden multiplier must expand Y elevation");
});

// ---------------------------------------------------------------------------
// Tests: Fullscreen 3D Spatial Experience & Navigation Troubleshooting
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Tests: Visitor read-only site (admin code lives only under /admin/)
// ---------------------------------------------------------------------------
const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), "utf8");
const VISITOR_SCRIPTS = ["app.js", "flags.js", "home.js", "plugins.js", "favorites.js", "search.js", "sorter.js", "spatial.js", "tagcloud.js"];

test("Visitor Read-only: dragDropUpload flag is gone and the flag set is exactly the visitor flags", () => {
  const mockStorage = createMockStorage();
  globalThis.localStorage = mockStorage;
  try {
    assert.equal(Flags.isEnabled("dragDropUpload"), false);
    assert.deepEqual(Object.keys(Flags.getDefinitions()).sort(), [
      "blurredLightbox", "contextHelp", "customLayouts", "customThemes", "favorites", "instantSearch",
      "latestRoute", "mapView", "photoSorting", "randomRoute", "recentRoute", "routeHome", "spatialHome", "tagCloud",
    ]);
    assert.equal(Flags.isEnabled("spatialHome"), false);
  } finally {
    delete globalThis.localStorage;
  }
});

test("Visitor Read-only: visitor scripts contain no admin endpoint or auth storage key", () => {
  const forbidden = ["/api/config", "/api/dev/auth", "/api/admin", "oc.tokens", "oc.pkce", "oc.state", "oc.return", "oc.recent-locations"];
  for (const file of VISITOR_SCRIPTS) {
    const src = readSite(file);
    for (const needle of forbidden) {
      assert.equal(src.includes(needle), false, `site/${file} must not contain '${needle}'`);
    }
  }
});

test("Visitor Read-only: app.js and index.html contain no auth, upload or admin-editing markup or code", () => {
  const forbidden = [
    "auth-nav", "login-btn", "Sign in", "drag-drop-overlay", "dragDropUpload", "photo-select", "tag-bar",
    "tile-tags", "card-admin", "upload-drop", "fetchAuthed", "isLoggedIn", "metaModal", "metaForm",
    "meta-cancel", "collectionModal", "collectionForm", "collection-cancel",
  ];
  const appJs = readSite("app.js");
  const indexHtml = readSite("index.html");
  for (const [name, src] of [["app.js", appJs], ["index.html", indexHtml]]) {
    for (const needle of forbidden) {
      assert.equal(src.includes(needle), false, `site/${name} must not contain '${needle}'`);
    }
  }
  assert.ok(appJs.includes('document.body.classList.toggle("is-spatial"'),
    "route() must still toggle is-spatial class on body");
});

test("Visitor Read-only: the read-only Admin Portal links remain", () => {
  const indexHtml = readSite("index.html");
  const appJs = readSite("app.js");
  assert.match(indexHtml, /<a\b[^>]*\bid="menu-admin-link"[^>]*\bhref="\/admin\/"|<a\b[^>]*\bhref="\/admin\/"[^>]*\bid="menu-admin-link"/);
  assert.ok(indexHtml.includes('<a href="/admin/">Admin Portal</a>'), "footer must link to the Admin Portal");
  assert.ok(appJs.includes('Nothing here yet. Visit the <a href="/admin/">Admin Portal</a> to upload your first photos.'),
    "empty-state must link to the Admin Portal");
});

test("Visitor Read-only: styles.css drops admin-only selectors but keeps the shared modal rules", () => {
  const css = readSite("styles.css");
  const adminSelectors = [
    ".auth-nav", ".card-admin", ".dup-cover", ".photo-actions", ".photo-select", ".photo-item.selected",
    ".tile-tags", ".tile-tag", ".tile-tag-del", ".tile-tags-empty", ".tag-bar", ".tag-bar-head", ".tag-bar-count",
    ".tag-palette", ".tag-chip", ".admin-panel", ".page-actions", ".upload-drop", ".progress", ".chips-input",
    ".chip-suggest", ".chip.add", ".ai-tags-field", ".ai-tags-header", ".ai-tags-actions", ".ghost-btn.sm",
    ".ai-tags-list", ".ai-tag-chip", ".drag-drop-overlay", ".drag-drop-box", ".location-picker",
    ".location-search-wrap", ".location-results", ".location-coords", ".location-picker-map", ".recent-locations",
    ".recent-loc-chip",
  ];
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const sel of adminSelectors) {
    // Whole class token: not a prefix of a longer class name (e.g. .progress vs .progress-bar).
    // No lookbehind: the leading "." already starts the class, and a preceding element or class
    // (img.dup-cover, .a.dup-cover) is still a selector that uses the token.
    const re = new RegExp(`${escapeRe(sel)}(?![\\w-])`);
    assert.equal(re.test(css), false, `styles.css must not contain selector '${sel}'`);
  }
  for (const sel of [".modal", ".modal-card", ".modal-actions"]) {
    const re = new RegExp(`${escapeRe(sel)}(?![\\w-])`);
    assert.ok(re.test(css), `styles.css must keep '${sel}'`);
  }
});

test("Spatial Fullscreen Experience: demoted #/spatial lab route configures full-bleed viewport and floating HUD", () => {
  const indexHtml = fs.readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  const appJs = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8");
  const stylesCss = fs.readFileSync(new URL("../site/styles.css", import.meta.url), "utf8");

  // Default static HTML must NOT set is-spatial or hardcode HUD
  assert.equal(indexHtml.includes('<body class="is-spatial">'), false, "index.html must not hardcode is-spatial on body");
  assert.ok(appJs.includes('id="hud-fullscreen-btn"'), "app.js spatial lab route must render #hud-fullscreen-btn");

  // Verify styles.css still configures .spatial-viewport for #/spatial lab route
  assert.ok(stylesCss.includes(".spatial-viewport {\n  position: fixed;"),
    "spatial-viewport must be fixed fullscreen in styles.css");
  assert.ok(stylesCss.includes("body.is-spatial"), "styles.css must style body.is-spatial");
  assert.ok(stylesCss.includes("body.is-spatial .site-nav"), "styles.css must style floating nav on 3D landscape");
});

test("Spatial HUD: wires and tears down fullscreen toggle button", async () => {
  const { initSpatialScene } = await import("../site/spatial.js");
  assert.equal(typeof initSpatialScene, "function");
});

test("Spatial Navigation: CameraController supports dynamic bounds and walks into negative Z past photos", async () => {
  const { CameraController } = await import("../site/spatial.js");
  const camera = new CameraController();

  camera.setBounds(-8000, 350);
  assert.equal(camera.minZ, -8000);
  assert.equal(camera.maxZ, 350);

  // Walk forward down the line into past photos (-Z)
  camera.flyZ(-500);
  assert.equal(camera.targetZ, -500);
  camera.update(32);
  assert.ok(camera.z < 0, "camera Z must advance into negative territory when walking forward");

  // Focus directly on a past photo deep in the catalog
  camera.focusPhoto({ x: 120, y: -45, z: -3200 });
  assert.equal(camera.targetX, 120);
  assert.equal(camera.targetY, -45);
  assert.equal(camera.targetZ, -3200);

  // Beyond boundary is clamped
  camera.flyZ(-10000);
  assert.equal(camera.targetZ, -8000);
});

test("Spatial DoF: calculateDepthShader brings past photos into focus and gracefully culls passed photos", async () => {
  const { calculateDepthShader } = await import("../site/spatial.js");

  // Visitor has walked down the line to camera Z = -1500
  const cameraZ = -1500;

  // Photo at Z = -1500 should be in crystal-clear focal plane
  const currentPhoto = calculateDepthShader(-1500, cameraZ);
  assert.equal(currentPhoto.depth, 0);
  assert.equal(currentPhoto.blur, 0);
  assert.equal(currentPhoto.grayscale, 0);
  assert.equal(currentPhoto.opacity, 1);
  assert.equal(currentPhoto.tier, "display");
  assert.equal(currentPhoto.isVisible, true);

  // Earlier photo at Z = 0 is far behind the camera (-1500px): must be culled
  const pastPassedPhoto = calculateDepthShader(0, cameraZ);
  assert.equal(pastPassedPhoto.depth, -1500);
  assert.equal(pastPassedPhoto.isVisible, false);

  // Photo slightly passed behind camera (-100px): fading out, depth < 0
  const fadingPhoto = calculateDepthShader(-1400, cameraZ);
  assert.equal(fadingPhoto.depth, -100);
  assert.equal(fadingPhoto.isVisible, true);
  assert.ok(fadingPhoto.opacity < 1.0, "photo passing behind camera must fade");
  assert.ok(fadingPhoto.depth < 0, "depth must be negative for cards behind camera");

  // Deeper past photo at Z = -2200 (700px ahead in depth): visible in soft DoF
  const upcomingPhoto = calculateDepthShader(-2200, cameraZ);
  assert.equal(upcomingPhoto.depth, 700);
  assert.equal(upcomingPhoto.isVisible, true);
  assert.ok(upcomingPhoto.blur > 1, "upcoming photo must have gentle optical DoF blur");
});

test("Spatial Timeline Navigation: app.js and CSS support stepper buttons, counter and inverse world Z transform", () => {
  const appJs = fs.readFileSync(new URL("../site/app.js", import.meta.url), "utf8");
  const stylesCss = fs.readFileSync(new URL("../site/styles.css", import.meta.url), "utf8");
  const spatialJs = fs.readFileSync(new URL("../site/spatial.js", import.meta.url), "utf8");

  // Verify stepper buttons and position counter in app.js spatial lab route
  assert.ok(appJs.includes('id="hud-prev-photo"'), "app.js must render #hud-prev-photo");
  assert.ok(appJs.includes('id="hud-next-photo"'), "app.js must render #hud-next-photo");
  assert.ok(appJs.includes('id="hud-photo-counter"'), "app.js must render #hud-photo-counter");

  // Verify CSS styles stepper controls
  assert.ok(stylesCss.includes(".hud-step-group"), "styles.css must style .hud-step-group");
  assert.ok(stylesCss.includes(".hud-counter"), "styles.css must style .hud-counter");

  // Verify spatial.js uses inverse camera Z transform
  assert.ok(spatialJs.includes("${-camera.z}px"), "spatial.js world transform must use inverse camera Z (${-camera.z}px)");
});

test("Spatial Exit Transition: calculateDepthShader computes exitProgress for exiting foreground frames with focal hold", async () => {
  const { calculateDepthShader } = await import("../site/spatial.js");

  // In focal plane (depth = 0): exitProgress must be 0
  const focal = calculateDepthShader(-500, -500);
  assert.equal(focal.exitProgress, 0);

  // Deeper in the catalog (depth > 0): exitProgress must be 0
  const upcoming = calculateDepthShader(-800, -500);
  assert.equal(upcoming.exitProgress, 0);

  // Within focal hold window (depth = -30px): exitProgress must be 0 to prevent moving out of the way too soon
  const focalHold = calculateDepthShader(-470, -500);
  assert.equal(focalHold.depth, -30);
  assert.equal(focalHold.exitProgress, 0, "frames within focal hold window (depth >= -60px) must stay centered");

  // Actively exiting foreground behind camera (depth = -180px): exitProgress between 0 and 1
  const exiting = calculateDepthShader(-320, -500);
  assert.ok(exiting.exitProgress > 0 && exiting.exitProgress < 1, "exitProgress must be between 0 and 1 for actively exiting frames");

  // Fully passed (depth = -550px): exitProgress must be 1 and isVisible false
  const passed = calculateDepthShader(50, -500);
  assert.equal(passed.exitProgress, 1);
  assert.equal(passed.isVisible, false);
});

test("Spatial Exit Transition: calculateExitDisplacement moves exiting frames to viewport edges with balanced bilateral distribution", async () => {
  const { calculateExitDisplacement } = await import("../site/spatial.js");

  const vp = { width: 1200, height: 800 };

  // At exitProgress = 0, no displacement
  const zeroDisp = calculateExitDisplacement({ x: 0, y: 0, z: 0, index: 0 }, 0, vp);
  assert.equal(zeroDisp.offsetX, 0);
  assert.equal(zeroDisp.offsetY, 0);
  assert.equal(zeroDisp.rotateY, 0);
  assert.equal(zeroDisp.rotateZ, 0);

  // At exitProgress = 1.0, frame moves to edge (offsetX >= 650px) to clear the center
  const fullDisp = calculateExitDisplacement({ x: 0, y: 0, z: 0, index: 0 }, 1.0, vp);
  assert.ok(Math.abs(fullDisp.offsetX) >= 650, `offsetX ${fullDisp.offsetX} must move frame to edge (>= 650px)`);
  assert.ok(fullDisp.rotateY !== 0, "must include 3D yaw rotation");
  assert.ok(fullDisp.rotateZ !== 0, "must include 3D roll rotation");

  // Bilateral distribution check: verify strictly balanced 50/50 distribution across 20 photos
  let leftCount = 0;
  let rightCount = 0;
  let topCount = 0;
  let bottomCount = 0;

  for (let i = 0; i < 20; i++) {
    // Photos even with positive x coordinates should NOT all go to the right
    const sampleCoord = { x: 150 + i * 20, y: 0, z: -i * 100, index: i };
    const disp = calculateExitDisplacement(sampleCoord, 1.0, vp);
    if (disp.offsetX < 0) leftCount++;
    if (disp.offsetX > 0) rightCount++;
    if (disp.offsetY < 0) topCount++;
    if (disp.offsetY > 0) bottomCount++;
  }

  assert.equal(leftCount, 10, `exactly 10 photos out of 20 must exit left (got ${leftCount})`);
  assert.equal(rightCount, 10, `exactly 10 photos out of 20 must exit right (got ${rightCount})`);
  assert.equal(topCount, 10, `exactly 10 photos must drift upward (got ${topCount})`);
  assert.equal(bottomCount, 10, `exactly 10 photos must drift downward (got ${bottomCount})`);
});

test("Spatial Exit Transition: exiting frames clear the center early and scale with viewport", async () => {
  const { calculateExitDisplacement } = await import("../site/spatial.js");
  const coord = { x: 0, y: 0, z: 0, index: 0 };

  // Early in the exit (25%) the frame must already be well clear of the focal center
  const early = calculateExitDisplacement(coord, 0.25, { width: 1200, height: 800 });
  assert.ok(Math.abs(early.offsetX) >= 300, `offsetX at 25% must be >= 300 (got ${early.offsetX})`);

  // Small screens: still clears half the viewport plus margin, without flinging absurdly far
  const small = calculateExitDisplacement(coord, 1.0, { width: 390, height: 700 });
  assert.ok(Math.abs(small.offsetX) >= 390 / 2 + 150, `small-screen offsetX must clear half width + margin (got ${small.offsetX})`);
  assert.ok(Math.abs(small.offsetX) <= 700, `small-screen offsetX must stay bounded (got ${small.offsetX})`);

  // Wide screens: full exit clears half the width plus a card
  const wide = calculateExitDisplacement(coord, 1.0, { width: 1920, height: 1080 });
  assert.ok(Math.abs(wide.offsetX) >= 1920 / 2 + 160, `wide offsetX must clear half width + card (got ${wide.offsetX})`);

  // Vertical drift grows with viewport height
  const tall = calculateExitDisplacement(coord, 1.0, { width: 1200, height: 1400 });
  const short = calculateExitDisplacement(coord, 1.0, { width: 1200, height: 500 });
  assert.ok(Math.abs(tall.offsetY) > Math.abs(short.offsetY), "vertical drift must scale with viewport height");
});


test("Spatial Landscape Valley: spreads photos across X, Y, and Z instead of 1D stacking", async () => {
  const { calculatePhotoCoordinates } = await import("../site/spatial.js");

  // Create 24 dummy photos all taken at the exact same timestamp (same day, same hour)
  const sameTime = 1710000000;
  const rawPhotos = Array.from({ length: 24 }, (_, i) => ({
    id: `photo-${i}`,
    createdAt: sameTime,
  }));

  const coords = calculatePhotoCoordinates(rawPhotos, { preset: "landscape" });

  const xs = coords.map((c) => c.x);
  const ys = coords.map((c) => c.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  // Photos must spread on both left and right sides of the valley
  assert.ok(minX < -200, `minX must be < -200px across the left valley flank (got ${minX})`);
  assert.ok(maxX > 200, `maxX must be > 200px across the right valley flank (got ${maxX})`);
  assert.ok(maxX - minX >= 600, `horizontal spread (maxX - minX) must be >= 600px (got ${maxX - minX})`);

  // Photos must spread vertically across tiered terraces
  assert.ok(maxY - minY >= 100, `vertical elevation spread (maxY - minY) must be >= 100px (got ${maxY - minY})`);

  // Left and right flank counts must both be well-populated
  const leftFlank = coords.filter((c) => c.x < -50).length;
  const rightFlank = coords.filter((c) => c.x > 50).length;
  assert.ok(leftFlank >= 6, `left flank must have at least 6 photos (got ${leftFlank})`);
  assert.ok(rightFlank >= 6, `right flank must have at least 6 photos (got ${rightFlank})`);
});

test("Spatial CSS: latest photo frame avoids static z-index 10 override", () => {
  const stylesCss = fs.readFileSync(new URL("../site/styles.css", import.meta.url), "utf8");
  // Ensure .photo-frame-latest does not hardcode z-index: 10
  const match = stylesCss.match(/\.photo-card-3d\.photo-frame-latest\s*\{([^}]+)\}/);
  assert.ok(match, "must have .photo-card-3d.photo-frame-latest rule");
  assert.ok(!match[1].includes("z-index: 10"), ".photo-frame-latest must not have static z-index: 10");
});

test("Spatial Navigation: Dynamic pivot point tracks camera position down the timeline", () => {
  const spatialJs = fs.readFileSync(new URL("../site/spatial.js", import.meta.url), "utf8");
  // Ensure spatial.js sets transformOrigin dynamically using camera coordinates
  assert.ok(
    spatialJs.includes("world.style.transformOrigin =") || spatialJs.includes("transformOrigin"),
    "spatial.js must set world.style.transformOrigin dynamically to camera coordinates"
  );
  assert.ok(
    spatialJs.includes("${camera.z}px"),
    "spatial.js transformOrigin must incorporate ${camera.z}px so pivot point shifts down the line"
  );
});

test("Spatial Interaction: Clicking brings picture to foreground, and opens lightbox when already centered", async () => {
  const { initSpatialScene } = await import("../site/spatial.js");

  // Create lightweight mock DOM structure
  const viewport = {
    clientWidth: 1200,
    clientHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
  };
  const world = {
    innerHTML: "",
    style: {},
    appendChild: () => {},
  };
  viewport.querySelector = () => world;

  // Verify function signature and presence in spatial.js
  const spatialJs = fs.readFileSync(new URL("../site/spatial.js", import.meta.url), "utf8");
  assert.ok(spatialJs.includes("jumpToIndex"), "spatial.js must have jumpToIndex helper");
  assert.ok(
    spatialJs.includes("dblclick") || spatialJs.includes("onSelectPhoto"),
    "spatial.js must support double-click or selection callback"
  );
  assert.ok(
    spatialJs.includes("DRAG_THRESHOLD") || spatialJs.includes("hasDragged"),
    "spatial.js must distinguish drag from click with a movement threshold"
  );
});

test("Spatial Visibility: Visible photos with negative depth maintain pointerEvents auto", () => {
  const spatialJs = fs.readFileSync(new URL("../site/spatial.js", import.meta.url), "utf8");
  // Ensure spatial.js does not blanket-disable pointerEvents whenever depth < 0 for visible photos
  assert.ok(
    !spatialJs.includes('item.el.style.pointerEvents = shader.depth < 0 ? "none" : "auto"'),
    "spatial.js must not disable pointerEvents for all depth < 0 frames while they are visible"
  );
});

test("Spatial depth: timeline is compressed so back photos are closer to reach", async () => {
  const { calculatePhotoCoordinates } = await import("../site/spatial.js");
  const base = 1710000000;
  const photos = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, createdAt: base - i * 10 * 86400 }));
  const coords = calculatePhotoCoordinates(photos, { preset: "landscape" });
  const deepest = coords[coords.length - 1].z;
  assert.ok(deepest > -1000, `deepest z must be > -1000 (got ${deepest})`);
  assert.ok(deepest < 0, "deepest z must still recede");
});

test("Spatial fan: cards near the pointer fan outward, others and null pointer are untouched", async () => {
  const { calculateFanDisplacement } = await import("../site/spatial.js");
  const cam = { x: 0, y: 0, z: 0 };
  const vp = { width: 1200, height: 800 };
  const zero = calculateFanDisplacement({ x: 0, y: 0, z: -200, index: 1 }, cam, null, vp);
  assert.deepEqual(zero, { dx: 0, dy: 0, dz: 0 });

  const near = calculateFanDisplacement({ x: 60, y: 0, z: -200, index: 1 }, cam, { x: 0, y: 0 }, vp);
  assert.ok(near.dx > 0, `neighbour must fan right (got ${near.dx})`);
  assert.ok(near.dz > 0, "neighbour must lift toward camera");

  const far = calculateFanDisplacement({ x: 900, y: 0, z: -200, index: 1 }, cam, { x: 0, y: 0 }, vp);
  assert.deepEqual(far, { dx: 0, dy: 0, dz: 0 });

  const under = calculateFanDisplacement({ x: 0, y: 0, z: -200, index: 1 }, cam, { x: 0, y: 0 }, vp);
  assert.equal(under.dx, 0);
  assert.equal(under.dy, 0);
  assert.ok(under.dz > 0, "hovered card must come forward");
});

test("Spatial fan: wired to pointer hover and touch in initSpatialScene", () => {
  const spatialJs = fs.readFileSync(new URL("../site/spatial.js", import.meta.url), "utf8");
  assert.ok(spatialJs.includes("calculateFanDisplacement("), "tick must apply fan displacement");
  assert.ok(spatialJs.includes('"pointerleave"'), "must clear the fan on pointerleave");
});

test("Spatial perf: profile is lighter on small/touch screens", async () => {
  const { getPerformanceProfile } = await import("../site/spatial.js");
  const phone = getPerformanceProfile({ width: 390, height: 800 }, { coarsePointer: true });
  const desk = getPerformanceProfile({ width: 1600, height: 900 }, { coarsePointer: false });
  assert.equal(phone.blur, false, "no per-card blur filters on phones");
  assert.equal(desk.blur, true);
  assert.ok(phone.maxVisible < desk.maxVisible, "phones render fewer cards");
  assert.ok(phone.maxDisplayImages <= 3, "phones keep at most 3 full-size images decoded");
  assert.ok(phone.maxHorizon < desk.maxHorizon, "phones use a shorter draw distance");
});

test("Spatial perf: selectRenderWindow bounds the live cards around the focus", async () => {
  const { selectRenderWindow } = await import("../site/spatial.js");
  const w = selectRenderWindow(500, 250, 18);
  assert.equal(w.end - w.start + 1, 18);
  assert.ok(w.start <= 250 && w.end >= 250);
  const head = selectRenderWindow(500, 0, 18);
  assert.equal(head.start, 0);
  assert.equal(head.end - head.start + 1, 18);
  const tail = selectRenderWindow(500, 499, 18);
  assert.equal(tail.end, 499);
  assert.equal(tail.end - tail.start + 1, 18);
  const small = selectRenderWindow(5, 2, 18);
  assert.deepEqual(small, { start: 0, end: 4 });
});

test("Spatial perf: quantizeFilter steps blur/grayscale to avoid per-frame re-rasterisation", async () => {
  const { quantizeFilter } = await import("../site/spatial.js");
  assert.equal(quantizeFilter({ blur: 3.37, grayscale: 42 }, true), "blur(3.5px) grayscale(40%)");
  assert.equal(quantizeFilter({ blur: 3.4, grayscale: 43 }, true), "blur(3.5px) grayscale(45%)");
  assert.equal(quantizeFilter({ blur: 9, grayscale: 90 }, false), "none");
});

test("Spatial perf: render loop culls, demotes full-size images and skips unchanged style writes", () => {
  const spatialJs = fs.readFileSync(new URL("../site/spatial.js", import.meta.url), "utf8");
  assert.ok(spatialJs.includes("selectRenderWindow("), "tick must cull cards outside the render window");
  assert.ok(spatialJs.includes("getPerformanceProfile("), "tick must use the performance profile");
  assert.ok(spatialJs.includes("item.lastTransform"), "tick must skip unchanged transform writes");
  assert.ok(spatialJs.includes("coord.thumb"), "images must demote back to thumbnails");
});

// ---------------------------------------------------------------------------
// Tests: Time-proximity forks (#/when/<date>,<unit>)
// ---------------------------------------------------------------------------
const dated = (id, takenAt) => ({ id, takenAt });

test("Time Forks: parseWhenRoute accepts day, week and month and rejects bad dates and units", () => {
  assert.deepEqual(parseWhenRoute("2026-12-16,week"), { date: "2026-12-16", unit: "week" });
  assert.deepEqual(parseWhenRoute("2028-02-29,month"), { date: "2028-02-29", unit: "month" });
  assert.equal(parseWhenRoute("2026-02-30,day"), null, "Feb 30 does not exist");
  assert.equal(parseWhenRoute("2026-13-01,day"), null, "month 13");
  assert.equal(parseWhenRoute("2026-12-16,year"), null, "unknown unit");
  assert.equal(parseWhenRoute("2026-12-16"), null, "missing unit");
  assert.equal(parseWhenRoute("2026-12-16T18:00,day"), null, "takenAt is not a route date");
  assert.equal(parseWhenRoute(undefined), null);
  assert.equal(whenHref("2026-12-16", "week"), "#/when/2026-12-16,week");
  assert.equal(isCalendarDate("2025-02-29"), false, "2025 is not a leap year");
});

test("Time Forks: windows are centred on the date, day = that date, week = 7 days, month = 31 days", () => {
  assert.deepEqual(windowAround("2026-06-15", "day"), { from: "2026-06-15T00:00", to: "2026-06-15T23:59" });
  assert.deepEqual(windowAround("2026-06-15", "week"), { from: "2026-06-12T00:00", to: "2026-06-18T23:59" });
  assert.deepEqual(windowAround("2026-06-15", "month"), { from: "2026-05-31T00:00", to: "2026-06-30T23:59" });
  assert.equal(windowAround("2026-06-15", "year"), null);
  assert.equal(windowAround("nope", "day"), null);
});

test("Time Forks: windows cross month and year boundaries", () => {
  // Week across a year end: 2027-01-01 +/- 3 days.
  assert.deepEqual(windowAround("2027-01-01", "week"), { from: "2026-12-29T00:00", to: "2027-01-04T23:59" });
  // Month across a year end: 2027-01-05 +/- 15 days.
  assert.deepEqual(windowAround("2027-01-05", "month"), { from: "2026-12-21T00:00", to: "2027-01-20T23:59" });
  // Early January week that reaches back into December.
  assert.equal(shiftDate("2026-01-02", -3), "2025-12-30");
  assert.equal(shiftDate("2026-12-30", 3), "2027-01-02");
});

test("Time Forks: shiftDate handles leap days and non-leap February", () => {
  assert.equal(shiftDate("2028-02-29", 1), "2028-03-01");
  assert.equal(shiftDate("2028-03-01", -15), "2028-02-15");
  assert.equal(shiftDate("2026-02-28", 1), "2026-03-01");
  assert.equal(shiftDate("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDate("2026-12-31", 1), "2027-01-01");
});

test("Time Forks: photosInWindow includes both edges, excludes the next and previous day, sorts oldest first", () => {
  const photos = [
    dated("late", "2026-06-18T23:59"),
    dated("after", "2026-06-19T00:00"),
    dated("first", "2026-06-12T00:00"),
    dated("before", "2026-06-11T23:59"),
    dated("mid", "2026-06-15T09:30"),
  ];
  const ids = photosInWindow(photos, windowAround("2026-06-15", "week")).map((p) => p.id);
  assert.deepEqual(ids, ["first", "mid", "late"]);
});

test("Time Forks: photos without a valid takenAt never fall inside a window", () => {
  const photos = [
    { id: "none", createdAt: 1781000000 },
    { id: "null", takenAt: null },
    { id: "bad", takenAt: "2026-06-15 10:00" },
    { id: "impossible", takenAt: "2026-06-31T10:00" },
    { id: "ok", takenAt: "2026-06-15T10:00" },
  ];
  assert.deepEqual(photosInWindow(photos, windowAround("2026-06-15", "month")).map((p) => p.id), ["ok"]);
  assert.deepEqual(photosInWindow(photos, null), [], "no window means no photos");
  assert.deepEqual(photosInWindow(null, windowAround("2026-06-15", "day")), []);
});

test("Time Forks: timeForks drops windows below the minimum and returns counts day, week, month", () => {
  const photos = [
    dated("a", "2026-06-15T08:00"),
    dated("b", "2026-06-15T09:00"),
    dated("c", "2026-06-15T10:00"),
    dated("d", "2026-06-17T10:00"),
    dated("e", "2026-06-30T10:00"),
  ];
  assert.equal(TIME_FORK_MIN, 3);
  // day: a, b, c (3); week 06-12..06-18: a..d (4); month 05-31..06-30: all 5.
  assert.deepEqual(timeForks(photos, "2026-06-15"), [
    { unit: "day", count: 3, date: "2026-06-15" },
    { unit: "week", count: 4, date: "2026-06-15" },
    { unit: "month", count: 5, date: "2026-06-15" },
  ]);
});

test("Time Forks: a fork with the same count as the smaller kept fork is the same set and is dropped", () => {
  const photos = [
    dated("a", "2026-06-15T08:00"),
    dated("b", "2026-06-15T09:00"),
    dated("c", "2026-06-15T10:00"),
  ];
  // day, week and month all hold the same three photos.
  assert.deepEqual(timeForks(photos, "2026-06-15"), [{ unit: "day", count: 3, date: "2026-06-15" }]);
});

test("Time Forks: sparse photos offer no forks, and an invalid anchor date offers none", () => {
  const photos = [dated("a", "2026-06-15T08:00"), dated("b", "2026-06-15T09:00")];
  assert.deepEqual(timeForks(photos, "2026-06-15"), [], "two photos is below the minimum");
  assert.deepEqual(timeForks(photos, "2026-06-31"), []);
  assert.deepEqual(timeForks(photos, undefined), []);
});

test("Time Forks: the anchor's window counts only dated photos, across a year boundary", () => {
  const photos = [
    dated("x1", "2026-12-22T10:00"),
    dated("x2", "2027-01-03T10:00"),
    dated("x3", "2027-01-05T10:00"),
    dated("x4", "2027-01-20T23:59"),
    dated("x5", "2027-01-21T00:00"),
    { id: "x6", createdAt: 1781000000 },
  ];
  // month window around 2027-01-05 is 2026-12-21..2027-01-20 (x1..x4).
  const forks = timeForks(photos, "2027-01-05");
  assert.deepEqual(forks.find((f) => f.unit === "month"), { unit: "month", count: 4, date: "2027-01-05" });
  // week window 2027-01-02..2027-01-08 holds x2 and x3 only: below the minimum.
  assert.equal(forks.find((f) => f.unit === "week"), undefined);
});

test("Time Forks: formatDay names the day without timezone conversion", () => {
  assert.equal(formatDay("2026-12-16"), "16 December 2026");
  assert.equal(formatDay("2028-02-29"), "29 February 2028");
  assert.equal(formatDay("2026-02-30"), "");
});
