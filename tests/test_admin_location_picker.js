// Unit tests for the #meta-modal location picker controller (fake DOM elements, fake L,
// fake storage, fake fetch, fake clock and timers; the three helper modules run for real).
// Run: node --test tests/test_admin_location_picker.js

import test from "node:test";
import assert from "node:assert/strict";

import { createLocationPicker } from "../site/admin/location-picker.js";

const RECENT_KEY = "oc.recent-locations";
const ZURICH_URL = "https://nominatim.openstreetmap.org/search?format=json&q=Zurich&limit=5&addressdetails=0";
const GENEVA_URL = "https://nominatim.openstreetmap.org/search?format=json&q=Geneva&limit=5&addressdetails=0";
const ZURICH_ALTSTADT_URL =
  "https://nominatim.openstreetmap.org/search?format=json&q=Z%C3%BCrich+Altstadt&limit=5&addressdetails=0";
const ALPS_URL = "https://nominatim.openstreetmap.org/search?format=json&q=Alps&limit=5&addressdetails=0";
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>';

// Copy of admin.js's esc.
const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// Leaflet 1.9.4 LatLng.wrap longitude formula.
function wrapLng(lng) {
  return lng === 180 ? 180 : ((((lng + 180) % 360) + 360) % 360) - 180;
}

class FakeEl {
  constructor(props = {}) {
    this.value = "";
    this.innerHTML = "";
    this.hidden = false;
    this.textContent = "";
    this.listeners = {};
    Object.assign(this, props);
  }

  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }

  dispatch(type, extra = {}) {
    const event = {
      type,
      target: extra.target ?? this,
      key: extra.key,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
    };
    for (const fn of this.listeners[type] ?? []) fn(event);
    return event;
  }
}

// A clicked control: closest("[data-action]") resolves to itself.
function control(dataset) {
  const c = { dataset, closest: (sel) => (sel === "[data-action]" ? c : null) };
  return c;
}

function makeFakeMap(container) {
  return {
    container,
    removed: false,
    calls: [],
    zoom: 2,
    handlers: {},
    markers: [],
    removeCount: 0,
    setView(c, z) {
      this.calls.push(["setView", c, z]);
      this.zoom = z;
      return this;
    },
    panTo(c) {
      this.calls.push(["panTo", c]);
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
    },
  };
}

function installFakeL() {
  const saved = globalThis.L;
  const maps = [];
  const tileLayers = [];
  globalThis.L = {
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
      return {
        latlng,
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
          if (this.map) this.map.markers = this.map.markers.filter((m) => m !== this);
        },
      };
    },
  };
  return {
    maps,
    tileLayers,
    restore() {
      if (saved === undefined) delete globalThis.L;
      else globalThis.L = saved;
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 3; i += 1) await new Promise((r) => setImmediate(r));
};

// Runs fn(env) with a fake L installed, a picker built over fake elements and fake services.
function withEnv(fn, { stored } = {}) {
  return async () => {
    const lenv = installFakeL();
    try {
      const store = new Map();
      if (stored !== undefined) store.set(RECENT_KEY, stored);
      const setItemCalls = [];
      const storage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => {
          setItemCalls.push([k, v]);
          store.set(k, v);
        },
      };

      const clock = { t: 0 };
      const timers = [];
      const fetches = [];
      const routes = new Map();
      const fetchFn = (url, init) => {
        fetches.push({ url, init });
        const route = routes.get(url);
        if (!route) return Promise.reject(new TypeError(`no fake route for ${url}`));
        return route.promise;
      };
      const respond = (url, status, body) => {
        routes.set(url, { promise: Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body }) });
      };
      const hold = (url) => {
        const d = {};
        const promise = new Promise((resolve) => {
          d.resolve = (status, body) => resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
        });
        routes.set(url, { promise });
        return d;
      };

      const els = {
        modal: new FakeEl(),
        search: new FakeEl(),
        searchBtn: new FakeEl(),
        results: new FakeEl(),
        lat: new FakeEl(),
        lng: new FakeEl(),
        mapBtn: new FakeEl(),
        map: new FakeEl({ hidden: true }),
        recent: new FakeEl(),
      };

      const picker = createLocationPicker({
        els,
        esc,
        storage,
        search: {
          fetchFn,
          now: () => clock.t,
          setTimer: (f, ms) => {
            const h = { fn: f, ms, cleared: false };
            timers.push(h);
            return h;
          },
          clearTimer: (h) => {
            h.cleared = true;
          },
        },
      });

      await fn({
        els,
        picker,
        storage,
        store,
        setItemCalls,
        clock,
        timers,
        fetches,
        respond,
        hold,
        maps: lenv.maps,
        tileLayers: lenv.tileLayers,
      });
    } finally {
      lenv.restore();
    }
  };
}

