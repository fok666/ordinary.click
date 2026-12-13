// ordinary.click — Route state controller
//
// DOM-free lane stack, focus, history writes, strand visibility timing,
// auto-hide preference and key policy. Collaborators are injected.

import { makeLane, validChild, holdsFocus, jointOf } from "./route-lanes.js";
import { buildRouteHash, restoreLanes } from "./route-hash.js";

const MAX_DEPTH = 6;
const REPLACE_MS = 250;
const HIDE_MS = 200;
const STORE_KEY = "oc.route.map";

export function createRouteState({ D, hash, history, location, clock, storage, onChange } = {}) {
  let lanes = restoreLanes(D, typeof hash === "string" ? hash : "");
  let vis = holdsFocus(lanes);
  let replaceTimer = null;
  const hideTimers = new Map();

  let autoHide = false;
  try {
    autoHide = storage.getItem(STORE_KEY) === "auto";
  } catch (e) {
    autoHide = false;
  }

  const cur = () => lanes[lanes.length - 1];
  const clampFocus = (L, k) => Math.max(0, Math.min(L.total - 1, k));

  function clearReplace() {
    if (replaceTimer !== null) clock.clearTimeout(replaceTimer);
    replaceTimer = null;
  }

  function clearHides() {
    for (const t of hideTimers.values()) clock.clearTimeout(t);
    hideTimers.clear();
  }

  // Strands shown or hidden at once from holdsFocus, no delay.
  function resetVisibility() {
    clearHides();
    vis = holdsFocus(lanes);
  }

  // A strand shows at once; it hides only after holdsFocus stayed false for HIDE_MS.
  function evaluateVisibility() {
    const hf = holdsFocus(lanes);
    hf.forEach((holds, q) => {
      if (holds) {
        if (hideTimers.has(q)) clock.clearTimeout(hideTimers.get(q));
        hideTimers.delete(q);
        vis[q] = true;
      } else if (vis[q] && !hideTimers.has(q)) {
        hideTimers.set(
          q,
          clock.setTimeout(() => {
            hideTimers.delete(q);
            vis[q] = false;
            onChange("strands");
          }, HIDE_MS)
        );
      }
    });
  }

  function commit() {
    clearReplace();
    const h = buildRouteHash(D, lanes);
    if (h !== location.hash) history.pushState(null, "", h);
    resetVisibility();
    onChange("structure");
  }

  function setFocus(k) {
    const L = cur();
    const next = clampFocus(L, k);
    if (next === L.focus) return;
    L.focus = next;
    onChange("focus");
    clearReplace();
    replaceTimer = clock.setTimeout(() => {
      replaceTimer = null;
      const h = buildRouteHash(D, lanes);
      if (h !== location.hash) history.replaceState(null, "", h);
    }, REPLACE_MS);
    evaluateVisibility();
  }

  function returnTo(lane, k) {
    lanes = lanes.slice(0, lane + 1);
    const L = cur();
    L.focus = clampFocus(L, k);
    commit();
  }

  return {
    get lanes() {
      return lanes;
    },
    focusId() {
      const L = cur();
      return L.total ? D.P[L.arr[L.focus]].id : null;
    },
    fork(lane, i, key) {
      const base = lanes[lane];
      if (base.path.length >= MAX_DEPTH) return;
      if (i != null && base.pos[i] < 0) return;
      if (!D.setOf(key)) return;
      const J = i != null ? i : null;
      const child = makeLane(D, base.path.concat([key]), J, base.path.length ? base.rootJ : null);
      if (!validChild(D, base, child)) return;
      lanes = lanes.slice(0, lane + 1);
      if (J != null) base.focus = base.pos[J];
      lanes.push(child);
      commit();
    },
    returnTo,
    moveFocus(delta) {
      setFocus(cur().focus + delta);
    },
    setFocus,
    arrowDown() {
      const d = lanes.length - 1;
      if (d >= 1) returnTo(d - 1, jointOf(lanes, d - 1));
    },
    restore(fullHash) {
      clearReplace();
      lanes = restoreLanes(D, fullHash);
      resetVisibility();
      onChange("structure");
    },
    visibleStrands() {
      const out = [];
      vis.forEach((v, q) => {
        if (v) out.push(q);
      });
      return out;
    },
    hiddenCount() {
      let n = 0;
      for (let q = 1; q < vis.length; q++) if (!vis[q]) n++;
      return n;
    },
    get autoHide() {
      return autoHide;
    },
    toggleAutoHide() {
      autoHide = !autoHide;
      try {
        storage.setItem(STORE_KEY, autoHide ? "auto" : "shown");
      } catch (e) {
        // preference just won't persist
      }
    },
    autoHideLabel: () => (autoHide ? "Thumbnails · auto-hide" : "Thumbnails · shown"),
    destroy() {
      clearReplace();
      clearHides();
    },
  };
}

const HANDLED_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowDown", "m", "M"]);
const TEXT_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA"]);

export function shouldHandleKey(event, { overlayOpen, menuOpen } = {}) {
  if (overlayOpen || menuOpen) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const t = event.target;
  if (t && (TEXT_TAGS.has(t.tagName) || t.isContentEditable)) return false;
  return HANDLED_KEYS.has(event.key);
}
