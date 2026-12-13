// Unit tests for site/route-desk.js: Route's desktop view outside the canvas (bar title, hint and
// toggle; the main-lane DOM strip; the info panel) and its keyboard, wheel, scroll and click bindings.
// Real route-data/lanes/forks/hash/state and route-geometry/panel; fake DOM, clock, history, storage.
// Run: node --test tests/test_route_desk.js

// Pin the local time zone before any date is built (Node applies a runtime TZ change).
process.env.TZ = "UTC";

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { restoreLanes } from "../site/route-hash.js";
import { createRouteState } from "../site/route-state.js";
import { deskScale, mapRows, mainGeom, mainTrack, trackScroll } from "../site/route-geometry.js";
import { leadHtml } from "../site/route-panel.js";
import { HINT, stripHtml, createDesk } from "../site/route-desk.js";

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
const fixtureF = () => [
  api(1, "p1", { tags: ["alps"], collectionId: "c1", latitude: 47.2692, longitude: 11.4041, description: "Hut at dawn #alps" }),
  api(2, "p2", { tags: ["alps", "snow"], latitude: 47.27, longitude: 11.405 }),
  api(3, "p3", { tags: ["snow"] }),
  api(4, "p4", { tags: ["alps"], collectionId: "c1" }),
  api(5, "p5", { tags: ["city"] }),
  api(6, "p6", { tags: ["snow", "city"] }),
];
const CATALOG = { collections: [{ id: "c1", title: "alpine journal" }] };

// Fixture FP: fixture F with every photo 750 x 1000 (portrait, aspect ratio 0.75).
const fixtureFP = () => fixtureF().map((p) => ({ ...p, width: 750, height: 1000 }));

// Fixture M: x1 has eight forks T1..T8 (each "2 in all"); x10 is untagged.
function fixtureM() {
  const out = [];
  for (let n = 1; n <= 10; n++) {
    let tags = [];
    if (n === 1) tags = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => "t" + k);
    else if (n <= 9) tags = ["t" + (n - 1)];
    out.push(api(n, "x" + n, { tags }));
  }
  return out;
}

const SNOW = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p2";

const text = (html) => String(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

// ---------- test-local fakes ----------

function makeEl(id) {
  const listeners = new Map();
  const el = {
    id,
    writes: [],
    scrollWrites: [],
    textContent: "",
    hidden: false,
    style: {},
    dataset: {},
    clientWidth: 0,
    clientHeight: 0,
    offsetTop: 0,
    width: 0,
    height: 0,
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    getAttribute(k) {
      return k in this.attrs ? this.attrs[k] : null;
    },
    focus() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const a = listeners.get(type) || [];
      const at = a.indexOf(fn);
      if (at >= 0) a.splice(at, 1);
    },
    dispatch(type, ev) {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    count(type) {
      return (listeners.get(type) || []).length;
    },
  };
  let html = "";
  Object.defineProperty(el, "innerHTML", {
    get: () => html,
    set: (v) => {
      html = String(v);
      el.writes.push(html);
      if (el.onWrite) el.onWrite(html);
    },
  });
  let sl = 0;
  Object.defineProperty(el, "scrollLeft", {
    get: () => sl,
    set: (v) => {
      sl = v;
      el.scrollWrites.push(v);
    },
  });
  return el;
}

function makeDoc() {
  const els = new Map();
  const base = makeEl("document");
  return Object.assign(base, {
    activeElement: null,
    getElementById(id) {
      if (!els.has(id)) els.set(id, makeEl(id));
      return els.get(id);
    },
    querySelectorAll: () => [],
  });
}

function makeWin() {
  return Object.assign(makeEl("window"), { innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1, scrollY: 0, scrollTo() {} });
}

function makeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let best = null;
        for (const [id, t] of timers) if (t.at <= end && (!best || t.at < best.t.at)) best = { id, t };
        if (!best) break;
        timers.delete(best.id);
        now = best.t.at;
        best.t.fn();
      }
      now = end;
    },
    pending: () => timers.size,
  };
}

function makeHistory(location) {
  const h = { pushes: [], replaces: [] };
  h.pushState = (s, t, url) => {
    h.pushes.push(url);
    location.hash = url;
  };
  h.replaceState = (s, t, url) => {
    h.replaces.push(url);
    location.hash = url;
  };
  return h;
}

function makeStorage() {
  const data = new Map();
  return {
    data,
    log: [],
    getItem(k) {
      this.log.push(["get", k]);
      return data.has(k) ? data.get(k) : null;
    },
    setItem(k, v) {
      this.log.push(["set", k]);
      data.set(k, String(v));
    },
  };
}

function keyEv(key, extra = {}) {
  return {
    key,
    target: { tagName: "BODY", isContentEditable: false },
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    prevented: 0,
    preventDefault() {
      this.prevented++;
    },
    ...extra,
  };
}

const clickEv = (map) => ({
  target: { closest: (sel) => (sel in map ? map[sel] : null) },
  preventDefault() {},
});