// Fires a Leaflet map click on the first map, if one exists (inert at the red skeleton).
function mapClick(env, lat, lng) {
  env.maps[0]?.handlers.click?.({
    latlng: {
      lat,
      lng,
      wrap() {
        return { lat, lng: wrapLng(lng) };
      },
    },
  });
}

const setViews = (map) => map.calls.filter((c) => c[0] === "setView");
const panTos = (map) => map.calls.filter((c) => c[0] === "panTo");

const chip = (name, lat, lng) =>
  `<button type="button" class="recent-loc-chip" data-action="pick-recent" data-name="${esc(name)}" data-lat="${lat}" data-lng="${lng}">${esc(name)}</button>`;

const resultLi = (i) =>
  `<li data-action="pick-place" data-name="${esc(i.display_name)}" data-lat="${esc(i.lat)}" data-lng="${esc(i.lon)}">${esc(i.display_name)}</li>`;

// ---- Behaviors ----

test("open renders escaped recent chips and leaves the map collapsed with no fetch", withEnv(async (env) => {
  env.els.map.hidden = true;
  env.picker.open();

  assert.equal(env.els.recent.hidden, true);
  assert.equal(
    env.els.recent.innerHTML,
    `<span class="recent-label">Recent</span>${chip("Zürich <City>", 47.3769, 8.5417)}`,
  );
  assert.equal(env.els.map.hidden, true);
  assert.equal(env.maps.length, 0);
  assert.equal(env.fetches.length, 0);
}, { stored: '[{"name":"Zürich <City>","lat":47.3769,"lng":8.5417}]' }));

test("open with corrupt stored recents does not throw and renders no chips", withEnv(async (env) => {
  assert.doesNotThrow(() => env.picker.open());
  assert.equal(env.els.recent.innerHTML, "");
}, { stored: "{bad" }));

test("open renders at most 10 chips, the first 10 in stored order", withEnv(async (env) => {
  env.picker.open();

  const html = env.els.recent.innerHTML;
  const chips = html.match(/class="recent-loc-chip"/g) ?? [];
  assert.equal(chips.length, 10);
  const names = [...html.matchAll(/data-name="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(names, Array.from({ length: 10 }, (_, i) => `P${i}`));
}, {
  stored: JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ name: `P${i}`, lat: 10 + i, lng: 20 + i }))),
}));

test("search runs only on Enter and renders the first 5 results", withEnv(async (env) => {
  const items = Array.from({ length: 7 }, (_, i) => ({
    display_name: `Zurich place ${i}`,
    lat: `47.${i}`,
    lon: `8.${i}`,
  }));
  env.respond(ZURICH_URL, 200, items);
  env.els.search.value = "Zurich";

  env.els.search.dispatch("input");
  env.els.search.dispatch("keydown", { key: "h" });
  await flush();
  assert.equal(env.fetches.length, 0);
  assert.equal(env.els.results.innerHTML, "");

  const ev = env.els.search.dispatch("keydown", { key: "Enter" });
  await flush();
  assert.equal(ev.defaultPrevented, true);
  assert.equal(env.fetches.length, 1);
  assert.equal(env.fetches[0].url, ZURICH_URL);
  assert.deepEqual(env.fetches[0].init.headers, { accept: "application/json" });
  assert.equal(env.els.results.innerHTML, items.slice(0, 5).map(resultLi).join(""));
}));

test("search button click searches the trimmed query once", withEnv(async (env) => {
  env.respond(ZURICH_ALTSTADT_URL, 200, []);
  env.els.search.value = "  Zürich Altstadt  ";

  env.els.searchBtn.dispatch("click");
  await flush();

  assert.equal(env.fetches.length, 1);
  assert.equal(env.fetches[0].url, ZURICH_ALTSTADT_URL);
}));

