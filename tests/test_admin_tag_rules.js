// Unit tests for site/admin/tag-rules.js: pure tag name, fold, palette and chip-state rules.
// Run: node --test tests/test_admin_tag_rules.js

import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_TAGS_PER_PHOTO,
  foldTag,
  normalizeTagName,
  paletteNames,
  chipState,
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

test("chipState is on, partial or off by how many selected photos hold the tag", () => {
  const selected = [photo("p1", ["Nature", "Alpine"]), photo("p2", ["nature"])];
  assert.equal(chipState(selected, "Nature"), "on");
  assert.equal(chipState(selected, "Alpine"), "partial");
  assert.equal(chipState(selected, "café"), "off");
});

test("chipState is off for an empty selection", () => {
  assert.equal(chipState([], "Nature"), "off");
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

test("countLabel describes the selection size", () => {
  assert.equal(countLabel(0), "Select photos, then click a tag to paint it on");
  assert.equal(countLabel(1), "1 photo selected");
  assert.equal(countLabel(3), "3 photos selected");
});