// A desk over the real state built from `hash` (a route hash without the leading '#').
// `autoHide` seeds the stored map mode as 'auto'; `mapOpen` (a boolean) adds an env.mapOpen stub that
// reads the returned `map.open`.
function setup({ hash, photos = fixtureF(), catalog = CATALOG, render = true, vw = 1440, vh = 900, tw = 1140, autoHide = false, mapOpen } = {}) {
  const doc = makeDoc();
  const win = makeWin();
  win.innerWidth = vw;
  win.innerHeight = vh;
  const clock = makeClock();
  const location = { hash: "#" + hash };
  const history = makeHistory(location);
  const storage = makeStorage();
  if (autoHide) storage.data.set("oc.route.map", "auto");
  const map = { open: !!mapOpen };
  const D = buildRouteData(photos, catalog);
  const flags = { overlay: false, menu: false };
  const notified = [];
  let desk = null;
  const state = createRouteState({
    D,
    hash,
    history,
    location,
    clock,
    storage,
    onChange: (reason) => desk && desk.render(reason),
  });
  const env = { clock, isOverlayOpen: () => flags.overlay, menuOpen: () => flags.menu };
  if (mapOpen !== undefined) env.mapOpen = () => map.open;
  desk = createDesk({ doc, win, D, state, env, notify: (reason) => notified.push(reason) });
  const el = (id) => doc.getElementById(id);
  el("route-track").clientWidth = tw;
  if (render) desk.render("structure");
  const cur = () => state.lanes[state.lanes.length - 1];
  return { doc, win, clock, location, history, storage, D, flags, notified, map, state, desk, el, cur };
}

// T as the desk computes it: strands open (auto-hide off), 1440x900 window, 1140 px track.
function deskTrack(s) {
  const lanes = s.state.lanes;
  const sc = deskScale(1440, 900);
  const maph = mapRows(lanes.length - 1, s.state.visibleStrands(), true, sc.mainRow).maph;
  const ph = mainGeom(900, maph).mainPh;
  return mainTrack(lanes[lanes.length - 1], ph, 1140, lanes.length === 1, s.D);
}

const figures = (html) =>
  [
    ...html.matchAll(
      /<figure class="route-ph" data-k="(\d+)" style="left:([\d.]+)px;top:20px;width:([\d.]+)px;height:([\d.]+)px"><img src="([^"]*)" alt="" loading="lazy" decoding="async"><\/figure>/g
    ),
  ].map((m) => ({ k: +m[1], left: +m[2], width: +m[3], height: +m[4], src: m[5] }));

const dividers = (html) =>
  [...html.matchAll(/<div class="route-dv( jo)?" style="left:([\d.]+)px">(.*?)<\/div>/g)].map((m) => ({
    jo: !!m[1],
    left: +m[2],
    label: text(m[3]),
    inner: m[3],
  }));

const buttons = (html, cls) => html.match(new RegExp(`<button type="button" class="${cls}"[^>]*>.*?</button>`, "g")) || [];
const exitLabels = (html) =>
  buttons(html, "exit(?: geo)?").map((b) => text(b.match(/<span class="en"[^>]*>.*?<\/span>/)[0]));

// ---------- tests ----------

