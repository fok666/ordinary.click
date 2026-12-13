// Unit tests for site/route-state.js: Route's DOM-free controller (lane stack, focus,
// history writes, strand visibility timing, auto-hide preference, key policy).
// Run: node --test tests/test_route_state.js

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { createRouteState, shouldHandleKey } from "../site/route-state.js";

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

// Fake clock with a manual timer queue; advance(ms) runs due callbacks in order.
function makeClock() {
  let t = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, due: t + (ms || 0), id });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = t + ms;
      for (;;) {
        let next = null;
        for (const tm of timers.values()) {
          if (tm.due <= target && (next === null || tm.due < next.due || (tm.due === next.due && tm.id < next.id))) next = tm;
        }
        if (next === null) break;
        timers.delete(next.id);
        t = Math.max(t, next.due);
        next.fn();
      }
      t = target;
    },
  };
}

// Recording history whose calls also set location.hash, like the browser.
// With `mirrorPush: false`, pushState leaves location.hash alone, so a stale replace timer
// (computed from the lanes at fire time) would differ from it and show up as a replaceState call.
function makeHistory(location, mirrorPush = true) {
  const push = [];
  const replace = [];
  return {
    push,
    replace,
    history: {
      pushState(state, title, url) {
        push.push([state, title, url]);
        if (mirrorPush) location.hash = url;
      },
      replaceState(state, title, url) {
        replace.push([state, title, url]);
        location.hash = url;
      },
    },
  };
}

function makeStorage(initial) {
  const m = new Map(Object.entries(initial || {}));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
  };
}

function throwingStorage() {
  const boom = () => {
    throw new Error("storage blocked");
  };
  return { getItem: boom, setItem: boom, removeItem: boom };
}

// Builds a controller over fakes. `hash` is the full hash (no '#') the state starts at;
// location.hash mirrors it unless `locationHash` says otherwise. Setup calls and events
// are cleared so each test only sees what its WHEN produced.
function setup(hash, opts = {}) {
  const D = buildRouteData(opts.photos || F, CATALOG);
  const clock = makeClock();
  const location = { hash: opts.locationHash !== undefined ? opts.locationHash : "#" + hash };
  const h = makeHistory(location, opts.mirrorPush !== false);
  const storage = opts.storage || makeStorage();
  const events = [];
  const state = createRouteState({
    D,
    hash,
    history: h.history,
    location,
    clock,
    storage,
    onChange: (kind) => events.push(kind),
  });
  if (opts.restore !== false) state.restore(hash);
  h.push.length = 0;
  h.replace.length = 0;
  events.length = 0;
  return { D, clock, location, state, push: h.push, replace: h.replace, events, storage };
}

const paths = (state) => state.lanes.map((l) => l.path);

const SNOW_P2 = "/r/t%3Aalps~p2/t%3Asnow~p2";

test("1. fork from the root pushes the canonical hash, focuses the fork photo and reports structure", () => {
  const { D, state, push, events } = setup("/", { locationHash: "#/" });
  state.fork(0, D.idx.get("p2"), "t:alps");
  assert.deepEqual(paths(state), [[], ["t:alps"]]);
  assert.equal(state.focusId(), "p2");
  assert.deepEqual(push, [[null, "", "#/r/t%3Aalps~p2?at=p2"]]);
  assert.ok(events.includes("structure"));
});

test("2. moveFocus replaces the hash once, 250 ms after the move, and never pushes", () => {
  const { clock, state, push, replace } = setup(SNOW_P2 + "?at=p2");
  state.moveFocus(1);
  assert.equal(state.focusId(), "p3");
  clock.advance(249);
  assert.equal(replace.length, 0);
  clock.advance(1);
  assert.deepEqual(replace, [[null, "", "#/r/t%3Aalps~p2/t%3Asnow~p2?at=p3"]]);
  assert.equal(push.length, 0);
});

test("3. a fork cancels the pending replaceState so it never overwrites the pushed entry", () => {
  // location.hash stays at the old hash after the push, so only a cancelled timer keeps replace empty.
  const { D, clock, state, push, replace } = setup(SNOW_P2 + "?at=p2", { mirrorPush: false });
  state.moveFocus(1);
  clock.advance(100);
  state.fork(2, D.idx.get("p3"), "t:city");
  clock.advance(400);
  assert.equal(push.length, 1);
  assert.equal(replace.length, 0);
});

test("4. returnTo a strand photo truncates the lanes, focuses it and pushes", () => {
  const { state, push } = setup(SNOW_P2 + "?at=p2");
  state.returnTo(1, 2);
  assert.deepEqual(paths(state), [[], ["t:alps"]]);
  assert.equal(state.focusId(), "p4");
  assert.deepEqual(push, [[null, "", "#/r/t%3Aalps~p2?at=p4"]]);
});

