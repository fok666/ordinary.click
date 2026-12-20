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
  archiveNameOk,
  indexFailureText,
  previewFailure,
  rememberPreview,
  uploadForm,
  runImport,
  zipNeedsReupload,
  createPendingZips,
  createIgSelection,
  importDoneIds,
  hiddenPrefix,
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
  assert.deepEqual(cleanArchive({ id: "f".repeat(32), name: "Export 2025", zipCount: 2, postCount: 3434, indexedAt: 1700000000, extra: 1,
    unresolved: 12, warnings: ["3 media without an Instagram id were skipped", 7] }),
    { id: "f".repeat(32), name: "Export 2025", zipCount: 2, postCount: 3434, indexedAt: 1700000000,
      unresolved: 12, warnings: ["3 media without an Instagram id were skipped"] });
  assert.deepEqual(cleanArchive({ id: "f".repeat(32), name: "x", zipCount: 0, postCount: null, indexedAt: null }),
    { id: "f".repeat(32), name: "x", zipCount: 0, postCount: null, indexedAt: null, unresolved: null, warnings: [] });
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

test("archiveNameOk: 1 to 120 code points, like the server", () => {
  assert.equal(archiveNameOk("Instagram 2025"), true);
  assert.equal(archiveNameOk("📷".repeat(120)), true, "120 emoji are 240 UTF-16 units but 120 code points");
  assert.equal(archiveNameOk("x".repeat(121)), false);
  assert.equal(archiveNameOk(""), false);
});

test("indexFailureText: reason, failed zip count and reasons; a missing reason reads unknown", () => {
  const t = indexFailureText({ written: false, reason: "zip read failed",
    zips: [{ zipId: "a", ok: true }, { zipId: "b", ok: false, error: "bad zip" }, { zipId: "c", ok: false }] });
  assert.equal(t, "Index not written (zip read failed): 2 of 3 zips failed (bad zip, read failed). The previous index is kept; retry Re-index.");
  assert.match(indexFailureText({ written: false }), /^Index not written \(unknown\): 0 of 0 zips failed\./);
});

test("previewFailure: 404/413/415 are final with the route's own 404 reason; others are retried later", () => {
  assert.deepEqual(previewFailure({ status: 404, body: { error: "unknown post" } }), { note: "Unknown post", final: true });
  assert.deepEqual(previewFailure({ status: 404, body: { error: "not in uploaded zips" } }), { note: "Not in uploaded zips", final: true });
  assert.deepEqual(previewFailure({ status: 404 }), { note: "Not found", final: true });
  assert.deepEqual(previewFailure({ status: 413 }), { note: "Too large to preview", final: true });
  assert.deepEqual(previewFailure({ status: 415 }), { note: "Not a supported image", final: true });
  for (const err of [{ status: 503 }, { status: 409 }, new TypeError("fetch failed")]) {
    assert.deepEqual(previewFailure(err), { note: "No preview", final: false });
  }
});

test("rememberPreview: keeps at most cap entries, evicting the least recently stored", () => {
  const m = new Map();
  for (const k of ["a", "b", "c"]) rememberPreview(m, k, { src: k }, 2);
  assert.deepEqual([...m.keys()], ["b", "c"]);
  rememberPreview(m, "b", { src: "b2" }, 2);
  rememberPreview(m, "d", { src: "d" }, 2);
  assert.deepEqual([...m.keys()], ["b", "d"]);
});

test("uploadForm: presigned fields first, file last", () => {
  const file = new Blob(["zip"]);
  const form = uploadForm({ key: "k", policy: "p" }, file);
  assert.deepEqual([...form.keys()], ["key", "policy", "file"]);
});

const noWait = async () => {};
const res = (mediaId, status, extra = {}) => ({ mediaId, status, ...extra });

test("runImport: chunks of 10, deadline ids are retried while rounds make progress", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => String(17900000000000000 + i));
  const calls = [];
  let round = 0;
  const post = async (pending) => {
    calls.push(pending);
    round += 1;
    // first round of chunk 1: the last 4 hit the deadline; second round imports them
    if (round === 1) return { results: pending.map((m, i) => res(m, i < 6 ? "imported" : "error", i < 6 ? {} : { reason: "deadline" })) };
    return { results: pending.map((m) => res(m, "imported")) };
  };
  const results = await runImport(ids, post, { wait: noWait });
  assert.deepEqual(calls.map((c) => c.length), [10, 4, 2]);
  assert.deepEqual(calls[1], ids.slice(6, 10));
  assert.equal(results.length, 12);
  assert.ok(results.every((r) => r.status === "imported"));
});

