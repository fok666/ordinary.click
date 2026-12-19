// ordinary.click — Tags panel selection (multi-select + range) and mobile double-tap helper

import { foldTag } from "./tag-rules.js";

export function createTagSelection() {
  const keys = new Set(); // folded tag names
  let anchor = null;

  return {
    get anchor() {
      return anchor;
    },
    has(name) {
      return keys.has(foldTag(name));
    },
    selected(storedTags) {
      return storedTags.filter((t) => keys.has(foldTag(t.name)));
    },
    toggle(storedTags, name, range = false) {
      const targetKey = foldTag(name);
      const index = storedTags.findIndex((t) => foldTag(t.name) === targetKey);
      if (index < 0) return false;
      if (range && anchor !== null && anchor < storedTags.length) {
        const lo = Math.min(anchor, index);
        const hi = Math.max(anchor, index);
        for (let i = lo; i <= hi; i++) keys.add(foldTag(storedTags[i].name));
        return true;
      }
      if (!keys.delete(targetKey)) keys.add(targetKey);
      anchor = index;
      return keys.has(targetKey);
    },
    setSelected(name, on) {
      const key = foldTag(name);
      if (on) keys.add(key);
      else keys.delete(key);
    },
    selectAll(storedTags) {
      for (const t of storedTags) keys.add(foldTag(t.name));
    },
    prune(storedTags) {
      const valid = new Set(storedTags.map((t) => foldTag(t.name)));
      for (const k of [...keys]) {
        if (!valid.has(k)) keys.delete(k);
      }
      if (anchor !== null && anchor >= storedTags.length) anchor = null;
    },
    clear() {
      keys.clear();
      anchor = null;
    },
  };
}

export function createDoubleTapDetector({
  maxDelayMs = 350,
  maxMovePx = 15,
  now = () => Date.now(),
} = {}) {
  let start = null;
  let lastKey = "";
  let lastTime = 0;

  return {
    onTouchStart(touch) {
      start = touch && typeof touch.clientX === "number" && typeof touch.clientY === "number"
        ? { x: touch.clientX, y: touch.clientY }
        : null;
    },
    onTouchEnd(name, touch) {
      const movedTooFar =
        start &&
        touch &&
        typeof touch.clientX === "number" &&
        typeof touch.clientY === "number" &&
        Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > maxMovePx;
      start = null;
      if (movedTooFar) {
        lastKey = "";
        lastTime = 0;
        return false;
      }
      const key = foldTag(name);
      const t = now();
      if (key && key === lastKey && t - lastTime <= maxDelayMs) {
        lastKey = "";
        lastTime = 0;
        return true;
      }
      lastKey = key;
      lastTime = t;
      return false;
    },
    reset() {
      start = null;
      lastKey = "";
      lastTime = 0;
    },
  };
}
