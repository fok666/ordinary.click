// ordinary.click — Route hit testing
//
// Pure, DOM-free hit test over the map model from route-geometry. One typed
// target serves hover and click alike, so the panel and the return agree.

import { growH, junctionH, magnify, restIndex, stubEnds } from "./route-geometry.js";

function markerHit(M, x, y) {
  let best = null;
  let bestD = Infinity;
  for (const m of M.markers) {
    const dx = Math.abs(x - m.x);
    const dy = Math.abs(y - m.y);
    if (dx > 7 || dy > 7 || dx + dy >= bestD) continue;
    bestD = dx + dy;
    best = { kind: "marker", lane: m.lane, k: m.k, i: m.i, x: m.x, y: m.y };
  }
  return best;
}

// The hovered strand's drawn grown photo under (x, y), when it is not strand S.
function grownPhotoHit(M, S, x, y) {
  const H = M.hov && M.strands.find((T) => T.q === M.hov.q);
  if (!H || H === S || !H.grown) return null;
  for (const it of H.grown.items) {
    if (Math.abs(x - it.x) <= it.w / 2 && Math.abs(y - H.y) <= it.h / 2) {
      return { kind: "photo", strand: H.q, lane: H.q, k: it.k, i: it.i };
    }
  }
  return null;
}

function stubHit(M, x, y) {
  for (let n = 0; n < M.strands.length; n++) {
    const S = M.strands[n];
    if (!S.stubs.length) continue;
    const next = M.strands[n + 1];
    for (const e of stubEnds(S, junctionH(S))) {
      const bottom = next && e.ey < next.y ? Math.min(e.ey + 9, (e.ey + next.y) / 2) : e.ey + 9;
      if (x < e.ex - 9 || x > e.ex + 9 || y < e.ey - 9 || y > bottom) continue;
      if (next && e.ey >= next.y && Math.abs(y - next.y) <= 6) continue;
      const over = grownPhotoHit(M, S, x, y);
      if (over) return over;
      return { kind: "stub", strand: S.q, lane: S.q, j: e.j, i: M.lanes[S.q].arr[S.layout.s], key: e.key };
    }
  }
  return null;
}

function branchHit(branches, x, y) {
  for (const b of branches) {
    if (x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2) return { kind: "branch", lane: b.lane, i: b.i, key: b.key };
  }
  return null;
}

function tickHit(M, x, y) {
  if (y < M.top || y > M.top + M.sc.mainRow) return null;
  let best = null;
  let bestD = Infinity;
  for (const t of M.ticks) {
    const dx = Math.abs(x - t.x);
    if (dx >= 6 || dx >= bestD) continue;
    bestD = dx;
    best = { kind: "tick", mi: t.mi };
  }
  return best;
}

function echoHit(M, x, y) {
  for (const S of M.strands) {
    const { entry, XE, EH, EW } = S.layout;
    if (S.q < 1 || entry == null) continue;
    if (Math.abs(x - XE) > EW / 2 + 3 || Math.abs(y - S.y) > EH / 2 + 3) continue;
    const k = M.lanes[S.q - 1].arr.indexOf(entry);
    if (k < 0) continue;
    return { kind: "echo", strand: S.q, lane: S.q - 1, k, i: entry };
  }
  return null;
}

// The hovered strand keeps the pointer within its grown reach, never within 6 px of a neighbouring row.
function stickyStrand(M, y) {
  const n = M.hov ? M.strands.findIndex((S) => S.q === M.hov.q) : -1;
  if (n < 0) return null;
  const S = M.strands[n];
  const up = M.strands[n - 1];
  const down = M.strands[n + 1];
  const ok =
    Math.abs(y - S.y) <= growH(S.jh) / 2 + 3 && (!up || y >= up.y + 6) && (!down || y <= down.y - 6);
  return ok ? S : null;
}

// The strand row nearest y, when y is within half the gap to its closest neighbour (at least 6 px).
function nearestStrand(M, y) {
  let near = null;
  let nearD = Infinity;
  for (const S of M.strands) {
    const dist = Math.abs(y - S.y);
    if (dist < nearD) {
      nearD = dist;
      near = S;
    }
  }
  if (!near) return null;
  let gap = 30;
  for (const S of M.strands) if (S !== near) gap = Math.min(gap, Math.abs(S.y - near.y));
  return nearD > Math.max(6, gap / 2) ? null : near;
}

function strandHit(M, x, y) {
  if (y < M.top + M.sc.mainRow) return null;
  const near = stickyStrand(M, y) || nearestStrand(M, y);
  if (!near) return null;
  const q = near.q;
  if (x < M.sc.gx0 - 4) return { kind: "gutter", lane: q };
  if (x < near.layout.minX || x > M.sc.gx1) return null;
  let best = null;
  let bestD = Infinity;
  for (const it of magnify(near.layout, restIndex(near.layout, x)).items) {
    const dx = Math.abs(x - it.x);
    if (dx < bestD) {
      bestD = dx;
      best = it;
    }
  }
  return best && { kind: "photo", strand: q, lane: q, k: best.k, i: best.i };
}

// Hits that stand for a photo: the panel describes it and a click returns to it.
const isPhotoHit = (hit) => hit.kind === "photo" || hit.kind === "echo" || hit.kind === "marker";

export function hitTest(M, x, y, { branches = [] } = {}) {
  return (
    stubHit(M, x, y) ||
    markerHit(M, x, y) ||
    branchHit(branches, x, y) ||
    tickHit(M, x, y) ||
    echoHit(M, x, y) ||
    strandHit(M, x, y)
  );
}

export function panelTarget(hit) {
  if (!hit || !isPhotoHit(hit)) return null;
  return { lane: hit.lane, i: hit.i };
}

export function returnTarget(lanes, hit) {
  if (!hit) return null;
  if (hit.kind === "gutter") return { lane: hit.lane, k: lanes[hit.lane].focus };
  if (isPhotoHit(hit)) return { lane: hit.lane, k: hit.k };
  return null;
}

export function forkTarget(hit) {
  return hit && (hit.kind === "stub" || hit.kind === "branch") ? { lane: hit.lane, i: hit.i, key: hit.key } : null;
}

export function cursorFor(hit) {
  return hit && (isPhotoHit(hit) || forkTarget(hit)) ? "pointer" : "default";
}

export function scrubAt(M, x, y) {
  const { gx0, gx1, gw, mainRow } = M.sc;
  if (y < M.top || y >= M.top + mainRow || x < gx0 - 8 || x > gx1 + 8) return null;
  const n = M.lanes[M.d].total;
  return Math.round(Math.min(1, Math.max(0, (x - gx0) / gw)) * (n - 1));
}