test("runImport: a round without progress stops with deadline errors; missing and foreign results are dropped", async () => {
  const ids = ["17900000000000001", "17900000000000002", "17900000000000003"];
  let calls = 0;
  const post = async (pending) => {
    calls += 1;
    return { results: [
      res(pending[0], "error", { reason: "deadline" }),
      res("99999999999", "imported"),
      res(pending[1], "bogus"),
    ] };
  };
  const results = await runImport(ids, post, { wait: noWait });
  // id 1 is late, id 2 has an invalid status and id 3 is missing: both get "no result"; id 1 is retried alone, once
  assert.equal(calls, 2);
  assert.deepEqual(results.map((r) => [r.mediaId, r.status, r.reason]), [
    [ids[1], "error", "no result"], [ids[2], "error", "no result"], [ids[0], "error", "deadline"]]);
});

test("runImport: 5xx and network errors retry the same chunk; success after a retry keeps going", async () => {
  const ids = ["17900000000000001"];
  const waits = [];
  let calls = 0;
  const post = async (pending) => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error("504 Gateway Timeout"), { status: 504 });
    if (calls === 2) throw new TypeError("fetch failed");
    return { results: [res(pending[0], "already")] };
  };
  const results = await runImport(ids, post, { wait: async (ms) => void waits.push(ms) });
  assert.equal(calls, 3);
  assert.equal(waits.length, 2);
  assert.deepEqual(results, [res(ids[0], "already")]);
});

test("runImport: gives up after the retries; 4xx and client errors throw at once with earlier results kept", async () => {
  const ids = Array.from({ length: 11 }, (_, i) => String(17900000000000000 + i));
  const results = [];
  let calls = 0;
  const failing = async (pending) => {
    calls += 1;
    if (calls === 1) return { results: pending.map((m) => res(m, "imported")) };
    throw Object.assign(new Error("502 Bad Gateway"), { status: 502 });
  };
  await assert.rejects(runImport(ids, failing, { results, wait: noWait }), /502/);
  assert.equal(calls, 4, "first chunk, then the second chunk tried 3 times");
  assert.equal(results.length, 10);

  for (const err of [Object.assign(new Error("409"), { status: 409 }), Object.assign(new Error("401"), { status: 401 }), new Error("not signed in")]) {
    let n = 0;
    await assert.rejects(runImport(ids, async () => { n += 1; throw err; }, { wait: noWait }), err);
    assert.equal(n, 1, err.message);
  }
});

test("zipNeedsReupload: only a 4xx rejection other than 401 drops the uploaded zip; 5xx and network errors keep it", () => {
  for (const status of [400, 404, 409]) assert.equal(zipNeedsReupload({ status }), true, String(status));
  for (const status of [401, 500, 502, 503, 504]) assert.equal(zipNeedsReupload({ status }), false, String(status));
  assert.equal(zipNeedsReupload(new TypeError("network")), false);
  assert.equal(zipNeedsReupload(new Error("Upload failed")), false);
});

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    map: m,
  };
}

test("createPendingZips: uploaded zips survive a new store instance (session expiry), per archive", () => {
  const storage = memoryStorage();
  const A = "a".repeat(32);
  const B = "b".repeat(32);
  const z1 = { archiveId: A, zipId: "1".repeat(32), name: "part1.zip", size: 2684354560 };
  const z2 = { archiveId: B, zipId: "2".repeat(32), name: "part2.zip", size: 5 };
  const first = createPendingZips(storage);
  first.add(z1);
  first.add(z2);
  first.add(z1); // no duplicate entry
  first.add({ archiveId: A, zipId: "bad", name: "x.zip", size: 1 }); // invalid: ignored
  const again = createPendingZips(storage); // after expireSession and a new sign-in
  assert.deepEqual(again.forArchive(A), [z1]);
  assert.deepEqual(again.forArchive(B), [z2]);
  again.keepArchives([A]);
  assert.deepEqual(again.forArchive(B), []);
  again.remove(z1.zipId);
  assert.deepEqual(again.forArchive(A), []);
  assert.equal(storage.map.size, 0, "empty list removes the key");
  storage.setItem("oc.igPendingZips", "{not json");
  assert.deepEqual(createPendingZips(storage).forArchive(A), []);
});

