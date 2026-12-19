import test from "node:test";
import assert from "node:assert/strict";

import { createTagSelection, createDoubleTapDetector } from "../site/admin/tag-manager.js";

const TAGS = [
  { name: "alps", count: 3 },
  { name: "Café", count: 2 },
  { name: "nature", count: 5 },
  { name: "water", count: 1 },
];

test("createTagSelection: toggles individual tags and matches case/diacritic-insensitively", () => {
  const sel = createTagSelection();
  assert.equal(sel.has("Café"), false);

  sel.toggle(TAGS, "Café");
  assert.equal(sel.has("Café"), true);
  assert.equal(sel.has("cafe"), true);
  assert.deepEqual(sel.selected(TAGS).map((t) => t.name), ["Café"]);

  sel.toggle(TAGS, "nature");
  assert.deepEqual(sel.selected(TAGS).map((t) => t.name), ["Café", "nature"]);

  sel.toggle(TAGS, "cafe");
  assert.deepEqual(sel.selected(TAGS).map((t) => t.name), ["nature"]);
});

test("createTagSelection: shift-range selects inclusive slice from anchor", () => {
  const sel = createTagSelection();
  sel.toggle(TAGS, "alps", false);
  sel.toggle(TAGS, "nature", true);
  assert.deepEqual(sel.selected(TAGS).map((t) => t.name), ["alps", "Café", "nature"]);
});

test("createTagSelection: selectAll, prune and clear maintain clean state", () => {
  const sel = createTagSelection();
  sel.selectAll(TAGS);
  assert.equal(sel.selected(TAGS).length, 4);

  sel.prune(TAGS.slice(0, 2));
  assert.deepEqual(sel.selected(TAGS).map((t) => t.name), ["alps", "Café"]);

  sel.clear();
  assert.deepEqual(sel.selected(TAGS), []);
  assert.equal(sel.anchor, null);
});

test("createDoubleTapDetector: fires on two quick taps on the same tag", () => {
  let t = 1000;
  const dt = createDoubleTapDetector({ maxDelayMs: 350, maxMovePx: 15, now: () => t });

  dt.onTouchStart({ clientX: 50, clientY: 50 });
  assert.equal(dt.onTouchEnd("nature", { clientX: 52, clientY: 51 }), false);

  t += 200;
  dt.onTouchStart({ clientX: 51, clientY: 50 });
  assert.equal(dt.onTouchEnd("nature", { clientX: 51, clientY: 50 }), true);

  // A third tap immediately after does not re-trigger without a fresh pair
  t += 100;
  dt.onTouchStart({ clientX: 51, clientY: 50 });
  assert.equal(dt.onTouchEnd("nature", { clientX: 51, clientY: 50 }), false);
});

test("createDoubleTapDetector: ignores slow taps, different tags, and scroll drags", () => {
  let t = 1000;
  const dt = createDoubleTapDetector({ maxDelayMs: 350, maxMovePx: 15, now: () => t });

  // Too slow
  dt.onTouchStart({ clientX: 10, clientY: 10 });
  assert.equal(dt.onTouchEnd("nature", { clientX: 10, clientY: 10 }), false);
  t += 400;
  dt.onTouchStart({ clientX: 10, clientY: 10 });
  assert.equal(dt.onTouchEnd("nature", { clientX: 10, clientY: 10 }), false);

  // Different tags
  t += 100;
  dt.onTouchStart({ clientX: 10, clientY: 10 });
  assert.equal(dt.onTouchEnd("water", { clientX: 10, clientY: 10 }), false);

  // Dragged / scrolled finger (> 15px)
  t += 100;
  dt.onTouchStart({ clientX: 10, clientY: 10 });
  assert.equal(dt.onTouchEnd("water", { clientX: 10, clientY: 40 }), false);
});
