// Unit tests for the Nominatim place-search controller (request builder, rate limit, stale discard).
// Run: node --test tests/test_admin_place_search.js

import test from "node:test";
import assert from "node:assert/strict";

import {
  NOMINATIM_SEARCH,
  MIN_QUERY,
  RATE_MS,
  nominatimUrl,
  createPlaceSearch,
} from "../site/admin/place-search.js";

const ZURICH_URL = "https://nominatim.openstreetmap.org/search?format=json&q=Zurich&limit=5&addressdetails=0";
const GENEVA_URL = "https://nominatim.openstreetmap.org/search?format=json&q=Geneva&limit=5&addressdetails=0";

function fakeClock() {
  let t = 0;
  let nextId = 1;
  let timers = [];
  return {
    now: () => t,
    setTimer(fn, ms) {
      const id = nextId++;
      timers.push({ id, fn, due: t + ms });
      return id;
    },
    clearTimer(id) {
      timers = timers.filter((x) => x.id !== id);
    },
    advance(ms) {
      const target = t + ms;
      for (;;) {
        const due = timers.filter((x) => x.due <= target).sort((a, b) => a.due - b.due || a.id - b.id);
        if (!due.length) break;
        const next = due[0];
        timers = timers.filter((x) => x.id !== next.id);
        t = Math.max(t, next.due);
        next.fn();
      }
      t = target;
    },
  };
}

function fakeFetch() {
  const calls = [];
  const fn = (url, init) => {
    const call = { url, init };
    call.promise = new Promise((resolve, reject) => {
      call.resolve = (status, body) => resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
      call.reject = reject;
    });
    calls.push(call);
    return call.promise;
  };
  return { fn, calls };
}

const flush = () => new Promise((r) => setImmediate(r));

function setup() {
  const clock = fakeClock();
  const f = fakeFetch();
  const results = [];
  const ps = createPlaceSearch({
    fetchFn: f.fn,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onResults: (items) => results.push(items),
  });
  return { clock, f, results, ps };
}

test("constants match the spec", () => {
  assert.equal(NOMINATIM_SEARCH, "https://nominatim.openstreetmap.org/search");
  assert.equal(MIN_QUERY, 2);
  assert.equal(RATE_MS, 1000);
});

test("nominatimUrl builds the search URL with encoded query", () => {
  assert.equal(nominatimUrl("Zurich"), ZURICH_URL);
  assert.equal(
    nominatimUrl("Zürich Altstadt"),
    "https://nominatim.openstreetmap.org/search?format=json&q=Z%C3%BCrich+Altstadt&limit=5&addressdetails=0",
  );
});

test("search sends one trimmed request with only the accept header and reports the first 5 items", async () => {
  const { f, results, ps } = setup();
  ps.search(() => "  Zürich Altstadt  ");
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.calls[0].url,
    "https://nominatim.openstreetmap.org/search?format=json&q=Z%C3%BCrich+Altstadt&limit=5&addressdetails=0",
  );
  assert.deepEqual(f.calls[0].init.headers, { accept: "application/json" });
  const items = Array.from({ length: 7 }, (_, i) => ({ display_name: `P${i}`, lat: "1", lon: "2" }));
  f.calls[0].resolve(200, items);
  await flush();
  assert.equal(results.length, 1);
  assert.deepEqual(results[0], items.slice(0, 5));
});

test("a query shorter than 2 trimmed characters sends nothing and reports []", () => {
  const { f, results, ps } = setup();
  ps.search(() => " Z ");
  assert.equal(f.calls.length, 0);
  assert.deepEqual(results, [[]]);
});

test("an HTTP 429 response reports [] without an error", async () => {
  const { f, results, ps } = setup();
  ps.search(() => "Alps");
  assert.equal(f.calls.length, 1);
  f.calls[0].resolve(429, null);
  await flush();
  assert.deepEqual(results, [[]]);
});

test("a rejected fetch reports [] without an error", async () => {
  const { f, results, ps } = setup();
  ps.search(() => "Alps");
  assert.equal(f.calls.length, 1);
  f.calls[0].reject(new TypeError("Failed to fetch"));
  await flush();
  assert.deepEqual(results, [[]]);
});

