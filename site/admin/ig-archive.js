// ordinary.click — pure helpers for the Instagram archive admin view (no DOM, no fetch)

import { normalizeTagName, foldTag, MAX_TAGS_PER_PHOTO } from "./tag-rules.js";

export const ZIP_NAME_RE = /^[A-Za-z0-9_.-]{1,120}\.zip$/;
export const MAX_ZIP_BYTES = 5368709120; // 5 GiB, same as the server
export const PAGE_SIZE = 200;
export const POST_STATES = ["new", "imported", "skipped", "removed"];

const ARCHIVE_ID_RE = /^[0-9a-f]{32}$/;
const MEDIA_ID_RE = /^[0-9]{6,25}$/;
const PHOTO_ID_RE = /^[0-9a-f]{64}$/;
const TAKEN_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DECIMAL_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const PREVIEW_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

const COORD_MESSAGE = "Enter both latitude and longitude as numbers (lat -90..90, lng -180..180), or leave both blank.";

const inRange = (v, bound) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= bound;
const countOrNull = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

export function parseCoordinatePair(latText, lngText) {
  const lat = String(latText ?? "").trim();
  const lng = String(lngText ?? "").trim();
  if (!lat && !lng) return { ok: true, value: null };
  if (!DECIMAL_RE.test(lat) || !DECIMAL_RE.test(lng)) return { ok: false, message: COORD_MESSAGE };
  const pair = [Number(lat), Number(lng)];
  if (!inRange(pair[0], 90) || !inRange(pair[1], 180)) return { ok: false, message: COORD_MESSAGE };
  return { ok: true, value: pair };
}

export function parseTagInput(text) {
  const out = [];
  const seen = new Set();
  for (const part of String(text ?? "").split(",")) {
    const name = normalizeTagName(part);
    if (!name || seen.has(foldTag(name))) continue;
    seen.add(foldTag(name));
    out.push(name);
    if (out.length === MAX_TAGS_PER_PHOTO) break;
  }
  return out;
}

export function validateZipFiles(files) {
  const ok = [];
  const errors = [];
  for (const f of files) {
    if (!ZIP_NAME_RE.test(f.name)) {
      errors.push({ name: f.name, message: "name must be letters, digits, _ . - and end in .zip" });
    } else if (!Number.isInteger(f.size) || f.size < 1 || f.size > MAX_ZIP_BYTES) {
      errors.push({ name: f.name, message: "size must be 1 byte to 5 GiB" });
    } else {
      ok.push(f);
    }
  }
  return { ok, errors };
}

export function chunkIds(ids, size = 10) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

const RESULT_LABELS = [
  ["imported", "imported"],
  ["already", "already imported"],
  ["skipped", "skipped"],
  ["removed", "removed (tick re-import removed to force)"],
  ["error", "failed"],
];

export function summarizeResults(results) {
  const counts = {};
  const reasons = [];
  for (const r of results) {
    counts[r.status] = (counts[r.status] || 0) + 1;
    if (r.status === "error" && r.reason && !reasons.includes(r.reason)) reasons.push(String(r.reason));
  }
  const parts = RESULT_LABELS.filter(([k]) => counts[k]).map(([k, label]) =>
    k === "error" && reasons.length ? `${counts[k]} ${label} (${reasons.join(", ")})` : `${counts[k]} ${label}`,
  );
  return { counts, text: parts.length ? `${parts.join(" · ")}.` : "Nothing to do." };
}

export function summarizeState({ updated = [], refused = [] }) {
  const reasons = [...new Set(refused.map((r) => String(r.reason)))];
  const parts = [`${updated.length} updated`];
  if (refused.length) parts.push(`${refused.length} refused (${reasons.join(", ")})`);
  return `${parts.join(" · ")}.`;
}

// Server responses are validated before use (R10); anything malformed is dropped or nulled.
export function cleanArchive(a) {
  if (!a || !ARCHIVE_ID_RE.test(a.id) || typeof a.name !== "string") return null;
  return {
    id: a.id,
    name: a.name,
    zipCount: countOrNull(a.zipCount) ?? 0,
    postCount: countOrNull(a.postCount),
    indexedAt: countOrNull(a.indexedAt),
    unresolved: countOrNull(a.unresolved),
    warnings: Array.isArray(a.warnings) ? a.warnings.filter((w) => typeof w === "string").slice(0, 20) : [],
  };
}