test("search results are HTML-escaped", withEnv(async (env) => {
  env.respond(ALPS_URL, 200, [{ display_name: '<img src=x onerror=alert(1)> "Alps"', lat: "46.5", lon: "7.25" }]);
  env.els.search.value = "Alps";

  env.els.search.dispatch("keydown", { key: "Enter" });
  await flush();

  assert.ok(env.els.results.innerHTML.includes("&lt;img src=x onerror=alert(1)&gt; &quot;Alps&quot;"));
  assert.ok(!env.els.results.innerHTML.includes("<img"));
}));

test("a too-short query clears old results and sends nothing", withEnv(async (env) => {
  env.els.results.innerHTML = "<li>old</li>";
  env.els.search.value = " Z ";

  env.els.search.dispatch("keydown", { key: "Enter" });
  await flush();

  assert.equal(env.els.results.innerHTML, "");
  assert.equal(env.fetches.length, 0);
}));

test("picking a search result fills the inputs, search box and map, and clears results", withEnv(async (env) => {
  env.respond(ZURICH_URL, 200, [{ display_name: "Zürich, Switzerland", lat: "47.3744489", lon: "8.5410422" }]);
  env.els.mapBtn.dispatch("click");
  env.els.search.value = "Zurich";
  env.els.search.dispatch("keydown", { key: "Enter" });
  await flush();

  env.els.results.dispatch("click", {
    target: control({ action: "pick-place", name: "Zürich, Switzerland", lat: "47.3744489", lng: "8.5410422" }),
  });

  assert.equal(env.els.lat.value, "47.374449");
  assert.equal(env.els.lng.value, "8.541042");
  assert.equal(env.els.search.value, "Zürich, Switzerland");
  assert.equal(env.els.results.innerHTML, "");
  assert.equal(env.maps.length, 1);
  assert.equal(env.maps[0].markers.length, 1);
  assert.deepEqual(env.maps[0].markers[0].getLatLng(), [47.3744489, 8.5410422]);
  const views = setViews(env.maps[0]);
  assert.deepEqual(views[views.length - 1], ["setView", [47.3744489, 8.5410422], 13]);
}));

test("clicks on non-control children are ignored, clicks on a control's child pick the control", withEnv(async (env) => {
  env.picker.open();
  env.els.lat.value = "1.000000";
  env.els.lng.value = "2.000000";
  env.els.search.value = "kept";
  env.els.results.innerHTML = "<li>x</li>";

  // A label span: its own dataset is empty and no [data-action] ancestor exists.
  const label = { dataset: {}, closest: () => null };
  env.els.recent.dispatch("click", { target: label });
  env.els.results.dispatch("click", { target: label });

  assert.equal(env.els.lat.value, "1.000000");
  assert.equal(env.els.lng.value, "2.000000");
  assert.equal(env.els.search.value, "kept");
  assert.equal(env.els.results.innerHTML, "<li>x</li>");

  // A child element inside a control resolves to that control through closest().
  const ctl = control({ action: "pick-place", name: "Bern", lat: "46.948", lng: "7.4474" });
  const inner = { dataset: {}, closest: (sel) => (sel === "[data-action]" ? ctl : null) };
  env.els.results.dispatch("click", { target: inner });

  assert.equal(env.els.lat.value, "46.948000");
  assert.equal(env.els.lng.value, "7.447400");
  assert.equal(env.els.search.value, "Bern");
  assert.equal(env.els.results.innerHTML, "");
}));

test("a modal click outside the picker closes the results, inside keeps them", withEnv(async (env) => {
  env.els.results.innerHTML = "<li>x</li>";

  env.els.modal.dispatch("click", {
    target: { closest: (sel) => (sel === "#meta-location-picker" ? {} : null) },
  });
  assert.equal(env.els.results.innerHTML, "<li>x</li>");

  env.els.modal.dispatch("click", { target: { closest: () => null } });
  assert.equal(env.els.results.innerHTML, "");
}));

