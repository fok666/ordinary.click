// Integration tests for the DOM-free Route core (slice 1): the unified suite names every
// Route core test file, and the real modules work together end to end.
// Run: node --test tests/test_route_core.js

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildRouteData } from "../site/route-data.js";
import { laneTitle } from "../site/route-lanes.js";
import { forksFor, countText } from "../site/route-forks.js";
import { createRouteState } from "../site/route-state.js";

const ROOT = new URL("..", import.meta.url);

// n-th photo listed (1-based) is created 86400 s before the previous one.
const at = (n) => 1765000000 - 86400 * (n - 1);

function api(n, id, extra) {
  return {
    id,
    url: `/images/${id}.jpg`,
    thumb: `/thumbs/${id}.jpg`,
    width: 1500,
    height: 1000,
    tags: [],
    createdAt: at(n),
    ...extra,
  };
}

// Fixture F (spec Interfaces, Fixtures), newest first.
const F = [
  api(1, "p1", { tags: ["alps"], collectionId: "c1", latitude: 47.2692, longitude: 11.4041, description: "Hut at dawn #alps" }),
  api(2, "p2", { tags: ["alps", "snow"], latitude: 47.27, longitude: 11.405 }),
  api(3, "p3", { tags: ["snow"] }),
  api(4, "p4", { tags: ["alps"], collectionId: "c1" }),
  api(5, "p5", { tags: ["city"] }),
  api(6, "p6", { tags: ["snow", "city"] }),
];
const CATALOG = { collections: [{ id: "c1", title: "alpine journal" }] };

// Fake clock with a manual timer queue.
function makeClock() {
  let t = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, due: t + (ms || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
}

test("test.sh runs every Route core test file under node --test", () => {
  const sh = readFileSync(new URL("test.sh", ROOT), "utf8");
  // Join backslash-continued lines, then find the node --test command.
  const joined = sh.replace(/\\\n/g, " ");
  const cmd = joined.split("\n").find((l) => /^\s*node --test\b/.test(l));
  assert.ok(cmd, "test.sh has a node --test command");
  const files = cmd.trim().split(/\s+/);
  for (const f of [
    "tests/test_route_core.js",
    "tests/test_route_data.js",
    "tests/test_route_lanes.js",
    "tests/test_route_forks.js",
    "tests/test_route_hash.js",
    "tests/test_route_state.js",
  ]) {
    assert.ok(files.includes(f), `${f} is named in the node --test command`);
  }
});

test("forking Snow from Alps at p2 wires data, lanes, forks, hash and state", () => {
  const D = buildRouteData(F, CATALOG);
  const location = { hash: "#/r/t%3Aalps~p2?at=p2" };
  const pushes = [];
  const replaces = [];
  const history = {
    pushState(s, t, url) {
      pushes.push(url);
      location.hash = url;
    },
    replaceState(s, t, url) {
      replaces.push(url);
      location.hash = url;
    },
  };
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => void store.set(k, String(v)),
    removeItem: (k) => void store.delete(k),
  };
  const state = createRouteState({
    D,
    hash: "/r/t%3Aalps~p2?at=p2",
    history,
    location,
    clock: makeClock(),
    storage,
    onChange() {},
  });
  assert.equal(state.lanes.length, 2);
  assert.equal(state.focusId(), "p2");

  const i = D.idx.get("p2");
  const forks = forksFor(D, state.lanes[1], i);
  assert.equal(forks.length, 1);
  assert.equal(forks[0].label, "Snow");
  assert.equal(countText(forks[0]), "1 here · 5 in all");

  pushes.length = 0;
  replaces.length = 0;
  state.fork(1, i, forks[0].key);

  assert.deepEqual(
    state.lanes.map((l) => l.path),
    [[], ["t:alps"], ["t:alps", "t:snow"]],
  );
  assert.equal(state.focusId(), "p2");
  assert.deepEqual(pushes, ["#/r/t%3Aalps~p2/t%3Asnow~p2?at=p2"]);
  assert.deepEqual(laneTitle(D, state.lanes[2], state.lanes[2].focus, 0), {
    name: "Snow",
    sub: "from Alps",
    count: "5 photographs",
  });
  state.destroy();
});