export function cleanPost(p) {
  if (!p || !MEDIA_ID_RE.test(p.mediaId) || !POST_STATES.includes(p.state)) return null;
  const located = inRange(p.latitude, 90) && inRange(p.longitude, 180);
  return {
    mediaId: p.mediaId,
    caption: typeof p.caption === "string" ? p.caption : "",
    takenAt: typeof p.takenAt === "string" && TAKEN_AT_RE.test(p.takenAt) ? p.takenAt : null,
    latitude: located ? p.latitude : null,
    longitude: located ? p.longitude : null,
    state: p.state,
    photoId: p.state === "imported" && PHOTO_ID_RE.test(p.photoId) ? p.photoId : null,
    available: p.available === true,
  };
}

// A failed `complete` needs a fresh upload on retry only when it was rejected (4xx: size mismatch, object
// gone). A 401, a 5xx or a network error keeps the uploaded object: the retry only re-sends `complete`.
export const zipNeedsReupload = (err) =>
  Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 && err.status !== 401;

const PENDING_ZIPS_KEY = "oc.igPendingZips";
const pendingZipOk = (e) =>
  e && ARCHIVE_ID_RE.test(e.archiveId) && ARCHIVE_ID_RE.test(e.zipId) && typeof e.name === "string" &&
  ZIP_NAME_RE.test(e.name) && Number.isInteger(e.size) && e.size >= 1 && e.size <= MAX_ZIP_BYTES;

// Zips whose bytes reached storage but whose `complete` has not succeeded yet ({archiveId, zipId, name, size}).
// Kept in storage so a session expiry (which closes the archive view) does not lose them: opening the archive
// again re-sends `complete` instead of uploading the zip again.
export function createPendingZips(storage) {
  const read = () => {
    try {
      const v = JSON.parse(storage.getItem(PENDING_ZIPS_KEY) || "[]");
      return Array.isArray(v) ? v.filter(pendingZipOk) : [];
    } catch {
      return [];
    }
  };
  const write = (list) =>
    list.length ? storage.setItem(PENDING_ZIPS_KEY, JSON.stringify(list)) : storage.removeItem(PENDING_ZIPS_KEY);
  return {
    add(e) {
      const entry = { archiveId: e.archiveId, zipId: e.zipId, name: e.name, size: e.size };
      if (pendingZipOk(entry)) write(read().filter((x) => x.zipId !== entry.zipId).concat(entry));
    },
    remove(zipId) {
      write(read().filter((x) => x.zipId !== zipId));
    },
    forArchive: (archiveId) => read().filter((x) => x.archiveId === archiveId),
    // Drops entries of archives that no longer exist.
    keepArchives(ids) {
      const keep = new Set(ids);
      write(read().filter((x) => keep.has(x.archiveId)));
    },
  };
}

export function cleanUploadTarget(t) {
  if (!t || !ARCHIVE_ID_RE.test(t.zipId) || typeof t.url !== "string") return null;
  let url;
  try {
    url = new URL(t.url);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const f = t.fields;
  if (!f || typeof f !== "object" || Array.isArray(f) || !Object.values(f).every((v) => typeof v === "string")) return null;
  return { zipId: t.zipId, url: t.url, fields: { ...f } };
}

export function previewSrc(r) {
  if (!r || !PREVIEW_TYPES.has(r.contentType) || typeof r.data !== "string" || !BASE64_RE.test(r.data)) return null;
  return `data:${r.contentType};base64,${r.data}`;
}

// The server limits names to 120 code points, not UTF-16 units.
export const archiveNameOk = (name) => name.length > 0 && [...name].length <= 120;

// Text for a refused index write (503 {written:false, reason, zips}).
export function indexFailureText(body) {
  const zips = Array.isArray(body?.zips) ? body.zips : [];
  const failed = zips.filter((z) => z?.ok === false);
  const reasons = [...new Set(failed.map((z) => String(z.error || "read failed")))];
  const reason = typeof body?.reason === "string" ? body.reason : "unknown";
  return `Index not written (${reason}): ${failed.length} of ${zips.length} zips failed` +
    (reasons.length ? ` (${reasons.join(", ")})` : "") + ". The previous index is kept; retry Re-index.";
}

const PREVIEW_404_NOTES = { "unknown post": "Unknown post", "not in uploaded zips": "Not in uploaded zips" };
const PREVIEW_NOTES = { 413: "Too large to preview", 415: "Not a supported image" };

// Placeholder for a failed preview; `final` failures are cached, the rest are requested again later.
export function previewFailure(err) {
  if (err?.status === 404) return { note: PREVIEW_404_NOTES[err.body?.error] || "Not found", final: true };
  if (PREVIEW_NOTES[err?.status]) return { note: PREVIEW_NOTES[err.status], final: true };
  return { note: "No preview", final: false };
}

// Map as a small LRU: re-stored keys move to the end, the oldest go past `cap`.
export function rememberPreview(map, key, value, cap) {
  map.delete(key);
  map.set(key, value);
  while (map.size > cap) map.delete(map.keys().next().value);
}

// Presigned POST body: the policy fields must precede the file.
export function uploadForm(fields, file) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append("file", file);
  return form;
}