test("the map button expands the map lazily from the inputs, then collapses it", withEnv(async (env) => {
  env.els.lat.value = "47.3769";
  env.els.lng.value = "8.5417";

  env.els.mapBtn.dispatch("click");
  assert.equal(env.els.map.hidden, false);
  assert.equal(env.maps.length, 1);
  assert.equal(env.maps[0].container, env.els.map);
  assert.equal(env.tileLayers.length, 1);
  assert.equal(env.tileLayers[0].url, "https://tile.openstreetmap.org/{z}/{x}/{y}.png");
  assert.deepEqual(env.tileLayers[0].opts, { maxZoom: 19, attribution: ATTRIBUTION });
  assert.deepEqual(setViews(env.maps[0]), [["setView", [47.3769, 8.5417], 13]]);
  assert.equal(env.maps[0].markers.length, 1);
  assert.deepEqual(env.maps[0].markers[0].getLatLng(), [47.3769, 8.5417]);
  assert.ok(env.maps[0].calls.some((c) => c[0] === "invalidateSize"));

  env.els.mapBtn.dispatch("click");
  assert.equal(env.els.map.hidden, true);
  assert.equal(env.maps.length, 1);
}));

test("a map click writes wrapped coordinates and places the marker", withEnv(async (env) => {
  env.els.mapBtn.dispatch("click");

  mapClick(env, 20, 370.5);

  assert.equal(env.els.lat.value, "20.000000");
  assert.equal(env.els.lng.value, "10.500000");
  assert.equal(env.maps.length, 1);
  assert.equal(env.maps[0].markers.length, 1);
  assert.deepEqual(env.maps[0].markers[0].getLatLng(), [20, 10.5]);
}));

test("typing in an input moves the marker and pans without changing the view", withEnv(async (env) => {
  env.els.lat.value = "46.5";
  env.els.lng.value = "";
  env.els.mapBtn.dispatch("click");
  const viewsAfterExpand = env.maps.length ? setViews(env.maps[0]).length : -1;

  env.els.lng.value = "7.25";
  env.els.lng.dispatch("input");

  assert.equal(env.maps.length, 1);
  assert.equal(env.maps[0].markers.length, 1);
  assert.deepEqual(env.maps[0].markers[0].getLatLng(), [46.5, 7.25]);
  assert.deepEqual(panTos(env.maps[0]), [["panTo", [46.5, 7.25]]]);
  assert.equal(setViews(env.maps[0]).length, viewsAfterExpand);
}));

test("reset collapses and destroys the map, clears search and forgets touched", withEnv(async (env) => {
  env.els.lat.value = "47.3769";
  env.els.lng.value = "8.5417";
  env.els.lat.dispatch("input");
  env.els.mapBtn.dispatch("click");
  env.els.search.value = "Zurich";
  env.els.results.innerHTML = "<li>x</li>";

  env.picker.reset();

  assert.equal(env.els.map.hidden, true);
  assert.equal(env.els.search.value, "");
  assert.equal(env.els.results.innerHTML, "");
  assert.equal(env.maps.length, 1);
  assert.equal(env.maps[0].removeCount, 1);

  env.els.lat.value = "46.2044";
  env.els.lng.value = "6.1432";
  assert.doesNotThrow(() => env.els.mapBtn.dispatch("click"));
  env.picker.recordSave("46.2044", "6.1432");

  assert.equal(env.maps.length, 2);
  assert.equal(env.maps[1].markers.length, 1);
  assert.deepEqual(env.maps[1].markers[0].getLatLng(), [46.2044, 6.1432]);
  assert.deepEqual(setViews(env.maps[1]), [["setView", [46.2044, 6.1432], 13]]);
  assert.equal(env.setItemCalls.length, 0);
}, { stored: "[]" }));

test("picking a recent chip fills the inputs, search box and map marker", withEnv(async (env) => {
  env.picker.open();
  env.els.mapBtn.dispatch("click");

  env.els.recent.dispatch("click", {
    target: control({ action: "pick-recent", name: "Zürich, Switzerland", lat: "47.3769", lng: "8.5417" }),
  });

  assert.equal(env.els.lat.value, "47.376900");
  assert.equal(env.els.lng.value, "8.541700");
  assert.equal(env.els.search.value, "Zürich, Switzerland");
  assert.equal(env.maps.length, 1);
  assert.equal(env.maps[0].markers.length, 1);
  assert.deepEqual(env.maps[0].markers[0].getLatLng(), [47.3769, 8.5417]);
  const views = setViews(env.maps[0]);
  assert.deepEqual(views[views.length - 1], ["setView", [47.3769, 8.5417], 13]);
}, { stored: '[{"name":"Zürich, Switzerland","lat":47.3769,"lng":8.5417}]' }));

