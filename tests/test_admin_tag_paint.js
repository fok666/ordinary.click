// Unit tests for site/admin/tag-paint.js: sequential per-photo PUT runner for batch paint and inline remove.
// Run: node --test tests/test_admin_tag_paint.js

import test from "node:test";
import assert from "node:assert/strict";

import { approveAiPhotos, paintTag, setCollection, stampTags } from "../site/admin/tag-paint.js";

const flush = () => new Promise((r) => setImmediate(r));

// Recording fake: calls are {id, categories}; `respond(id, categories, n)` returns the value or promise per call.
const makeSave = (respond) => {
  const calls = [];
  const save = (id, categories) => {
    calls.push({ id, categories });
    return respond(id, categories, calls.length - 1);
  };
  return { save, calls };
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

test("paint adds the tag only to photos that change, adopts the response and calls onUpdate once", async () => {
  const p1 = { id: "1", categories: ["Nature"], ai_tags: ["forest"], description: "Pine #sunlight" };
  const p2 = { id: "2", categories: ["Alpine"] };
  const { save, calls } = makeSave(async () => ({ id: "2", categories: ["Alpine", "Nature"] }));
  const updated = [];

  const result = await paintTag({
    photos: [p1, p2],
    name: "Nature",
    add: true,
    save,
    onUpdate: (p) => updated.push(p),
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { id: "2", categories: ["Alpine", "Nature"] });
  assert.deepEqual(p2.categories, ["Alpine", "Nature"]);
  assert.deepEqual(p1.categories, ["Nature"]);
  assert.deepEqual(p1.ai_tags, ["forest"]);
  assert.equal(p1.description, "Pine #sunlight");
  assert.equal(updated.length, 1);
  assert.equal(updated[0], p2);
  assert.deepEqual(result, { changed: 1, error: null });
});

test("remove drops every fold-equal spelling, saving in the given order", async () => {
  const p1 = { id: "1", categories: ["Nature", "Alpine"] };
  const p2 = { id: "2", categories: ["nature"] };
  const { save, calls } = makeSave(async (id, categories) => ({ categories }));

  const result = await paintTag({ photos: [p1, p2], name: "Nature", add: false, save });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { id: "1", categories: ["Alpine"] });
  assert.deepEqual(calls[1], { id: "2", categories: [] });
  assert.deepEqual(p1.categories, ["Alpine"]);
  assert.deepEqual(p2.categories, []);
  assert.deepEqual(result, { changed: 2, error: null });
});

test("saves run one at a time and the first rejection stops the run without rejecting", async () => {
  const p1 = { id: "1", categories: [] };
  const p2 = { id: "2", categories: [] };
  const p3 = { id: "3", categories: [] };
  const deferreds = [];
  const { save, calls } = makeSave(() => {
    const d = deferred();
    deferreds.push(d);
    return d.promise;
  });

  const run = paintTag({ photos: [p1, p2, p3], name: "Nature", add: true, save });
  await flush();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, "1");

  deferreds[0].resolve({ categories: ["Nature"] });
  await flush();

  assert.equal(calls.length, 2);
  assert.equal(calls[1].id, "2");

  deferreds[1].reject(new Error("500 Internal Server Error"));
  const result = await run;

  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((c) => c.id),
    ["1", "2"],
  );
  assert.deepEqual(p1.categories, ["Nature"]);
  assert.deepEqual(p2.categories, []);
  assert.deepEqual(p3.categories, []);
  assert.equal(result.changed, 1);
  assert.ok(result.error instanceof Error);
  assert.equal(result.error.message, "500 Internal Server Error");
});

test("adopts the response categories when present and falls back to the sent list otherwise", async () => {
  const q1 = { id: "q1", categories: [] };
  const q2 = { id: "q2", categories: ["Alpine"] };

  const first = makeSave(async () => ({ categories: ["nature"] }));
  await paintTag({ photos: [q1], name: "Nature", add: true, save: first.save });

  const second = makeSave(async () => ({ ok: true }));
  await paintTag({ photos: [q2], name: "Nature", add: true, save: second.save });

  assert.deepEqual(q1.categories, ["nature"]);
  assert.deepEqual(q2.categories, ["Alpine", "Nature"]);
});

test("a photo at the 25-tag cap is skipped on add without a request", async () => {
  const full = [...Array.from({ length: 24 }, (_, i) => `t${String(i + 1).padStart(2, "0")}`), "Zebra"];
  const p1 = { id: "1", categories: [...full] };
  const p2 = { id: "2", categories: ["apple"] };
  const { save, calls } = makeSave(async (id, categories) => ({ categories }));

  const result = await paintTag({ photos: [p1, p2], name: "Apple", add: true, save });

  assert.equal(calls.length, 0);
  assert.equal(p1.categories.length, 25);
  assert.equal(p1.categories[24], "Zebra");
  assert.deepEqual(p2.categories, ["apple"]);
  assert.deepEqual(result, { changed: 0, error: null });
});