test("a trigger inside the rate window is held and sent when the window ends", () => {
  const { clock, f, ps } = setup();
  ps.search(() => "Zurich");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, ZURICH_URL);
  clock.advance(400);
  ps.search(() => "Geneva");
  clock.advance(599);
  assert.equal(f.calls.length, 1);
  clock.advance(1);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].url, GENEVA_URL);
});

test("repeated triggers inside the window collapse to one held send with the latest query", () => {
  const { clock, f, ps } = setup();
  let q = "Zurich";
  const getter = () => q;
  ps.search(getter);
  assert.equal(f.calls.length, 1);
  clock.advance(300);
  q = "Bern";
  ps.search(getter);
  clock.advance(200);
  q = "Lyon";
  ps.search(getter);
  clock.advance(200);
  q = "Geneva";
  ps.search(getter);
  clock.advance(300);
  clock.advance(2000);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].url, GENEVA_URL);
});

test("a held trigger re-reads the query and a too-short one sends nothing and reports []", () => {
  const { clock, f, results, ps } = setup();
  let q = "Zurich";
  const getter = () => q;
  ps.search(getter);
  assert.equal(f.calls.length, 1);
  clock.advance(400);
  q = "Geneva";
  ps.search(getter);
  clock.advance(200);
  q = "G";
  clock.advance(400);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(results, [[]]);
});

test("a stale response arriving after a newer one is ignored", async () => {
  const { clock, f, results, ps } = setup();
  ps.search(() => "Zurich");
  assert.equal(f.calls.length, 1);
  clock.advance(1000);
  ps.search(() => "Geneva");
  assert.equal(f.calls.length, 2);
  const geneva = [{ display_name: "Geneva", lat: "46.2", lon: "6.1" }];
  const zurich = [{ display_name: "Zurich", lat: "47.3", lon: "8.5" }];
  f.calls[1].resolve(200, geneva);
  await flush();
  f.calls[0].resolve(200, zurich);
  await flush();
  assert.equal(results.length, 1);
  assert.deepEqual(results[0], geneva);
});

test("cancel makes an in-flight response unable to report", async () => {
  const { f, results, ps } = setup();
  ps.search(() => "Zurich");
  assert.equal(f.calls.length, 1);
  ps.cancel();
  f.calls[0].resolve(200, [{ display_name: "Zurich", lat: "47.3", lon: "8.5" }]);
  await flush();
  assert.equal(f.calls.length, 1);
  assert.equal(results.length, 0);
});

test("cancel drops a held trigger", () => {
  const { clock, f, ps } = setup();
  ps.search(() => "Zurich");
  assert.equal(f.calls.length, 1);
  clock.advance(400);
  ps.search(() => "Geneva");
  clock.advance(100);
  ps.cancel();
  clock.advance(1500);
  assert.equal(f.calls.length, 1);
});

test("a query of exactly MIN_QUERY trimmed characters is sent", () => {
  const { f, results, ps } = setup();
  ps.search(() => " Ab ");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, "https://nominatim.openstreetmap.org/search?format=json&q=Ab&limit=5&addressdetails=0");
  assert.equal(results.length, 0);
});

test("the rate limit spans cancel: a search right after cancel is still held", () => {
  const { clock, f, ps } = setup();
  ps.search(() => "Zurich");
  assert.equal(f.calls.length, 1);
  clock.advance(300);
  ps.cancel();
  ps.search(() => "Geneva");
  assert.equal(f.calls.length, 1);
  clock.advance(699);
  assert.equal(f.calls.length, 1);
  clock.advance(1);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].url, GENEVA_URL);
});

for (const [label, value] of [["empty", ""], ["one-character", " G "]]) {
  test(`a ${label} query invalidates an in-flight request so its response cannot render`, async () => {
    const { f, results, ps } = setup();
    ps.search(() => "Zurich");
    assert.equal(f.calls.length, 1);
    ps.search(() => value);
    assert.deepEqual(results, [[]]);
    f.calls[0].resolve(200, [{ display_name: "Zurich", lat: "47.3", lon: "8.5" }]);
    await flush();
    assert.deepEqual(results, [[]]);
  });
}
