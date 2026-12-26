// ordinary.click — Route data index
//
// Pure, DOM-free photo index and steps Route forks by.

import { captureSortMs, parseTakenAt } from "./sorter.js";
import { TIME_UNITS, TIME_FORK_MIN, isCalendarDate, windowAround } from "./time-forks.js";

export const foldTag = (s) => (s || "").toLowerCase().normalize("NFKD").replace(/\p{M}+/gu, "");

const HEX64 = /^[0-9a-f]{64}$/;
const GEO_RE = /^g:([0-9a-f]{64})@(1|25)$/;
// Time step: photos taken around a date (docs/specs/time-forks.md D2), e.g. "d:2024-05-10,week".
const TIME_RE = /^d:(\d{4}-\d{2}-\d{2}),(day|week|month)$/;
const DAY_FMT = { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" };
const MONTH_FMT = { month: "long", year: "numeric", timeZone: "UTC" };
const NF = new Intl.NumberFormat("en-US");

export function capFirst(s) {
  s = String(s == null ? "" : s);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function fmtNum(n) {
  return NF.format(n);
}

export function coordsText(lat, lng) {
  return `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? "N" : "S"} ${Math.abs(lng).toFixed(2)}° ${lng >= 0 ? "E" : "W"}`;
}

export function proseText(desc) {
  return String(desc == null ? "" : desc)
    .replace(/#[\p{L}\p{N}_]*/gu, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?])/g, "$1")
    .trim();
}

export function shorten(s, n) {
  if (s.length <= n) return s;
  let c = s.slice(0, n - 1);
  const sp = c.lastIndexOf(" ");
  if (sp > n * 0.55) c = c.slice(0, sp);
  return c + "…";
}

const mkSet = (arr) => ({ arr, set: new Set(arr), size: arr.length });

const haversine = (a, b) => {
  const R = Math.PI / 180;
  const dla = (b.lat - a.lat) * R;
  const dlo = (b.lng - a.lng) * R;
  const h =
    Math.sin(dla / 2) ** 2 + Math.cos(a.lat * R) * Math.cos(b.lat * R) * Math.sin(dlo / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
};

// Newest capture first (takenAt, else upload time; see sorter.js captureSortMs).
const byNewest = (a, b) =>
  captureSortMs(b) - captureSortMs(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const rawTags = (p) => (p.tags || p.categories || []).map((t) => String(t).trim());

export function buildRouteData(photos, catalog) {
  const num = (v) => (v == null || v === "" ? NaN : Number(v));
  const sorted = (photos || []).filter((p) => p && p.ready !== false).sort(byNewest);
  const P = sorted.map((p, i) => {
    const lat = num(p.latitude);
    const lng = num(p.longitude);
    const gps = Number.isFinite(lat) && Number.isFinite(lng);
    const w = Number(p.width);
    const h = Number(p.height);
    const tags = [...new Set(rawTags(p).map(foldTag).filter(Boolean))];
    return {
      i,
      id: p.id,
      url: p.url,
      thumb: p.thumb,
      w,
      h,
      ar: w && h ? w / h : 1.5,
      tags,
      coll: p.collectionId || "",
      desc: proseText(p.description),
      // Seconds. A takenAt wall time is read as UTC: format it with timeZone "UTC".
      t: captureSortMs(p) / 1000,
      takenAt: parseTakenAt(p.takenAt) ? p.takenAt : "", // time steps count capture dates only (spec D6)
      lat: gps ? lat : null,
      lng: gps ? lng : null,
      gps,
    };
  });
  const N = P.length;
  const idx = new Map(P.map((p) => [p.id, p.i]));

  // Tag spellings: first one met newest-first names the step.
  const spelling = new Map();
  for (const src of sorted) {
    for (const t of rawTags(src)) {
      const k = foldTag(t);
      if (k && !spelling.has(k)) spelling.set(k, t);
    }
  }
  const titles = new Map(((catalog && catalog.collections) || []).map((c) => [c.id, c.title]));

  const steps = new Map();
  const add = (k, i) => {
    const a = steps.get(k);
    if (a) a.push(i);
    else steps.set(k, [i]);
  };
  for (const p of P) {
    p.tags.forEach((t) => add("t:" + t, p.i));
    if (p.coll) add("c:" + p.coll, p.i);
  }
  for (const [k, arr] of steps) steps.set(k, mkSet(arr));

  // Single-link geo clusters at 1 km and 25 km.
  const CL = { 1: new Map(), 25: new Map() }; // photo -> representative index
  const CM = { 1: new Map(), 25: new Map() }; // representative -> set
  const G = P.filter((p) => p.gps).map((p) => p.i);
  const n = G.length;
  for (const R of [1, 25]) {
    const par = G.map((_, k) => k);
    const find = (x) => {
      while (par[x] !== x) {
        par[x] = par[par[x]];
        x = par[x];
      }
      return x;
    };
    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++)
        if (haversine(P[G[a]], P[G[b]]) <= R) par[find(a)] = find(b);
    const groups = new Map();
    for (let q = 0; q < n; q++) {
      const r = find(q);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(G[q]);
    }
    for (const mem of groups.values()) {
      mem.sort((x, y) => x - y);
      CM[R].set(mem[0], mkSet(mem));
      mem.forEach((i) => CL[R].set(i, mem[0]));
    }
  }
  const geoKey = (i, R) => {
    const r = CL[R].get(i);
    return r === undefined || !HEX64.test(P[r].id) ? null : `g:${P[r].id}@${R}`;
  };

  // Time steps: dated photos sorted by takenAt; a window is a binary-searched slice.
  const dated = P.filter((p) => p.takenAt).sort((a, b) => (a.takenAt < b.takenAt ? -1 : a.takenAt > b.takenAt ? 1 : a.i - b.i));
  const lowerBound = (t) => {
    let lo = 0;
    let hi = dated.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (dated[mid].takenAt < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  // day and week: centred windows (spec D2). month on Route: the calendar month (spec D5a).
  const timeRange = (date, unit) => {
    const ym = date.slice(0, 7);
    const w = unit === "month" ? { from: ym + "-01T00:00", to: ym + "-31T23:59" } : windowAround(date, unit);
    // Inclusive: takenAt is fixed-width "YYYY-MM-DDTHH:MM", so to + "\uffff" sorts after every t <= to.
    return w ? [lowerBound(w.from), lowerBound(w.to + "\uffff")] : [0, 0];
  };
  const timeSets = new Map(); // kept apart from steps so startKeys never lists time steps
  const timeSet = (key) => {
    if (timeSets.has(key)) return timeSets.get(key);
    const m = TIME_RE.exec(key);
    let s = null;
    if (m && isCalendarDate(m[1])) {
      const [a, b] = timeRange(m[1], m[2]);
      if (b > a) s = mkSet(dated.slice(a, b).map((p) => p.i).sort((x, y) => x - y));
    }
    timeSets.set(key, s);
    return s;
  };
  // Per spec D3: a window needs TIME_FORK_MIN photos and is dropped when it is the same set as a kept
  // one (the month is not nested in the week). Windows are slices of `dated`: same set = same [a, b).
  const timeKeysByDate = new Map(); // keysOfPhoto runs for every lane photo (tip row): compute once per date
  const timeKeys = (i) => {
    const t = P[i].takenAt;
    if (!t) return [];
    const date = t.slice(0, 10);
    if (timeKeysByDate.has(date)) return timeKeysByDate.get(date);
    const out = [];
    const kept = new Set();
    for (const unit of Object.keys(TIME_UNITS)) {
      const [a, b] = timeRange(date, unit);
      if (b - a < TIME_FORK_MIN || kept.has(`${a},${b}`)) continue;
      // One month key per calendar month, so every photo of the month forks into the same lane.
      out.push(`d:${unit === "month" ? date.slice(0, 8) + "01" : date},${unit}`);
      kept.add(`${a},${b}`);
    }
    timeKeysByDate.set(date, out);
    return out;
  };

  const setOf = (key) => {
    const s = steps.get(key);
    if (s) return s;
    if (key.charAt(0) === "d") return timeSet(key);
    const m = GEO_RE.exec(key);
    if (!m) return null;
    const rep = idx.get(m[1]);
    const g = rep === undefined ? undefined : CM[m[2]].get(rep);
    if (!g) return null;
    steps.set(key, g);
    return g;
  };

  const keysOfPhoto = (i) => {
    const p = P[i];
    const out = p.tags.map((t) => "t:" + t);
    if (p.coll) out.push("c:" + p.coll);
    if (p.gps) {
      const k1 = geoKey(i, 1);
      const k25 = geoKey(i, 25);
      if (k1) out.push(k1);
      if (k25) {
        const n1 = CM[1].get(CL[1].get(i)).size;
        const n25 = CM[25].get(CL[25].get(i)).size;
        if (n25 >= 1.5 * n1 && n25 >= n1 + 5) out.push(k25);
      }
    }
    return out.concat(timeKeys(i));
  };

  const coordsOf = (i) => {
    const p = P[i];
    return p && p.gps ? coordsText(p.lat, p.lng) : "";
  };

  const stepName = (key) => {
    const m = GEO_RE.exec(key);
    if (m) return m[2] === "1" ? "In the vicinity" : "In the area";
    const tm = TIME_RE.exec(key);
    if (tm) {
      const d = new Date(tm[1] + "T00:00Z");
      if (tm[2] === "month") return d.toLocaleDateString("en", MONTH_FMT);
      const day = d.toLocaleDateString("en", DAY_FMT);
      return tm[2] === "day" ? day : `Week of ${day}`;
    }
    const id = key.slice(2);
    if (key.charAt(0) === "t") return capFirst(spelling.get(id) || id);
    return capFirst(titles.get(id) || "Collection");
  };

  // Label in "More": time steps read from the open photo ("around that day"); others use stepName.
  const forkName = (key) => {
    const tm = TIME_RE.exec(key);
    if (!tm) return stepName(key);
    return tm[2] === "month" ? `More from ${stepName(key)}` : `around that ${tm[2]}`;
  };

  const capName = (key) => {
    const m = GEO_RE.exec(key);
    if (m) {
      const rep = idx.get(m[1]);
      return rep === undefined ? stepName(key) : `${stepName(key)} · ${coordsOf(rep)}`;
    }
    return stepName(key);
  };

  const sameSet = (a, b) => {
    if (!a || !b) return false;
    const s = a.size <= b.size ? a : b;
    const g = s === a ? b : a;
    if (!g.size || s.size / g.size < 0.7) return false;
    let c = 0;
    for (const j of s.arr) if (g.set.has(j)) c++;
    return c / s.size >= 0.85;
  };

  const startKeys = () => [...steps.keys()].filter((k) => k.charAt(0) !== "g" && k.charAt(0) !== "d");

  return { P, N, idx, setOf, keysOfPhoto, stepName, forkName, capName, sameSet, startKeys, coordsOf };
}
