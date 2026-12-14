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
