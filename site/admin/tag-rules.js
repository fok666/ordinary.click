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

const hasTag = (categories, name) => {
  const f = foldTag(name);
  return categories.some((c) => foldTag(c) === f);
};

export function chipState(selectedPhotos, name) {
  const n = selectedPhotos.filter((p) => hasTag(p.categories || [], name)).length;
  if (n === 0) return "off";
  return n === selectedPhotos.length ? "on" : "partial";
}

export function nextCategories(categories, name, add) {
  const has = hasTag(categories, name);
  if (add) {
    return has || categories.length >= MAX_TAGS_PER_PHOTO
      ? null
      : [...categories, name];
  }
  if (!has) return null;
  const f = foldTag(name);
  return categories.filter((c) => foldTag(c) !== f);
}

export function countLabel(n) {
  if (n === 0) return "Select photos, then click a tag to paint it on";
  return n === 1 ? "1 photo selected" : `${n} photos selected`;
}
