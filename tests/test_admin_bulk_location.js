// Unit tests for the #bulk-location dialog controller (fake DOM elements, fake document, fake L,
// fake storage, fake fetch and clock, fake run; the picker, search, recents, modal and
// feedback helpers and parseCoordinatePair run for real).
// Run: node --test tests/test_admin_bulk_location.js

import test from "node:test";
import assert from "node:assert/strict";

import { createBulkLocationForm } from "../site/admin/bulk-location.js";
import { esc } from "../site/admin/feedback.js";

const RECENT_KEY = "oc.recent-locations";
const MESSAGE = "Enter both latitude and longitude (lat -90..90, lng -180..180)";
const ZURICH_URL = "https://nominatim.openstreetmap.org/search?format=json&q=Zurich&limit=5&addressdetails=0";
const GRINDELWALD = [{ name: "Grindelwald", lat: 46.6242, lng: 8.0414 }];
const GRINDELWALD_JSON = JSON.stringify(GRINDELWALD);

class FakeEl {
  constructor(doc, props = {}) {
    this.doc = doc;
    this.value = "";
    this.innerHTML = "";
    this.hidden = false;
    this.disabled = false;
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
      target: this,
      key: undefined,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...extra,
    };
    for (const fn of this.listeners[type] ?? []) fn(event);
    return event;
  }

  focus() {
    this.doc.activeElement = this;
  }
}

// The error banner is written through innerHTML (showBanner) or textContent (clearBanner), as in a real DOM.
class FakeBanner extends FakeEl {
  get textContent() {
    return this.innerHTML;
  }

  set textContent(v) {
    this.innerHTML = v;
  }
}

// A clicked control: closest("[data-action]") resolves to itself.
function control(dataset) {
  const c = { dataset, closest: (sel) => (sel === "[data-action]" ? c : null) };
  return c;
}

// Reads the data-* attributes of the first rendered recent chip, as the browser's dataset would.
function firstChip(html) {
  const tag = html.match(/<button [^>]*class="recent-loc-chip"[^>]*>/)?.[0] ?? "";
  const attr = (n) => tag.match(new RegExp(`data-${n}="([^"]*)"`))?.[1];
  return control({ action: attr("action"), name: attr("name"), lat: attr("lat"), lng: attr("lng") });
}

function makeFakeMap(container) {
  return {
    container,
    removed: false,
    handlers: {},
    markers: [],
    setView() {
      return this;
    },
    panTo() {
      return this;
    },
    invalidateSize() {
      return this;
    },
    getZoom: () => 2,
    on(type, fn) {
      this.handlers[type] = fn;
      return this;
    },
    remove() {
      this.removed = true;
    },
  };
}

function installFakeL() {
  const saved = globalThis.L;
  globalThis.L = {
    map: (container) => makeFakeMap(container),
    tileLayer: () => ({
      addTo(map) {
        this.map = map;
        return this;
      },
    }),
    marker: (latlng) => ({
      latlng,
      addTo(map) {
        this.map = map;
        return this;
      },
      setLatLng(ll) {
        this.latlng = ll;
        return this;
      },
      remove() {},
    }),
  };
  return () => {
    if (saved === undefined) delete globalThis.L;
    else globalThis.L = saved;
  };
}

const flush = async () => {
  for (let i = 0; i < 3; i += 1) await new Promise((r) => setImmediate(r));
};