// --- createIgSelection: selection kept by media id, independent of the loaded posts ---

const sp = (mediaId, state = "new", available = true) => ({ mediaId, state, available });

test("createIgSelection selectNew: adds loaded posts that are new and available, nothing else", () => {
  const [A, B, C] = [sp("A"), sp("B", "new", false), sp("C", "skipped")];
  const sel = createIgSelection();
  sel.selectNew([A, B, C]);
  assert.deepEqual(sel.ids(), ["A"]);
  assert.equal(sel.has("B"), false);
  assert.equal(sel.has("C"), false);
  assert.equal(sel.countText([A, B, C]), "1 selected");
});

test("createIgSelection selectNew: appends after the ids already selected", () => {
  const posts = [sp("A"), sp("B", "new", false), sp("C", "skipped")];
  const sel = createIgSelection();
  sel.toggleAt(posts, 2, false);
  sel.selectNew(posts);
  assert.deepEqual(sel.ids(), ["C", "A"]);
  assert.equal(sel.countText(posts), "2 selected");
});

test("createIgSelection selectNew: no new available post among the loaded ones selects nothing", () => {
  const posts = [sp("B", "new", false), sp("C", "skipped")];
  const sel = createIgSelection();
  sel.selectNew(posts);
  assert.deepEqual(sel.ids(), []);
  assert.equal(sel.countText(posts), "0 selected");
});

test("createIgSelection selectNew keeps the anchor, and a later shift-click ranges from it", () => {
  const posts = [sp("P1"), sp("P2", "skipped"), sp("P3", "skipped"), sp("P4")];
  const sel = createIgSelection();
  sel.toggleAt(posts, 1, false);
  sel.selectNew(posts);
  assert.deepEqual(sel.ids(), ["P2", "P1", "P4"]);
  assert.equal(sel.anchor, "P2");
  sel.toggleAt(posts, 2, true);
  assert.deepEqual(sel.ids(), ["P2", "P1", "P4", "P3"]);
  assert.equal(sel.anchor, "P2");
});

test("createIgSelection clear: empties the ids, hidden ones included, and forgets the anchor", () => {
  const posts = [sp("A"), sp("B"), sp("C")];
  const sel = createIgSelection();
  sel.toggleAt(posts, 0, false);
  sel.toggleAt([sp("H")], 0, false);
  sel.clear();
  assert.deepEqual(sel.ids(), []);
  assert.equal(sel.size, 0);
  assert.equal(sel.anchor, null);
  assert.equal(sel.countText(posts), "0 selected");
});

test("createIgSelection: shift-click after clear is a plain toggle that sets the anchor", () => {
  const posts = [sp("A"), sp("B"), sp("C")];
  const sel = createIgSelection();
  sel.toggleAt(posts, 0, false);
  sel.clear();
  sel.toggleAt(posts, 2, true);
  assert.deepEqual(sel.ids(), ["C"]);
  assert.equal(sel.anchor, "C");
});

test("createIgSelection countText and hiddenCount: all shown, partly hidden, empty", () => {
  const posts = [sp("A"), sp("B"), sp("C")];
  const all = createIgSelection();
  for (let i = 0; i < 3; i++) all.toggleAt(posts, i, false);
  const part = createIgSelection();
  part.toggleAt(posts, 0, false);
  part.toggleAt([sp("H1")], 0, false);
  part.toggleAt([sp("H2")], 0, false);
  const none = createIgSelection();
  assert.equal(all.countText(posts), "3 selected");
  assert.equal(all.hiddenCount(posts), 0);
  assert.equal(part.countText(posts), "3 selected (1 shown)");
  assert.equal(part.hiddenCount(posts), 2);
  assert.equal(none.countText(posts), "0 selected");
  assert.equal(none.hiddenCount(posts), 0);
});

test("createIgSelection: the selection survives a reload that shows other posts", () => {
  const ABC = [sp("A"), sp("B"), sp("C")];
  const sel = createIgSelection();
  sel.toggleAt(ABC, 0, false);
  sel.toggleAt(ABC, 1, false);
  assert.equal(sel.countText([sp("C")]), "2 selected (0 shown)");
  assert.deepEqual(sel.ids(), ["A", "B"]);
  assert.equal(sel.countText(ABC), "2 selected");
  assert.deepEqual(sel.ids(), ["A", "B"]);
});

