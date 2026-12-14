// Integration tests for site/route-view.js: mountRoute wires the real menu, desk, map view, route
// state and EventBus over the real data, lane, geometry, hit, draw and panel modules.
// Fake only the DOM, canvas, clock, requestAnimationFrame, history, storage and image loader;
// stub getPhotos/getCatalog and the app.js hooks.
// Run: node --test tests/test_route_view.js

// Pin the local time zone before any date is built (Node applies a runtime TZ change).
process.env.TZ = "UTC";

import test from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { buildRouteData } from "../site/route-data.js";
import { restoreLanes } from "../site/route-hash.js";
import { mapModel } from "../site/route-geometry.js";
import { themeColors } from "../site/route-draw.js";
import { mapRows, mainGeom, mainTrack, deskScale, trackScroll } from "../site/route-geometry.js";
import { EventBus } from "../site/plugins.js";
import { mountRoute } from "../site/route-view.js";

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
const D = buildRouteData(fixtureF(), CATALOG);
const idx = (id) => D.idx.get(id);

const SNOW = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p2";
const ALPS = "/r/t%3Aalps~p2?at=p2";

const LIGHT_TOKENS = {
  "--bg": "#faf9f7",
  "--fg": "#201d1a",
  "--muted": "#736c64",
  "--border": "#e7e2da",
  "--border-strong": "#d8d2c8",
  "--serif": "Georgia, serif",
};
const DARK_TOKENS = {
  "--bg": "#171512",
  "--fg": "#ece7df",
  "--muted": "#a39c92",
  "--border": "#322e28",
  "--border-strong": "#423d36",
  "--serif": "Georgia, serif",
};
const TAU = Math.PI * 2;

// ---------- test-local fakes ----------

// Recording fake 2D context with a deterministic measureText; unlike the draw tests it also
// records setTransform and clearRect.
function makeCtx() {
  const rec = [];
  const stack = [];
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    globalAlpha: 1,
    lineWidth: 1,
    font: "10px serif",
    shadowColor: "rgba(0, 0, 0, 0)",
    shadowBlur: 0,
    shadowOffsetY: 0,
  };
  let dash = [];
  const snap = () => ({
    fillStyle: ctx.fillStyle,
    strokeStyle: ctx.strokeStyle,
    globalAlpha: ctx.globalAlpha,
    lineWidth: ctx.lineWidth,
    font: ctx.font,
    dash: [...dash],
  });
  ctx.save = () => stack.push(snap());
  ctx.restore = () => {
    const s = stack.pop();
    if (!s) return;
    const { dash: d, ...props } = s;
    Object.assign(ctx, props);
    dash = [...d];
  };
  ctx.setLineDash = (d) => {
    dash = [...d];
    rec.push({ op: "setLineDash", args: [[...d]], state: snap() });
  };
  const recorded = [
    "fillRect", "strokeRect", "fillText", "drawImage", "beginPath", "moveTo", "lineTo",
    "bezierCurveTo", "arc", "fill", "stroke", "setTransform", "clearRect",
  ];
  for (const op of recorded) ctx[op] = (...args) => rec.push({ op, args, state: snap() });
  for (const op of ["closePath", "rect", "clip", "translate", "scale"]) ctx[op] = () => {};
  ctx.measureText = (t) => {
    const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
    return { width: String(t).length * (m ? Number(m[1]) : 10) * 0.6 };
  };
  ctx.rec = rec;
  return ctx;
}

