// ordinary.click — Nominatim place search (explicit trigger, 1 request per second)

export const NOMINATIM_SEARCH = "https://nominatim.openstreetmap.org/search";
export const MIN_QUERY = 2;
export const RATE_MS = 1000;

export function nominatimUrl(query) {
  return `${NOMINATIM_SEARCH}?${new URLSearchParams({ format: "json", q: query, limit: "5", addressdetails: "0" })}`;
}

export function createPlaceSearch({
  fetchFn = (u, i) => fetch(u, i),
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onResults = () => {},
} = {}) {
  let lastSent = -Infinity;
  let held = null;
  let seq = 0;

  function drop() {
    if (held !== null) clearTimer(held);
    held = null;
  }

  async function send(q) {
    lastSent = now();
    const my = ++seq;
    try {
      const res = await fetchFn(nominatimUrl(q), { headers: { accept: "application/json" } });
      if (my !== seq) return;
      if (!res.ok) return onResults([]);
      const body = await res.json();
      if (my !== seq) return;
      onResults(Array.isArray(body) ? body.slice(0, 5) : []);
    } catch (e) {
      if (my === seq) onResults([]);
    }
  }

  function search(getQuery) {
    const q = String(getQuery()).trim();
    if (q.length < MIN_QUERY) {
      drop();
      seq += 1;
      onResults([]);
      return;
    }
    if (now() - lastSent < RATE_MS) {
      drop();
      held = setTimer(() => {
        held = null;
        search(getQuery);
      }, lastSent + RATE_MS - now());
      return;
    }
    drop();
    send(q);
  }

  return {
    search,
    cancel() {
      drop();
      seq += 1;
    },
  };
}
