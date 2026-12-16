// Unit tests for site/home.js and home-screen rebuild contracts (R1-R7, R11, R12)
// Run: node --test tests/test_home.js

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  HOME_PAGE_SIZE,
  escHome,
  foldHomeTag,
  filterHomePhotos,
  formatHomeSummary,
  buildHomeControlsHtml,
  buildHomeStreamHtml,
  getVisualTileOrder,
  findGridTarget,
  wireHomeGridKeyboard,
} from "../site/home.js";
import { Flags } from "../site/flags.js";
import { sortPhotos } from "../site/sorter.js";

const readSite = (name) => fs.readFileSync(new URL(`../site/${name}`, import.meta.url), "utf8");

function fakeTile(id, rect) {
  let focused = false;
  let scrolled = false;
  let scrollOpts = null;
  return {
    tagName: "DIV",
    dataset: { id },
    classList: { contains: (c) => c === "photo-item" },
    getBoundingClientRect: () => ({
      left: rect.left,
      top: rect.top,
      right: rect.right ?? rect.left + rect.width,
      bottom: rect.bottom ?? rect.top + rect.height,
      width: rect.width ?? (rect.right - rect.left),
      height: rect.height ?? (rect.bottom - rect.top),
    }),
    focus() { focused = true; },
    scrollIntoView(opts) { scrolled = true; scrollOpts = opts; },
    get focused() { return focused; },
    get scrolled() { return scrolled; },
    get scrollOpts() { return scrollOpts; },
    reset() { focused = false; scrolled = false; scrollOpts = null; },
  };
}

function makeFakeDoc() {
  const listeners = {};
  return {
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) {
      listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
    },
    dispatch(type, event) {
      for (const fn of (listeners[type] || []).slice()) fn(event);
    },
    count(type) { return (listeners[type] || []).length; },
  };
}

// ---------------------------------------------------------------------------
// R1 & R11: Static shell, nav label, spatialHome flag demotion
// ---------------------------------------------------------------------------
test("R1: index.html uses plain <body>, Home nav label, loading state, and omits spatial markup", () => {
  const html = readSite("index.html");
  assert.match(html, /<body>/);
  assert.equal(html.includes('<body class="is-spatial">'), false);
  assert.equal(html.includes('id="spatial-viewport"'), false);
  assert.equal(html.includes('id="spatial-hud"'), false);
  assert.match(html, /<a href="#\/" data-route="\/">Home<\/a>/);
  assert.ok(html.includes('<a href="#/" data-route="/">Home</a>\n      <a href="#/stream" data-route="/stream">Stream</a>'));
  assert.ok(html.includes('<section class="loading"><p>Loading photos…</p></section>'));
  assert.ok(html.includes('<a href="/admin/">Admin Portal</a>'));
  assert.ok(html.includes('id="menu-admin-link"'));
});

test("R11: spatialHome flag defaults to false and app.js gates #/spatial behind it", () => {
  assert.equal(Flags.getDefinitions().spatialHome?.default, false);
  assert.equal(Flags.getDefinitions().spatialHome?.label, "3D Spatial Lab Route");
  const appJs = readSite("app.js");
  assert.ok(appJs.includes('hash === "/spatial" && Flags.isEnabled("spatialHome")'));
  assert.ok(appJs.includes("return renderSpatial();"));
  assert.ok(appJs.includes("return renderHome();"));
  assert.ok(appJs.includes('if (hash === "/stream") return renderHome("/stream");'));
});

