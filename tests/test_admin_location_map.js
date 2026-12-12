// Unit tests for the lazy Leaflet mini-map behind #meta-location-map (recording fake L).
// Run: node --test tests/test_admin_location_map.js

import test from "node:test";
import assert from "node:assert/strict";

import {
  TILE_URL,
  TILE_ATTRIBUTION,
  WORLD_VIEW,
  WORLD_ZOOM,
  PLACE_ZOOM,
  validCoords,
  createMiniMap,
} from "../site/admin/location-map.js";

const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>';

// Leaflet 1.9.4 LatLng.wrap longitude formula.
function wrapLng(lng) {
  return lng === 180 ? 180 : ((((lng + 180) % 360) + 360) % 360) - 180;
}

function makeFakeMap(container) {
  return {
    container,
    removed: false,
    calls: [],
    center: null,
    zoom: 2,
    handlers: {},
    markers: [],
    removeCount: 0,
    setView(c, z) {
      this.calls.push(["setView", c, z]);
      this.center = c;
      this.zoom = z;
      return this;
    },
    panTo(c) {
      this.calls.push(["panTo", c]);
      this.center = c;
      return this;
    },
    invalidateSize() {
      this.calls.push(["invalidateSize"]);
      return this;
    },
    getZoom() {
      return this.zoom;
    },
    on(type, fn) {
      this.handlers[type] = fn;
      return this;
    },
    remove() {
      this.removeCount += 1;
      this.removed = true;
      this.calls.push(["remove"]);
    },
  };
}

// The map expand() created, or an inert unrecorded stand-in when expand built none (red
// skeleton), so the WHEN still runs and the THEN assertions fail on the neutral value.
function mapOf(env) {
  return env.maps[0] ?? makeFakeMap({});
}

function installFakeL() {
  const saved = globalThis.L;
  const maps = [];
  const tileLayers = [];
  const fake = {
    map(container) {
      if (maps.some((m) => m.container === container && !m.removed)) {
        throw new Error("Map container is already initialized.");
      }
      const map = makeFakeMap(container);
      maps.push(map);
      return map;
    },
    tileLayer(url, opts) {
      const layer = {
        url,
        opts,
        map: null,
        addTo(map) {
          this.map = map;
          return this;
        },
      };
      tileLayers.push(layer);
      return layer;
    },
    marker(latlng) {
      const marker = {
        latlng,
        removeCount: 0,
        map: null,
        addTo(map) {
          this.map = map;
          map.markers.push(this);
          return this;
        },
        setLatLng(ll) {
          this.latlng = ll;
          return this;
        },
        getLatLng() {
          return this.latlng;
        },
        remove() {
          this.removeCount += 1;
          if (this.map) this.map.markers = this.map.markers.filter((m) => m !== this);
        },
      };
      return marker;
    },
  };
  globalThis.L = fake;
  return {
    maps,
    tileLayers,
    restore() {
      if (saved === undefined) delete globalThis.L;
      else globalThis.L = saved;
    },
  };
}

function click(map, lat, lng) {
  map.handlers.click?.({
    latlng: {
      lat,
      lng,
      wrap() {
        return { lat, lng: wrapLng(lng) };
      },
    },
  });
}

function setViewCalls(map) {
  return map.calls.filter((c) => c[0] === "setView");
}

function panToCalls(map) {
  return map.calls.filter((c) => c[0] === "panTo");
}

function setup(fn) {
  return () => {
    const env = installFakeL();
    try {
      fn(env);
    } finally {
      env.restore();
    }
  };
}

function build(onPick = () => {}) {
  const container = { textContent: "" };
  return { container, mini: createMiniMap(container, onPick) };
}

test("exports the documented constants", () => {
  assert.equal(TILE_URL, "https://tile.openstreetmap.org/{z}/{x}/{y}.png");
  assert.equal(TILE_ATTRIBUTION, ATTRIBUTION);
  assert.deepEqual(WORLD_VIEW, [20, 0]);
  assert.equal(WORLD_ZOOM, 2);
  assert.equal(PLACE_ZOOM, 13);
});

