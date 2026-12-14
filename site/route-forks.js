// ordinary.click — Route fork candidates
//
// Pure, DOM-free fork lists for a photo in a lane and the root "Start from" list.

import { fmtNum } from "./route-data.js";

export const MAX_DEPTH = 6;

const GEO_RE = /^g:([0-9a-f]{64})@(1|25)$/;

const rankOf = (key) =>
  key.charAt(0) === "g" ? (key.slice(-2) === "@1" ? 0 : 1) : key.charAt(0) === "c" ? 2 : 3;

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
  if (L.path.some((p) => D.sameSet(D.setOf(p), s))) return null;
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
    const k = kept.find((x) => D.sameSet(x.s, c.s));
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

export function forksFor(D, L, i) {
  const cands = [];
  for (const key of D.keysOfPhoto(i)) {
    const c = candidate(D, L, key);
    if (c) cands.push(c);
  }
  return mergeExits(D, cands).map(({ s, ...f }) => f);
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
