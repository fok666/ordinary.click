// ordinary.click — sequential per-photo PUT runner behind batch paint and inline remove
import { nextCategories } from "./tag-rules.js";

export const paintTag = async ({ photos, name, add, save, onUpdate } = {}) => {
  let changed = 0;
  for (const p of photos) {
    const next = nextCategories(p.categories || [], name, add);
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