function makeEl(id) {
  const listeners = new Map();
  const el = {
    id,
    writes: [],
    inserts: [],
    textContent: "",
    hidden: false,
    style: {},
    dataset: {},
    clientWidth: 0,
    clientHeight: 0,
    offsetTop: 0,
    scrollLeft: 0,
    width: 0,
    height: 0,
    rect: { left: 0, top: 0, width: 0, height: 0 },
    attrs: {},
    classes: new Set(),
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    getAttribute(k) {
      return k in this.attrs ? this.attrs[k] : null;
    },
    classList: null,
    focus() {},
    insertAdjacentHTML(pos, h) {
      this.inserts.push([pos, h]);
      html += h;
    },
    getBoundingClientRect() {
      return this.rect;
    },
    getContext() {
      if (!this.ctx) this.ctx = makeCtx();
      return this.ctx;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const a = listeners.get(type) || [];
      const n = a.indexOf(fn);
      if (n >= 0) a.splice(n, 1);
    },
    dispatch(type, ev) {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    count(type) {
      return (listeners.get(type) || []).length;
    },
  };
  el.classList = {
    add: (c) => el.classes.add(c),
    remove: (c) => el.classes.delete(c),
    contains: (c) => el.classes.has(c),
    toggle: (c) => (el.classes.has(c) ? (el.classes.delete(c), false) : (el.classes.add(c), true)),
  };
  let html = "";
  Object.defineProperty(el, "innerHTML", {
    get: () => html,
    set: (v) => {
      html = String(v);
      el.writes.push(html);
    },
  });
  return el;
}

function makeDoc() {
  const els = new Map();
  return Object.assign(makeEl("document"), {
    activeElement: null,
    getElementById(id) {
      if (!els.has(id)) els.set(id, makeEl(id));
      return els.get(id);
    },
    querySelectorAll: () => [],
  });
}

function makeWin() {
  return Object.assign(makeEl("window"), {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 2,
    scrollY: 0,
    scrolls: [],
    scrollTo(opts) {
      this.scrolls.push(opts);
    },
  });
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

function makeRaf() {
  let next = 1;
  const queue = new Map();
  const raf = {
    requests: [],
    cancels: [],
    request(fn) {
      const id = next++;
      queue.set(id, fn);
      raf.requests.push(id);
      return id;
    },
    cancel(id) {
      raf.cancels.push(id);
      queue.delete(id);
    },
    pending: () => queue.size,
    pendingIds: () => [...queue.keys()],
    flush() {
      const run = [...queue.values()];
      queue.clear();
      for (const fn of run) fn(0);
    },
  };
  return raf;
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

// Image loader stub: returns an unloaded image-like object and records each request.
function makeLoader() {
  const calls = [];
  const loadImage = (url, onload) => {
    calls.push({ url, onload });
    return { complete: false, naturalWidth: 0 };
  };
  loadImage.calls = calls;
  return loadImage;
}


// Nine nav links as read from the hidden #site-nav; Favorites is gated off.
const NAV = [
  ["#/", "Home"],
  ["#/stream", "Stream"],
  ["#/tags", "Tags"],
  ["#/cloud", "Tag Cloud"],
  ["#/collections", "Collections"],
  ["#/recent", "Recent"],
  ["#/favorites", "Favorites", true],
  ["#/search", "Search"],
  ["#/map", "Map"],
].map(([href, text, hidden = false]) => ({
  hidden,
  textContent: ` ${text} `,
  getAttribute: (k) => (k === "href" ? href : null),
}));

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const keyEv = (key, extra = {}) => ({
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
});

const clickEv = (map) => ({
  target: { closest: (sel) => (sel in map ? map[sel] : null) },
  preventDefault() {},
});

// Pointer event at desk coordinates (x, y); the canvas sits 64 px below the viewport top.
const at64 = (x, y) => ({ clientX: x, clientY: y + 64, button: 0 });

const text = (html) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

const has = (rec, op, args, state) =>
  rec.some((r) => r.op === op && isDeepStrictEqual(r.args, args) && (!state || Object.entries(state).every(([k, v]) => r.state[k] === v)));

// photos/catalog: a value, a function returning a promise, or 'pending' (controlled by the test).
function stubs({ photos = fixtureF(), catalog = CATALOG } = {}) {
  const s = { photoCalls: [], catalogCalls: [], photos, catalog };
  s.pendingPhotos = null;
  s.rejectPhotos = null;
  s.getPhotos = (...args) => {
    s.photoCalls.push(args);
    if (s.photos === "pending") return new Promise((res, rej) => ((s.pendingPhotos = res), (s.rejectPhotos = rej)));
    if (s.photos instanceof Error) return Promise.reject(s.photos);
    return Promise.resolve(s.photos);
  };
  s.getCatalog = (...args) => {
    s.catalogCalls.push(args);
    if (s.catalog instanceof Error) return Promise.reject(s.catalog);
    return Promise.resolve(s.catalog);
  };
  return s;
}

// Mounts Route over fake browser parts. Nothing is awaited: tests await t.view.ready.
function setup({ hash = "/", stub = stubs(), auto = false, storageSeed = {}, w = 1440, h = 900, trackW = 1140, prep } = {}) {
  const doc = makeDoc();
  const win = makeWin();
  win.innerWidth = w;
  win.innerHeight = h;
  const clock = makeClock();
  const raf = makeRaf();
  const location = { hash: "#" + hash };
  const history = makeHistory(location);
  const storage = makeStorage();
  if (auto) storage.data.set("oc.route.map", "auto");
  for (const [k, v] of Object.entries(storageSeed)) storage.data.set(k, v);
  const loadImage = makeLoader();
  const events = new EventBus();
  const body = makeEl("body");
  const app = makeEl("app");
  const el = (id) => doc.getElementById(id);
  el("route-map").rect = { left: 0, top: 64, width: 1440, height: 836 };
  el("route-track").clientWidth = trackW;
  el("route-menu").hidden = true; // the shell markup carries the hidden attribute
  doc.querySelectorAll = (sel) => (sel === "#site-nav a" ? NAV : []);
  const tokens = { ...LIGHT_TOKENS };
  const reads = [];
  const hooks = { theme: 0, help: [], leave: [], leaveSawRoute: [] };
  let overlay = false;
  const env = {
    doc,
    win,
    app,
    body,
    hash,
    getPhotos: stub.getPhotos,
    getCatalog: stub.getCatalog,
    history,
    location,
    clock,
    raf,
    storage,
    events,
    readToken: (name) => {
      reads.push(name);
      return tokens[name] ?? "";
    },
    loadImage,
    themeLabel: () => "Theme: Warm Light",
    onTheme: () => hooks.theme++,
    onHelp: (opener) => hooks.help.push(opener),
    isOverlayOpen: () => overlay,
    onLeave: () => {
      hooks.leave.push(1);
      hooks.leaveSawRoute.push(body.classList.contains("is-route"));
    },
  };
  if (prep) prep({ el, win, storage });
  const view = mountRoute(env);
  const canvas = el("route-map");
  const ctx = canvas.getContext("2d");
  // Runs the queued frame; returns the canvas calls it recorded.
  const paint = () => {
    ctx.rec.length = 0;
    raf.flush();
    return [...ctx.rec];
  };
  return { doc, win, clock, raf, location, history, storage, loadImage, events, body, app, el, stub, tokens, reads, hooks, view, canvas, ctx, paint, ready: () => view.ready.then(flush) };
}

// Map model for a hash with the strands holdsFocus-visible at rest (as the view's state computes).
const modelOf = (hash, visible, open = true) =>
  mapModel({ D, lanes: restoreLanes(D, hash), visible, open, vw: 1440, vh: 900 });

// ---------- tests ----------

// State screens (spec Interfaces, State screens): the shell's bar without hint and toggle.
const BAR =
  '<header id="route-bar" class="route-bar"><a id="route-brand" class="route-brand" href="#/">my.ordinary<i>.click</i></a>' +
  '<div id="route-title" class="route-title"></div><div class="route-menu-wrap">' +
  '<button type="button" id="route-menu-btn" class="route-menu-btn" aria-haspopup="true" aria-expanded="false">Menu</button>' +
  '<div id="route-menu" class="route-menu" hidden></div></div></header>';
const stateScreen = (state, inner) =>
  `<div id="route" class="route" data-state="${state}">${BAR}<div id="route-msg" class="route-msg">${inner}</div></div>`;
const LOADING_HTML = stateScreen("loading", '<section class="loading"><p>Loading photos…</p></section>');
const EMPTY_HTML = stateScreen(
  "empty",
  '<section class="empty"><p>Nothing here yet. Visit the <a href="/admin/">Admin Portal</a> to upload your first photos.</p></section>'
);
const errorScreen = (message) =>
  stateScreen(
    "error",
    `<section class="empty" id="route-error"><p>Couldn't load photos: ${message}</p><p><button type="button" id="route-retry" class="primary">Retry</button></p></section>`
  );
const failing = () => stubs({ photos: new Error("503 Service Unavailable"), catalog: new Error("503 Service Unavailable") });
const isShell = (html) => html.includes('id="route-desk"') && !html.includes("data-state");

test("1. loading state shows with is-route set, then the shell replaces it after one load", async () => {
  // GIVEN getPhotos pending, hash '/', 1440x900
  const t = setup({ stub: stubs({ photos: "pending" }) });
  // WHEN mountRoute has been called
  // THEN body is is-route and #app shows exactly the loading screen with Route's bar
  assert.ok(t.body.classList.contains("is-route"));
  assert.equal(t.app.innerHTML, LOADING_HTML);
  await flush();
  assert.equal(t.app.innerHTML, LOADING_HTML, "still loading");
  // WHEN getPhotos resolves
  t.stub.pendingPhotos(fixtureF());
  await t.ready();
  // THEN the shell replaced it and each stub ran once
  assert.ok(t.app.innerHTML.includes('id="route-desk"'));
  assert.ok(!t.app.innerHTML.includes("data-state"));
  assert.ok(!t.app.innerHTML.includes("Loading photos"));
  assert.equal(t.stub.photoCalls.length, 1);
  assert.equal(t.stub.catalogCalls.length, 1);
});

test("2. the first render shows the shell, lead and a map frame and touches only oc.route.map in storage", async () => {
  // GIVEN fixture F, hash '/', storage already holding oc.tokens
  const t = setup({ storageSeed: { "oc.tokens": "secret" } });
  // WHEN ready settles
  await t.ready();
  const html = t.app.innerHTML;
  // THEN the shell carries the brand link and the Menu button, and no stream markup
  assert.ok(html.includes('id="route"'));
  assert.ok(!html.includes("home-stream"));
  assert.ok(html.includes('<a id="route-brand" class="route-brand" href="#/">my.ordinary<i>.click</i></a>'), html);
  assert.ok(html.includes('id="route-menu-btn"') && html.includes(">Menu</button>"), html);
  // the strip holds the lead, and a map frame was requested and paints
  assert.ok(t.el("route-strip").innerHTML.includes("Start from"), t.el("route-strip").innerHTML);
  assert.ok(t.raf.pending() >= 1, "a frame is queued");
  const rec = t.paint();
  assert.ok(rec.some((r) => r.op === "clearRect"), "the frame cleared the canvas");
  assert.ok(rec.some((r) => r.op === "fillText"), "the frame drew text");
  // getPhotos and getCatalog ran without force, and nothing else was fetched
  assert.deepEqual(t.stub.photoCalls, [[]]);
  assert.deepEqual(t.stub.catalogCalls, [[]]);
  // storage saw no key other than oc.route.map
  const keys = new Set(t.storage.log.map(([, k]) => k));
  assert.deepEqual([...keys].filter((k) => k !== "oc.route.map"), []);
  for (const k of ["oc.tokens", "oc.pkce", "oc.state", "oc.return", "oc.recent-locations"]) assert.ok(!keys.has(k), k);
  // only image URLs were requested besides (by the map, as thumbs or displays)
  for (const c of t.loadImage.calls) assert.ok(/^\/(thumbs|images)\//.test(c.url), c.url);
});

test("3. a load error shows the error screen, escapes the message and Retry reloads with force", async () => {
  // GIVEN getPhotos and getCatalog rejecting
  const stub = failing();
  const t = setup({ stub });
  // WHEN ready settles
  await t.ready();
  // THEN the error screen with Route's bar, its message and Retry button is shown
  assert.equal(t.app.innerHTML, errorScreen("503 Service Unavailable"));
  // WHEN the stubs now resolve and Retry is clicked
  stub.photos = fixtureF();
  stub.catalog = CATALOG;
  t.el("route-retry").dispatch("click", {});
  assert.ok(t.app.innerHTML.includes("Loading photos"), "the loading state shows first");
  await flush();
  // THEN both were called again with true and the shell is shown
  assert.deepEqual(stub.photoCalls, [[], [true]]);
  assert.deepEqual(stub.catalogCalls, [[], [true]]);
  assert.ok(isShell(t.app.innerHTML), "the shell replaced the error screen");
  assert.equal(t.el("route-retry").count("click"), 0, "the retry listener is gone");
  // an error message '<x>' is rendered escaped
  const t2 = setup({ stub: stubs({ photos: new Error("<x>") }) });
  await t2.ready();
  assert.ok(t2.app.innerHTML.includes("Couldn't load photos: &lt;x&gt;"), t2.app.innerHTML);
  assert.ok(!t2.app.innerHTML.includes("<x>"));
  assert.equal(t2.app.innerHTML, errorScreen("&lt;x&gt;"));
});

test("4. no ready photo shows the empty screen with the bar and exactly one Menu's listeners", async () => {
  for (const photos of [[], [api(1, "u1", { ready: false }), api(2, "u2", { ready: false })]]) {
    // GIVEN no photos, then only not-ready photos
    const t = setup({ stub: stubs({ photos }) });
    // WHEN ready settles
    await t.ready();
    // THEN the empty screen is shown and doc has only the Menu's two listeners
    assert.equal(t.app.innerHTML, EMPTY_HTML);
    assert.equal(t.doc.count("click"), 1, "doc click");
    assert.equal(t.doc.count("keydown"), 1, "doc keydown");
    assert.equal(t.win.count("resize"), 0);
    assert.equal(t.events._listeners.has("theme:change"), false);
  }
});

test("5. a failing catalog still renders Route, with collections named 'Collection'", async () => {
  // GIVEN fixture F photos, getCatalog rejecting
  const t = setup({ stub: stubs({ catalog: new Error("503 Service Unavailable") }) });
  // WHEN ready settles at '/'
  await t.ready();
  // THEN the lead lists the unnamed collection start and Route rendered
  assert.ok(t.app.innerHTML.includes('id="route"'));
  assert.ok(text(t.el("route-strip").innerHTML).includes("Collection Collection 2"), text(t.el("route-strip").innerHTML));
});

test("6. the Menu lists the gated nav, the theme label and help; keys are ignored while it is open", async () => {
  // GIVEN fixture F at '/', desktop
  const t = setup();
  await t.ready();
  assert.equal(t.doc.count("keydown") >= 1, true);
  // WHEN the Menu button is clicked
  t.el("route-menu-btn").dispatch("click", {});
  const menu = t.el("route-menu");
  // THEN the list shows the nav links except Favorites, and the theme label
  assert.equal(menu.hidden, false);
  assert.equal(t.el("route-menu-btn").getAttribute("aria-expanded"), "true");
  const links = [...menu.innerHTML.matchAll(/<a class="route-menu-link" href="([^"]*)">([^<]*)<\/a>/g)].map((m) => m[2]);
  assert.deepEqual(links, ["Home", "Stream", "Tags", "Tag Cloud", "Collections", "Recent", "Search", "Map"]);
  assert.ok(menu.innerHTML.includes('data-menu="theme">Theme: Warm Light</button>'), menu.innerHTML);
  // WHEN ArrowRight is pressed while the menu is open
  const focusBefore = t.el("route-title").innerHTML;
  const ev = keyEv("ArrowRight");
  t.doc.dispatch("keydown", ev);
  // THEN the focus stays on p1
  assert.equal(ev.prevented, 0);
  assert.ok(t.el("route-panel").innerHTML.includes("No. 1 / 6"), text(t.el("route-panel").innerHTML));
  assert.equal(t.el("route-title").innerHTML, focusBefore);
  // WHEN the help item is clicked
  menu.dispatch("click", clickEv({ '[data-menu="help"]': { dataset: { menu: "help" } } }));
  // THEN the menu closes and onHelp got the Menu button
  assert.equal(menu.hidden, true);
  assert.deepEqual(t.hooks.help, [t.el("route-menu-btn")]);
  assert.equal(t.hooks.theme, 0);
  // and keys work again
  t.doc.dispatch("keydown", keyEv("ArrowRight"));
  assert.ok(t.el("route-panel").innerHTML.includes("No. 2 / 6"), text(t.el("route-panel").innerHTML));
});

test("7. a map hover reaches the desk panel through the single hit test after 60 ms", async () => {
  // GIVEN fixture F on the Snow lane, the Alps strand's item for p1
  const t = setup({ hash: SNOW });
  await t.ready();
  const M = modelOf(SNOW, [0, 1]);
  const S = M.strands.find((s) => s.q === 1);
  assert.ok(S, "Alps strand exists");
  const p1 = S.layout.items.find((it) => it.i === idx("p1"));
  assert.ok(p1, "Alps strand has p1");
  assert.ok(!text(t.el("route-panel").innerHTML).includes("in Alps"));
  // WHEN maphit receives pointermove at p1, a frame is painted and 60 ms pass
  t.el("route-maphit").dispatch("pointermove", at64(p1.x, S.y));
  t.paint();
  t.clock.advance(59);
  assert.ok(!text(t.el("route-panel").innerHTML).includes("in Alps"), "not yet at 59 ms");
  t.clock.advance(1);
  // THEN the panel names p1 in Alps
  const panel = text(t.el("route-panel").innerHTML);
  assert.ok(panel.includes("in Alps"), panel);
  assert.ok(panel.includes("No. 2 / 3"), panel);
});

test("8. M switches auto-hide to dots and the theme:change event repaints with the dark tokens", async () => {
  // GIVEN fixture F on the Snow lane focused on p1, light tokens, an unloaded image loader
  const hash = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1";
  const t = setup({ hash });
  await t.ready();
  t.paint();
  // WHEN M is pressed and a frame is painted
  t.doc.dispatch("keydown", keyEv("M"));
  const first = t.paint();
  // THEN the toggle reads auto-hide, storage persists it and strand photos are dots
  assert.equal(t.el("route-toggle").textContent, "Thumbnails · auto-hide");
  assert.equal(t.storage.data.get("oc.route.map"), "auto");
  const closed = modelOf(hash, [0, 1], false);
  assert.ok(closed.strands.length > 0);
  for (const S of closed.strands) {
    for (const it of S.layout.items) assert.ok(has(first, "arc", [it.x, S.y, 2, 0, TAU]), `dot for strand ${S.q} item ${it.i}`);
  }
  // WHEN the tokens switch to dark and theme:change is emitted
  const readsBefore = t.reads.length;
  Object.assign(t.tokens, DARK_TOKENS);
  t.events.emit("theme:change", { theme: "dark" });
  const rec = t.paint();
  // THEN the tokens were read again and the frame paints dark ink and the dark hairline
  assert.ok(t.reads.length > readsBefore, "readToken was read again");
  const dark = themeColors((n) => DARK_TOKENS[n] ?? "");
  assert.equal(dark.ink, "#ece7df");
  assert.ok(rec.some((r) => r.state.fillStyle === "#ece7df" || r.state.strokeStyle === "#ece7df"), "ink in the dark value");
  assert.ok(
    rec.some((r) => r.state.fillStyle === "rgba(236, 231, 223, 0.2)" || r.state.strokeStyle === "rgba(236, 231, 223, 0.2)"),
    "continuation hairline in the dark value"
  );
  assert.ok(!rec.some((r) => r.op === "fillRect" && r.state.fillStyle === "#201d1a"), "no light ink fill remains");
});

test("9. handleHash restores the lanes in place: no #app rewrite, no scroll, no second load", async () => {
  // GIVEN fixture F at '/', after two forks from p2 through the panel's fork buttons
  const t = setup({ hash: "/" });
  await t.ready();
  const p2 = String(idx("p2"));
  t.el("route-panel").dispatch("click", clickEv({ "[data-fork]": { dataset: { fork: "t:alps", li: "0", i: p2 } } }));
  t.el("route-panel").dispatch("click", clickEv({ "[data-fork]": { dataset: { fork: "t:snow", li: "1", i: p2 } } }));
  assert.equal(t.location.hash, "#" + SNOW);
  const writes = t.app.writes.length;
  // WHEN handleHash is called with the hash Back lands on
  t.view.handleHash(ALPS);
  // THEN the lanes are Everything -> Alps focused on p2
  assert.equal(text(t.el("route-title").innerHTML).startsWith("Alps"), true, t.el("route-title").innerHTML);
  assert.ok(text(t.el("route-panel").innerHTML).includes("No. 1 / 3"), text(t.el("route-panel").innerHTML));
  // and #app was not rewritten, nothing was scrolled and nothing was fetched again
  assert.equal(t.app.writes.length, writes);
  assert.ok(!t.app.innerHTML.includes("Loading photos"));
  assert.deepEqual(t.win.scrolls, []);
  assert.equal(t.stub.photoCalls.length, 1);
  assert.equal(t.stub.catalogCalls.length, 1);
});

test("9b. a hash handed over while loading is the one the first render restores", async () => {
  const t = setup({ hash: "/", stub: stubs({ photos: "pending" }) });
  t.view.handleHash(SNOW);
  t.stub.pendingPhotos(fixtureF());
  await t.ready();
  assert.ok(text(t.el("route-title").innerHTML).startsWith("Snow"), t.el("route-title").innerHTML);
  assert.equal(t.history.pushes.length, 0);
});

test("10. destroy tears everything down once: is-route off before onLeave, no frames, timers or listeners left", async () => {
  // GIVEN fixture F on the Snow lane with onLeave recording is-route
  const t = setup({ hash: SNOW });
  await t.ready();
  t.paint();
  // WHEN ArrowRight is pressed and destroy() is called within 250 ms
  t.doc.dispatch("keydown", keyEv("ArrowRight"));
  t.view.destroy();
  // THEN onLeave ran once, after is-route was removed
  assert.equal(t.hooks.leave.length, 1);
  assert.deepEqual(t.hooks.leaveSawRoute, [false]);
  assert.ok(!t.body.classList.contains("is-route"));
  // WHEN time passes, frames flush and further events arrive
  t.clock.advance(500);
  t.raf.flush();
  const painted = t.ctx.rec.length;
  t.events.emit("theme:change", {});
  t.doc.dispatch("keydown", keyEv("ArrowRight"));
  t.raf.flush();
  // THEN history was never replaced, no frame was painted and no listener is left
  assert.deepEqual(t.history.replaces, []);
  assert.equal(t.ctx.rec.length, painted, "no frame painted after destroy");
  for (const type of ["keydown", "click"]) assert.equal(t.doc.count(type), 0, `doc ${type}`);
  for (const type of ["resize", "pointerup", "scroll"]) assert.equal(t.win.count(type), 0, `win ${type}`);
  assert.equal(t.events._listeners.has("theme:change"), false);
  // a second destroy does nothing
  t.view.destroy();
  assert.equal(t.hooks.leave.length, 1);
});

test("11. destroy during loading writes nothing when the load result arrives", async () => {
  // GIVEN getPhotos pending at '/'
  const t = setup({ stub: stubs({ photos: "pending" }) });
  const loading = t.app.innerHTML;
  // WHEN destroy() is called and then getPhotos resolves
  t.view.destroy();
  t.stub.pendingPhotos(fixtureF());
  await t.ready();
  // THEN #app is still the loading section, is-route is off, onLeave ran once and no listener was added
  assert.equal(t.app.innerHTML, loading);
  assert.ok(!t.body.classList.contains("is-route"));
  assert.equal(t.hooks.leave.length, 1);
  for (const type of ["keydown", "click"]) assert.equal(t.doc.count(type), 0, `doc ${type}`);
  assert.equal(t.win.count("resize"), 0);
  assert.equal(t.events._listeners.has("theme:change"), false);
});

test("11b. destroy during loading writes no error section when the load then fails", async () => {
  // GIVEN getPhotos pending at '/'
  const t = setup({ stub: stubs({ photos: "pending" }) });
  const loading = t.app.innerHTML;
  // WHEN destroy() is called and then getPhotos rejects
  t.view.destroy();
  t.stub.rejectPhotos(new Error("503 Service Unavailable"));
  await t.ready();
  // THEN #app is still the loading section (no error section, no Retry), is-route is off, onLeave ran once and no listener was added
  assert.equal(t.app.innerHTML, loading);
  assert.ok(!t.app.innerHTML.includes("route-error"));
  assert.equal(t.el("route-retry").count("click"), 0, "no retry listener");
  assert.ok(!t.body.classList.contains("is-route"));
  assert.equal(t.hooks.leave.length, 1);
  for (const type of ["keydown", "click"]) assert.equal(t.doc.count(type), 0, `doc ${type}`);
  assert.equal(t.win.count("resize"), 0);
  assert.equal(t.events._listeners.has("theme:change"), false);
});

test("11c. the error screen's Menu opens, runs help, closes on a second click and on Escape", async () => {
  // GIVEN the error screen (both stubs rejecting 503)
  const t = setup({ stub: failing() });
  await t.ready();
  // WHEN #route-menu-btn is clicked
  t.el("route-menu-btn").dispatch("click", {});
  const menu = t.el("route-menu");
  // THEN the list is open with the nav links except Favorites and the theme item, and one Menu's listeners are on doc
  assert.equal(menu.hidden, false);
  assert.ok(menu.innerHTML.includes("Shortcuts &amp; Help"), menu.innerHTML);
  const links = [...menu.innerHTML.matchAll(/<a class="route-menu-link" href="([^"]*)">([^<]*)<\/a>/g)].map((m) => m[2]);
  assert.deepEqual(links, ["Home", "Stream", "Tags", "Tag Cloud", "Collections", "Recent", "Search", "Map"]);
  assert.ok(menu.innerHTML.includes('data-menu="theme">Theme: Warm Light</button>'), menu.innerHTML);
  assert.equal(t.el("route-menu-btn").getAttribute("aria-expanded"), "true");
  assert.equal(t.doc.count("click"), 1, "doc click");
  assert.equal(t.doc.count("keydown"), 1, "doc keydown");
  // WHEN the help item is clicked
  menu.dispatch("click", clickEv({ '[data-menu="help"]': { dataset: { menu: "help" } } }));
  // THEN the menu closes and onHelp got the Menu button
  assert.equal(menu.hidden, true);
  assert.deepEqual(t.hooks.help, [t.el("route-menu-btn")]);
  assert.equal(t.hooks.theme, 0);
  // WHEN the button is opened again and the theme item is clicked
  t.el("route-menu-btn").dispatch("click", {});
  assert.equal(menu.hidden, false);
  menu.dispatch("click", clickEv({ '[data-menu="theme"]': { dataset: { menu: "theme" } } }));
  // THEN the menu closes, onTheme ran once (the shell's callback), and onHelp did not run again
  assert.equal(menu.hidden, true);
  assert.equal(t.hooks.theme, 1);
  assert.equal(t.hooks.help.length, 1);
  // WHEN the button is clicked again and Escape is pressed on doc
  t.el("route-menu-btn").dispatch("click", {});
  assert.equal(menu.hidden, false);
  t.doc.dispatch("keydown", keyEv("Escape"));
  // THEN the menu is hidden and aria-expanded is false
  assert.equal(menu.hidden, true);
  assert.equal(t.el("route-menu-btn").getAttribute("aria-expanded"), "false");
});

test("11d. Retry from the error screen shows the exact loading screen with one Menu, then the shell with the direct mount's listeners", async () => {
  // GIVEN the error screen, then getPhotos pending again
  const stub = failing();
  const t = setup({ stub });
  await t.ready();
  stub.photos = "pending";
  stub.catalog = CATALOG;
  // WHEN #route-retry is clicked
  t.el("route-retry").dispatch("click", {});
  // THEN #app is exactly the loading screen and doc holds one Menu's listeners
  assert.equal(t.app.innerHTML, LOADING_HTML);
  assert.equal(t.doc.count("click"), 1, "doc click while loading");
  assert.equal(t.doc.count("keydown"), 1, "doc keydown while loading");
  // WHEN getPhotos and getCatalog resolve
  stub.pendingPhotos(fixtureF());
  await flush();
  // THEN the shell replaced the loading screen with the same listeners as a direct mount
  assert.deepEqual(stub.photoCalls, [[], [true]]);
  assert.deepEqual(stub.catalogCalls, [[], [true]]);
  assert.ok(isShell(t.app.innerHTML), "the shell is shown");
  assert.equal(t.el("route-retry").count("click"), 0, "the retry listener is gone");
  const direct = setup();
  await direct.ready();
  assert.equal(t.doc.count("click"), direct.doc.count("click"), "doc click");
  assert.equal(t.doc.count("keydown"), direct.doc.count("keydown"), "doc keydown");
});

test("11e. destroy on the loading screen leaves no listener on doc", async () => {
  // GIVEN the loading screen (getPhotos pending)
  const t = setup({ stub: stubs({ photos: "pending" }) });
  // WHEN destroy() is called
  t.view.destroy();
  // THEN doc has no click or keydown listener
  for (const type of ["click", "keydown"]) assert.equal(t.doc.count(type), 0, `doc ${type}`);
});

test("11f. destroy on the error screen leaves no listener on doc or on Retry", async () => {
  // GIVEN the error screen (both stubs rejecting 503)
  const t = setup({ stub: failing() });
  await t.ready();
  // WHEN destroy() is called
  t.view.destroy();
  // THEN doc has no click or keydown listener and Retry has no click listener
  for (const type of ["click", "keydown"]) assert.equal(t.doc.count(type), 0, `doc ${type}`);
  assert.equal(t.el("route-retry").count("click"), 0, "retry click");
});

test("11g. the loading screen's Menu does not survive into the shell, at 1440x900 and 375x812", async () => {
  for (const [w, h] of [[1440, 900], [375, 812]]) {
    // GIVEN the loading screen (getPhotos pending) at this size
    const t = setup({ stub: stubs({ photos: "pending" }), w, h });
    // WHEN getPhotos resolves with F and the shell is shown, then #route-menu-btn is clicked once
    t.stub.pendingPhotos(fixtureF());
    await t.ready();
    const direct = setup({ w, h });
    await direct.ready();
    // THEN doc's listener counts equal a direct mount's
    assert.equal(t.doc.count("click"), direct.doc.count("click"), `doc click at ${w}`);
    assert.equal(t.doc.count("keydown"), direct.doc.count("keydown"), `doc keydown at ${w}`);
    t.el("route-menu-btn").dispatch("click", {});
    // THEN exactly one Menu toggled
    assert.equal(t.el("route-menu").hidden, false, `menu open at ${w}`);
    assert.equal(t.el("route-menu-btn").getAttribute("aria-expanded"), "true", `aria-expanded at ${w}`);
  }
});

test("12. a window resize re-lays out the desk and repaints the map", async () => {
  const t = setup();
  await t.ready();
  t.paint();
  const writes = t.el("route-strip").writes.length;
  t.win.innerWidth = 1200;
  t.win.dispatch("resize", {});
  assert.ok(t.el("route-strip").writes.length > writes, "the strip was laid out again");
  const rec = t.paint();
  assert.ok(has(rec, "clearRect", [0, 0, 1200, 836]), "the map repainted at the new width");
});

// ---------- integration: the finished shell through the real desk, geometry and panel ----------

const fixtureFP = () => fixtureF().map((p) => ({ ...p, width: 750, height: 1000 }));
const BRAND = '<a id="route-brand" class="route-brand" href="#/">my.ordinary<i>.click</i></a>';

test("13. the brand reads my.ordinary.click without tags", async () => {
  // GIVEN fixture F at '/' on a 1440x900 window
  const t = setup();
  t.el("route-track").clientWidth = 1096;
  // WHEN ready settles
  await t.ready();
  // THEN #app holds the brand markup, whose text is 'my.ordinary.click'
  assert.ok(t.app.innerHTML.includes(BRAND), t.app.innerHTML);
  assert.equal(text(BRAND).replace(/\s+/g, ""), "my.ordinary.click");
});

test("14. Menu is the bar's last control: only the #route-menu list follows it", async () => {
  const t = setup();
  await t.ready();
  const html = t.app.innerHTML;
  const toggle = html.indexOf('id="route-toggle"');
  const menuBtn = html.indexOf('id="route-menu-btn"');
  assert.ok(toggle >= 0 && menuBtn > toggle, "toggle before Menu");
  const tail = html.slice(html.indexOf("</button>", menuBtn) + "</button>".length, html.indexOf("</header>"));
  assert.ok(!/<button|<a[ >]/.test(tail), tail);
  assert.ok(tail.includes('id="route-menu"'), tail);
});

test("15. the root lead is 400 px wide and the first photo starts at x0 on a 1440x900 window", async () => {
  // GIVEN fixture F at '/' and a 1096 px track
  const t = setup();
  t.el("route-track").clientWidth = 1096;
  // WHEN ready settles
  await t.ready();
  // THEN the lead carries the width from the geometry and the first photo sits at left 400
  const strip = t.el("route-strip").innerHTML;
  assert.ok(strip.startsWith('<section class="lead" style="width:400px">'), strip.slice(0, 120));
  const fig = /<figure class="route-ph[^"]*"[^>]*style="([^"]*)"/.exec(strip);
  assert.ok(fig, strip);
  assert.ok(fig[1].startsWith("left:400px;top:20px;width:1095px;height:730px"), fig[1]);
});

test("16. a track scroll right after ArrowLeft keeps the focus where the arrow put it", async () => {
  // GIVEN fixture FP at p2 of #alps (at p1) on 1440x900, 1140 px track
  const t = setup({ hash: "/r/t%3Aalps~p2?at=p1", stub: stubs({ photos: fixtureFP() }) });
  t.el("route-track").clientWidth = 1140;
  await t.ready();
  // WHEN ArrowLeft is pressed and the track then reports scroll at 0 after 300 ms
  t.doc.dispatch("keydown", keyEv("ArrowLeft"));
  const track = t.el("route-track");
  track.scrollLeft = 0;
  t.clock.advance(300);
  track.dispatch("scroll", {});
  // THEN the focus stays on p2
  assert.ok(text(t.el("route-panel").innerHTML).includes("No. 1 / 3"), text(t.el("route-panel").innerHTML));
  assert.ok(t.history.replaces.length > 0, "replaceState ran");
  assert.ok(/\?at=p2$/.test(t.history.replaces.at(-1)), t.history.replaces.at(-1));
});

// ---------- integration: layout ownership, the phone and the auto-hide map-open re-layout ----------

const PHONE_MARKUP =
  '<div id="route-phone"><div id="route-plead"></div><div id="route-pmain"><div id="route-pbox"></div></div>' +
  '<div id="route-dock"><div id="route-pstrip"></div><div id="route-psheet"></div></div></div>';
const ALPS_P1 = "/r/t%3Aalps~p2?at=p1";
const SNOW5 = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p3";
const CITY = "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6";

const phone = (hash, extra = {}) => setup({ hash, w: 375, h: 812, ...extra });
const figHeights = (html) => [...html.matchAll(/<figure class="route-ph[^"]*"[^>]*style="[^"]*?height:(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
const figureTap = (k) => ({ target: { closest: (sel) => (sel === "figure[data-k]" ? { dataset: { k: String(k) } } : null) } });
const stripClick = (sel, node, extra = {}) => ({ target: { closest: (s) => (s === sel ? node : null) }, ...extra });

test("17. the shell holds the phone markup right after #route-desk, inside #route", async () => {
  const t = setup();
  t.el("route-track").clientWidth = 1096;
  await t.ready();
  const html = t.app.innerHTML;
  assert.ok(html.includes("</aside></div>" + PHONE_MARKUP + "</div>"), html);
  assert.ok(html.endsWith(PHONE_MARKUP + "</div>"), html);
});

test("18. on a 375x812 phone only the phone layout is live: no desk, no map, one key listener", async () => {
  const t = phone("/");
  await t.ready();
  const box = t.el("route-pbox").innerHTML;
  const first = /<figure[^>]*data-k="0"[^>]*>.*?<\/figure>/s.exec(box);
  assert.ok(first, box.slice(0, 200));
  assert.ok(/<img[^>]*height:226px/.test(first[0]), first[0]);
  assert.ok(first[0].includes("Hut at dawn"), first[0]);
  t.doc.dispatch("keydown", keyEv("ArrowRight"));
  assert.equal(t.el("route-strip").writes.length, 0, "#route-strip was never written");
  assert.equal(t.raf.requests.length, 0);
  assert.equal(t.raf.pending(), 0);
  for (const type of ["pointerenter", "pointerleave", "pointermove", "pointerdown", "click"]) assert.equal(t.el("route-maphit").count(type), 0, type);
  assert.equal(t.doc.count("keydown"), 1, "route-menu.js's own listener only");
  assert.equal(t.win.count("wheel") + t.el("route-track").count("wheel") + t.el("route-track").count("scroll"), 0);
  assert.equal(t.el("route-hint").textContent, "Everything · 1 of 6");
});

test("19. a strip tap on the phone returns to the parent lane at the tapped photo", async () => {
  const t = phone(SNOW, { prep: ({ el }) => (el("route-pcv").rect = { left: 18, top: 0, width: 339, height: 76 }) });
  await t.ready();
  const pcv = t.el("route-pcv");
  t.el("route-pstrip").dispatch("click", stripClick("#route-pcv", pcv, { clientX: 18 + 240.27 }));
  assert.equal(t.history.pushes.at(-1), "#/r/t%3Aalps~p2?at=p4");
  assert.equal(t.el("route-hint").textContent, "Alps · 3 of 3");
});

test("20. a height-only resize on the phone changes nothing", async () => {
  const t = phone(ALPS, { prep: ({ el }) => (el("route-pbox").rect = { left: 0, top: 264, width: 339, height: 2000 }) });
  await t.ready();
  t.el("route-pbox").dispatch("click", figureTap(1));
  t.win.scrollY = 242;
  t.clock.advance(300);
  const writes = t.el("route-pbox").writes.length;
  const inserts = t.el("route-pbox").inserts.length;
  const scrolls = t.win.scrolls.length;
  t.win.innerHeight = 700;
  t.win.dispatch("resize", {});
  assert.equal(t.el("route-pbox").writes.length, writes);
  assert.equal(t.el("route-pbox").inserts.length, inserts);
  assert.equal(t.win.scrolls.length, scrolls, "scrollTo was not called");
  assert.equal(t.win.scrollY, 242);
  assert.equal(t.el("route-hint").textContent, "Alps · 2 of 3");
});

test("21. crossing 760 px from the desk builds the phone with the same lanes and focus", async () => {
  const t = setup({ hash: ALPS_P1, w: 1024, h: 768, trackW: 680 });
  await t.ready();
  assert.equal(t.win.scrolls.length, 0);
  t.win.innerWidth = 700;
  t.win.dispatch("resize", {});
  assert.equal(t.el("route-hint").textContent, "Alps · 2 of 3");
  assert.ok(text(t.el("route-psheet").innerHTML).includes("No. 2 / 3"), text(t.el("route-psheet").innerHTML));
  assert.equal(t.win.scrolls.length, 1);
  assert.equal(t.win.scrolls[0].behavior, "instant");
  t.doc.dispatch("keydown", keyEv("ArrowRight"));
  assert.equal(t.el("route-hint").textContent, "Alps · 2 of 3");
  assert.equal(t.doc.count("keydown"), 1, "the desk's key listener was removed");
  assert.equal(t.el("route-track").count("wheel") + t.el("route-track").count("scroll"), 0);
});

test("22. crossing back above 760 px rebuilds the desk centred on the same focus", async () => {
  const t = setup({ hash: ALPS_P1, w: 1024, h: 768, trackW: 680 });
  await t.ready();
  t.win.innerWidth = 700;
  t.win.dispatch("resize", {});
  const track = t.el("route-track");
  track.scrollLeft = -1;
  const writes = t.el("route-strip").writes.length;
  t.win.innerWidth = 1024;
  t.win.dispatch("resize", {});
  assert.ok(text(t.el("route-panel").innerHTML).includes("No. 2 / 3"), text(t.el("route-panel").innerHTML));
  assert.ok(t.el("route-strip").writes.length > writes, "#route-strip was rewritten");
  // trackScroll for k 1 from the same geometry the desk lays out with
  const sc = deskScale(1024, 768);
  const lanes = restoreLanes(D, ALPS);
  const L = lanes[lanes.length - 1];
  const strands = [0];
  const maph = mapRows(1, strands, true, sc.mainRow).maph;
  const g = mainGeom(768, maph);
  const T = mainTrack(L, g.mainPh, 680, false, D);
  assert.equal(track.scrollLeft, trackScroll(T, 1, 680, false));
  assert.equal(t.doc.count("keydown"), 2, "route-menu.js's and the rebuilt desk's");
  t.doc.dispatch("keydown", keyEv("ArrowRight"));
  assert.ok(text(t.el("route-panel").innerHTML).includes("No. 3 / 3"), text(t.el("route-panel").innerHTML));
  assert.equal(t.win.count("scroll"), 0);
});

test("23. a width change within the phone re-lays out and scrolls instantly once more", async () => {
  const t = phone(ALPS_P1);
  await t.ready();
  const scrolls = t.win.scrolls.length;
  assert.equal(scrolls, 1);
  t.win.innerWidth = 390;
  t.win.dispatch("resize", {});
  const box = t.el("route-pbox");
  const last = box.writes.at(-1);
  const hs = [...last.matchAll(/<img[^>]*height:(\d+)px/g)].map((m) => m[1]);
  assert.ok(hs.length > 0 && hs.every((h) => h === "236"), hs.join());
  assert.equal(t.win.scrolls.length, scrolls + 1);
  assert.equal(t.win.scrolls.at(-1).behavior, "instant");
});

test("23b. the phone starts at 760 px and the desk at 761 px", async () => {
  const p = setup({ hash: ALPS_P1, w: 760, h: 800 });
  await p.ready();
  assert.equal(p.doc.count("keydown"), 1, "760 px is the phone: route-menu.js's key listener only");
  assert.ok(p.el("route-pbox").writes.length > 0, "the phone column was written");
  assert.equal(p.el("route-strip").writes.length, 0, "no desk strip");
  const d = setup({ hash: ALPS_P1, w: 761, h: 800, trackW: 680 });
  await d.ready();
  assert.equal(d.doc.count("keydown"), 2, "761 px is the desk: route-menu.js's and the desk's");
  assert.equal(d.el("route-pbox").writes.length, 0, "no phone column");
  assert.ok(d.el("route-strip").writes.length > 0, "the desk strip was written");
});

test("23c. crossing the line between 760 and 761 px swaps the layout both ways", async () => {
  const t = setup({ hash: ALPS_P1, w: 761, h: 800, trackW: 680 });
  await t.ready();
  assert.equal(t.doc.count("keydown"), 2);
  t.win.innerWidth = 760;
  t.win.dispatch("resize", {});
  assert.equal(t.doc.count("keydown"), 1, "760 px builds the phone");
  assert.ok(t.el("route-pbox").writes.length > 0);
  assert.equal(t.win.scrolls.length, 1);
  assert.equal(t.win.scrolls[0].behavior, "instant");
  t.win.innerWidth = 761;
  t.win.dispatch("resize", {});
  assert.equal(t.doc.count("keydown"), 2, "761 px rebuilds the desk");
  assert.equal(t.win.count("scroll"), 0, "the phone's scroll listener is gone");
  assert.ok(text(t.el("route-panel").innerHTML).includes("No. 2 / 3"), text(t.el("route-panel").innerHTML));
});

test("24. auto-hide: the main lane shrinks while the map is open and grows back when it closes", async () => {
  const t = setup({ hash: SNOW, auto: true, trackW: 1096 });
  await t.ready();
  const strip = () => figHeights(t.el("route-strip").innerHTML);
  const trackH = () => t.el("route-track").style.height;
  assert.equal(strip()[0], 704);
  assert.equal(trackH(), "726px");
  t.el("route-maphit").dispatch("pointerenter", {});
  assert.equal(strip()[0], 622);
  assert.equal(trackH(), "644px");
  t.el("route-maphit").dispatch("pointerleave", {});
  t.clock.advance(280);
  assert.equal(strip()[0], 704);
  assert.equal(trackH(), "726px");
});

test("25. opening the map re-centres the focus and a scroll inside the lock does not move it", async () => {
  const t = setup({ hash: SNOW5, auto: true, trackW: 1096 });
  await t.ready();
  t.clock.advance(300);
  const track = t.el("route-track");
  t.el("route-maphit").dispatch("pointerenter", {});
  assert.equal(figHeights(t.el("route-strip").innerHTML)[0], 666);
  assert.equal(track.style.height, "688px");
  assert.equal(track.scrollLeft, 1020.5);
  t.clock.advance(100);
  track.scrollLeft = 2033.5;
  track.dispatch("scroll", {});
  t.clock.advance(300);
  assert.ok(text(t.el("route-panel").innerHTML).includes("No. 2 / 5"), text(t.el("route-panel").innerHTML));
  for (const u of t.history.replaces) assert.ok(!/at=/.test(u) || /at=p3$/.test(u), u);
  assert.equal(figHeights(t.el("route-strip").innerHTML)[0], 666);
  assert.equal(track.style.height, "688px");
});

test("26. handleHash resets the revealed earlier chips on the phone", async () => {
  const t = phone(CITY);
  await t.ready();
  t.el("route-pstrip").dispatch("click", stripClick(".pmore", {}));
  assert.ok(t.el("route-psheet").innerHTML.includes("data-ret"), "chips are revealed");
  t.view.handleHash("/r/t%3Aalps~p2/t%3Asnow~p2?at=p2");
  const sheet = t.el("route-psheet").innerHTML;
  assert.ok(text(sheet).includes("No. 1 / 5"), text(sheet));
  assert.ok(!sheet.includes("data-ret"), sheet);
});

test("27. theme:change redraws the phone strip with the dark placeholder", async () => {
  const t = phone(SNOW);
  await t.ready();
  const ctx = t.el("route-pcv").getContext("2d");
  Object.assign(t.tokens, DARK_TOKENS);
  const before = ctx.rec.length;
  t.events.emit("theme:change", { theme: "dark" });
  const rec = ctx.rec.slice(before);
  assert.ok(rec.some((r) => r.op === "fillRect" && r.state.fillStyle === "#322e28"), JSON.stringify(rec.map((r) => [r.op, r.state.fillStyle])));
});

test("28. destroy on the phone removes its window listeners", async () => {
  const t = phone(SNOW);
  await t.ready();
  assert.equal(t.win.count("scroll"), 1);
  assert.equal(t.win.count("resize"), 1);
  const hint = t.el("route-hint").textContent;
  t.view.destroy();
  assert.equal(t.win.count("scroll"), 0);
  assert.equal(t.win.count("resize"), 0);
  t.win.dispatch("scroll", {});
  t.win.dispatch("resize", {});
  assert.equal(t.el("route-hint").textContent, hint);
  assert.equal(t.hooks.leave.length, 1);
  assert.ok(!t.body.classList.contains("is-route"));
});

test("29. a height-only resize on the desk keeps the re-layout", async () => {
  const t = setup({ trackW: 1096 });
  await t.ready();
  t.paint();
  const writes = t.el("route-strip").writes.length;
  t.win.innerHeight = 800;
  t.win.dispatch("resize", {});
  assert.ok(t.el("route-strip").writes.length > writes, "#route-strip was rewritten");
  assert.ok(has(t.paint(), "clearRect", [0, 0, 1440, 736]));
});

test("30. a stub hover reaches the panel as the focused photo exactly 60 ms after the last hover change", async () => {
  // GIVEN fixture F on the Snow lane focused on p2, the panel naming the hovered p1 after 60 ms
  const hash = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p2";
  const t = setup({ hash });
  await t.ready();
  t.el("route-maphit").dispatch("pointermove", at64(854.03, 737));
  t.paint();
  t.clock.advance(60);
  assert.ok(text(t.el("route-panel").innerHTML).includes("No. 2 / 3"), text(t.el("route-panel").innerHTML));
  // WHEN the pointer moves onto the Everything stub 'Snow' and a frame is painted
  t.el("route-maphit").dispatch("pointermove", at64(496, 804));
  t.paint();
  // THEN the panel still names p1 at 59 ms and the focused p2 at 60 ms
  t.clock.advance(59);
  assert.ok(text(t.el("route-panel").innerHTML).includes("No. 2 / 3"), "still the hovered photo at 59 ms");
  t.clock.advance(1);
  const panel = text(t.el("route-panel").innerHTML);
  assert.ok(panel.includes("No. 1 / 5"), panel);
  assert.ok(!panel.includes("No. 2 / 3"), panel);
});

test("31. the desk shell's #route-maphit holds the empty #route-fnote-box as its only child", async () => {
  // GIVEN fixture F's whole Route mount on the desk
  const t = setup();
  await t.ready();
  // THEN the shell carries the note box inside the map hit layer
  assert.ok(
    t.app.innerHTML.includes(
      '<div id="route-maphit" class="route-maphit" aria-label="Photo map"><div id="route-fnote-box" class="route-fnote-box"></div></div>',
    ),
    t.app.innerHTML,
  );
});

test("32. magnifying a hovered strand changes neither the main lane, #route-track nor #route-maphit's box", async () => {
  // GIVEN fixture F on the Snow lane in auto-hide with the map open by pointerenter
  const t = setup({ hash: SNOW, auto: true, trackW: 1096 });
  await t.ready();
  const maphit = t.el("route-maphit");
  maphit.dispatch("pointerenter", {});
  const strip = () => figHeights(t.el("route-strip").innerHTML);
  t.paint();
  assert.equal(strip()[0], 622);
  assert.equal(t.el("route-track").style.height, "644px");
  const box = [maphit.style.top, maphit.style.height];
  // WHEN the pointer moves on #route-maphit to p1 and a frame is painted
  maphit.dispatch("pointermove", at64(854.03, 737));
  const rec = t.paint();
  // THEN the grown underline is painted and nothing else moved
  assert.ok(rec.some((r) => r.op === "fillRect" && [845.38, 763.4, 67.2, 1.5].every((v, n) => Math.abs(r.args[n] - v) <= 0.01)), "grown underline");
  assert.equal(strip()[0], 622);
  assert.equal(t.el("route-track").style.height, "644px");
  assert.deepEqual([maphit.style.top, maphit.style.height], box);
});