test("recordSave after a changed location stores it first, deduplicated and capped at 10", withEnv(async (env) => {
  env.picker.open();
  env.els.lat.value = "47.376904";
  env.els.lat.dispatch("input");
  env.els.lng.value = "8.541701";
  env.els.lng.dispatch("input");
  env.els.search.value = "Zürich Center";

  env.picker.recordSave("47.376904", "8.541701");

  const saved = JSON.parse(env.store.get(RECENT_KEY));
  assert.equal(saved.length, 10);
  assert.deepEqual(saved[0], { name: "Zürich Center", lat: 47.376904, lng: 8.541701 });
  const key = (e) => `${Number(e.lat).toFixed(5)},${Number(e.lng).toFixed(5)}`;
  assert.equal(saved.filter((e) => key(e) === "47.37690,8.54170").length, 1);
}, {
  stored: JSON.stringify(
    Array.from({ length: 10 }, (_, i) =>
      i === 4
        ? { name: "Old Zurich", lat: 47.376901, lng: 8.541702 }
        : { name: `Place ${i}`, lat: 10 + i, lng: 20 + i },
    ),
  ),
}));

test("reset drops an in-flight search and a held trigger", withEnv(async (env) => {
  const zurich = env.hold(ZURICH_URL);
  env.els.search.value = "Zurich";
  env.els.search.dispatch("keydown", { key: "Enter" });
  env.clock.t = 400;
  env.els.search.value = "Geneva";
  env.els.search.dispatch("keydown", { key: "Enter" });

  env.picker.reset();
  zurich.resolve(200, [{ display_name: "Zürich, Switzerland", lat: "47.3744489", lon: "8.5410422" }]);
  for (const h of env.timers.filter((t) => !t.cleared)) h.fn();
  env.clock.t = 1000;
  await flush();

  assert.deepEqual(env.timers.map((t) => [t.ms, t.cleared]), [[600, true]]);
  assert.equal(env.fetches.length, 1);
  assert.equal(env.fetches[0].url, ZURICH_URL);
  assert.ok(!env.fetches.some((f) => f.url === GENEVA_URL));
  assert.equal(env.els.results.innerHTML, "");
}));

test("custom pickerSelector controls outside-click dismissal and recordSave refreshes recent chips", async () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => void store.set(k, String(v)),
  };
  const els = {
    modal: new FakeEl(),
    search: new FakeEl(),
    searchBtn: new FakeEl(),
    results: new FakeEl(),
    lat: new FakeEl(),
    lng: new FakeEl(),
    mapBtn: new FakeEl(),
    map: new FakeEl({ hidden: true }),
    recent: new FakeEl(),
  };
  const picker = createLocationPicker({ els, esc, storage, pickerSelector: "#upload-location-picker" });
  els.results.innerHTML = "<li>Zurich</li>";

  // Clicking inside #upload-location-picker keeps results open
  els.modal.dispatch("click", { target: { closest: (sel) => (sel === "#upload-location-picker" ? {} : null) } });
  assert.equal(els.results.innerHTML, "<li>Zurich</li>");

  // Clicking outside #upload-location-picker clears results
  els.modal.dispatch("click", { target: { closest: () => null } });
  assert.equal(els.results.innerHTML, "");

  // recordSave persists and immediately updates recent chips while keeping dropdown hidden
  els.lat.value = "47.3769";
  els.lat.dispatch("input");
  els.lng.value = "8.5417";
  els.lng.dispatch("input");
  els.search.value = "Zürich";
  picker.recordSave("47.3769", "8.5417");
  assert.match(els.recent.innerHTML, /Zürich/);
  assert.equal(els.recent.hidden, true);
});

