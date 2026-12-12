// ordinary.click — lazy Leaflet mini-map behind #meta-location-map

export const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const TILE_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>';
export const WORLD_VIEW = [20, 0];
export const WORLD_ZOOM = 2;
export const PLACE_ZOOM = 13;

export function validCoords(lat, lng) {
  if (String(lat).trim() === "" || String(lng).trim() === "") return null;
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return [a, b];
}

export function createMiniMap(container, onPick) {
  let map = null;
  let marker = null;

  function place(c) {
    if (marker) marker.setLatLng(c);
    else marker = L.marker(c).addTo(map);
  }

  function unplace() {
    if (marker) marker.remove();
    marker = null;
  }

  return {
    expand(lat, lng) {
      if (typeof globalThis.L === "undefined") {
        container.textContent = "Map unavailable.";
        return;
      }
      if (!map) {
        map = L.map(container);
        L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTRIBUTION }).addTo(map);
        map.on("click", (e) => {
          // wrap() only when out of range: its modular arithmetic adds float noise to in-range longitudes
          const p = Math.abs(e.latlng.lng) > 180 ? e.latlng.wrap() : e.latlng;
          place([p.lat, p.lng]);
          map.panTo([p.lat, p.lng]);
          onPick(p.lat, p.lng);
        });
      }
      const c = validCoords(lat, lng);
      if (c) {
        map.setView(c, PLACE_ZOOM);
        place(c);
      } else {
        map.setView(WORLD_VIEW, WORLD_ZOOM);
        unplace();
      }
      map.invalidateSize();
    },
    sync(lat, lng) {
      if (!map) return;
      const c = validCoords(lat, lng);
      if (c) {
        place(c);
        map.panTo(c);
      } else {
        unplace();
      }
    },
    focus(lat, lng) {
      if (!map) return;
      place([lat, lng]);
      map.setView([lat, lng], Math.max(map.getZoom(), PLACE_ZOOM));
    },
    destroy() {
      map?.remove();
      map = null;
      marker = null;
    },
  };
}
