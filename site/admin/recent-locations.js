// ordinary.click — recent locations storage rules (oc.recent-locations)

export const RECENT_KEY = "oc.recent-locations";
export const RECENT_MAX = 10;

export function loadRecents(storage) {
  try {
    const list = JSON.parse(storage.getItem(RECENT_KEY));
    if (!Array.isArray(list)) return [];
    return list.filter(
      (e) => e !== null && typeof e === "object" && Number.isFinite(Number(e.lat)) && Number.isFinite(Number(e.lng)),
    );
  } catch {
    return [];
  }
}

const key = (e) => `${Number(e.lat).toFixed(5)},${Number(e.lng).toFixed(5)}`;

export function pushRecent(storage, { name, lat, lng }) {
  const label = String(name ?? "").trim() || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  const entry = { name: label, lat, lng };
  const next = [entry, ...loadRecents(storage).filter((e) => key(e) !== key(entry))].slice(0, RECENT_MAX);
  try {
    storage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable or full: recents are best-effort
  }
  return next;
}