test("5. arrowDown returns to the parent lane at the fork photo", () => {
  const { state, push } = setup(SNOW_P2 + "?at=p3");
  state.arrowDown();
  assert.deepEqual(paths(state), [[], ["t:alps"]]);
  assert.equal(state.focusId(), "p2");
  assert.deepEqual(push, [[null, "", "#/r/t%3Aalps~p2?at=p2"]]);
});

test("6. returnTo the same lane and photo pushes nothing but still reports structure", () => {
  const { state, push, events } = setup("/r/t%3Aalps~p2?at=p4", { locationHash: "#/r/t%3Aalps~p2?at=p4" });
  state.returnTo(1, 2);
  assert.equal(push.length, 0);
  assert.ok(events.includes("structure"));
});

test("7. a strand hides 200 ms after the focus leaves its set and shows again at once", () => {
  const { clock, state, events } = setup(SNOW_P2 + "?at=p1");
  state.setFocus(1);
  assert.equal(state.focusId(), "p3");
  clock.advance(199);
  assert.deepEqual(state.visibleStrands(), [0, 1]);
  clock.advance(1);
  assert.deepEqual(state.visibleStrands(), [0]);
  assert.equal(state.hiddenCount(), 1);
  assert.ok(events.includes("strands"));
  state.setFocus(3);
  assert.equal(state.focusId(), "p1");
  assert.deepEqual(state.visibleStrands(), [0, 1]);
});

test("8. restore rebuilds the lanes with strand visibility applied at once and no history write", () => {
  const { state, push, replace } = setup("/", { locationHash: "#/" });
  state.restore(SNOW_P2 + "?at=p3");
  assert.deepEqual(paths(state), [[], ["t:alps"], ["t:alps", "t:snow"]]);
  assert.equal(state.focusId(), "p3");
  assert.deepEqual(state.visibleStrands(), [0]);
  assert.equal(push.length, 0);
  assert.equal(replace.length, 0);
});

test("9. auto-hide defaults to shown, toggles to auto and stores it; blocked storage does not throw", () => {
  const { state, storage } = setup("/", { locationHash: "#/" });
  assert.equal(state.autoHide, false);
  assert.equal(state.autoHideLabel(), "Thumbnails · shown");
  state.toggleAutoHide();
  assert.equal(state.autoHide, true);
  assert.equal(state.autoHideLabel(), "Thumbnails · auto-hide");
  assert.equal(storage.getItem("oc.route.map"), "auto");

  let blocked;
  assert.doesNotThrow(() => {
    blocked = setup("/", { locationHash: "#/", storage: throwingStorage() });
  });
  assert.equal(blocked.state.autoHide, false);
  assert.doesNotThrow(() => blocked.state.toggleAutoHide());
  assert.equal(blocked.state.autoHideLabel(), "Thumbnails · auto-hide");
});

test("10. shouldHandleKey accepts a plain key and refuses overlays, menus and text targets", () => {
  const ev = { key: "ArrowRight", target: { tagName: "DIV" } };
  const open = { overlayOpen: false, menuOpen: false };
  assert.equal(shouldHandleKey(ev, open), true);
  assert.equal(shouldHandleKey(ev, { overlayOpen: false, menuOpen: true }), false);
  assert.equal(shouldHandleKey(ev, { overlayOpen: true, menuOpen: false }), false);
  assert.equal(shouldHandleKey({ key: "ArrowRight", target: { tagName: "INPUT" } }, open), false);
  assert.equal(shouldHandleKey({ key: "ArrowRight", target: { tagName: "DIV", isContentEditable: true } }, open), false);
});

test("10b. shouldHandleKey covers the handled keys, modifiers, other text controls and other keys", () => {
  const open = { overlayOpen: false, menuOpen: false };
  const div = { tagName: "DIV" };
  for (const key of ["ArrowLeft", "ArrowRight", "ArrowDown", "m", "M"]) {
    assert.equal(shouldHandleKey({ key, target: div }, open), true, key);
  }
  assert.equal(shouldHandleKey({ key: "ArrowUp", target: div }, open), false);
  assert.equal(shouldHandleKey({ key: "a", target: div }, open), false);
  assert.equal(shouldHandleKey({ key: "m", ctrlKey: true, target: div }, open), false);
  assert.equal(shouldHandleKey({ key: "m", metaKey: true, target: div }, open), false);
  assert.equal(shouldHandleKey({ key: "m", altKey: true, target: div }, open), false);
  assert.equal(shouldHandleKey({ key: "m", target: { tagName: "SELECT" } }, open), false);
  assert.equal(shouldHandleKey({ key: "m", target: { tagName: "TEXTAREA" } }, open), false);
});