test("stampTags adds multiple tags in a single PUT per changed photo and skips fully tagged photos", async () => {
  const p1 = { id: "1", categories: ["Nature", "Alpine", "City"] };
  const p2 = { id: "2", categories: ["Nature"] };
  const p3 = { id: "3", categories: [] };
  const { save, calls } = makeSave(async (id, categories) => ({ categories }));

  const result = await stampTags({ photos: [p1, p2, p3], names: ["nature", "Alpine", "city"], add: true, save });

  assert.deepEqual(calls, [
    { id: "2", categories: ["Nature", "Alpine", "city"] },
    { id: "3", categories: ["nature", "Alpine", "city"] },
  ]);
  assert.deepEqual(p1.categories, ["Nature", "Alpine", "City"]);
  assert.deepEqual(p2.categories, ["Nature", "Alpine", "city"]);
  assert.deepEqual(p3.categories, ["nature", "Alpine", "city"]);
  assert.deepEqual(result, { changed: 2, error: null });
});

test("stampTags removes multiple tags in one PUT per photo and stops on the first error", async () => {
  const p1 = { id: "1", categories: ["Nature", "Alpine", "City"] };
  const p2 = { id: "2", categories: ["Nature", "City"] };
  const p3 = { id: "3", categories: ["Alpine"] };
  const err = new Error("boom");
  const { save, calls } = makeSave(async (id, categories) => {
    if (id === "2") throw err;
    return { categories };
  });

  const result = await stampTags({ photos: [p1, p2, p3], names: ["nature", "city"], add: false, save });

  assert.deepEqual(calls, [
    { id: "1", categories: ["Alpine"] },
    { id: "2", categories: [] },
  ]);
  assert.deepEqual(p1.categories, ["Alpine"]);
  assert.deepEqual(p2.categories, ["Nature", "City"]);
  assert.equal(result.changed, 1);
  assert.equal(result.error, err);
});

test("setCollection PUTs only photos not already in the target and stops on the first error", async () => {
  const p1 = { id: "1", collectionId: "c1" };
  const p2 = { id: "2" };
  const p3 = { id: "3", collectionId: "c2" };
  const p4 = { id: "4" };
  const err = new Error("boom");
  const calls = [];
  const save = async (id, cid) => {
    calls.push([id, cid]);
    if (id === "3") throw err;
  };

  const result = await setCollection({ photos: [p1, p2, p3, p4], collectionId: "c1", save });

  assert.deepEqual(calls, [["2", "c1"], ["3", "c1"]]);
  assert.equal(p2.collectionId, "c1");
  assert.equal(p3.collectionId, "c2");
  assert.equal(p4.collectionId, undefined);
  assert.deepEqual(result, { changed: 1, error: err });
});

test("setCollection with null removes the collection and skips photos in none", async () => {
  const p1 = { id: "1", collectionId: "c1" };
  const p2 = { id: "2" };
  const calls = [];
  const result = await setCollection({ photos: [p1, p2], collectionId: null, save: async (id, cid) => calls.push([id, cid]) });
  assert.deepEqual(calls, [["1", null]]);
  assert.ok(!("collectionId" in p1));
  assert.deepEqual(result, { changed: 1, error: null });
});

test("stampTags adopts the response tags for the filter", async () => {
  const p1 = { id: "1", categories: ["Nature"], tags: ["Nature"] };
  const { save } = makeSave(async () => ({ categories: [], tags: [] }));

  await stampTags({ photos: [p1], names: ["Nature"], add: false, save });

  assert.deepEqual(p1.tags, []);
  assert.deepEqual(p1.categories, []);
});

test("stampTags drops stale tags when the response has none", async () => {
  const p1 = { id: "1", categories: ["Nature"], tags: ["Nature"] };
  const { save } = makeSave(async () => ({ categories: [] }));

  await stampTags({ photos: [p1], names: ["Nature"], add: false, save });

  assert.equal(p1.tags, undefined);
  assert.deepEqual(p1.categories, []);
});

test("approveAiPhotos adopts the response tags", async () => {
  const p = { id: "1", categories: ["sky"], tags: ["sky"], ai_tags: ["sky"] };
  const approve = async () => ({ categories: ["sky", "sea"], tags: ["sky", "sea"] });

  const result = await approveAiPhotos({ photos: [p], approve });

  assert.deepEqual(p.tags, ["sky", "sea"]);
  assert.deepEqual(p.categories, ["sky", "sea"]);
  assert.deepEqual(p.ai_tags, []);
  assert.deepEqual(result, { changed: 1, error: null });
});
