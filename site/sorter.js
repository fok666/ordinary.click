// ordinary.click — Photo Sorting & Chronological Grouping
//
// Pure helper functions for sorting photos (by date, name, tag count)
// and clustering photos into timeline buckets for #/recent views.
//
// Two clocks live on a photo:
//   takenAt    "YYYY-MM-DDTHH:MM", the capture time as a wall time with no zone
//              (EXIF or Instagram import). Used for "date" sorting and display.
//   createdAt  upload time, epoch seconds. Used for upload-based views (#/recent,
//              #/latest) and as the fallback when takenAt is missing or malformed.

const TAKEN_AT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Parse a takenAt wall time into its fields. Rejects anything that is not a real
 * calendar date and time (e.g. month 13, Feb 30, hour 25). No zone is applied.
 *
 * @param {unknown} value
 * @returns {{ year: number, month: number, day: number, hour: number, minute: number, ms: number } | null}
 *   `ms` is the wall time read as UTC, for ordering only; never display it as an instant.
 */
export function parseTakenAt(value) {
  if (typeof value !== "string") return null;
  const m = TAKEN_AT_RE.exec(value);
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1).map(Number);
  if (month < 1 || month > 12 || hour > 23 || minute > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(ms);
  // Round-trip rejects day overflow (Feb 30) and years 0-99 that Date.UTC maps to 1900+.
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, hour, minute, ms };
}

// Upload epoch (seconds, or ms if already large) as milliseconds; 0 when absent.
function uploadMs(photo) {
  const raw = Number(photo?.createdAt || photo?.updatedAt || 0);
  if (!raw) return 0;
  return raw < 10000000000 ? raw * 1000 : raw;
}

/**
 * Sort key for "date taken". Falls back to the upload time when takenAt is missing or malformed.
 * Values are comparable with each other; the takenAt key is a wall time read as UTC.
 *
 * @param {object} photo
 * @returns {number} milliseconds (0 when the photo has no date at all)
 */
export function captureSortMs(photo) {
  const taken = parseTakenAt(photo?.takenAt);
  return taken ? taken.ms : uploadMs(photo);
}

/**
 * Format a takenAt value for display, e.g. "15 Dec 2026, 18:52".
 * Built from the parsed fields, so no timezone conversion happens.
 *
 * @param {unknown} value takenAt string
 * @returns {string} formatted date, or "" when missing or malformed
 */
export function formatCaptureDate(value) {
  const taken = parseTakenAt(value);
  if (!taken) return "";
  const hh = String(taken.hour).padStart(2, "0");
  const mm = String(taken.minute).padStart(2, "0");
  return `${taken.day} ${MONTHS_SHORT[taken.month - 1]} ${taken.year}, ${hh}:${mm}`;
}

/**
 * Sort an array of photo objects according to a sort strategy.
 * Returns a new sorted array without mutating input. Ties keep their input order.
 *
 * @param {Array<object>} photos
 * @param {'date-desc'|'date-asc'|'name-asc'|'name-desc'|'tags-desc'} strategy
 * @param {{ basis?: 'capture'|'upload' }} [options] date sorts use takenAt ("capture", default)
 *   or createdAt ("upload", used by #/recent and #/latest)
 * @returns {Array<object>}
 */
export function sortPhotos(photos, strategy = "date-desc", options = {}) {
  if (!Array.isArray(photos)) return [];
  const list = [...photos];
  const dateKey = options.basis === "upload" ? uploadMs : captureSortMs;

  switch (strategy) {
    case "date-asc":
      return list.sort((a, b) => dateKey(a) - dateKey(b));

    case "name-asc":
      return list.sort((a, b) => {
        const na = (a.filename || a.description || a.id || "").toLowerCase();
        const nb = (b.filename || b.description || b.id || "").toLowerCase();
        return na.localeCompare(nb);
      });

    case "name-desc":
      return list.sort((a, b) => {
        const na = (a.filename || a.description || a.id || "").toLowerCase();
        const nb = (b.filename || b.description || b.id || "").toLowerCase();
        return nb.localeCompare(na);
      });

    case "tags-desc":
      return list.sort((a, b) => {
        const ta = (a.tags || a.categories || []).length;
        const tb = (b.tags || b.categories || []).length;
        return tb - ta;
      });

    case "date-desc":
    default:
      return list.sort((a, b) => dateKey(b) - dateKey(a));
  }
}