test("createIgSelection toggleAt: shift-click ranges by the anchor's position in the reloaded list", () => {
  const sel = createIgSelection();
  sel.toggleAt([sp("A"), sp("B")], 0, false);
  sel.toggleAt([sp("X"), sp("Y"), sp("A"), sp("Z"), sp("W")], 4, true);
  assert.deepEqual(sel.ids(), ["A", "Z", "W"]);
  assert.equal(sel.anchor, "A");
});

test("createIgSelection toggleAt: shift-click before the anchor ranges backwards, in list order, anchor unchanged", () => {
  const posts = [sp("A"), sp("B"), sp("C"), sp("D"), sp("E")];
  const sel = createIgSelection();
  sel.toggleAt(posts, 3, false);
  sel.toggleAt(posts, 1, true);
  assert.deepEqual(sel.ids(), ["D", "B", "C"]);
  assert.equal(sel.anchor, "D");
});

test("createIgSelection toggleAt: shift-click with the anchor not loaded is a plain toggle that moves the anchor", () => {
  const sel = createIgSelection();
  sel.toggleAt([sp("A"), sp("B"), sp("C")], 0, false);
  const posts = [sp("B"), sp("C")];
  sel.toggleAt(posts, 0, true);
  assert.deepEqual(sel.ids(), ["A", "B"]);
  assert.equal(sel.anchor, "B");
  sel.toggleAt(posts, 1, true);
  assert.deepEqual(sel.ids(), ["A", "B", "C"]);
  assert.equal(sel.anchor, "B");
});

test("createIgSelection toggleAt: plain clicks append or remove and move the anchor; a missing index does nothing", () => {
  const posts = [sp("A"), sp("B"), sp("C")];
  const sel = createIgSelection();
  sel.toggleAt(posts, 0, false);
  sel.toggleAt(posts, 1, false);
  sel.toggleAt(posts, 0, false);
  assert.deepEqual(sel.ids(), ["B"]);
  assert.equal(sel.has("A"), false);
  assert.equal(sel.anchor, "A");
  sel.toggleAt(posts, 7, false);
  assert.deepEqual(sel.ids(), ["B"]);
  assert.equal(sel.anchor, "A");
});

test("createIgSelection drop: removes the given ids, keeps the order of the rest", () => {
  const sel = createIgSelection();
  sel.toggleAt([sp("A")], 0, false);
  sel.toggleAt([sp("H")], 0, false);
  assert.deepEqual(sel.ids(), ["A", "H"]);
  sel.drop(["A", "Q"]);
  assert.deepEqual(sel.ids(), ["H"]);
  assert.equal(sel.has("A"), false);
});

test("importDoneIds: imported and already leave the selection, other results stay", () => {
  const results = [res("A", "imported"), res("B", "already"), res("S", "skipped"), res("R", "removed"), res("E", "error", { reason: "deadline" })];
  const sel = createIgSelection();
  for (const m of ["A", "B", "S", "R", "E"]) sel.toggleAt([sp(m)], 0, false);
  const done = importDoneIds(results);
  assert.deepEqual(done, ["A", "B"]);
  sel.drop(done);
  assert.deepEqual(sel.ids(), ["S", "R", "E"]);
});

test("hiddenPrefix: empty for 0, names the hidden count otherwise", () => {
  assert.equal(hiddenPrefix(0), "");
  assert.equal(hiddenPrefix(1), "Included 1 not shown. ");
  assert.equal(hiddenPrefix(2), "Included 2 not shown. ");
});

test("createIgSelection with runImport: a 400 on the second chunk keeps the unanswered ids selected", async () => {
  const sel = createIgSelection();
  for (let i = 1; i <= 15; i++) sel.toggleAt([sp(`M${i}`)], 0, false);
  let calls = 0;
  const post = async (pending) => {
    calls += 1;
    if (calls === 1) return { results: pending.map((m) => res(m, "imported")) };
    throw Object.assign(new Error("400 Bad Request"), { status: 400 });
  };
  const results = [];
  await assert.rejects(runImport(sel.ids(), post, { results, wait: noWait }), (err) => err.status === 400);
  assert.equal(results.length, 10);
  assert.ok(results.every((r) => r.status === "imported"));
  sel.drop(importDoneIds(results));
  assert.deepEqual(sel.ids(), ["M11", "M12", "M13", "M14", "M15"]);
});
