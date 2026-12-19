// ordinary.click — multi-select model over the in-memory photos array

import { foldTag } from "./tag-rules.js";

export function createSelection() {
  const ids = new Set();
  let anchor = null;
  let anchorId = null;
  return {
    get anchor() {
      return anchor;
    },
    has: (id) => ids.has(id),
    selected: (photos) => photos.filter((p) => p.ready && ids.has(p.id)),
    toggleAt(photos, index, range) {
      const photo = photos[index];
      if (!photo?.ready) return;
      if (range && anchor !== null) {
        const lo = Math.min(anchor, index);
        const hi = Math.max(anchor, index);
        for (let i = lo; i <= hi; i++) {
          if (photos[i]?.ready) ids.add(photos[i].id);
        }
        return;
      }
      if (!ids.delete(photo.id)) ids.add(photo.id);
      anchor = index;
      anchorId = photo.id;
    },
    selectAll(photos) {
      for (const p of photos) if (p.ready) ids.add(p.id);
    },
    clear() {
      ids.clear();
      anchor = null;
      anchorId = null;
    },
    // Keeps the ids whose photo is still ready and present; the anchor only while the same photo is still at its index.
    prune(photos) {
      for (const id of [...ids]) {
        if (!photos.some((p) => p.ready && p.id === id)) ids.delete(id);
      }
      const kept = anchor !== null && photos[anchor]?.ready && photos[anchor].id === anchorId;
      if (!kept) {
        anchor = null;
        anchorId = null;
      }
    },
    addTagged(photos, name) {
      const f = foldTag(name);
      for (const p of photos) {
        if (p.ready && (p.categories || []).some((c) => foldTag(c) === f)) ids.add(p.id);
      }
    },
  };
}
