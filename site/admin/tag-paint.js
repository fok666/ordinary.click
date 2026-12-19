// ordinary.click — sequential per-photo PUT runner behind tag stamping and inline remove
import { nextCategoriesForStamp } from "./tag-rules.js";

// The response's effective tags drive the tag filter; drop a stale p.tags when the response has none.
const adoptTags = (p, res) => {
  if (Array.isArray(res?.tags)) p.tags = res.tags;
  else delete p.tags;
};

export const stampTags = async ({ photos, names, add, save, onUpdate } = {}) => {
  let changed = 0;
  for (const p of photos) {
    const next = nextCategoriesForStamp(p.categories || [], names, add);
    if (next === null) continue;
    try {
      const res = await save(p.id, next);
      p.categories = Array.isArray(res?.categories) ? res.categories : next;
      adoptTags(p, res);
      changed += 1;
      onUpdate?.(p);
    } catch (error) {
      return { changed, error };
    }
  }
  return { changed, error: null };
};

export const paintTag = ({ photos, name, add, save, onUpdate } = {}) =>
  stampTags({ photos, names: [name], add, save, onUpdate });

// Sequential collectionId PUT per photo already elsewhere (null removes); stops at the first failure.
export const setCollection = async ({ photos, collectionId, save, onUpdate } = {}) => {
  let changed = 0;
  for (const p of photos) {
    if ((p.collectionId || null) === collectionId) continue;
    try {
      await save(p.id, collectionId);
      if (collectionId) p.collectionId = collectionId;
      else delete p.collectionId;
      changed += 1;
      onUpdate?.(p);
    } catch (error) {
      return { changed, error };
    }
  }
  return { changed, error: null };
};

// Sequential approveAiTags PUT per photo (bulk "Approve AI tags"); stops at the first failure.
export const approveAiPhotos = async ({ photos, approve, onUpdate } = {}) => {
  let changed = 0;
  for (const p of photos) {
    try {
      const res = await approve(p.id);
      p.categories = Array.isArray(res?.categories) ? res.categories : p.categories;
      adoptTags(p, res);
      p.ai_tags = [];
      changed += 1;
      onUpdate?.(p);
    } catch (error) {
      return { changed, error };
    }
  }
  return { changed, error: null };
};

// Sequential latitude/longitude PUT per photo not already at the pair; stops at the first failure.
// Resolves { changed, total, error }: total counts the photos it set out to write.
export const setLocation = async ({ photos, lat, lng, save, onUpdate } = {}) => {
  const todo = photos.filter((p) => !(p.latitude === lat && p.longitude === lng));
  let changed = 0;
  for (const p of todo) {
    try {
      await save(p.id, lat, lng);
      p.latitude = lat;
      p.longitude = lng;
      changed += 1;
      onUpdate?.(p);
    } catch (error) {
      return { changed, total: todo.length, error };
    }
  }
  return { changed, total: todo.length, error: null };
};