test("11. a fork chosen on the Everything strand drops the deeper lanes and forks from Everything", () => {
  const { D, state, push } = setup(SNOW_P2 + "?at=p1");
  state.fork(0, D.idx.get("p6"), "t:city");
  assert.deepEqual(paths(state), [[], ["t:city"]]);
  assert.equal(state.focusId(), "p6");
  assert.deepEqual(push, [[null, "", "#/r/t%3Acity~p6?at=p6"]]);
});

test("12. an invalid fork (child set not larger than the parent's) changes nothing", () => {
  const { D, state, push } = setup("/r/t%3Aalps~p2?at=p1");
  state.fork(1, D.idx.get("p1"), "c:c1");
  assert.deepEqual(paths(state), [[], ["t:alps"]]);
  assert.equal(push.length, 0);
});

test("13. destroy leaves no timer pending: no replaceState and no further onChange", () => {
  const { clock, state, replace, events } = setup(SNOW_P2 + "?at=p2");
  state.moveFocus(1);
  const seen = events.length;
  state.destroy();
  clock.advance(1000);
  assert.equal(replace.length, 0);
  assert.equal(events.length, seen);
});

// ---- Review-panel additions: clamping, persisted preference, timers and fork guards ----

test("14. moveFocus and setFocus clamp to the lane ends and an unchanged focus does nothing", () => {
  const { clock, state, replace, events } = setup(SNOW_P2 + "?at=p2");
  assert.equal(state.focusId(), "p2");

  // Before the first photo: nothing changes, nothing is reported, no write is scheduled.
  state.moveFocus(-1);
  assert.equal(state.focusId(), "p2");
  clock.advance(1000);
  assert.deepEqual(events, []);
  assert.equal(replace.length, 0);

  // Far past the last photo: clamped to the last one (the lane has six photos in all).
  state.moveFocus(100);
  assert.equal(state.lanes[2].focus, 5);
  assert.equal(state.focusId(), "p5");
  clock.advance(250);
  assert.equal(replace.length, 1);
  assert.equal(replace[0][2], "#/r/t%3Aalps~p2/t%3Asnow~p2?at=p5");
  replace.length = 0;
  events.length = 0;

  // Moving on past the end is a no-op again.
  state.moveFocus(1);
  state.setFocus(99);
  assert.equal(state.focusId(), "p5");
  clock.advance(1000);
  assert.deepEqual(events, []);
  assert.equal(replace.length, 0);

  // A negative index clamps to the first photo.
  state.setFocus(-5);
  assert.equal(state.lanes[2].focus, 0);
  assert.equal(state.focusId(), "p2");
  assert.deepEqual(events, ["focus"]);
});

test("15. the stored 'auto' preference is read back and toggling returns to 'shown'", () => {
  const stored = makeStorage({ "oc.route.map": "auto" });
  const { state, storage } = setup("/", { locationHash: "#/", storage: stored });
  assert.equal(state.autoHide, true);
  assert.equal(state.autoHideLabel(), "Thumbnails · auto-hide");

  state.toggleAutoHide();
  assert.equal(state.autoHide, false);
  assert.equal(state.autoHideLabel(), "Thumbnails · shown");
  assert.equal(storage.getItem("oc.route.map"), "shown");

  state.toggleAutoHide();
  assert.equal(state.autoHide, true);
  assert.equal(storage.getItem("oc.route.map"), "auto");

  const shown = setup("/", { locationHash: "#/", storage: makeStorage({ "oc.route.map": "shown" }) });
  assert.equal(shown.state.autoHide, false);
  assert.equal(shown.state.autoHideLabel(), "Thumbnails · shown");
});

test("16. returning into a strand's set inside the 200 ms window cancels its hide", () => {
  const { clock, state, events } = setup(SNOW_P2 + "?at=p1");
  state.setFocus(1); // p3, outside the Alps strand's set
  clock.advance(100);
  state.setFocus(3); // p1, back inside
  assert.equal(state.focusId(), "p1");
  events.length = 0;
  clock.advance(1000);
  assert.deepEqual(state.visibleStrands(), [0, 1]);
  assert.equal(state.hiddenCount(), 0);
  assert.ok(!events.includes("strands"));
});

test("17. a further out-of-set move does not restart a pending strand hide", () => {
  const { clock, state, events } = setup(SNOW_P2 + "?at=p1");
  state.setFocus(1); // p3: out of the Alps strand, timer armed at 0
  clock.advance(100);
  state.setFocus(2); // p6: still out, the timer must not be re-armed
  clock.advance(99);
  assert.deepEqual(state.visibleStrands(), [0, 1]);
  clock.advance(1); // 200 ms after the first move
  assert.deepEqual(state.visibleStrands(), [0]);
  assert.equal(events.filter((e) => e === "strands").length, 1);
  clock.advance(1000);
  assert.equal(events.filter((e) => e === "strands").length, 1);
  assert.deepEqual(state.visibleStrands(), [0]);
});

