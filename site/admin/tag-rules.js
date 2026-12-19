// ordinary.click — pure tag rules shared by the batch tag bar, paint runner and cards

export const MAX_TAGS_PER_PHOTO = 25;

export const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}_ .\-]{0,63}$/u;

export const foldTag = (s) =>
  String(s).toLowerCase().normalize("NFKD").replace(/\p{M}+/gu, "");

export function normalizeTagName(raw) {
  const s = String(raw ?? "").trim().replace(/^#/, "").normalize("NFC");
  return NAME_RE.test(s) ? s : null;
}

export function paletteNames(photos, catalogTags) {
  const stored = new Map();
  for (const p of photos) {
    if (!p.ready) continue;
    for (const c of p.categories || []) {
      const k = foldTag(c);
      if (!stored.has(k)) stored.set(k, c);
    }
  }
  const canon = new Map();
  for (const t of catalogTags) {
    const k = foldTag(t.name);
    if (!canon.has(k)) canon.set(k, t.name);
  }
  return [...stored]
    .map(([k, s]) => canon.get(k) ?? s)
    .sort((a, b) => {
      const x = a.toLowerCase();
      const y = b.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
}

export const hasTag = (categories, name) => {
  const f = foldTag(name);
  return categories.some((c) => foldTag(c) === f);
};

export function hasAllTags(categories, names) {
  return Array.isArray(names) && names.length > 0 && names.every((n) => hasTag(categories || [], n));
}

export function nextCategoriesForStamp(categories, names, add) {
  if (!Array.isArray(names) || !names.length) return null;
  const list = categories || [];
  if (add) {
    const seen = new Set(list.map(foldTag));
    const out = [...list];
    for (const name of names) {
      if (out.length >= MAX_TAGS_PER_PHOTO) break;
      const k = foldTag(name);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(name);
    }
    return out.length === list.length ? null : out;
  }
  const drop = new Set(names.map(foldTag));
  const out = list.filter((c) => !drop.has(foldTag(c)));
  return out.length === list.length ? null : out;
}

export function nextCategories(categories, name, add) {
  return nextCategoriesForStamp(categories, [name], add);
}

export function countLabel(armedCount, selectedCount = 0) {
  const a = armedCount || 0;
  const s = selectedCount || 0;
  const tagsText = `${a} ${a === 1 ? "tag" : "tags"} armed`;
  const photosText = `${s} ${s === 1 ? "photo" : "photos"} selected`;
  if (a === 0 && s === 0) return "Select tags, then click photos to stamp";
  if (a > 0 && s === 0) return `${tagsText} — click photos to stamp`;
  if (a === 0 && s > 0) return photosText;
  return `${tagsText} · ${photosText}`;
}