test("recent dropdown starts hidden across lifecycle methods and opens on search focus/click", withEnv(async (env) => {
  assert.equal(env.els.recent.hidden, true);

  env.picker.open();
  assert.equal(env.els.recent.hidden, true);
  env.picker.refreshRecents();
  assert.equal(env.els.recent.hidden, true);

  // Focusing shows ALL recents even if search already holds a previous value
  env.els.search.value = "Geneva";
  env.els.search.dispatch("focus");
  assert.equal(env.els.recent.hidden, false);
  assert.match(env.els.recent.innerHTML, /Zürich/);
  assert.match(env.els.recent.innerHTML, /Geneva/);

  // Escape closes recents and stops propagation; a second Escape lets the parent modal handle it
  const firstEsc = env.els.search.dispatch("keydown", { key: "Escape" });
  assert.equal(env.els.recent.hidden, true);
  assert.equal(firstEsc.propagationStopped, true);
  const secondEsc = env.els.search.dispatch("keydown", { key: "Escape" });
  assert.equal(secondEsc.propagationStopped, false);

  // Clicking search re-opens recents when hidden and no search results are shown
  env.els.search.dispatch("click");
  assert.equal(env.els.recent.hidden, false);

  // Reset hides recents again
  env.picker.reset();
  assert.equal(env.els.recent.hidden, true);

  // Click does NOT reopen recents while search results are visible
  env.els.results.innerHTML = "<li>Zurich</li>";
  env.els.search.dispatch("click");
  assert.equal(env.els.recent.hidden, true);
}, {
  stored: JSON.stringify([
    { name: "Zürich", lat: 47.3769, lng: 8.5417 },
    { name: "Geneva", lat: 46.2044, lng: 6.1432 },
  ]),
}));

test("focus with empty recents keeps the dropdown hidden", withEnv(async (env) => {
  env.els.search.dispatch("focus");
  assert.equal(env.els.recent.hidden, true);
  assert.equal(env.els.recent.innerHTML, "");
}, { stored: "[]" }));

test("typing filters recents without calling Nominatim and closes stale results", withEnv(async (env) => {
  env.els.results.innerHTML = "<li>stale</li>";
  env.els.search.value = "gen";
  env.els.search.dispatch("input");
  await flush();

  assert.equal(env.fetches.length, 0);
  assert.equal(env.els.results.innerHTML, "");
  assert.equal(env.els.recent.hidden, false);
  assert.match(env.els.recent.innerHTML, /Geneva/);
  assert.doesNotMatch(env.els.recent.innerHTML, /Zürich/);

  env.els.search.value = "nonexistent";
  env.els.search.dispatch("input");
  assert.equal(env.els.recent.hidden, true);
  assert.equal(env.els.recent.innerHTML, "");
  assert.equal(env.fetches.length, 0);
}, {
  stored: JSON.stringify([
    { name: "Zürich", lat: 47.3769, lng: 8.5417 },
    { name: "Geneva", lat: 46.2044, lng: 6.1432 },
  ]),
}));

test("Enter, search button, Nominatim results, pick, and mousedown handle dropdown cleanly", withEnv(async (env) => {
  env.respond(ZURICH_URL, 200, [{ display_name: "Zürich, Switzerland", lat: "47.3744", lon: "8.541" }]);

  env.els.search.dispatch("focus");
  assert.equal(env.els.recent.hidden, false);

  const md = env.els.recent.dispatch("mousedown");
  assert.equal(md.defaultPrevented, true);

  env.els.search.value = "Zurich";
  env.els.search.dispatch("keydown", { key: "Enter" });
  assert.equal(env.els.recent.hidden, true);
  await flush();
  assert.match(env.els.results.innerHTML, /Zürich, Switzerland/);
  assert.equal(env.els.recent.hidden, true);

  // Picking a result closes both
  env.els.results.dispatch("click", {
    target: control({ action: "pick-place", name: "Zürich, Switzerland", lat: "47.3744", lng: "8.541" }),
  });
  assert.equal(env.els.results.innerHTML, "");
  assert.equal(env.els.recent.hidden, true);

  // Opening via focus then clicking search button closes recents
  env.els.search.dispatch("focus");
  assert.equal(env.els.recent.hidden, false);
  env.els.searchBtn.dispatch("click");
  assert.equal(env.els.recent.hidden, true);
  await flush();
  assert.equal(env.els.recent.hidden, true);
}, {
  stored: JSON.stringify([{ name: "Bern", lat: 46.948, lng: 7.4474 }]),
}));

