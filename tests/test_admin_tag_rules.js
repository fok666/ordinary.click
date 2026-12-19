// Unit tests for site/admin/tag-rules.js: pure tag name, fold, palette and chip-state rules.
// Run: node --test tests/test_admin_tag_rules.js

import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_TAGS_PER_PHOTO,
  foldTag,
  normalizeTagName,
  paletteNames,
  hasTag,
  hasAllTags,
  nextCategoriesForStamp,
  nextCategories,
  countLabel,
} from "../site/admin/tag-rules.js";

const photo = (id, categories, extra = {}) => ({ id, ready: true, categories, ...extra });

test("foldTag lowercases and strips combining marks", () => {
  assert.equal(foldTag("Nature"), "nature");
  assert.equal(foldTag("café"), "cafe");
  assert.equal(foldTag("Café"), "cafe");
  assert.equal(foldTag("Ägyptisch"), "agyptisch");
});

test("normalizeTagName trims, strips one #, NFC-normalizes and accepts valid names", () => {
  assert.equal(normalizeTagName("  #sunset "), "sunset");

  const composed = normalizeTagName("Café");
  assert.equal(composed, "Café");
  assert.equal(composed.length, 4);

  assert.equal(normalizeTagName("Alpine Lake_1.2-b"), "Alpine Lake_1.2-b");

  const max = "a".repeat(64);
  assert.equal(normalizeTagName(max), max);
});

test("normalizeTagName returns null for invalid names", () => {
  for (const raw of ["!!!", "a".repeat(65), "", "   ", "#", "##x", "-x"]) {
    assert.equal(normalizeTagName(raw), null, JSON.stringify(raw));
  }
});

test("paletteNames uses catalog spelling, first stored spelling otherwise, and ignores hashtags and pending photos", () => {
  const photos = [
    photo("p1", ["nature", "Alpine"], { description: "Pine #sunlight" }),
    photo("p2", ["cafe"]),
    photo("p3", ["zzz"], { ready: false }),
  ];
  const catalog = [
    { name: "Nature", count: 2 },
    { name: "café", count: 1 },
    { name: "sunlight", count: 1 },
  ];
  assert.deepEqual(paletteNames(photos, catalog), ["Alpine", "café", "Nature"]);
});

test("paletteNames ignores the hidden catalog flag", () => {
  const photos = [photo("p1", ["Nature", "Alpine"]), photo("p2", ["Nature"])];
  const catalog = [
    { name: "Alpine", count: 1, hidden: true },
    { name: "Nature", count: 2 },
  ];
  assert.deepEqual(paletteNames(photos, catalog), ["Alpine", "Nature"]);
});

test("paletteNames sorts by lowercased code-unit order, not locale order", () => {
  const photos = [photo("p1", ["ägyptischekunst"]), photo("p2", ["Zoo"]), photo("p3", ["alpen"])];
  const catalog = [{ name: "ägyptischekunst", count: 1 }, { name: "Zoo", count: 1 }, { name: "alpen", count: 1 }];
  assert.deepEqual(paletteNames(photos, catalog), ["alpen", "Zoo", "ägyptischekunst"]);
});

test("hasTag and hasAllTags match fold-insensitively", () => {
  assert.equal(hasTag(["Nature", "café"], "cafe"), true);
  assert.equal(hasTag(["Nature"], "Alpine"), false);
  assert.equal(hasAllTags(["Nature", "café", "Alpine"], ["nature", "Cafe"]), true);
  assert.equal(hasAllTags(["Nature"], ["Nature", "Alpine"]), false);
  assert.equal(hasAllTags(["Nature"], []), false);
  assert.equal(hasAllTags(null, ["Nature"]), false);
});

test("nextCategoriesForStamp adds multiple tags deduped, respects the 25-tag cap, and removes fold-equal spellings", () => {
  const base = ["Alpine"];
  const added = nextCategoriesForStamp(base, ["Nature", "alpine", "nature", "City"], true);
  assert.deepEqual(added, ["Alpine", "Nature", "City"]);
  assert.deepEqual(base, ["Alpine"]);

  assert.equal(nextCategoriesForStamp(["Nature", "Alpine"], ["nature", "ALPINE"], true), null);
  assert.equal(nextCategoriesForStamp(["Nature"], [], true), null);

  // Partial fill up to MAX_TAGS_PER_PHOTO
  const twentyFour = Array.from({ length: 24 }, (_, i) => `t${String(i + 1).padStart(2, "0")}`);
  const filled = nextCategoriesForStamp(twentyFour, ["One", "Two"], true);
  assert.equal(filled.length, 25);
  assert.equal(filled[24], "One");
  assert.equal(nextCategoriesForStamp(filled, ["Two", "Three"], true), null);

  // Remove multiple fold-equal spellings without mutating input
  const mixed = ["Nature", "nature", "Alpine", "café"];
  assert.deepEqual(nextCategoriesForStamp(mixed, ["NATURE", "cafe"], false), ["Alpine"]);
  assert.deepEqual(mixed, ["Nature", "nature", "Alpine", "café"]);
  assert.equal(nextCategoriesForStamp(["Alpine"], ["Nature", "City"], false), null);
});

test("nextCategories appends on add and removes every fold-equal spelling on remove, without mutating input", () => {
  const a = ["Alpine"];
  const b = ["Nature", "Alpine"];
  const c = ["Nature", "nature", "Alpine"];
  const d = ["nature"];

  assert.deepEqual(nextCategories(a, "Nature", true), ["Alpine", "Nature"]);
  assert.deepEqual(nextCategories(b, "nature", false), ["Alpine"]);
  assert.deepEqual(nextCategories(c, "NATURE", false), ["Alpine"]);
  assert.deepEqual(nextCategories(d, "Nature", false), []);

  assert.deepEqual(a, ["Alpine"]);
  assert.deepEqual(b, ["Nature", "Alpine"]);
  assert.deepEqual(c, ["Nature", "nature", "Alpine"]);
  assert.deepEqual(d, ["nature"]);
});

test("nextCategories returns null when nothing changes or the 25-tag cap blocks an add", () => {
  assert.equal(MAX_TAGS_PER_PHOTO, 25);

  const full = Array.from({ length: 24 }, (_, i) => `t${String(i + 1).padStart(2, "0")}`).concat("Zebra");
  assert.equal(full.length, 25);

  assert.equal(nextCategories(full, "Apple", true), null);
  assert.equal(nextCategories(["Nature"], "nature", true), null);
  assert.equal(nextCategories(["Alpine"], "Nature", false), null);
});

test("nextCategories still adds to a photo one tag below the 25-tag cap", () => {
  const almost = Array.from({ length: 24 }, (_, i) => `t${String(i + 1).padStart(2, "0")}`);
  assert.equal(almost.length, 24);

  const next = nextCategories(almost, "Apple", true);
  assert.notEqual(next, null);
  assert.equal(next.length, 25);
  assert.equal(next[24], "Apple");
  assert.equal(almost.length, 24);
});

test("countLabel describes armed tags and selection size", () => {
  assert.equal(countLabel(0), "Select tags, then click photos to stamp");
  assert.equal(countLabel(0, 0), "Select tags, then click photos to stamp");
  assert.equal(countLabel(1, 0), "1 tag armed — click photos to stamp");
  assert.equal(countLabel(3, 0), "3 tags armed — click photos to stamp");
  assert.equal(countLabel(0, 1), "1 photo selected");
  assert.equal(countLabel(0, 3), "3 photos selected");
  assert.equal(countLabel(1, 1), "1 tag armed · 1 photo selected");
  assert.equal(countLabel(2, 3), "2 tags armed · 3 photos selected");
});
