// Unit tests for site/admin/ig-archive.js: pure helpers behind the Instagram archive admin view.
// Run: node --test tests/test_admin_ig_archive.js

import test from "node:test";
import assert from "node:assert/strict";
import {
  parseCoordinatePair,
  parseTagInput,
  validateZipFiles,
  chunkIds,
  summarizeResults,
  summarizeState,
  cleanArchive,
  cleanPost,
  cleanUploadTarget,
  previewSrc,
} from "../site/admin/ig-archive.js";

const GIB5 = 5368709120;
const MID = "17900000000000001";
const SHA = "a".repeat(64);

test("parseCoordinatePair: both blank is no location", () => {
  assert.deepEqual(parseCoordinatePair("", "  "), { ok: true, value: null });
});

test("parseCoordinatePair: both valid gives the pair, bounds inclusive", () => {
  assert.deepEqual(parseCoordinatePair("46.5197", " 7.9597 "), { ok: true, value: [46.5197, 7.9597] });
  assert.deepEqual(parseCoordinatePair("-90", "180"), { ok: true, value: [-90, 180] });
  assert.deepEqual(parseCoordinatePair("0", "0"), { ok: true, value: [0, 0] });
});

test("parseCoordinatePair: one blank, out of range or non-numeric is an error with a message", () => {
  for (const [lat, lng] of [["46", ""], ["", "7"], ["91", "0"], ["0", "181"], ["abc", "1"], ["0x10", "1"], ["Infinity", "1"], ["1e400", "1"]]) {
    const r = parseCoordinatePair(lat, lng);
    assert.equal(r.ok, false, `${lat},${lng}`);
    assert.equal(typeof r.message, "string");
    assert.ok(r.message.length > 0);
  }
});

test("parseTagInput: splits on commas, strips #, drops invalid names and dedupes by fold", () => {
  assert.deepEqual(parseTagInput(" #Alps, lake,,  alps , Café, -bad, a/b "), ["Alps", "lake", "Café"]);
  assert.deepEqual(parseTagInput(""), []);
});

test("parseTagInput: caps at 25 tags", () => {
  const text = Array.from({ length: 30 }, (_, i) => `t${i}`).join(",");
  const out = parseTagInput(text);
  assert.equal(out.length, 25);
  assert.equal(out[0], "t0");
  assert.equal(out[24], "t24");
});

test("validateZipFiles: accepts valid names and sizes, reports the rest", () => {
  const files = [
    { name: "instagram-user-2025-05-25-abc.zip", size: 1 },
    { name: "max.zip", size: GIB5 },
    { name: "empty.zip", size: 0 },
    { name: "huge.zip", size: GIB5 + 1 },
    { name: "notes.txt", size: 10 },
    { name: "with space.zip", size: 10 },
    { name: `${"a".repeat(121)}.zip`, size: 10 },
  ];
  const r = validateZipFiles(files);
  assert.deepEqual(r.ok.map((f) => f.name), ["instagram-user-2025-05-25-abc.zip", "max.zip"]);
  assert.deepEqual(r.errors.map((e) => e.name), ["empty.zip", "huge.zip", "notes.txt", "with space.zip", `${"a".repeat(121)}.zip`]);
  for (const e of r.errors) assert.ok(e.message);
});

test("chunkIds: default size 10, last chunk short, empty input gives no chunks", () => {
  const ids = Array.from({ length: 23 }, (_, i) => String(i));
  const chunks = chunkIds(ids);
  assert.deepEqual(chunks.map((c) => c.length), [10, 10, 3]);
  assert.deepEqual(chunks.flat(), ids);
  assert.deepEqual(chunkIds([]), []);
  assert.deepEqual(chunkIds(["a", "b", "c"], 2), [["a", "b"], ["c"]]);
});