// ---------------------------------------------------------------------------
// R2: Pure chronological stream, 24-tile pagination, sorting, XSS escaping
// ---------------------------------------------------------------------------
test("R2: HOME_PAGE_SIZE is 24 and buildHomeStreamHtml paginates with exact remaining count", () => {
  assert.equal(HOME_PAGE_SIZE, 24);
  const photos = Array.from({ length: 30 }, (_, i) => ({
    id: `p${i + 1}`,
    ready: true,
    createdAt: 1700000000 - i * 100,
    filename: `img_${i + 1}.jpg`,
    description: i === 0 ? '<img src=x onerror=alert(1)>' : "",
  }));

  const sorted = sortPhotos(photos, "date-desc");
  const page1 = sorted.slice(0, HOME_PAGE_SIZE);
  const html1 = buildHomeStreamHtml({
    visiblePhotos: page1,
    totalMatched: sorted.length,
    layout: "grid",
    renderTile: (p, i) => `<div class="photo-item" tabindex="0" data-id="${escHome(p.id)}" data-index="${i}"><div class="photo-caption">${escHome(p.description)}</div></div>`,
  });

  assert.equal(html1.includes("home-hero"), false);
  assert.equal((html1.match(/class="photo-item"/g) || []).length, 24);
  assert.ok(html1.includes('id="home-stream-more">Show more photos (6 remaining)</button>'));
  assert.ok(html1.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.equal(html1.includes("<img src=x"), false);

  const htmlAll = buildHomeStreamHtml({
    visiblePhotos: sorted,
    totalMatched: sorted.length,
    layout: "masonry",
    renderTile: (p, i) => `<div class="photo-item" tabindex="0" data-id="${escHome(p.id)}" data-index="${i}"></div>`,
  });
  assert.equal((htmlAll.match(/class="photo-item"/g) || []).length, 30);
  assert.equal(htmlAll.includes("home-stream-more"), false);
  assert.ok(htmlAll.includes('class="photo-grid photo-grid-masonry"'));
});

test("R2: sortPhotos name-asc produces exact literal filename ordering", () => {
  const photos = [
    { id: "p1", filename: "zeta.jpg", ready: true },
    { id: "p2", filename: "alpha.jpg", ready: true },
    { id: "p3", filename: "mid.jpg", ready: true },
  ];
  assert.deepEqual(sortPhotos(photos, "name-asc").map((p) => p.id), ["p2", "p3", "p1"]);
});

// ---------------------------------------------------------------------------
// R3: #home-controls summary, logical-AND filtering, accent folding, catalog fallback
// ---------------------------------------------------------------------------
test("R3: formatHomeSummary handles catalog totals, singular/plural, filtered counts, and missing catalog", () => {
  assert.equal(
    formatHomeSummary({
      totalPhotos: 10,
      matchedPhotos: 10,
      isFiltered: false,
      catalog: { totals: { photos: 10, collections: 2, tags: 3 } },
    }),
    "10 photos · 2 collections · 3 tags"
  );
  assert.equal(
    formatHomeSummary({
      totalPhotos: 1,
      matchedPhotos: 1,
      isFiltered: false,
      catalog: { totals: { photos: 1, collections: 1, tags: 1 } },
    }),
    "1 photo · 1 collection · 1 tag"
  );
  assert.equal(
    formatHomeSummary({ totalPhotos: 3, matchedPhotos: 1, isFiltered: true, catalog: {} }),
    "1 of 3 photos"
  );
  assert.equal(
    formatHomeSummary({ totalPhotos: 5, matchedPhotos: 5, isFiltered: false, catalog: null }),
    "5 photos"
  );
});

test("R3: filterHomePhotos applies logical AND and NFKD case/accent-folded tag matching", () => {
  assert.equal(foldHomeTag("Café"), "cafe");
  const photos = [
    { id: "p1", ready: true, collectionId: "c1", tags: ["Café"] },
    { id: "p2", ready: true, collectionId: "c1", tags: ["street"] },
    { id: "p3", ready: true, collectionId: "c2", tags: ["Café"] },
    { id: "p4", ready: false, collectionId: "c1", tags: ["Café"] },
  ];

  const matched = filterHomePhotos(photos, { collectionId: "c1", tag: "cafe" });
  assert.deepEqual(matched.map((p) => p.id), ["p1"]);

  const zero = filterHomePhotos(photos, { collectionId: "c2", tag: "street" });
  assert.deepEqual(zero, []);
  const emptyHtml = buildHomeStreamHtml({ visiblePhotos: [], totalMatched: 0, renderTile: () => "" });
  assert.equal(emptyHtml, '<div class="home-filter-empty"><p>No photos match the selected filters.</p></div>');
});

test("R3: buildHomeControlsHtml hides hidden tags, escapes titles, and omits selects when catalog fails", () => {
  const html = buildHomeControlsHtml({
    totalPhotos: 10,
    matchedPhotos: 10,
    isFiltered: false,
    catalog: {
      collections: [
        { id: "c1", title: "Alpine Journal", count: 4 },
        { id: "c2", title: 'City <Nights>', count: 6 },
      ],
      tags: [
        { name: "alps", count: 4 },
        { name: "street", count: 6 },
        { name: "private", count: 1, hidden: true },
      ],
      totals: { photos: 10, collections: 2, tags: 3 },
    },
  });

  assert.ok(html.includes('id="home-summary"'));
  assert.ok(html.includes("10 photos · 2 collections · 3 tags"));
  assert.ok(html.includes('<option value="">All collections</option>'));
  assert.ok(html.includes("Alpine Journal (4)"));
  assert.ok(html.includes("City &lt;Nights&gt; (6)"));
  assert.ok(html.includes('<option value="">All tags</option>'));
  assert.ok(html.includes("#alps (4)"));
  assert.ok(html.includes("#street (6)"));
  assert.equal(html.includes("#private"), false);
  assert.match(html, /<button type="button" id="home-filter-clear" hidden>Clear filters<\/button>/);

  const fallbackHtml = buildHomeControlsHtml({ totalPhotos: 5, matchedPhotos: 5, isFiltered: false, catalog: null });
  assert.ok(fallbackHtml.includes("5 photos"));
  assert.equal(fallbackHtml.includes("home-filter-collection"), false);
  assert.equal(fallbackHtml.includes("home-filter-tag"), false);

  // Recent merged into the stream: an "Added" filter, present with or without a catalog
  assert.ok(html.includes('<option value="" selected>Added any time</option>'));
  assert.ok(fallbackHtml.includes('id="home-filter-added"'));
  const weekHtml = buildHomeControlsHtml({ totalPhotos: 5, matchedPhotos: 2, isFiltered: true, selectedAdded: "week" });
  assert.ok(weekHtml.includes('<option value="week" selected>Added in the past 7 days</option>'));
  assert.equal(weekHtml.includes('<option value="" selected>'), false);
});

// ---------------------------------------------------------------------------
// R4: 2D keyboard navigation (grid, mixed-height masonry, headless, guard rails)
// ---------------------------------------------------------------------------
test("R4: ArrowRight and ArrowLeft step across visual tile order and clamp at boundaries", () => {
  const tiles = [
    fakeTile("t0", { left: 0, top: 0, width: 200, height: 200 }),
    fakeTile("t1", { left: 220, top: 0, width: 200, height: 200 }),
    fakeTile("t2", { left: 440, top: 0, width: 200, height: 200 }),
  ];
  assert.equal(findGridTarget(tiles, tiles[0], "ArrowRight"), tiles[1]);
  assert.equal(findGridTarget(tiles, tiles[0], "ArrowLeft"), tiles[0]);
  assert.equal(findGridTarget(tiles, tiles[2], "ArrowRight"), tiles[2]);
  assert.equal(findGridTarget(tiles, tiles[2], "ArrowLeft"), tiles[1]);
});

test("R4: ArrowDown and ArrowUp move vertically in a 3-column uniform grid", () => {
  const t0 = fakeTile("t0", { left: 0, top: 0, width: 200, height: 200 });
  const t1 = fakeTile("t1", { left: 200, top: 0, width: 200, height: 200 });
  const t2 = fakeTile("t2", { left: 400, top: 0, width: 200, height: 200 });
  const t3 = fakeTile("t3", { left: 0, top: 220, width: 200, height: 200 });
  const t4 = fakeTile("t4", { left: 200, top: 220, width: 200, height: 200 });
  const t5 = fakeTile("t5", { left: 400, top: 220, width: 200, height: 200 });
  const ordered = getVisualTileOrder([t3, t1, t5, t0, t4, t2]);
  assert.deepEqual(ordered.map((t) => t.dataset.id), ["t0", "t1", "t2", "t3", "t4", "t5"]);

  assert.equal(findGridTarget(ordered, t1, "ArrowDown"), t4);
  assert.equal(findGridTarget(ordered, t4, "ArrowUp"), t1);
  assert.equal(findGridTarget(ordered, t4, "ArrowDown"), t4);
  assert.equal(findGridTarget(ordered, t1, "ArrowUp"), t1);
});

test("R4: ArrowDown and ArrowUp stay in column across mixed-height masonry (never jump sideways)", () => {
  const tA = fakeTile("tA", { left: 0, right: 200, top: 0, bottom: 400 });
  const tB = fakeTile("tB", { left: 0, right: 200, top: 416, bottom: 600 });
  const tC = fakeTile("tC", { left: 216, right: 416, top: 0, bottom: 180 });
  const tD = fakeTile("tD", { left: 216, right: 416, top: 196, bottom: 380 });
  const ordered = getVisualTileOrder([tA, tB, tC, tD]);

  assert.equal(findGridTarget(ordered, tA, "ArrowDown"), tB);
  assert.equal(findGridTarget(ordered, tB, "ArrowUp"), tA);
  assert.equal(findGridTarget(ordered, tC, "ArrowDown"), tD);
  assert.equal(findGridTarget(ordered, tD, "ArrowUp"), tC);
});

test("R4: headless zero-rect DOM falls back to visual-index +/- 1 clamped", () => {
  const z = { left: 0, top: 0, width: 0, height: 0 };
  const tiles = [fakeTile("p1", z), fakeTile("p2", z), fakeTile("p3", z)];
  assert.equal(findGridTarget(tiles, tiles[0], "ArrowDown"), tiles[1]);
  assert.equal(findGridTarget(tiles, tiles[2], "ArrowDown"), tiles[2]);
  assert.equal(findGridTarget(tiles, tiles[1], "ArrowUp"), tiles[0]);
  assert.equal(findGridTarget(tiles, tiles[0], "ArrowUp"), tiles[0]);
});

test("R4: wireHomeGridKeyboard fires only on .photo-item itself and respects all guard rails", () => {
  const t0 = fakeTile("p1", { left: 0, top: 0, width: 200, height: 200 });
  const t1 = fakeTile("p2", { left: 220, top: 0, width: 200, height: 200 });
  const favBtn = { tagName: "BUTTON", classList: { contains: (c) => c === "photo-fav" } };
  const tagLink = { tagName: "A", classList: { contains: (c) => c === "tag-link" } };
  const selectEl = { tagName: "SELECT", classList: { contains: () => false } };
  const bodyEl = { tagName: "BODY", classList: { contains: () => false } };

  const container = {
    contains: (el) => el === t0 || el === t1 || el === favBtn || el === tagLink,
    querySelectorAll: () => [t0, t1],
  };
  const doc = makeFakeDoc();
  let overlayOpen = false;
  const opened = [];

  const cleanup = wireHomeGridKeyboard({
    container,
    targetDoc: doc,
    isOverlayOpen: () => overlayOpen,
    onOpenTile: (tile) => opened.push(tile.dataset.id),
  });

  // ArrowRight on .photo-item moves focus and scrolls into view
  let prevented = false;
  doc.dispatch("keydown", { key: "ArrowRight", target: t0, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(t1.focused, true);
  assert.equal(t1.scrolled, true);
  assert.deepEqual(t1.scrollOpts, { block: "nearest", inline: "nearest" });

  // Space on .photo-item opens lightbox
  prevented = false;
  doc.dispatch("keydown", { key: " ", target: t1, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(opened, ["p2"]);

  // Space on child button.photo-fav does NOT trigger grid handler
  prevented = false;
  doc.dispatch("keydown", { key: " ", target: favBtn, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  assert.deepEqual(opened, ["p2"]);

  // Enter on child a.tag-link does NOT trigger grid handler
  prevented = false;
  doc.dispatch("keydown", { key: "Enter", target: tagLink, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);

  // ArrowDown on <select> or document.body does NOT preventDefault
  prevented = false;
  doc.dispatch("keydown", { key: "ArrowDown", target: selectEl, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  doc.dispatch("keydown", { key: "ArrowDown", target: bodyEl, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);

  // While overlay is open, .photo-item arrow key is ignored
  overlayOpen = true;
  t1.reset();
  prevented = false;
  doc.dispatch("keydown", { key: "ArrowRight", target: t0, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(t1.focused, false);

  // Teardown removes listener
  cleanup();
  assert.equal(doc.count("keydown"), 0);
});

// ---------------------------------------------------------------------------
// R5, R6, R7, R12: Error retry, dark-OS CSS cascade fix, and Help modal Escape
// ---------------------------------------------------------------------------
test("R7: styles.css fixes prefers-color-scheme: dark selector and defines all 6 theme --bg tokens", () => {
  const css = readSite("styles.css");
  assert.equal(css.includes(':root:not([data-theme="light"])'), false, "must not override named themes in dark OS mode");
  assert.ok(css.includes("@media (prefers-color-scheme: dark) {\n  :root:not([data-theme]) {"));
  for (const [theme, bg] of [
    ["light", "#faf9f7"],
    ["dark", "#171512"],
    ["monochrome", "#0d0d0d"],
    ["sepia", "#f5eedf"],
    ["nordic", "#1c2229"],
    ["oled", "#000000"],
  ]) {
    assert.ok(css.includes(`--bg: ${bg};`), `missing --bg ${bg} for ${theme}`);
  }
  assert.match(css, /\.photo-item:focus-visible\s*\{[\s\S]*outline:\s*2px solid var\(--accent\)/);
});

test("R12 & R5: help modal title/shortcuts, Escape handler, and #home-error / #home-retry are wired", () => {
  const html = readSite("index.html");
  assert.ok(html.includes('<h3 id="help-modal-title">Gallery Shortcuts</h3>'));
  assert.ok(html.includes("Move between photos in grid"));
  assert.ok(html.includes("Open focused photo"));
  assert.ok(html.includes("Previous / next photo in viewer"));
  assert.ok(html.includes("Close viewer or modal"));
  assert.ok(html.includes("Jump to search"));

  const appJs = readSite("app.js");
  assert.ok(appJs.includes('id="home-error"'));
  assert.ok(appJs.includes('id="home-retry"'));
  assert.ok(appJs.includes("closeHelpModal()"));
  assert.ok(appJs.includes("closeLightbox({ restoreFocus: false })"));
});