test("ArrowDown/ArrowUp navigate recent chips and Escape closes and refocuses search without reopening", withEnv(async (env) => {
  const focused = [];
  const makeChip = (name) => ({
    name,
    focus() {
      focused.push(name);
    },
  });
  const chips = [makeChip("Zürich"), makeChip("Bern")];
  env.els.recent.querySelector = (sel) => (sel === ".recent-loc-chip" ? chips[0] : null);
  env.els.recent.querySelectorAll = (sel) => (sel === ".recent-loc-chip" ? chips : []);
  // Simulate synchronous browser focus firing the search focus listener
  env.els.search.focus = () => {
    focused.push("search");
    env.els.search.dispatch("focus");
  };

  env.els.search.dispatch("focus");
  assert.equal(env.els.recent.hidden, false);

  const downFromSearch = env.els.search.dispatch("keydown", { key: "ArrowDown" });
  assert.equal(downFromSearch.defaultPrevented, true);
  assert.deepEqual(focused, ["Zürich"]);

  const downFromFirst = env.els.recent.dispatch("keydown", { key: "ArrowDown", target: chips[0] });
  assert.equal(downFromFirst.defaultPrevented, true);
  assert.deepEqual(focused, ["Zürich", "Bern"]);

  const downWrap = env.els.recent.dispatch("keydown", { key: "ArrowDown", target: chips[1] });
  assert.equal(downWrap.defaultPrevented, true);
  assert.deepEqual(focused, ["Zürich", "Bern", "Zürich"]);

  const upWrap = env.els.recent.dispatch("keydown", { key: "ArrowUp", target: chips[0] });
  assert.equal(upWrap.defaultPrevented, true);
  assert.deepEqual(focused, ["Zürich", "Bern", "Zürich", "Bern"]);

  const escEv = env.els.recent.dispatch("keydown", { key: "Escape", target: chips[1] });
  assert.equal(escEv.propagationStopped, true);
  assert.equal(env.els.recent.hidden, true);
  assert.equal(focused[focused.length - 1], "search");
}, {
  stored: JSON.stringify([
    { name: "Zürich", lat: 47.3769, lng: 8.5417 },
    { name: "Bern", lat: 46.948, lng: 7.4474 },
  ]),
}));

test("outside click and focusin on ownerDocument dismiss recents and results", async () => {
  const doc = new FakeEl();
  const store = new Map([[RECENT_KEY, JSON.stringify([{ name: "Zürich", lat: 47.3769, lng: 8.5417 }])]]);
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => void store.set(k, String(v)),
  };
  const els = {
    modal: new FakeEl({ ownerDocument: doc }),
    search: new FakeEl(),
    searchBtn: new FakeEl(),
    results: new FakeEl(),
    lat: new FakeEl(),
    lng: new FakeEl(),
    mapBtn: new FakeEl(),
    map: new FakeEl({ hidden: true }),
    recent: new FakeEl(),
  };
  createLocationPicker({ els, esc, storage, pickerSelector: "#upload-location-picker" });

  // Inside picker keeps recents open
  els.search.dispatch("focus");
  assert.equal(els.recent.hidden, false);
  doc.dispatch("click", { target: { closest: (sel) => (sel === "#upload-location-picker" ? {} : null) } });
  assert.equal(els.recent.hidden, false);

  // Outside click closes both recents and results
  els.results.innerHTML = "<li>old</li>";
  doc.dispatch("click", { target: { closest: () => null } });
  assert.equal(els.recent.hidden, true);
  assert.equal(els.results.innerHTML, "");

  // Outside focusin closes both recents and results
  els.search.dispatch("focus");
  assert.equal(els.recent.hidden, false);
  els.results.innerHTML = "<li>old</li>";
  doc.dispatch("focusin", { target: { closest: () => null } });
  assert.equal(els.recent.hidden, true);
  assert.equal(els.results.innerHTML, "");
});

test("focusing lat, lng, or mapBtn or clicking mapBtn closes the recents dropdown", withEnv(async (env) => {
  env.picker.open();

  for (const target of [env.els.lat, env.els.lng, env.els.mapBtn]) {
    env.els.search.dispatch("focus");
    assert.equal(env.els.recent.hidden, false);
    target.dispatch("focus");
    assert.equal(env.els.recent.hidden, true);
  }

  env.els.search.dispatch("focus");
  assert.equal(env.els.recent.hidden, false);
  env.els.mapBtn.dispatch("click");
  assert.equal(env.els.recent.hidden, true);
}, {
  stored: JSON.stringify([{ name: "Zürich", lat: 47.3769, lng: 8.5417 }]),
}));
