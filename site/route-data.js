// ordinary.click — Route data index
//
// Pure, DOM-free photo index and steps Route forks by.

import { captureSortMs } from "./sorter.js";

export const foldTag = (s) => (s || "").toLowerCase().normalize("NFKD").replace(/\p{M}+/gu, "");

const HEX64 = /^[0-9a-f]{64}$/;
const GEO_RE = /^g:([0-9a-f]{64})@(1|25)$/;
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
      takenAt: p.takenAt || "", // time forks (time-forks.js) count capture dates only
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

  const setOf = (key) => {
    const s = steps.get(key);
    if (s) return s;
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
    return out;
  };

  const coordsOf = (i) => {
    const p = P[i];
    return p && p.gps ? coordsText(p.lat, p.lng) : "";
  };

  const stepName = (key) => {
    const m = GEO_RE.exec(key);
    if (m) return `Within ${m[2]} km`;
    const id = key.slice(2);
    if (key.charAt(0) === "t") return capFirst(spelling.get(id) || id);
    return capFirst(titles.get(id) || "Collection");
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

  const startKeys = () => [...steps.keys()].filter((k) => k.charAt(0) !== "g");

  return { P, N, idx, setOf, keysOfPhoto, stepName, capName, sameSet, startKeys, coordsOf };
}