test("validCoords parses valid pairs and rejects blank, non-finite and out-of-range input", () => {
  assert.deepEqual(validCoords("47.3769", "8.5417"), [47.3769, 8.5417]);
  assert.deepEqual(validCoords("0", "180"), [0, 180]);
  assert.equal(validCoords("", "8.5"), null);
  assert.equal(validCoords("46.5", ""), null);
  assert.equal(validCoords("91", "0"), null);
  assert.equal(validCoords("0", "-180.5"), null);
  assert.equal(validCoords("abc", "1"), null);
});

test("validCoords accepts the exact boundary values and rejects just beyond them", () => {
  assert.deepEqual(validCoords("90", "0"), [90, 0]);
  assert.deepEqual(validCoords("-90", "0"), [-90, 0]);
  assert.deepEqual(validCoords("0", "-180"), [0, -180]);
  assert.equal(validCoords("-90.5", "0"), null);
  assert.equal(validCoords("0", "180.5"), null);
});

test("expand with coordinates builds the map, tile layer, view and one marker", setup((env) => {
  const { container, mini } = build();
  mini.expand("47.3769", "8.5417");

  assert.equal(env.maps.length, 1);
  const map = env.maps[0];
  assert.equal(map.container, container);
  assert.equal(env.tileLayers.length, 1);
  assert.equal(env.tileLayers[0].url, TILE_URL);
  assert.deepEqual(env.tileLayers[0].opts, { maxZoom: 19, attribution: ATTRIBUTION });
  assert.equal(env.tileLayers[0].map, map);
  assert.deepEqual(setViewCalls(map), [["setView", [47.3769, 8.5417], 13]]);
  assert.equal(map.markers.length, 1);
  assert.deepEqual(map.markers[0].getLatLng(), [47.3769, 8.5417]);
  assert.equal(map.calls.filter((c) => c[0] === "invalidateSize").length, 1);
}));

test("expand with empty inputs shows the world view without a marker", setup((env) => {
  const { mini } = build();
  mini.expand("", "");

  assert.equal(env.maps.length, 1);
  const map = env.maps[0];
  assert.deepEqual(setViewCalls(map), [["setView", [20, 0], 2]]);
  assert.equal(map.markers.length, 0);
  assert.equal(map.calls.filter((c) => c[0] === "invalidateSize").length, 1);
}));

test("re-expanding reuses the map and resets the view and marker from the inputs", setup((env) => {
  const { mini } = build();
  mini.expand("47.3769", "8.5417");
  const map = mapOf(env);
  assert.equal(map.markers.length, 1);

  // Cleared inputs: world view, marker removed, same map instance.
  mini.expand("", "");
  assert.equal(env.maps.length, 1);
  assert.equal(env.tileLayers.length, 1);
  assert.equal(map.markers.length, 0);
  let views = setViewCalls(map);
  assert.deepEqual(views[views.length - 1], ["setView", [20, 0], 2]);
  assert.equal(map.calls.filter((c) => c[0] === "invalidateSize").length, 2);

  // New coordinates: place view, exactly one marker again.
  mini.expand("46.2044", "6.1432");
  assert.equal(env.maps.length, 1);
  assert.equal(map.markers.length, 1);
  assert.deepEqual(map.markers[0].getLatLng(), [46.2044, 6.1432]);
  views = setViewCalls(map);
  assert.deepEqual(views[views.length - 1], ["setView", [46.2044, 6.1432], 13]);
  assert.equal(map.calls.filter((c) => c[0] === "invalidateSize").length, 3);
}));

test("map click places a marker, pans and reports the wrapped coordinates", setup((env) => {
  const picks = [];
  const { mini } = build((lat, lng) => picks.push([lat, lng]));
  mini.expand("", "");
  const map = mapOf(env);
  const viewCallsAfterExpand = setViewCalls(map).length;

  click(map, 46.5196534, 6.6322731);

  assert.deepEqual(picks, [[46.5196534, 6.6322731]]);
  assert.equal(map.markers.length, 1);
  assert.deepEqual(map.markers[0].getLatLng(), [46.5196534, 6.6322731]);
  assert.deepEqual(panToCalls(map), [["panTo", [46.5196534, 6.6322731]]]);
  assert.equal(setViewCalls(map).length, viewCallsAfterExpand);
}));

