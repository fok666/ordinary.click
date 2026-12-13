// ordinary.click — Route hash grammar
//
// Pure, DOM-free hash building, recognition and lane restore.

import { makeLane, validChild } from "./route-lanes.js";

const MAX_SEGMENTS = 6;

export function isRouteHash(fullHash) {
  return /^(\/|\/r\/[^?]*)?(\?.*)?$/.test(fullHash);
}

export function buildRouteHash(D, lanes) {
  const parts = [];
  for (let q = 1; q < lanes.length; q++) {
    const L = lanes[q];
    parts.push(encodeURIComponent(L.path[q - 1]) + "~" + (L.J != null ? D.P[L.J].id : ""));
  }
  const cur = lanes[lanes.length - 1];
  const at = cur.total ? "?at=" + D.P[cur.arr[cur.focus]].id : "";
  return "#/" + (parts.length ? "r/" + parts.join("/") : "") + at;
}

export function restoreLanes(D, fullHash) {
  const queryAt = fullHash.indexOf("?");
  const path = (queryAt >= 0 ? fullHash.slice(0, queryAt) : fullHash).replace(/^\/r\//, "");
  const at = new URLSearchParams(queryAt >= 0 ? fullHash.slice(queryAt + 1) : "").get("at");
  const lanes = [makeLane(D, [], null, null)];
  path
    .split("/")
    .filter(Boolean)
    .slice(0, MAX_SEGMENTS)
    .forEach((part) => {
      const tilde = part.lastIndexOf("~");
      const forkId = tilde >= 0 ? part.slice(tilde + 1) : "";
      let key;
      try {
        key = decodeURIComponent(tilde >= 0 ? part.slice(0, tilde) : part);
      } catch (e) {
        return;
      }
      if (!D.setOf(key)) return;
      const base = lanes[lanes.length - 1];
      if (base.path.includes(key)) return;
      let J = D.idx.has(forkId) ? D.idx.get(forkId) : null;
      if (base.path.length && (J == null || base.pos[J] < 0)) J = base.arr[base.focus];
      const L = makeLane(D, base.path.concat([key]), J, base.path.length ? base.rootJ : null);
      if (!validChild(D, base, L)) return;
      if (J != null) base.focus = base.pos[J];
      lanes.push(L);
    });
  const last = lanes[lanes.length - 1];
  const ai = at && D.idx.has(at) ? D.idx.get(at) : -1;
  last.focus = ai >= 0 && last.pos[ai] >= 0 ? last.pos[ai] : 0;
  return lanes;
}
