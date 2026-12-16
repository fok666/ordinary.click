// Route router: which hashes Route claims and what a hashchange does while Route is shown.

const ALWAYS_OTHER = new Set(["/stream", "/tags", "/categories", "/collections", "/map"]);
const GATED_OTHER = {
  "/spatial": "spatialHome",
  "/cloud": "tagCloud",
  "/random": "randomRoute",
  "/latest": "latestRoute",
  "/recent": "recentRoute",
  "/favorites": "favorites",
  "/search": "instantSearch",
};
const NEAR_RE = /^\/near\/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/;
const WHEN_RE = /^\/when\/\d{4}-\d{2}-\d{2},(?:day|week|month)$/;
const TAG_RE = /^\/(?:t|c)\/(.+)$/;
const COLLECTION_RE = /^\/collection\/(.+)$/;

export function routeClaims(fullHash, isEnabled) {
  if (!isEnabled("routeHome")) return false;
  const path = String(fullHash).split("?")[0];
  if (ALWAYS_OTHER.has(path)) return false;
  if (Object.hasOwn(GATED_OTHER, path)) return !isEnabled(GATED_OTHER[path]);
  return !(NEAR_RE.test(path) || WHEN_RE.test(path) || TAG_RE.test(path) || COLLECTION_RE.test(path));
}

export function hashAction({ routeShown, fullHash, isEnabled } = {}) {
  return routeShown && routeClaims(fullHash, isEnabled) ? "handoff" : "render";
}