test("map click wraps a longitude past the antimeridian", setup((env) => {
  const picks = [];
  const { mini } = build((lat, lng) => picks.push([lat, lng]));
  mini.expand("", "");
  const map = mapOf(env);

  click(map, 20, 370.5);

  assert.deepEqual(picks, [[20, 10.5]]);
  assert.equal(map.markers.length, 1);
  assert.deepEqual(map.markers[0].getLatLng(), [20, 10.5]);
}));

test("sync with valid manual input places a marker and pans without changing zoom", setup((env) => {
  const { mini } = build();
  mini.expand("46.5", "");
  const map = mapOf(env);
  const viewCallsAfterExpand = setViewCalls(map).length;

  mini.sync("46.5", "7.25");

  assert.equal(map.markers.length, 1);
  assert.deepEqual(map.markers[0].getLatLng(), [46.5, 7.25]);
  assert.deepEqual(panToCalls(map), [["panTo", [46.5, 7.25]]]);
  assert.equal(setViewCalls(map).length, viewCallsAfterExpand);
  assert.equal(map.zoom, 2);
}));

test("sync with invalid manual input removes the marker", setup((env) => {
  const { mini } = build();
  mini.expand("47.3769", "8.5417");
  const map = mapOf(env);
  const marker = map.markers[0];

  mini.sync("", "8.5417");

  assert.equal(marker?.removeCount, 1);
  assert.equal(map.markers.length, 0);
}));

test("focus places a marker and zooms to at least the place zoom", setup((env) => {
  const { mini } = build();
  mini.expand("", "");
  const map = mapOf(env);

  mini.focus(47.3744489, 8.5410422);

  assert.equal(map.markers.length, 1);
  assert.deepEqual(map.markers[0].getLatLng(), [47.3744489, 8.5410422]);
  const views = setViewCalls(map);
  assert.deepEqual(views[views.length - 1], ["setView", [47.3744489, 8.5410422], 13]);
}));

test("focus keeps a zoom that is already closer than the place zoom", setup((env) => {
  const { mini } = build();
  mini.expand("47.3769", "8.5417");
  const map = mapOf(env);
  map.zoom = 16;

  mini.focus(46.2044, 6.1432);

  assert.equal(map.markers.length, 1);
  assert.deepEqual(map.markers[0].getLatLng(), [46.2044, 6.1432]);
  const views = setViewCalls(map);
  assert.deepEqual(views[views.length - 1], ["setView", [46.2044, 6.1432], 16]);
}));

test("sync, focus and destroy before expand are no-ops", setup((env) => {
  const { mini } = build();
  assert.doesNotThrow(() => mini.sync("46.5", "7.25"));
  assert.doesNotThrow(() => mini.focus(46.5, 7.25));
  assert.doesNotThrow(() => mini.destroy());
  assert.equal(env.maps.length, 0);
}));

test("destroy then expand builds a fresh map on the same container", setup((env) => {
  const { container, mini } = build();
  mini.expand("47.3769", "8.5417");
  const first = mapOf(env);

  mini.destroy();
  assert.equal(first.removeCount, 1);

  assert.doesNotThrow(() => mini.expand("46.2044", "6.1432"));
  assert.equal(env.maps.length, 2);
  const second = env.maps[1];
  assert.equal(second.container, container);
  assert.equal(first.removeCount, 1);
  assert.equal(second.markers.length, 1);
  assert.deepEqual(second.markers[0].getLatLng(), [46.2044, 6.1432]);
  assert.deepEqual(setViewCalls(second), [["setView", [46.2044, 6.1432], 13]]);
}));

test("without Leaflet expand reports the map as unavailable and nothing throws", setup(() => {
  delete globalThis.L;
  const { container, mini } = build();

  assert.doesNotThrow(() => mini.expand("47", "8"));
  assert.equal(container.textContent, "Map unavailable.");
  assert.doesNotThrow(() => mini.sync("47", "8"));
  assert.doesNotThrow(() => mini.focus(47, 8));
  assert.doesNotThrow(() => mini.destroy());
}));