test("1. stripHtml lays out figures and dividers from the track, escapes labels, and leads on the root", () => {
  const D = buildRouteData(fixtureF(), CATALOG);
  const L = restoreLanes(D, SNOW).at(-1);
  const T = mainTrack(L, 400, 1100, false, D);
  const html = stripHtml(D, L, T, { ph: 400, upto: 60, isRoot: false });
  const figs = figures(html);
  assert.deepEqual(figs.map((f) => f.k), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(figs.map((f) => f.src), ["p2", "p3", "p6", "p1", "p4", "p5"].map((id) => `/images/${id}.jpg`));
  assert.deepEqual(figs.map((f) => f.left), [28, 670, 1284, 1926, 2540, 3182]);
  assert.ok(figs.every((f) => f.width === 600 && f.height === 400), JSON.stringify(figs));
  assert.ok(figs.every((f) => f.src.startsWith("/images/")));
  const dvs = dividers(html);
  assert.deepEqual(dvs.map((d) => d.left), [0, 642, 1898, 3154]);
  assert.deepEqual(dvs.map((d) => d.label), ["Snow in Alps 1", "More Snow 2", "Rest of Alps 2", "Back into Everything"]);
  assert.deepEqual(dvs.map((d) => d.jo), [false, false, false, true]);
  assert.ok(!dvs[3].inner.includes("<b>"), dvs[3].inner);
  assert.ok(
    html.includes('<div class="route-dv" style="left:0px"><i></i><span>Snow in Alps<b>1</b></span></div>'),
    html,
  );
  assert.ok(
    html.includes('<div class="route-dv jo" style="left:' + T.mx[3] + 'px"><i></i><span>Back into Everything</span></div>'),
    html,
  );
  assert.ok(!/route-dv[^>]*width/.test(html), html);
  const T2 = mainTrack(L, 20, 1100, false, D);
  assert.deepEqual(T2.fits, [false, true, false, false]);
  const narrow = dividers(stripHtml(D, L, T2, { ph: 20, upto: 60, isRoot: false }));
  assert.equal(narrow[0].inner, "<i></i>");
  assert.ok(narrow[1].inner.startsWith("<i></i><span>"), narrow[1].inner);
  assert.ok(html.endsWith('<div id="route-sel" class="route-sel"></div>'), html.slice(-80));

  const photos70 = [];
  for (let n = 1; n <= 70; n++) photos70.push(api(n, "u" + n));
  const D70 = buildRouteData(photos70, null);
  const L70 = restoreLanes(D70, "/").at(-1);
  const T70 = mainTrack(L70, 400, 1100, true, D70);
  const root = stripHtml(D70, L70, T70, { ph: 400, upto: 60, isRoot: true });
  assert.equal(T70.x0, 488);
  assert.ok(root.startsWith('<section class="lead" style="width:488px"><div class="lm">'), root.slice(0, 120));
  assert.ok(root.startsWith(leadHtml(D70, { width: 488 })), root.slice(0, 120));
  assert.equal(figures(root).length, 61);
  assert.deepEqual([figures(root)[0].k, figures(root)[60].k], [0, 60]);

  const evil = fixtureF().map((p) => ({ ...p, tags: p.tags.map((t) => (t === "alps" ? "<b>" : t)), description: undefined }));
  const De = buildRouteData(evil, CATALOG);
  const Le = restoreLanes(De, "/r/t%3A%3Cb%3E~p2/t%3Asnow~p2?at=p2").at(-1);
  const Te = mainTrack(Le, 400, 1100, false, De);
  const eh = stripHtml(De, Le, Te, { ph: 400, upto: 60, isRoot: false });
  const labels = dividers(eh).map((d) => d.label);
  assert.ok(labels.some((l) => l.startsWith("Snow in &lt;b&gt;")), JSON.stringify(labels));
  assert.ok(labels.some((l) => l.startsWith("Rest of &lt;b&gt;")), JSON.stringify(labels));
  assert.ok(!eh.includes("<b>Snow") && !/<span>[^<]*<b>[^<]*<\/span>/.test(eh), eh);
  assert.ok(!labels.some((l) => l.includes("<b>")), JSON.stringify(labels));
});

test("2. render('structure') sizes the lane, fills title, hint, toggle and panel, and centres the track", () => {
  const root = setup({ hash: "/" });
  const rootFigs = figures(root.el("route-strip").innerHTML);
  assert.equal(rootFigs.length, 6);
  assert.ok(rootFigs.every((f) => f.height === 730), JSON.stringify(rootFigs));
  assert.equal(root.el("route-title").innerHTML, "");
  assert.ok(root.el("route-strip").innerHTML.startsWith("<section"), root.el("route-strip").innerHTML.slice(0, 80));
  assert.ok(text(root.el("route-strip").innerHTML).startsWith("6 photographs"), text(root.el("route-strip").innerHTML).slice(0, 80));
  assert.ok(text(root.el("route-strip").innerHTML).includes("Start from"));
  assert.equal(root.el("route-hint").textContent, "← → move · ↓ parent · hover a strand, click to return");
  assert.equal(HINT, "← → move · ↓ parent · hover a strand, click to return");
  assert.equal(root.el("route-toggle").textContent, "Thumbnails · shown");
  assert.ok(text(root.el("route-panel").innerHTML).includes("No. 1 / 6"), text(root.el("route-panel").innerHTML));
  assert.ok(text(root.el("route-panel").innerHTML).includes("Hut at dawn"), text(root.el("route-panel").innerHTML));

  const alps = setup({ hash: "/r/t%3Aalps~p2?at=p2", render: false });
  const track = alps.el("route-track");
  track.scrollLeft = 777;
  alps.desk.render("structure");
  const figs = figures(alps.el("route-strip").innerHTML);
  assert.equal(figs.length, 6);
  assert.ok(figs.every((f) => f.height === 655), JSON.stringify(figs));
  assert.equal(text(alps.el("route-title").innerHTML), "Alps from Everything 3 photographs");
  assert.ok(text(alps.el("route-panel").innerHTML).includes("No. 1 / 3"), text(alps.el("route-panel").innerHTML));
  const T = mainTrack(alps.cur(), 655, 1140, false, alps.D);
  assert.equal(track.scrollLeft, trackScroll(T, 0, 1140, false));
  assert.equal(alps.el("route-strip").style.width, T.totalW + "px");
  assert.equal(track.style.height, 677 + "px");
});

test("3. ArrowRight moves the focus, updates the panel, and replaces history after 250 ms", () => {
  const s = setup({ hash: SNOW });
  const beforePanel = s.el("route-panel").innerHTML;
  const ev = keyEv("ArrowRight");
  s.doc.dispatch("keydown", ev);
  s.clock.advance(250);
  assert.equal(s.state.focusId(), "p3");
  const panel = s.el("route-panel").innerHTML;
  assert.ok(text(panel).includes("No. 2 / 5"), text(panel));
  assert.ok(!panel.includes("°"), panel);
  assert.equal(ev.prevented, 1);
  assert.deepEqual(s.history.replaces, ["#/r/t%3Aalps~p2/t%3Asnow~p2?at=p3"]);
  assert.deepEqual(s.history.pushes, []);
  // The panel moved from p2 (with coordinates) to p3 (without).
  assert.ok(text(beforePanel).includes("No. 1 / 5"), text(beforePanel));
  assert.ok(beforePanel.includes("°"), "p2 has coordinates");
});

test("4. ArrowRight past the set flows on: the title and the panel switch to Everything", () => {
  const s = setup({ hash: "/r/t%3Aalps~p2/t%3Asnow~p2?at=p4" });
  s.doc.dispatch("keydown", keyEv("ArrowRight"));
  assert.equal(s.state.focusId(), "p5");
  assert.equal(text(s.el("route-title").innerHTML), "Everything flowing on from Snow 6 photographs");
  assert.ok(text(s.el("route-panel").innerHTML).includes("Everything · No. 5 / 6"), text(s.el("route-panel").innerHTML));
});

test("5. ArrowDown returns to the parent lane at the joint and pushes history", () => {
  const s = setup({ hash: SNOW });
  const ev = keyEv("ArrowDown");
  s.doc.dispatch("keydown", ev);
  assert.equal(s.state.lanes.length, 2);
  assert.equal(s.state.focusId(), "p2");
  assert.equal(ev.prevented, 1);
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 1 / 3"), text(s.el("route-panel").innerHTML));
  assert.equal(text(s.el("route-title").innerHTML), "Alps from Everything 3 photographs");
  assert.deepEqual(s.history.pushes, ["#/r/t%3Aalps~p2?at=p2"]);
});

test("6. keys are ignored while an overlay or the menu is open, in inputs, or with ctrl", () => {
  const s = setup({ hash: SNOW });
  s.flags.overlay = true;
  const a = keyEv("ArrowRight");
  s.doc.dispatch("keydown", a);
  s.flags.overlay = false;
  s.flags.menu = true;
  const b = keyEv("ArrowRight");
  s.doc.dispatch("keydown", b);
  s.flags.menu = false;
  const c = keyEv("ArrowRight", { target: { tagName: "INPUT", isContentEditable: false } });
  s.doc.dispatch("keydown", c);
  const d = keyEv("ArrowRight", { ctrlKey: true });
  s.doc.dispatch("keydown", d);
  assert.equal(s.state.focusId(), "p2");
  assert.deepEqual([a.prevented, b.prevented, c.prevented, d.prevented], [0, 0, 0, 0]);
  const e = keyEv("ArrowRight");
  s.doc.dispatch("keydown", e);
  assert.equal(s.state.focusId(), "p3");
  assert.equal(e.prevented, 1);
});

test("7. M and the toggle button switch auto-hide, update the label, persist and notify", () => {
  const s = setup({ hash: SNOW });
  s.doc.dispatch("keydown", keyEv("M"));
  assert.equal(s.state.autoHide, true);
  assert.equal(s.el("route-toggle").textContent, "Thumbnails · auto-hide");
  assert.equal(s.storage.data.get("oc.route.map"), "auto");
  assert.ok(s.notified.includes("autohide"), JSON.stringify(s.notified));
  s.el("route-toggle").dispatch("click", clickEv({}));
  assert.equal(s.state.autoHide, false);
  assert.equal(s.el("route-toggle").textContent, "Thumbnails · shown");
  assert.equal(s.storage.data.get("oc.route.map"), "shown");
});

test("8. the track wheel scrolls sideways, preferring the larger delta, and leaves ctrl-wheel alone", () => {
  const s = setup({ hash: SNOW });
  const track = s.el("route-track");
  track.scrollLeft = 0;
  const a = { deltaY: 120, deltaX: 0, ctrlKey: false, target: { closest: () => null }, prevented: 0, preventDefault() { this.prevented++; } };
  track.dispatch("wheel", a);
  assert.equal(track.scrollLeft, 120);
  assert.equal(a.prevented, 1);
  const b = { deltaY: 0, deltaX: -30, ctrlKey: false, target: { closest: () => null }, prevented: 0, preventDefault() { this.prevented++; } };
  track.dispatch("wheel", b);
  assert.equal(track.scrollLeft, 90);
  const c = { deltaY: 200, deltaX: 0, ctrlKey: true, target: { closest: () => null }, prevented: 0, preventDefault() { this.prevented++; } };
  track.dispatch("wheel", c);
  assert.equal(track.scrollLeft, 90);
  assert.equal(c.prevented, 0);
});

test("9. a track scroll moves the focus to the centred photo without re-centring the track", () => {
  const s = setup({ hash: SNOW });
  s.clock.advance(250); // past the setup render's 250 ms re-centring lock
  const track = s.el("route-track");
  const T = deskTrack(s);
  const target = trackScroll(T, 2, 1140, false);
  track.scrollLeft = target;
  const writes = track.scrollWrites.length;
  track.dispatch("scroll", {});
  assert.equal(s.state.focusId(), "p6");
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 3 / 5"), text(s.el("route-panel").innerHTML));
  assert.equal(track.scrollLeft, target);
  assert.equal(track.scrollWrites.length, writes, "the desk must not write scrollLeft for its own scroll");
});

test("10. clicking a main-lane photo focuses it and re-centres the track on it", () => {
  const s = setup({ hash: SNOW });
  const track = s.el("route-track");
  track.dispatch("click", clickEv({ "figure[data-k]": { dataset: { k: "3" } } }));
  assert.equal(s.state.focusId(), "p1");
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 4 / 5"), text(s.el("route-panel").innerHTML));
  const T = deskTrack(s);
  assert.ok(trackScroll(T, 3, 1140, false) > 0);
  assert.equal(track.scrollLeft, trackScroll(T, 3, 1140, false));
});

test("11. panel and lead fork buttons open a lane, and +n more shows every fork", () => {
  const a = setup({ hash: "/" });
  const p2 = String(a.D.idx.get("p2"));
  a.el("route-panel").dispatch("click", clickEv({ "[data-fork]": { dataset: { fork: "t:alps", li: "0", i: p2 } } }));
  assert.equal(a.state.lanes.length, 2);
  assert.deepEqual(figures(a.el("route-strip").innerHTML).map((f) => f.src), ["p2", "p1", "p4", "p3", "p5", "p6"].map((id) => `/images/${id}.jpg`));
  const html = a.el("route-strip").innerHTML;
  const left = (id) => figures(html).find((f) => f.src === `/images/${id}.jpg`).left;
  const join = dividers(html).find((d) => d.jo);
  assert.ok(join, "the strip has a join divider: " + html);
  assert.equal(join.label, "Back into Everything");
  assert.ok(join.left > left("p4") && join.left < left("p3"), "join divider sits between p4 and p3");
  assert.equal(a.state.focusId(), "p2");
  assert.equal(text(a.el("route-title").innerHTML), "Alps from Everything 3 photographs");
  assert.deepEqual(a.history.pushes, ["#/r/t%3Aalps~p2?at=p2"]);

  const b = setup({ hash: "/" });
  b.el("route-track").dispatch("click", clickEv({ "[data-fork]": { dataset: { fork: "t:city", li: "0", i: "" } } }));
  assert.equal(b.state.lanes.length, 2);
  assert.deepEqual(figures(b.el("route-strip").innerHTML).map((f) => f.src), ["p5", "p6", "p1", "p2", "p3", "p4"].map((id) => `/images/${id}.jpg`));
  assert.equal(b.state.focusId(), "p5");

  const m = setup({ hash: "/", photos: fixtureM(), catalog: null });
  assert.equal(m.state.focusId(), "x1");
  const before = m.el("route-panel").innerHTML;
  assert.deepEqual(exitLabels(before), ["T1", "T2", "T3", "T4", "T5", "T6"]);
  assert.ok(before.includes('<span class="en" style="font-size:16px">T1</span>'), before);
  assert.ok(before.includes('data-more="1">+2 more</button>'), before);
  m.el("route-panel").dispatch("click", clickEv({ "[data-more]": { dataset: { more: "1" } } }));
  const after = m.el("route-panel").innerHTML;
  assert.deepEqual(exitLabels(after), ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"]);
  assert.ok(!after.includes("data-more"), after);
});

test("12. showHover waits 60 ms before the panel follows, and null returns to the focused photo", () => {
  const s = setup({ hash: SNOW });
  const panel = s.el("route-panel");
  s.desk.showHover({ lane: 1, i: s.D.idx.get("p1") });
  s.clock.advance(59);
  assert.ok(text(panel.innerHTML).includes("No. 1 / 5"), text(panel.innerHTML));
  s.clock.advance(1);
  assert.ok(text(panel.innerHTML).includes("No. 2 / 3"), text(panel.innerHTML));
  assert.ok(text(panel.innerHTML).includes("in Alps"), text(panel.innerHTML));
  s.desk.showHover(null);
  s.clock.advance(60);
  assert.ok(text(panel.innerHTML).includes("No. 1 / 5"), text(panel.innerHTML));
  assert.ok(!text(panel.innerHTML).includes("in Alps"), text(panel.innerHTML));
});

test("13. destroy removes every listener and cancels the pending hover", () => {
  const s = setup({ hash: SNOW });
  const track = s.el("route-track");
  const panel = s.el("route-panel");
  const toggle = s.el("route-toggle");
  const bound = {
    keydown: s.doc.count("keydown"),
    track: [track.count("wheel"), track.count("scroll"), track.count("click")],
    other: [panel.count("click"), toggle.count("click")],
  };
  s.desk.showHover({ lane: 1, i: s.D.idx.get("p1") });
  const written = panel.writes.length;
  s.desk.destroy();
  s.clock.advance(300);
  const ev = keyEv("ArrowRight");
  s.doc.dispatch("keydown", ev);
  assert.equal(s.doc.count("keydown"), 0);
  assert.deepEqual([track.count("wheel"), track.count("scroll"), track.count("click")], [0, 0, 0]);
  assert.deepEqual([panel.count("click"), toggle.count("click")], [0, 0]);
  assert.equal(panel.writes.length, written, "the panel was written after destroy");
  assert.equal(s.clock.pending(), 0);
  assert.equal(s.state.focusId(), "p2");
  assert.equal(ev.prevented, 0);
  assert.deepEqual(s.history.replaces, []);
  // destroy() removed what createDesk had bound: one listener each before, none after.
  assert.deepEqual(bound, { keydown: 1, track: [1, 1, 1], other: [1, 1] });
});

// 80 photos: u1..u70 tagged "a", u71..u80 untagged, so the "a" lane flows back into Everything at k 70.
const fixtureLong = () => {
  const out = [];
  for (let n = 1; n <= 80; n++) out.push(api(n, "u" + n, { tags: n <= 70 ? ["a"] : [] }));
  return out;
};
const LONG = "/r/t%3Aa~u1?at=u1";

// ph and the selected-marker top as the desk computes them (strands open, 1440x900).
function deskPh(s) {
  const sc = deskScale(1440, 900);
  const maph = mapRows(s.state.lanes.length - 1, s.state.visibleStrands(), true, sc.mainRow).maph;
  return mainGeom(900, maph).mainPh;
}

test("14. ArrowLeft moves the focus back by one", () => {
  const s = setup({ hash: "/r/t%3Aalps~p2/t%3Asnow~p2?at=p3" });
  assert.equal(s.state.focusId(), "p3");
  const ev = keyEv("ArrowLeft");
  s.doc.dispatch("keydown", ev);
  assert.equal(s.state.focusId(), "p2");
  assert.equal(ev.prevented, 1);
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 1 / 5"), text(s.el("route-panel").innerHTML));
});

test("15. the selected-photo marker follows the focus in left, width and top", () => {
  const s = setup({ hash: SNOW });
  const ph = deskPh(s);
  const T = deskTrack(s);
  const sel = s.el("route-sel").style;
  assert.deepEqual([sel.left, sel.width, sel.top], [T.px[0] + "px", T.pw[0] + "px", 20 + ph + 7 + "px"]);
  s.doc.dispatch("keydown", keyEv("ArrowRight"));
  s.doc.dispatch("keydown", keyEv("ArrowRight"));
  assert.equal(s.state.focusId(), "p6");
  assert.ok(T.px[2] > T.px[0] && T.pw[2] > 0);
  assert.deepEqual([sel.left, sel.width, sel.top], [T.px[2] + "px", T.pw[2] + "px", 20 + ph + 7 + "px"]);
});

test("16. the strip renders 60 photos ahead of the focus and re-renders once the focus passes the range", () => {
  const s = setup({ hash: LONG, photos: fixtureLong(), catalog: null });
  const strip = s.el("route-strip");
  assert.equal(s.cur().total, 80);
  assert.deepEqual(figures(strip.innerHTML).map((f) => f.k), Array.from({ length: 61 }, (_, k) => k));
  // A divider whose group starts beyond the rendered range is left out ...
  assert.deepEqual(s.cur().marks.map((m) => m.k), [70]);
  assert.equal(dividers(strip.innerHTML).length, 0);
  // ... focus 0 + 60 = upto: still in range, no re-render.
  strip.writes.length = 0;
  s.state.setFocus(0);
  assert.equal(strip.writes.length, 0, "focus within the rendered range must not re-render the strip");
  // Moving the focus deep into the lane re-renders with the new range, and the join divider appears.
  s.el("route-track").dispatch("click", clickEv({ "figure[data-k]": { dataset: { k: "15" } } }));
  assert.equal(s.cur().focus, 15);
  const ks = figures(strip.innerHTML).map((f) => f.k);
  assert.equal(ks.length, 76);
  assert.equal(ks[75], 75);
  const dvs = dividers(strip.innerHTML);
  assert.deepEqual(dvs.map((d) => [d.jo, d.label]), [[true, "Back into Everything"]]);
  s.el("route-track").dispatch("click", clickEv({ "figure[data-k]": { dataset: { k: "70" } } }));
  assert.equal(figures(strip.innerHTML).length, 80);
  // stripHtml itself: the mark at k 70 is dropped for upto 69 and kept for upto 70.
  const T = deskTrack(s);
  const ph = deskPh(s);
  const L = s.cur();
  assert.equal(dividers(stripHtml(s.D, L, T, { ph, upto: 69, isRoot: false })).length, 0);
  assert.equal(dividers(stripHtml(s.D, L, T, { ph, upto: 70, isRoot: false })).length, 1);
});

test("17. a second showHover within 60 ms replaces the pending one: only the last view lands", () => {
  const s = setup({ hash: SNOW });
  s.clock.advance(250); // past the setup render's 250 ms re-centring lock
  const panel = s.el("route-panel");
  s.desk.showHover({ lane: 1, i: s.D.idx.get("p1") });
  s.clock.advance(30);
  s.desk.showHover({ lane: 1, i: s.D.idx.get("p4") });
  assert.equal(s.clock.pending(), 1, "the first timer must be cancelled");
  const written = panel.writes.length;
  s.clock.advance(59);
  assert.equal(panel.writes.length, written, "the first (cancelled) timer must not fire");
  assert.ok(text(panel.innerHTML).includes("No. 1 / 5"), text(panel.innerHTML));
  s.clock.advance(1);
  assert.equal(panel.writes.length, written + 1, "exactly one panel update");
  assert.ok(text(panel.innerHTML).includes("No. 3 / 3"), text(panel.innerHTML));
  assert.ok(!text(panel.innerHTML).includes("No. 2 / 3"), text(panel.innerHTML));
});

// ---------- root lead, wheel over the start list, divider markup, track focus lock ----------

const wheelEv = (target, extra = {}) => ({
  deltaY: 120,
  deltaX: 0,
  ctrlKey: false,
  target,
  prevented: 0,
  preventDefault() {
    this.prevented++;
  },
  ...extra,
});
const startsTarget = (scrollHeight, clientHeight) => ({
  closest: (sel) => (sel === ".starts" ? { scrollHeight, clientHeight } : null),
});
// The track fires a scroll event after the browser moved it to `left`.
const scrollTo = (s, left) => {
  const track = s.el("route-track");
  track.scrollLeft = left;
  track.dispatch("scroll", {});
};
const SNOW_P3 = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p3";

test("18. the root lead is 400 px wide when the first photo fills the track, and the first photo starts at its edge", () => {
  const s = setup({ hash: "/", vw: 1440, vh: 900, tw: 1096 });
  const html = s.el("route-strip").innerHTML;
  assert.ok(html.startsWith('<section class="lead" style="width:400px">'), html.slice(0, 100));
  const fig = figures(html)[0];
  assert.deepEqual([fig.left, fig.width, fig.height], [400, 1095, 730]);
});

test("19. the root lead widens to leave the first portrait photo its room on a short window", () => {
  const s = setup({ hash: "/", photos: fixtureFP(), vw: 1280, vh: 720, tw: 936 });
  const html = s.el("route-strip").innerHTML;
  assert.ok(html.startsWith('<section class="lead" style="width:504px">'), html.slice(0, 100));
  assert.ok(figures(html)[0].left === 504, html.slice(0, 400));
  assert.ok(/<figure class="route-ph" data-k="0" style="left:504px;/.test(html), html.slice(0, 600));
});

test("20. a wheel over an overflowing start list scrolls the list and leaves the track alone", () => {
  const s = setup({ hash: "/" });
  const track = s.el("route-track");
  assert.equal(track.scrollLeft, 0);
  const writes = track.scrollWrites.length;
  const ev = wheelEv(startsTarget(400, 300));
  track.dispatch("wheel", ev);
  assert.equal(ev.prevented, 0);
  assert.equal(track.scrollLeft, 0);
  assert.equal(track.scrollWrites.length, writes, "the desk must not write scrollLeft");
});

test("21. a wheel over a start list that fits still moves the track", () => {
  const s = setup({ hash: "/" });
  const track = s.el("route-track");
  assert.equal(track.scrollLeft, 0);
  const ev = wheelEv(startsTarget(400, 400));
  track.dispatch("wheel", ev);
  assert.equal(ev.prevented, 1);
  assert.equal(track.scrollLeft, 120);
});

test("22. dividers carry only a left, so a click on a photo reaches its figure and focuses it", () => {
  const s = setup({ hash: SNOW, vw: 1440, vh: 900, tw: 1096 });
  const html = s.el("route-strip").innerHTML;
  assert.equal(figures(html).find((f) => f.k === 1).left, 1003);
  assert.ok(html.includes('<div class="route-dv" style="left:975px">'), html);
  s.el("route-track").dispatch("click", clickEv({ "figure[data-k]": { dataset: { k: "1" } } }));
  assert.equal(s.state.focusId(), "p3");
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 2 / 5"), text(s.el("route-panel").innerHTML));
});

test("23. the render centres a later photo in the area between gutter and panel", () => {
  const s = setup({
    hash: "/r/t%3Aalps~p2/t%3Asnow~p2?at=p6",
    photos: fixtureFP(),
    vw: 1440,
    vh: 900,
    tw: 1096,
  });
  // The focus on p6 leaves the Alps strand hidden, so the main lane is taller than the spec's 622 px:
  // ph 666, pw 499.5, p6's left 1083, scrollLeft 1083 + 499.5 / 2 - 548.
  assert.equal(s.state.focusId(), "p6");
  assert.equal(s.el("route-track").scrollLeft, 784.75);
});

test("24. a scroll event right after ArrowLeft's re-centring is ignored, so the focus stays", () => {
  // 1140 px track: at 1096 px the nearest-centre rule alone would also keep p2 here (ph 666 after the
  // focus left the Alps strand), so only the lock makes this fail without it.
  const s = setup({ hash: SNOW_P3, photos: fixtureFP(), vw: 1440, vh: 900, tw: 1140 });
  s.clock.advance(250);
  s.doc.dispatch("keydown", keyEv("ArrowLeft"));
  s.clock.advance(300);
  scrollTo(s, 0);
  assert.equal(s.state.focusId(), "p2");
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 1 / 5"), text(s.el("route-panel").innerHTML));
  assert.ok(s.history.replaces.at(-1).endsWith("?at=p2"), JSON.stringify(s.history.replaces));
});

test("25. a scroll to 0 after ArrowDown keeps the parent lane's focus on the joint", () => {
  const s = setup({ hash: SNOW, photos: fixtureFP(), vw: 1440, vh: 900, tw: 1096 });
  s.clock.advance(250);
  s.doc.dispatch("keydown", keyEv("ArrowDown"));
  s.clock.advance(300);
  scrollTo(s, 0);
  assert.equal(s.state.lanes.length, 2);
  assert.deepEqual(s.state.lanes.map((L) => L.path.length), [0, 1]);
  assert.equal(s.state.focusId(), "p2");
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 1 / 3"), text(s.el("route-panel").innerHTML));
});

test("26. a scroll within 250 ms of a key's re-centring does not move the focus", () => {
  const s = setup({ hash: "/r/t%3Aalps~p2?at=p1", photos: fixtureFP(), vw: 1440, vh: 900, tw: 1096 });
  s.clock.advance(250);
  s.doc.dispatch("keydown", keyEv("ArrowLeft"));
  s.clock.advance(50);
  scrollTo(s, 300);
  assert.equal(s.state.focusId(), "p2");
});

test("27. a wheel scroll outside the lock moves the focus to the centred photo", () => {
  const s = setup({ hash: "/r/t%3Aalps~p2?at=p2", photos: fixtureFP(), vw: 1440, vh: 900, tw: 1096 });
  s.clock.advance(300);
  const track = s.el("route-track");
  assert.equal(track.scrollLeft, 0);
  track.dispatch("wheel", wheelEv({ closest: () => null }, { deltaY: 300 }));
  assert.equal(track.scrollLeft, 300);
  track.dispatch("scroll", {});
  assert.equal(s.state.focusId(), "p1");
});

test("28. a resize render locks scrolls for 250 ms, after which they move the focus again", () => {
  const s = setup({ hash: "/r/t%3Aalps~p2?at=p2", photos: fixtureFP(), vw: 1440, vh: 900, tw: 1096 });
  s.clock.advance(300);
  s.desk.render("resize");
  s.clock.advance(100);
  scrollTo(s, 300);
  assert.equal(s.state.focusId(), "p2");
  s.clock.advance(200);
  scrollTo(s, 300);
  assert.equal(s.state.focusId(), "p1");
});

test("29. a narrow window's root lane keeps photo 0 focused after a scroll event at 0", () => {
  const s = setup({ hash: "/", vw: 1024, vh: 768, tw: 680 });
  s.clock.advance(300);
  scrollTo(s, 0);
  assert.equal(s.el("route-track").scrollLeft, 0);
  assert.equal(s.state.focusId(), "p1");
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 1 / 6"), text(s.el("route-panel").innerHTML));
});

test("30. destroy cancels the re-centring lock timer", () => {
  const s = setup({ hash: SNOW });
  assert.ok(s.clock.pending() >= 1);
  s.desk.destroy();
  assert.equal(s.clock.pending(), 0);
});

test("31. a second re-centre within 250 ms restarts the lock, so the first timer does not unlock early", () => {
  const s = setup({ hash: "/r/t%3Aalps~p2?at=p2", photos: fixtureFP(), vw: 1440, vh: 900, tw: 1096 });
  s.clock.advance(300);
  s.desk.render("resize");
  s.clock.advance(200);
  s.desk.render("resize");
  s.clock.advance(100);
  // 300 ms after the first re-centre (its own lock is over) but 100 ms after the second.
  scrollTo(s, 300);
  assert.equal(s.state.focusId(), "p2");
  s.clock.advance(200);
  scrollTo(s, 300);
  assert.equal(s.state.focusId(), "p1");
});

// ---------- auto-hide: the main lane is sized from the open map (D22, R22) ----------

const figHeights = (s) => figures(s.el("route-strip").innerHTML).map((f) => f.height);

test("32. in auto-hide the main lane shrinks while the map is open and grows back when it closes", () => {
  const s = setup({ hash: SNOW, vw: 1440, vh: 900, tw: 1096, autoHide: true, mapOpen: false });
  const track = s.el("route-track");
  assert.ok(figHeights(s).every((h) => h === 704), JSON.stringify(figHeights(s)));
  assert.equal(track.style.height, "726px");
  s.map.open = true;
  s.desk.render("map");
  assert.ok(figHeights(s).every((h) => h === 622), JSON.stringify(figHeights(s)));
  assert.equal(track.style.height, "644px");
  s.map.open = false;
  s.desk.render("map");
  assert.ok(figHeights(s).every((h) => h === 704), JSON.stringify(figHeights(s)));
  assert.equal(track.style.height, "726px");
});

test("33. a scroll caused by the map re-layout falls inside the lock: the focus stays and the map stays open", () => {
  const s = setup({ hash: SNOW_P3, vw: 1440, vh: 900, tw: 1096, autoHide: true, mapOpen: false });
  const track = s.el("route-track");
  s.clock.advance(300);
  assert.deepEqual(s.state.visibleStrands(), [0]);
  assert.ok(figHeights(s).every((h) => h === 716), JSON.stringify(figHeights(s)));
  assert.equal(track.scrollLeft, 1133);
  s.map.open = true;
  s.desk.render("map");
  assert.ok(figHeights(s).every((h) => h === 666), JSON.stringify(figHeights(s)));
  assert.equal(track.style.height, "688px");
  assert.equal(track.scrollLeft, 1020.5);
  s.clock.advance(100);
  // The browser clamps / moves the track to the centre of p6 (k 2: 2082 + 499.5 - 548).
  scrollTo(s, 2033.5);
  s.clock.advance(300);
  assert.equal(s.state.focusId(), "p3");
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 2 / 5"), text(s.el("route-panel").innerHTML));
  assert.equal(s.history.replaces.length, 0, JSON.stringify(s.history.replaces));
  assert.equal(s.map.open, true);
  assert.equal(track.style.height, "688px");
});

test("34. a map render keeps the hover view and the expanded +n more state", () => {
  const s = setup({ hash: "/", photos: fixtureM(), catalog: null, vw: 1440, vh: 900, tw: 1096, autoHide: true, mapOpen: false });
  const panel = s.el("route-panel");
  panel.dispatch("click", clickEv({ "[data-more]": { dataset: { more: "1" } } }));
  s.desk.showHover({ lane: 0, i: s.D.idx.get("x2") });
  s.clock.advance(60);
  s.map.open = true;
  s.desk.render("map");
  assert.ok(text(panel.innerHTML).includes("No. 2 / 10"), text(panel.innerHTML));
  s.desk.showHover(null);
  s.clock.advance(60);
  assert.ok(text(panel.innerHTML).includes("No. 1 / 10"), text(panel.innerHTML));
  assert.deepEqual(exitLabels(panel.innerHTML), ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"]);
  assert.ok(!panel.innerHTML.includes("data-more"), panel.innerHTML);
});

test("35. a scroll event fired while the strip is re-written by a map render does not move the focus", () => {
  const s = setup({ hash: SNOW_P3, vw: 1440, vh: 900, tw: 1096, autoHide: true, mapOpen: false });
  const track = s.el("route-track");
  s.clock.advance(300);
  track.scrollLeft = 3000;
  s.el("route-strip").onWrite = () => track.dispatch("scroll", {});
  s.map.open = true;
  s.desk.render("map");
  assert.equal(s.state.focusId(), "p3");
  assert.ok(text(s.el("route-panel").innerHTML).includes("No. 2 / 5"), text(s.el("route-panel").innerHTML));
  assert.ok(s.history.replaces.every((u) => u.endsWith("?at=p3")), JSON.stringify(s.history.replaces));
  s.clock.advance(300);
  assert.equal(s.state.focusId(), "p3");
  assert.ok(s.history.replaces.every((u) => u.endsWith("?at=p3")), JSON.stringify(s.history.replaces));
});

test("36. without env.mapOpen the desk keeps the closed-map sizing in auto-hide", () => {
  const s = setup({ hash: SNOW, vw: 1440, vh: 900, tw: 1096, autoHide: true });
  assert.ok(figHeights(s).every((h) => h === 704), JSON.stringify(figHeights(s)));
  assert.equal(s.el("route-track").style.height, "726px");
});
