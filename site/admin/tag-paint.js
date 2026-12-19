// ordinary.click — sequential per-photo PUT runner behind tag stamping and inline remove
import { nextCategoriesForStamp } from "./tag-rules.js";

export const stampTags = async ({ photos, names, add, save, onUpdate } = {}) => {
  let changed = 0;
  for (const p of photos) {
    const next = nextCategoriesForStamp(p.categories || [], names, add);
    if (next === null) continue;
    try {
      const res = await save(p.id, next);
      p.categories = Array.isArray(res?.categories) ? res.categories : next;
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

// Sequential approveAiTags PUT per photo (bulk "Approve AI tags"); stops at the first failure.
export const approveAiPhotos = async ({ photos, approve, onUpdate } = {}) => {
  let changed = 0;
  for (const p of photos) {
    try {
      const res = await approve(p.id);
      p.categories = Array.isArray(res?.categories) ? res.categories : p.categories;
      p.ai_tags = [];
      changed += 1;
      onUpdate?.(p);
    } catch (error) {
      return { changed, error };
    }
  }
  return { changed, error: null };
};