// Runs fn(env) with a fake L installed and a form built over fake elements, document and services.
function withEnv(fn, { stored, result = { changed: 1, total: 1, error: null } } = {}) {
  return async () => {
    const restoreL = installFakeL();
    try {
      const doc = new FakeEl(null);
      doc.doc = doc;
      doc.body = new FakeEl(doc);
      doc.documentElement = new FakeEl(doc);
      doc.activeElement = null;

      const store = new Map();
      if (stored !== undefined) store.set(RECENT_KEY, stored);
      const storage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, v),
      };

      const routes = new Map();
      const fetchFn = (url) => {
        const body = routes.get(url);
        if (!body) return Promise.reject(new TypeError(`no fake route for ${url}`));
        return Promise.resolve({ ok: true, status: 200, json: async () => body });
      };

      const els = {
        dialog: new FakeEl(doc, { hidden: true }),
        title: new FakeEl(doc),
        form: new FakeEl(doc),
        error: new FakeBanner(doc, { hidden: true }),
        search: new FakeEl(doc),
        searchBtn: new FakeEl(doc),
        results: new FakeEl(doc),
        lat: new FakeEl(doc),
        lng: new FakeEl(doc),
        mapBtn: new FakeEl(doc),
        map: new FakeEl(doc, { hidden: true }),
        recent: new FakeEl(doc),
        cancel: new FakeEl(doc),
      };

      const run = (...args) => {
        run.calls.push(args);
        run.dialogHidden.push(els.dialog.hidden);
        return Promise.resolve(typeof result === "function" ? result() : result);
      };
      run.calls = [];
      run.dialogHidden = [];

      const form = createBulkLocationForm({
        els,
        esc,
        storage,
        search: { fetchFn, now: () => 0, setTimer: () => ({}), clearTimer: () => {} },
        run,
        doc,
      });

      const opener = new FakeEl(doc);
      const submit = async () => {
        const ev = els.form.dispatch("submit");
        await flush();
        return ev;
      };

      await fn({
        els,
        form,
        doc,
        storage,
        run,
        opener,
        submit,
        route: (url, body) => routes.set(url, body),
      });
    } finally {
      restoreL();
    }
  };
}

// ---- Open ----

test("open(3) shows the dialog titled for 3 photos, focuses the search and leaves the error hidden", withEnv(async (env) => {
  env.form.open(3, env.opener);

  assert.equal(env.els.dialog.hidden, false);
  assert.equal(env.els.title.textContent, "Set location for 3 photos");
  assert.equal(env.doc.activeElement, env.els.search);
  assert.equal(env.els.error.hidden, true);
  assert.equal(env.els.error.textContent, "");
}, { stored: "[]" }));

test("open(1) titles for 1 photo, empties lat and lng and renders one recent chip", withEnv(async (env) => {
  env.els.lat.value = "1.000000";
  env.els.lng.value = "2.000000";
  env.form.open(1, env.opener);

  assert.equal(env.els.title.textContent, "Set location for 1 photo");
  assert.equal(env.els.lat.value, "");
  assert.equal(env.els.lng.value, "");
  const html = env.els.recent.innerHTML;
  assert.equal((html.match(/<button /g) ?? []).length, 1);
  assert.equal((html.match(/class="recent-loc-chip"/g) ?? []).length, 1);
  assert.match(html, />Grindelwald<\/button>/);
}, { stored: GRINDELWALD_JSON }));

test("reopening after a cancel starts from empty search, coordinates, hidden map and no error", withEnv(async (env) => {
  env.form.open(3, env.opener);
  env.els.search.value = "Grindelwald";
  env.els.recent.dispatch("click", { target: firstChip(env.els.recent.innerHTML) });
  env.els.mapBtn.dispatch("click");
  env.els.lat.value = "95";
  await env.submit();
  env.els.cancel.dispatch("click");

  env.form.open(3, env.opener);

  assert.equal(env.els.search.value, "");
  assert.equal(env.els.lat.value, "");
  assert.equal(env.els.lng.value, "");
  assert.equal(env.els.map.hidden, true);
  assert.equal(env.els.error.hidden, true);
  assert.equal(env.els.error.textContent, "");
}, { stored: GRINDELWALD_JSON }));

// ---- Picker reuse ----

test("clicking a recent chip fills lat, lng and search", withEnv(async (env) => {
  env.form.open(3, env.opener);

  env.els.recent.dispatch("click", { target: firstChip(env.els.recent.innerHTML) });

  assert.equal(env.els.lat.value, "46.624200");
  assert.equal(env.els.lng.value, "8.041400");
  assert.equal(env.els.search.value, "Grindelwald");
}, { stored: GRINDELWALD_JSON }));

