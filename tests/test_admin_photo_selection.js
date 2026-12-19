// Unit tests for site/admin/photo-selection.js: the multi-select model over the photos array.
// Run: node --test tests/test_admin_photo_selection.js

import test from "node:test";
import assert from "node:assert/strict";

import { createSelection } from "../site/admin/photo-selection.js";

const photo = (id, ready = true, categories = []) => ({ id, ready, categories });
const ids = (sel, photos) => sel.selected(photos).map((p) => p.id);

test("toggleAt without range selects the photo and sets the anchor", () => {
  const photos = [photo("p0"), photo("p1")];
  const sel = createSelection();

  sel.toggleAt(photos, 0, false);

  assert.equal(sel.has("p0"), true);
  assert.deepEqual(ids(sel, photos), ["p0"]);
  assert.equal(sel.anchor, 0);
});

test("toggleAt on a selected photo deselects it and still sets the anchor", () => {
  const photos = [photo("p0"), photo("p1")];
  const sel = createSelection();
  sel.toggleAt(photos, 0, false);

  sel.toggleAt(photos, 0, false);

  assert.equal(sel.has("p0"), false);
  assert.deepEqual(ids(sel, photos), []);
  assert.equal(sel.anchor, 0);
});

test("range toggleAt adds ready photos between anchor and index inclusive, skipping not-ready", () => {
  const photos = [photo("p0"), photo("p1", false), photo("p2"), photo("p3")];
  const sel = createSelection();
  sel.toggleAt(photos, 0, false);

  sel.toggleAt(photos, 3, true);

  assert.deepEqual(ids(sel, photos), ["p0", "p2", "p3"]);
  assert.equal(sel.has("p1"), false);
  assert.equal(sel.anchor, 0);
});

test("range toggleAt without an anchor acts as a single toggle and sets the anchor", () => {
  const photos = [photo("p0"), photo("p1"), photo("p2")];
  const sel = createSelection();

  sel.toggleAt(photos, 2, true);

  assert.deepEqual(ids(sel, photos), ["p2"]);
  assert.equal(sel.anchor, 2);
});

test("range toggleAt never removes and uses an anchor whose photo is unselected", () => {
  const photos = [photo("p0"), photo("p1"), photo("p2")];
  const sel = createSelection();
  sel.toggleAt(photos, 1, false);
  sel.toggleAt(photos, 0, false);
  sel.toggleAt(photos, 0, false);

  sel.toggleAt(photos, 2, true);

  assert.deepEqual(ids(sel, photos), ["p0", "p1", "p2"]);
  assert.equal(sel.anchor, 0);
});

test("toggleAt ignores not-ready photos and out-of-range indices", () => {
  const photos = [photo("p0"), photo("p1", false)];
  const sel = createSelection();

  sel.toggleAt(photos, 1, false);
  sel.toggleAt(photos, 7, false);
  sel.toggleAt(photos, -1, true);

  assert.deepEqual(ids(sel, photos), []);
  assert.equal(sel.has("p1"), false);
  assert.equal(sel.anchor, null);
});

test("selectAll adds every ready photo and leaves the anchor alone", () => {
  const photos = [photo("p0"), photo("p1", false), photo("p2")];
  const sel = createSelection();
  sel.toggleAt(photos, 0, false);

  sel.selectAll(photos);

  assert.deepEqual(ids(sel, photos), ["p0", "p2"]);
  assert.equal(sel.has("p1"), false);
  assert.equal(sel.anchor, 0);
});

test("clear empties the selection and the anchor", () => {
  const photos = [photo("p0"), photo("p1"), photo("p2")];
  const sel = createSelection();
  sel.toggleAt(photos, 0, false);
  sel.selectAll(photos);

  sel.clear();

  assert.deepEqual(ids(sel, photos), []);
  assert.equal(sel.anchor, null);

  sel.toggleAt(photos, 2, true);

  assert.deepEqual(ids(sel, photos), ["p2"]);
  assert.equal(sel.anchor, 2);
});