const IMPORT_STATUSES = new Set(["imported", "already", "skipped", "removed", "error"]);
const transient = (err) => err instanceof TypeError || (Number.isInteger(err?.status) && err.status >= 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Imports ids in chunks through post(pending) -> {results}. Ids cut off by the server deadline are
// retried while each round makes progress. 5xx and network errors retry the same ids (the server
// import is idempotent); anything else throws at once. Results so far stay in `results`.
export async function runImport(ids, post, { results = [], size = 10, retries = 2, wait = sleep } = {}) {
  for (const chunk of chunkIds(ids, size)) {
    let pending = chunk;
    while (pending.length) {
      let out;
      for (let attempt = 0; ; attempt++) {
        try {
          out = await post(pending);
          break;
        } catch (err) {
          if (attempt >= retries || !transient(err)) throw err;
          await wait(1000 * 2 ** attempt);
        }
      }
      const got = (Array.isArray(out?.results) ? out.results : []).filter(
        (x) => pending.includes(x?.mediaId) && IMPORT_STATUSES.has(x?.status),
      );
      for (const mid of pending) {
        if (!got.some((x) => x.mediaId === mid)) got.push({ mediaId: mid, status: "error", reason: "no result" });
      }
      const late = got.filter((x) => x.status === "error" && x.reason === "deadline");
      if (late.length === pending.length) {
        results.push(...late);
        break;
      }
      results.push(...got.filter((x) => !late.includes(x)));
      pending = late.map((x) => x.mediaId);
    }
  }
  return results;
}

// Selection of Instagram media ids, kept in the order they were added, independent of the loaded posts.
export function createIgSelection() {
  let ids = [];
  let anchor = null;
  const add = (mediaId) => {
    if (!ids.includes(mediaId)) ids.push(mediaId);
  };
  const shown = (posts) => ids.filter((id) => posts.some((p) => p.mediaId === id)).length;
  return {
    ids: () => [...ids],
    has: (mediaId) => ids.includes(mediaId),
    get size() {
      return ids.length;
    },
    get anchor() {
      return anchor;
    },
    toggleAt(posts, index, range) {
      const post = posts[index];
      if (!post) return;
      const a = range && anchor !== null ? posts.findIndex((p) => p.mediaId === anchor) : -1;
      if (a >= 0) {
        for (let i = Math.min(a, index); i <= Math.max(a, index); i++) add(posts[i].mediaId);
        return;
      }
      ids = ids.includes(post.mediaId) ? ids.filter((id) => id !== post.mediaId) : [...ids, post.mediaId];
      anchor = post.mediaId;
    },
    selectNew(posts) {
      for (const p of posts) if (p.state === "new" && p.available === true) add(p.mediaId);
    },
    clear() {
      ids = [];
      anchor = null;
    },
    drop(mediaIds) {
      ids = ids.filter((id) => !mediaIds.includes(id));
    },
    countText(posts) {
      const m = shown(posts);
      return m === ids.length ? `${ids.length} selected` : `${ids.length} selected (${m} shown)`;
    },
    hiddenCount: (posts) => ids.length - shown(posts),
  };
}

// Media ids whose import result is final (imported or already there), in result order.
export const importDoneIds = (results) =>
  results.filter((r) => r.status === "imported" || r.status === "already").map((r) => r.mediaId);

// Banner prefix naming the selected posts that are not loaded.
export const hiddenPrefix = (h) => (h > 0 ? `Included ${h} not shown. ` : "");
