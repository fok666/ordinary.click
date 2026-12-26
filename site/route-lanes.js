// ordinary.click — Route lanes
//
// Pure, DOM-free lane construction and per-lane texts.

import { fmtNum, shorten } from "./route-data.js";

const isGeo = (key) => key.charAt(0) === "g";
// Geo and week steps lower-case inside a label ("in the vicinity", "in the area", "week of ..."); a day or month is a date.
const lowerInside = (key) => isGeo(key) || /^d:.*,week$/.test(key);

// Step name; geo steps read "In the vicinity" / "In the area" first in a label, lower-cased inside one.
const nm = (D, key, first) => {
  const s = D.stepName(key);
  return !first && lowerInside(key) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
};

export function makeLane(D, path, J, parentRoot) {
  const N = D.N;
  const k = path.length;
  const key = new Uint16Array(N);
  path.forEach((s, j) => {
    const st = D.setOf(s);
    if (!st) return;
    const b = 1 << j;
    for (let x = 0; x < st.size; x++) key[st.arr[x]] |= b;
  });
  const set = [];
  if (!k) {
    for (let i = 0; i < N; i++) set.push(i);
  } else {
    for (let i = 0; i < N; i++) if (key[i]) set.push(i);
    set.sort((a, b) => key[b] - key[a] || a - b);
  }
  const setN = set.length;
  if (k && J != null && setN && key[J] && key[J] === key[set[0]]) {
    const at = set.indexOf(J);
    if (at > 0) {
      set.splice(at, 1);
      set.unshift(J);
    }
  }
  let rootJ = null;
  if (k === 1) rootJ = J != null ? J : setN ? set[0] : null;
  else if (k > 1) rootJ = parentRoot != null ? parentRoot : setN ? set[0] : null;
  // The lane order is the set followed by the flow-on photos, appended in place.
  const arr = set;
  if (k && rootJ != null) {
    const st0 = (rootJ + 1) % N;
    for (let t = 0; t < N; t++) {
      const ii = (st0 + t) % N;
      if (!key[ii]) arr.push(ii);
    }
  }
  const total = arr.length;
  const pos = new Int32Array(N).fill(-1);
  for (let q = 0; q < total; q++) pos[arr[q]] = q;

  let groups = [];
  if (k) {
    let start = 0;
    for (let q = 1; q <= setN; q++) {
      if (q === setN || key[arr[q]] !== key[arr[start]]) {
        groups.push({ start, n: q - start, label: groupLabel(D, path, key[arr[start]]) });
        start = q;
      }
    }
  }
  if (groups.length < 2) groups = [];
  const marks = groups.map((g) => ({ k: g.start, n: g.n, label: g.label, join: false }));
  if (k && rootJ != null && setN < N) marks.push({ k: setN, n: 0, label: "Back into Everything", join: true });

  const L = { path, J, rootJ, key, arr, pos, setN, total, marks, focus: 0 };
  if (J != null && pos[J] >= 0) L.focus = pos[J];
  return L;
}

export function validChild(D, base, L) {
  if (L.setN < 2) return false;
  return base.path.length ? L.setN > base.setN : L.setN < D.N;
}

export function groupLabel(D, path, K) {
  const bits = [];
  for (let j = path.length - 1; j >= 0; j--) if (K & (1 << j)) bits.push(j);
  if (!bits.length) return "Everything";
  if (bits.length === 1) {
    const name = nm(D, path[bits[0]], false);
    return bits[0] === 0 ? (isGeo(path[0]) ? "Rest " : "Rest of ") + name : "More " + name;
  }
  const contextBits = bits.slice(1);
  if (contextBits.every((b) => isGeo(path[b]))) return nm(D, path[bits[0]], true);
  const ctxs = contextBits.map((b) => nm(D, path[b], false));
  const more = ctxs.length > 1 ? " +" + (ctxs.length - 1) : "";
  return nm(D, path[bits[0]], true) + " in " + shorten(ctxs[0], 22) + more;
}

export function laneName(D, L) {
  return L.path.length ? D.stepName(L.path[L.path.length - 1]) : "Everything";
}

export function laneTitle(D, L, k, hidden) {
  const d = L.path.length;
  if (!d) return { name: "", sub: "", count: "" };
  if (k < L.setN) {
    const sub = d === 1 ? "from Everything" : "from " + D.capName(L.path[d - 2]);
    const count =
      fmtNum(L.setN) +
      " photographs" +
      (hidden > 0 ? ` · ${hidden === 1 ? "1 fork" : fmtNum(hidden) + " forks"} out of view` : "");
    return { name: laneName(D, L), sub, count };
  }
  return { name: "Everything", sub: "flowing on from " + laneName(D, L), count: fmtNum(D.N) + " photographs" };
}

export function posText(D, L, k) {
  return k < L.setN
    ? "No. " + fmtNum(k + 1) + " / " + fmtNum(L.setN)
    : "Everything · No. " + fmtNum(D.P[L.arr[k]].i + 1) + " / " + fmtNum(D.N);
}

export function holdsFocus(lanes) {
  const d = lanes.length - 1;
  const cur = lanes[d];
  const out = [];
  for (let q = 0; q < d; q++) {
    out.push(q === 0 || (cur.key[cur.arr[cur.focus]] & ((1 << q) - 1)) !== 0);
  }
  return out;
}

export function jointOf(lanes, q) {
  const L = lanes[q];
  const ch = lanes[q + 1];
  if (!ch) return L.focus;
  const jp = ch.J != null ? ch.J : ch.rootJ;
  return jp != null && L.pos[jp] >= 0 ? L.pos[jp] : L.focus;
}
