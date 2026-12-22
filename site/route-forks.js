// ordinary.click — Route fork candidates
//
// Pure, DOM-free fork lists for a photo in a lane and the root "Start from" list.

import { fmtNum } from "./route-data.js";
import { jointOf } from "./route-lanes.js";

export const MAX_DEPTH = 6;

const GEO_RE = /^g:([0-9a-f]{64})@(1|25)$/;

const isGeoKey = (key) => key.charAt(0) === "g";
const isTimeKey = (key) => key.charAt(0) === "d";

// geo 0/1, time 1.5/1.6/1.7 (day, week, month: after places, before collections; not drawn as geo),
// collection 2, tag 3.
const TIME_RANK = { day: 1.5, week: 1.6, month: 1.7 };
const rankOf = (key) =>
  isGeoKey(key) ? (key.slice(-2) === "@1" ? 0 : 1)
    : isTimeKey(key) ? TIME_RANK[key.slice(key.lastIndexOf(",") + 1)]
    : key.charAt(0) === "c" ? 2 : 3;

// Near-duplicate sets merge, but never with a time window: windows nest by design (spec D3 drops an
// equal one), and a one-day album must keep its own fork rather than vanish into "that day".
const dupe = (D, ka, sa, kb, sb) => !isTimeKey(ka) && !isTimeKey(kb) && D.sameSet(sa, sb);

// A candidate fork (internal form keeps its set `s` for near-duplicate merging).
function candidate(D, L, key) {
  const k = L.path.length;
  if (k >= MAX_DEPTH || L.path.includes(key)) return null;
  const s = D.setOf(key);
  if (!s || s.size < 2) return null;
  let add = 0;
  let here = 0;
  if (!k) {
    add = s.size;
    here = s.size;
  } else {
    const full = (1 << k) - 1;
    for (const j of s.arr) {
      if (!L.key[j]) add++;
      else if (L.key[j] === full) here++;
    }
    if (add < 1) return null;
  }
  if (L.path.some((p) => dupe(D, p, D.setOf(p), key, s))) return null;
  const m = GEO_RE.exec(key);
  const label = D.stepName(key);
  return {
    key,
    rank: rankOf(key),
    s,
    add,
    here,
    total: k ? L.setN + add : s.size,
    label,
    sub: m ? D.coordsOf(D.idx.get(m[1])) : "",
    names: [label],
  };
}

// Sort by rank, add desc, label A-Z; a later near-duplicate joins the earlier kept one.
function mergeExits(D, cands) {
  cands.sort((a, b) => a.rank - b.rank || b.add - a.add || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const kept = [];
  for (const c of cands) {
    const k = kept.find((x) => dupe(D, x.key, x.s, c.key, c.s));
    if (k) {
      if (c.rank === 3 && !k.names.includes(c.label)) k.names.push(c.label);
    } else kept.push(c);
  }
  for (const k of kept) {
    if (k.names.length > 1) {
      k.sub = "";
      k.label =
        k.names.length > 2 ? k.names.slice(0, 2).join(" / ") + " +" + (k.names.length - 2) : k.names.join(" / ");
    }
  }
  return kept;
}

// The candidates of lane L for the given step keys, nulls dropped (not yet merged).
function candidatesOf(D, L, keys) {
  const cands = [];
  for (const key of keys) {
    const c = candidate(D, L, key);
    if (c) cands.push(c);
  }
  return cands;
}

export function forksFor(D, L, i) {
  return mergeExits(D, candidatesOf(D, L, D.keysOfPhoto(i))).map(({ s, ...f }) => f);
}

// Tip-row candidates of lane L: every step key of the lane's photos, merged once, first 30.
export function mapCandidates(D, L) {
  const keys = new Set();
  // ponytail: time steps stay out of the tip row (one per dated photo would crowd out tags); panel only.
  for (let x = 0; x < L.setN; x++) for (const key of D.keysOfPhoto(L.arr[x])) if (!isTimeKey(key)) keys.add(key);
  const kept = mergeExits(D, candidatesOf(D, L, keys));
  for (const c of kept) {
    let first = Infinity;
    for (const j of c.s.arr) if (L.pos[j] >= 0 && L.pos[j] < first) first = L.pos[j];
    c.first = first;
    c.geo = isGeoKey(c.key);
  }
  kept.sort((a, b) => b.total - a.total || a.first - b.first);
  return kept.slice(0, 30).map(({ s, ...f }) => f);
}

// Junction stubs of strand q: the junction photo's other forks, first 3.
export function stubForks(D, lanes, q) {
  const next = lanes[q + 1];
  if (!next) return [];
  const L = lanes[q];
  const step = next.path[next.path.length - 1];
  const stepSet = D.setOf(step);
  return forksFor(D, L, L.arr[jointOf(lanes, q)])
    .filter((f) => f.key !== step && !(stepSet && D.sameSet(D.setOf(f.key), stepSet)))
    .slice(0, 3)
    .map((f) => ({ ...f, geo: isGeoKey(f.key) }));
}

export function countText(c) {
  return c.here > 0 && c.here < c.total
    ? fmtNum(c.here) + " here · " + fmtNum(c.total) + " in all"
    : fmtNum(c.total) + " in all";
}

export function startsList(D) {
  const cands = [];
  for (const key of D.startKeys()) {
    const s = D.setOf(key);
    if (!s || s.size < 2 || s.size >= D.N) continue;
    const label = D.capName(key);
    cands.push({ key, rank: rankOf(key), s, add: s.size, total: s.size, label, names: [label], sub: "" });
  }
  const kept = mergeExits(D, cands);
  return kept
    .filter((c) => c.rank === 2)
    .concat(kept.filter((c) => c.rank === 3).slice(0, 12))
    .map(({ key, rank, label, total }) => ({ key, rank, label, total }));
}