/**
 * Filter an array of photo objects by upload time (day, week, month).
 * Upload-based on purpose: #/recent and #/latest describe what was uploaded.
 *
 * @param {Array<object>} photos
 * @param {'day'|'week'|'month'} timeframe
 * @param {number} [nowMs] - Reference timestamp in milliseconds (defaults to Date.now())
 * @returns {Array<object>}
 */
export function filterPhotosByTimeframe(photos, timeframe = "week", nowMs = Date.now()) {
  if (!Array.isArray(photos) || !photos.length) return [];

  const msMap = {
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    month: 30 * 24 * 60 * 60 * 1000,
  };
  const duration = msMap[timeframe] || msMap.week;
  const cutoff = nowMs - duration;

  return sortPhotos(
    photos.filter((p) => uploadMs(p) >= cutoff),
    "date-desc",
    { basis: "upload" }
  );
}

/**
 * Group photos by upload-time buckets (Today, Yesterday, This Week, Month Year).
 *
 * @param {Array<object>} photos
 * @param {number} [nowMs] - Optional reference time for testing
 * @returns {Array<{ label: string, photos: Array<object> }>}
 */
export function groupPhotosByDate(photos, nowMs = Date.now()) {
  if (!Array.isArray(photos) || !photos.length) return [];

  // Ensure sorted by upload time descending first
  const sorted = sortPhotos(photos, "date-desc", { basis: "upload" });
  const groups = new Map();

  const oneDayMs = 86400 * 1000;
  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - oneDayMs;
  const startOfSevenDays = startOfToday - 6 * oneDayMs;

  for (const photo of sorted) {
    const ts = uploadMs(photo);
    const pDate = new Date(ts);

    let label = "";
    if (ts >= startOfToday) {
      label = "Today";
    } else if (ts >= startOfYesterday) {
      label = "Yesterday";
    } else if (ts >= startOfSevenDays) {
      label = "This Week";
    } else {
      label = pDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });
      if (label === "Invalid Date" || !ts) {
        label = "Earlier Moments";
      }
    }

    if (!groups.has(label)) {
      groups.set(label, []);
    }
    groups.get(label).push(photo);
  }

  return Array.from(groups.entries()).map(([label, items]) => ({
    label,
    photos: items,
  }));
}

/**
 * Orders a collection of DOM elements visually (top-to-bottom, left-to-right).
 * Uses getBoundingClientRect() when available in browser environments,
 * falling back to DOM order when layout coordinates are unavailable.
 *
 * @param {HTMLElement} containerEl
 * @returns {Array<HTMLElement>}
 */
export function getVisualPhotoItems(containerEl) {
  if (!containerEl || typeof containerEl.querySelectorAll !== "function") return [];
  const items = Array.from(containerEl.querySelectorAll(".photo-item"));
  if (items.length <= 1) return items;

  // Check if elements have valid bounding rects (browser environment)
  const rects = items.map((el) => (typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null));
  const hasLayout = rects.some((r) => r && (r.width > 0 || r.height > 0 || r.top > 0 || r.left > 0));

  if (!hasLayout) {
    return items;
  }

  // Calculate adaptive row threshold based on item heights
  const heights = rects.map((r) => r?.height || 0).filter((h) => h > 0);
  const minHeight = heights.length ? Math.min(...heights) : 40;
  const rowThreshold = Math.max(15, minHeight * 0.35);

  const indexed = items.map((el, i) => ({ el, rect: rects[i] || { top: 0, left: 0 } }));
  indexed.sort((a, b) => {
    const dY = a.rect.top - b.rect.top;
    if (Math.abs(dY) > rowThreshold) {
      return dY;
    }
    return a.rect.left - b.rect.left;
  });

  return indexed.map((x) => x.el);
}

/**
 * Returns photo objects corresponding to the visible photo grid elements in their visual order on screen.
 *
 * @param {HTMLElement} gridEl
 * @param {Array<object>} photos
 * @returns {Array<object>}
 */
export function getPhotosInVisualOrder(gridEl, photos) {
  if (!Array.isArray(photos) || !photos.length) return [];
  if (!gridEl) return photos;

  const photoMap = new Map();
  for (const p of photos) {
    if (p && p.id != null) {
      photoMap.set(String(p.id), p);
    }
  }

  const visualItems = getVisualPhotoItems(gridEl);
  const visualPhotos = [];
  const seen = new Set();

  for (const item of visualItems) {
    const id = item?.dataset?.id;
    if (id && photoMap.has(id) && !seen.has(id)) {
      seen.add(id);
      visualPhotos.push(photoMap.get(id));
    }
  }

  // If visual items matched, return them; otherwise fallback to input photos
  return visualPhotos.length ? visualPhotos : photos;
}

