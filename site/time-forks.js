// ordinary.click — Time-proximity forks ("around that day / week / month")
//
// Pure, DOM-free helpers. A fork is a calendar window centred on a photo's
// capture date (takenAt). Windows compare wall-time strings, no timezone.
//
//   #/when/<YYYY-MM-DD>,<day|week|month>   photos taken within the window

import { parseTakenAt, sortPhotos } from "./sorter.js";

// Half-width of each window in calendar days: day = that date only,
// week = 3 days either side (7 days), month = 15 days either side (31 days).
export const TIME_UNITS = { day: 0, week: 3, month: 15 };

// A fork is offered only when its window holds at least this many dated photos
// (the anchor photo included).
export const TIME_FORK_MIN = 3;

const WHEN_ROUTE_RE = /^(\d{4}-\d{2}-\d{2}),(day|week|month)$/;
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];

/**
 * Validate a YYYY-MM-DD calendar date (no zone). Rejects Feb 30, month 13, etc.
 *
 * @param {unknown} date
 * @returns {boolean}
 */
export function isCalendarDate(date) {
  return typeof date === "string" && parseTakenAt(`${date}T00:00`) !== null;
}

/**
 * Parse the body of a #/when/ route: "<YYYY-MM-DD>,<unit>".
 *
 * @param {unknown} body
 * @returns {{ date: string, unit: 'day'|'week'|'month' } | null}
 */
export function parseWhenRoute(body) {
  const m = WHEN_ROUTE_RE.exec(typeof body === "string" ? body : "");
  if (!m || !isCalendarDate(m[1])) return null;
  return { date: m[1], unit: m[2] };
}

/**
 * Hash for a window, e.g. "#/when/2026-12-16,week".
 *
 * @param {string} date YYYY-MM-DD
 * @param {'day'|'week'|'month'} unit
 * @returns {string}
 */
export function whenHref(date, unit) {
  return `#/when/${date},${unit}`;
}

/**
 * Add calendar days to a YYYY-MM-DD date. Month and year boundaries and leap
 * days come from the Date calendar; the arithmetic runs in UTC so no zone shifts it.
 *
 * @param {string} date YYYY-MM-DD
 * @param {number} days may be negative
 * @returns {string} YYYY-MM-DD
 */
export function shiftDate(date, days) {
  const [y, mo, d] = date.split("-").map(Number);
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d + days);
  return dt.toISOString().slice(0, 10);
}

/**
 * Inclusive takenAt bounds of the window centred on a date.
 *
 * @param {string} date YYYY-MM-DD (the anchor photo's calendar date)
 * @param {'day'|'week'|'month'} unit
 * @returns {{ from: string, to: string } | null} "YYYY-MM-DDTHH:MM" bounds, null when invalid
 */
export function windowAround(date, unit) {
  if (!isCalendarDate(date) || !(unit in TIME_UNITS)) return null;
  const n = TIME_UNITS[unit];
  return { from: `${shiftDate(date, -n)}T00:00`, to: `${shiftDate(date, n)}T23:59` };
}

/**
 * Photos whose takenAt falls inside the window, oldest first. Photos without a
 * valid takenAt never match; their upload time does not stand in for a capture date.
 *
 * @param {Array<object>} photos
 * @param {{ from: string, to: string } | null} win
 * @returns {Array<object>}
 */
export function photosInWindow(photos, win) {
  if (!Array.isArray(photos) || !win) return [];
  const inside = photos.filter((p) => {
    const t = p?.takenAt;
    return parseTakenAt(t) !== null && t >= win.from && t <= win.to;
  });
  return sortPhotos(inside, "date-asc");
}

/**
 * The time forks offered around a date: one per unit whose window holds at least
 * TIME_FORK_MIN dated photos. A unit whose window holds exactly as many photos as
 * the next smaller kept unit is the same set, so it is dropped. Windows nest, so
 * equal counts mean equal sets.
 *
 * @param {Array<object>} photos
 * @param {string} date YYYY-MM-DD, the anchor photo's calendar date
 * @returns {Array<{ unit: 'day'|'week'|'month', count: number, date: string }>} day, week, month order
 */
export function timeForks(photos, date) {
  if (!isCalendarDate(date)) return [];
  const forks = [];
  let previous = 0;
  for (const unit of Object.keys(TIME_UNITS)) {
    const count = photosInWindow(photos, windowAround(date, unit)).length;
    if (count < TIME_FORK_MIN || count === previous) continue;
    forks.push({ unit, count, date });
    previous = count;
  }
  return forks;
}

/**
 * Human label for a calendar date, e.g. "16 December 2026".
 *
 * @param {string} date YYYY-MM-DD
 * @returns {string} empty when the date is invalid
 */
export function formatDay(date) {
  if (!isCalendarDate(date)) return "";
  const [y, mo, d] = date.split("-").map(Number);
  return `${d} ${MONTHS_LONG[mo - 1]} ${y}`;
}