test("summarizeResults: counts by status and lists error reasons once", () => {
  const r = summarizeResults([
    { mediaId: "1", status: "imported", photoId: SHA },
    { mediaId: "2", status: "imported", photoId: SHA },
    { mediaId: "3", status: "already" },
    { mediaId: "4", status: "skipped" },
    { mediaId: "5", status: "removed" },
    { mediaId: "6", status: "error", reason: "deadline" },
    { mediaId: "7", status: "error", reason: "deadline" },
    { mediaId: "8", status: "error", reason: "not a supported image" },
  ]);
  assert.deepEqual(r.counts, { imported: 2, already: 1, skipped: 1, removed: 1, error: 3 });
  assert.match(r.text, /2 imported/);
  assert.match(r.text, /1 already imported/);
  assert.match(r.text, /1 skipped/);
  assert.match(r.text, /1 removed/);
  assert.match(r.text, /3 failed \(deadline, not a supported image\)/);
  assert.equal(summarizeResults([]).text, "Nothing to do.");
});

test("summarizeState: updated and refused counts with reasons", () => {
  const r = summarizeState({ updated: ["1", "2"], refused: [{ mediaId: "3", reason: "already imported" }] });
  assert.match(r, /2 updated/);
  assert.match(r, /1 refused \(already imported\)/);
});

test("cleanArchive: keeps valid fields, drops malformed archives", () => {
  assert.deepEqual(cleanArchive({ id: "f".repeat(32), name: "Export 2025", zipCount: 2, postCount: 3434, indexedAt: 1700000000, extra: 1 }),
    { id: "f".repeat(32), name: "Export 2025", zipCount: 2, postCount: 3434, indexedAt: 1700000000 });
  assert.deepEqual(cleanArchive({ id: "f".repeat(32), name: "x", zipCount: 0, postCount: null, indexedAt: null }),
    { id: "f".repeat(32), name: "x", zipCount: 0, postCount: null, indexedAt: null });
  assert.equal(cleanArchive({ id: "../x", name: "x", zipCount: 0 }), null);
  assert.equal(cleanArchive({ id: "f".repeat(32), name: 5, zipCount: 0 }), null);
  assert.equal(cleanArchive(null), null);
});

test("cleanPost: validates ids, state, date, coordinates and photoId", () => {
  const good = { mediaId: MID, caption: "Dawn #mist", takenAt: "2025-05-25T03:17", latitude: 46.5, longitude: 7.9, state: "imported", photoId: SHA, available: true, src: "media/x" };
  assert.deepEqual(cleanPost(good), { mediaId: MID, caption: "Dawn #mist", takenAt: "2025-05-25T03:17", latitude: 46.5, longitude: 7.9, state: "imported", photoId: SHA, available: true });
  assert.deepEqual(cleanPost({ mediaId: MID, caption: 3, takenAt: "soon", latitude: 91, longitude: 7, state: "new", photoId: SHA, available: "yes" }),
    { mediaId: MID, caption: "", takenAt: null, latitude: null, longitude: null, state: "new", photoId: null, available: false });
  assert.equal(cleanPost({ ...good, mediaId: "12" }), null);
  assert.equal(cleanPost({ ...good, state: "gone" }), null);
  assert.equal(cleanPost({ ...good, photoId: "../../etc" }).photoId, null);
});

test("cleanUploadTarget: zipId, http(s) url and string fields only", () => {
  const zipId = "0".repeat(32);
  assert.deepEqual(cleanUploadTarget({ zipId, url: "https://b.s3.amazonaws.com/", fields: { key: "k", policy: "p" }, key: "k" }),
    { zipId, url: "https://b.s3.amazonaws.com/", fields: { key: "k", policy: "p" } });
  assert.ok(cleanUploadTarget({ zipId, url: "http://localhost:8000/api/dev/archive-receiver?key=a", fields: {} }));
  assert.equal(cleanUploadTarget({ zipId, url: "javascript:alert(1)", fields: {} }), null);
  assert.equal(cleanUploadTarget({ zipId: "x", url: "https://a/", fields: {} }), null);
  assert.equal(cleanUploadTarget({ zipId, url: "https://a/", fields: { n: 1 } }), null);
  assert.equal(cleanUploadTarget({ zipId, url: "https://a/", fields: null }), null);
});

test("previewSrc: data URL for a supported image type and base64 data only", () => {
  assert.equal(previewSrc({ contentType: "image/webp", data: "UklGRg==" }), "data:image/webp;base64,UklGRg==");
  assert.equal(previewSrc({ contentType: "text/html", data: "PGI+" }), null);
  assert.equal(previewSrc({ contentType: "image/png", data: "\"><script>" }), null);
  assert.equal(previewSrc(null), null);
});