test("addTagged adds ready photos with a fold-equal stored tag and leaves the anchor alone", () => {
  const photos = [
    photo("p1", true, ["Nature"]),
    photo("p2", true, ["nature"]),
    photo("p3", true, ["Alpine"]),
    photo("p4", false, ["Nature"]),
  ];
  const sel = createSelection();
  sel.toggleAt(photos, 2, false);

  sel.addTagged(photos, "Nature");

  assert.deepEqual(ids(sel, photos), ["p1", "p2", "p3"]);
  assert.equal(sel.has("p4"), false);
  assert.equal(sel.anchor, 2);
});

test("prune keeps selected ids that are still ready and present and drops the rest", () => {
  const p0 = photo("p0");
  const p1 = photo("p1");
  const p2 = photo("p2");
  const sel = createSelection();
  sel.toggleAt([p0, p1, p2], 0, false);
  sel.selectAll([p0, p1, p2]);

  sel.prune([p0, p2]);

  assert.equal(sel.has("p0"), true);
  assert.equal(sel.has("p2"), true);
  assert.equal(sel.has("p1"), false);
  assert.deepEqual(ids(sel, [p0, p2]), ["p0", "p2"]);
});

test("prune drops a selected photo that is no longer ready", () => {
  const p0 = photo("p0");
  const p1 = photo("p1");
  const sel = createSelection();
  sel.selectAll([p0, p1]);

  sel.prune([p0, photo("p1", false)]);

  assert.equal(sel.has("p1"), false);
  assert.equal(sel.has("p0"), true);
});

test("prune keeps the anchor only while its photo is still at the same index", () => {
  const p0 = photo("p0");
  const p1 = photo("p1");
  const sel = createSelection();
  sel.toggleAt([p0, p1], 0, false);

  sel.prune([p0, p1]);
  assert.equal(sel.anchor, 0);

  sel.prune([p1, p0]);
  assert.equal(sel.anchor, null);

  sel.toggleAt([p0, p1], 0, false);
  sel.prune([p1]);
  assert.equal(sel.anchor, null);
});

test("prune leaves an unchanged selection alone", () => {
  const p0 = photo("p0");
  const sel = createSelection();
  sel.toggleAt([p0], 0, false);

  sel.prune([p0]);

  assert.equal(sel.has("p0"), true);
  assert.equal(sel.anchor, 0);
});

test("addUntagged adds ready photos with missing or empty stored categories, keeps the selection and the anchor", () => {
  const p0 = photo("p0", true, []);
  const p1 = photo("p1", true, ["nature"]);
  const p2 = photo("p2", false, []);
  const p3 = { id: "p3", ready: true };
  const photos = [p0, p1, p2, p3];
  const sel = createSelection();
  sel.toggleAt(photos, 1, false);

  sel.addUntagged(photos);

  assert.equal(sel.has("p0"), true);
  assert.equal(sel.has("p3"), true);
  assert.equal(sel.has("p1"), true);
  assert.equal(sel.has("p2"), false);
  assert.equal(sel.anchor, 1);

  sel.prune(photos);
  assert.equal(sel.anchor, 1);

  sel.toggleAt(photos, 3, true);
  assert.deepEqual(ids(sel, photos), ["p0", "p1", "p3"]);
});

test("addUntagged tests the stored categories only, ignoring tags and description hashtags", () => {
  const photos = [
    { id: "p0", ready: true, categories: [], tags: ["beach"], description: "Shore #beach" },
    { id: "p1", ready: true, categories: ["beach"], tags: ["beach"] },
  ];
  const sel = createSelection();

  sel.addUntagged(photos);

  assert.equal(sel.has("p0"), true);
  assert.equal(sel.has("p1"), false);
});

test("prune returns true when it removed a selected id", () => {
  const p0 = photo("p0");
  const p1 = photo("p1");
  const sel = createSelection();
  sel.selectAll([p0, p1]);

  const changed = sel.prune([p0]);

  assert.equal(changed, true);
  assert.equal(sel.has("p1"), false);
  assert.equal(sel.has("p0"), true);
});

test("prune returns false when it removed no id", () => {
  const p0 = photo("p0");
  const p1 = photo("p1");
  const sel = createSelection();
  sel.toggleAt([p0, p1], 0, false);

  const changed = sel.prune([p0, p1]);

  assert.equal(changed, false);
  assert.equal(sel.has("p0"), true);
});