test("clicking a rendered place search result fills lat and lng and clears the results", withEnv(async (env) => {
  env.route(ZURICH_URL, [{ display_name: "Zürich, Switzerland", lat: "47.3769", lon: "8.5417" }]);
  env.form.open(3, env.opener);
  env.els.search.value = "Zurich";
  env.els.search.dispatch("keydown", { key: "Enter" });
  await flush();

  env.els.results.dispatch("click", {
    target: control({ action: "pick-place", name: "Zürich, Switzerland", lat: "47.3769", lng: "8.5417" }),
  });

  assert.equal(env.els.lat.value, "47.376900");
  assert.equal(env.els.lng.value, "8.541700");
  assert.equal(env.els.results.innerHTML, "");
}, { stored: "[]" }));

test("a dialog click outside #bulk-location-picker clears the results and one inside keeps them", withEnv(async (env) => {
  env.route(ZURICH_URL, [{ display_name: "Zürich, Switzerland", lat: "47.3769", lon: "8.5417" }]);
  env.form.open(3, env.opener);
  env.els.search.value = "Zurich";
  env.els.search.dispatch("keydown", { key: "Enter" });
  await flush();

  env.els.dialog.dispatch("click", { target: { closest: (sel) => (sel === "#bulk-location-picker" ? {} : null) } });
  assert.match(env.els.results.innerHTML, /Zürich, Switzerland/);

  env.els.dialog.dispatch("click", { target: { closest: () => null } });
  assert.equal(env.els.results.innerHTML, "");
}, { stored: "[]" }));

// ---- Validation ----

test("submit with a lone latitude runs nothing, keeps the dialog open and shows the message", withEnv(async (env) => {
  env.form.open(3, env.opener);
  env.els.lat.value = "46.6242";
  env.els.lng.value = "";

  const ev = await env.submit();

  assert.equal(env.run.calls.length, 0);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(env.els.error.hidden, false);
  assert.equal(env.els.error.textContent, MESSAGE);
  assert.equal(env.els.dialog.hidden, false);
}, { stored: "[]" }));

test("submit with blank lat and lng runs nothing and shows the message", withEnv(async (env) => {
  env.form.open(3, env.opener);

  await env.submit();

  assert.equal(env.run.calls.length, 0);
  assert.equal(env.els.error.hidden, false);
  assert.equal(env.els.error.textContent, MESSAGE);
  assert.equal(env.els.dialog.hidden, false);
}, { stored: "[]" }));

test("submit with an out-of-range latitude runs nothing and shows the message", withEnv(async (env) => {
  env.form.open(3, env.opener);
  env.els.lat.value = "95";
  env.els.lng.value = "8";

  await env.submit();

  assert.equal(env.run.calls.length, 0);
  assert.equal(env.els.error.hidden, false);
  assert.equal(env.els.error.textContent, MESSAGE);
}, { stored: "[]" }));

test("submit with an unparsable longitude (badInput, empty value) runs nothing and shows the message", withEnv(async (env) => {
  env.form.open(3, env.opener);
  env.els.lat.value = "46.6242";
  env.els.lng.value = "";
  env.els.lng.validity = { badInput: true };

  await env.submit();

  assert.equal(env.run.calls.length, 0);
  assert.equal(env.els.error.hidden, false);
  assert.equal(env.els.error.textContent, MESSAGE);
}, { stored: "[]" }));

// ---- Valid submit ----

test("a valid submit closes the dialog first, then runs once with the numeric pair", withEnv(async (env) => {
  env.form.open(3, env.opener);
  env.els.lat.value = "46.624200";
  env.els.lng.value = "8.041400";

  await env.submit();

  assert.deepEqual(env.run.calls, [[46.6242, 8.0414]]);
  assert.deepEqual(env.run.dialogHidden, [true]);
  assert.equal(env.els.error.hidden, true);
}, { stored: "[]" }));

// ---- Recents ----