test("18. a restore clears a pending strand hide so it cannot fire on the new lanes", () => {
  const { clock, state, events } = setup(SNOW_P2 + "?at=p1");
  state.setFocus(1); // arms the hide for the Alps strand
  clock.advance(100);
  state.restore(SNOW_P2 + "?at=p1");
  assert.deepEqual(state.visibleStrands(), [0, 1]);
  events.length = 0;
  clock.advance(1000);
  assert.deepEqual(state.visibleStrands(), [0, 1]);
  assert.ok(!events.includes("strands"));
});

test("19. a focus move that ends on the current hash schedules no replaceState", () => {
  const { clock, state, replace, events } = setup(SNOW_P2 + "?at=p2");
  state.moveFocus(1);
  state.moveFocus(-1);
  assert.equal(state.focusId(), "p2");
  assert.deepEqual(events, ["focus", "focus"]);
  clock.advance(1000);
  assert.equal(replace.length, 0);
});

test("20. forking from 'Start from' (no fork photo) pushes an empty fork id and focuses the set's first photo", () => {
  const { state, push } = setup("/", { locationHash: "#/" });
  state.fork(0, null, "t:city");
  assert.deepEqual(paths(state), [[], ["t:city"]]);
  assert.equal(state.lanes[1].J, null);
  assert.equal(state.focusId(), "p5");
  assert.deepEqual(push, [[null, "", "#/r/t%3Acity~?at=p5"]]);
});

// Eight photos in a chain: tag a<m> holds q<m> and q<m+1>, so each added step enlarges the set by one.
const CHAIN = Array.from({ length: 8 }, (_, j) =>
  api(j + 1, "q" + (j + 1), { tags: [...(j >= 1 ? ["a" + j] : []), ...(j <= 6 ? ["a" + (j + 1)] : [])] })
);

test("21. a fork on a lane already six steps deep is refused and changes nothing", () => {
  const { state, push } = setup("/", { locationHash: "#/", photos: CHAIN });
  state.fork(0, null, "t:a1");
  for (let d = 1; d < 6; d++) state.fork(d, null, "t:a" + (d + 1));
  assert.equal(state.lanes.length, 7);
  assert.equal(state.lanes[6].path.length, 6);
  assert.equal(push.length, 6);
  const before = state.focusId();
  state.fork(6, null, "t:a7"); // would be a valid, larger child if depth were not capped
  assert.equal(state.lanes.length, 7);
  assert.equal(state.lanes[6].path.length, 6);
  assert.equal(state.focusId(), before);
  assert.equal(push.length, 6);
});

test("22. a fork photo that is not in the base lane is refused and changes nothing", () => {
  const { D, state, push } = setup("/r/t%3Aalps~p2?at=p1");
  // Lanes always carry every photo, so take p6 out of the Alps lane by hand to reach the guard.
  const i = D.idx.get("p6");
  state.lanes[1].pos[i] = -1;
  state.fork(1, i, "t:snow"); // a valid, larger child if the guard were missing
  assert.deepEqual(paths(state), [[], ["t:alps"]]);
  assert.equal(push.length, 0);
});

test("23. a fork to an unknown step key is refused and changes nothing", () => {
  const { D, state, push, events } = setup("/", { locationHash: "#/" });
  state.fork(0, D.idx.get("p2"), "t:nope");
  state.fork(0, null, "g:nope@1");
  assert.deepEqual(paths(state), [[]]);
  assert.equal(push.length, 0);
  assert.deepEqual(events, []);
});

test("24. a fork on a deeper lane orders its flow-on from the base lane's root junction", () => {
  // Eight photos; step a = {p2, p5}, step b = {p5, p6}. Lane b holds p5, p6, p2 and flows on over p3, p4, p7, p8, p1.
  const ids = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"];
  const tagsOf = { p2: ["a"], p5: ["a", "b"], p6: ["b"] };
  const photos = ids.map((id, i) => api(i + 1, id, { tags: tagsOf[id] || [] }));
  const { D, state, push } = setup("/r/t%3Aa~p2?at=p2", { photos });
  assert.deepEqual(paths(state), [[], ["t:a"]]);
  state.fork(1, D.idx.get("p5"), "t:b");
  assert.deepEqual(paths(state), [[], ["t:a"], ["t:a", "t:b"]]);
  assert.deepEqual(state.lanes[2].arr.map((i) => D.P[i].id), ["p5", "p6", "p2", "p3", "p4", "p7", "p8", "p1"]);
  assert.equal(D.P[state.lanes[2].rootJ].id, "p2");
  assert.equal(state.focusId(), "p5");
  assert.equal(push.length, 1);
});