test("a successful run records the picked recent under its name", withEnv(async (env) => {
  env.form.open(3, env.opener);
  env.els.recent.dispatch("click", {
    target: control({ action: "pick-recent", name: "Grindelwald", lat: "46.6242", lng: "8.0414" }),
  });

  await env.submit();

  assert.equal(env.storage.getItem(RECENT_KEY), GRINDELWALD_JSON);
}, { stored: "[]", result: { changed: 2, total: 2, error: null } }));

test("a successful run with a blank search records the coordinate fallback label", withEnv(async (env) => {
  env.form.open(1, env.opener);
  env.els.lat.value = "46.5";
  env.els.lng.value = "7.25";

  await env.submit();

  assert.equal(env.storage.getItem(RECENT_KEY), JSON.stringify([{ name: "46.5000, 7.2500", lat: 46.5, lng: 7.25 }]));
}, { stored: "[]", result: { changed: 1, total: 1, error: null } }));

test("a run whose first write failed records nothing", withEnv(async (env) => {
  env.form.open(3, env.opener);
  env.els.search.value = "Grindelwald";
  env.els.lat.value = "46.6242";
  env.els.lng.value = "8.0414";

  await env.submit();

  assert.equal(env.storage.getItem(RECENT_KEY), "[]");
}, { stored: "[]", result: { changed: 0, total: 3, error: new Error("boom") } }));

for (const [label, result] of [
  ["a run that wrote two of five photos before an error", { changed: 2, total: 5, error: new Error("boom") }],
  ["a run that found every photo already at the pair", { changed: 0, total: 0, error: null }],
]) {
  test(`${label} records the pair`, withEnv(async (env) => {
    env.form.open(5, env.opener);
    env.els.search.value = "Grindelwald";
    env.els.lat.value = "46.6242";
    env.els.lng.value = "8.0414";

    await env.submit();

    assert.equal(env.storage.getItem(RECENT_KEY), GRINDELWALD_JSON);
  }, { stored: "[]", result }));
}

// ---- Cancel and Escape ----

test("cancel closes the dialog, clears every field and the error, refocuses the opener and keeps recents", withEnv(async (env) => {
  env.form.open(3, env.opener);
  env.els.lat.value = "46.624200";
  env.els.lng.value = "";
  await env.submit();
  env.els.lng.value = "8.041400";
  env.els.search.value = "Grindelwald";

  env.els.cancel.dispatch("click");

  assert.equal(env.els.dialog.hidden, true);
  assert.equal(env.run.calls.length, 0);
  assert.equal(env.els.lat.value, "");
  assert.equal(env.els.lng.value, "");
  assert.equal(env.els.search.value, "");
  assert.equal(env.els.error.hidden, true);
  assert.equal(env.els.error.textContent, "");
  assert.equal(env.doc.activeElement, env.opener);
  assert.equal(env.storage.getItem(RECENT_KEY), GRINDELWALD_JSON);
}, { stored: GRINDELWALD_JSON }));

test("Escape closes the dialog, hides the map, clears the fields and refocuses the opener", withEnv(async (env) => {
  env.form.open(3, env.opener);
  env.els.search.value = "Grindelwald";
  env.els.lat.value = "46.624200";
  env.els.lng.value = "8.041400";
  env.els.mapBtn.dispatch("click");

  env.els.dialog.dispatch("keydown", { key: "Escape" });

  assert.equal(env.els.dialog.hidden, true);
  assert.equal(env.run.calls.length, 0);
  assert.equal(env.els.map.hidden, true);
  assert.equal(env.els.lat.value, "");
  assert.equal(env.els.lng.value, "");
  assert.equal(env.els.search.value, "");
  assert.equal(env.doc.activeElement, env.opener);
}, { stored: "[]" }));

test("modal.isOpen is false before open, true after open(2) and false after cancel", withEnv(async (env) => {
  const states = [env.form.modal.isOpen];
  env.form.open(2, env.opener);
  states.push(env.form.modal.isOpen);
  env.els.cancel.dispatch("click");
  states.push(env.form.modal.isOpen);

  assert.deepEqual(states, [false, true, false]);
}, { stored: "[]" }));
