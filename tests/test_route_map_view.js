// Unit tests for site/route-map-view.js: paints Route's map on the desk canvas once per animation
// frame and forwards pointer events to the single hit test (hover, click, scrub, auto-hide, colours).
// Real route-data/lanes/forks/hash/state and route-geometry/hit/draw/panel; fake DOM, canvas, clock,
// requestAnimationFrame, history, storage and image loader; onHover is a recording mock.
// Run: node --test tests/test_route_map_view.js

// Pin the local time zone before any date is built (Node applies a runtime TZ change).
process.env.TZ = "UTC";

import test from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { register } from "node:module";

import { buildRouteData } from "../site/route-data.js";
import { restoreLanes } from "../site/route-hash.js";
import { laneName } from "../site/route-lanes.js";
import { createRouteState } from "../site/route-state.js";
import { mapModel, hoverModel } from "../site/route-geometry.js";
import { themeColors } from "../site/route-draw.js";
import { createMapView } from "../site/route-map-view.js";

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
const TAU = Math.PI * 2;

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
const reader = (tokens) => (name) => tokens[name] ?? "";
const LIGHT = themeColors(reader(LIGHT_TOKENS));
const DARK = themeColors(reader(DARK_TOKENS));

const INK = "#201d1a";
const PLACEHOLDER_LIGHT = "#e7e2da";
const D_WALL = "#171512";
const D_INK = "#ece7df";
const D_PLACEHOLDER = "#322e28";
const D_CONT = "rgba(236, 231, 223, 0.2)";
const D_TICK_PAST = "rgba(163, 156, 146, 0.45)";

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
    scrollTo() {},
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

// Mounts a map view over a real route state; canvas rect {left: 0, top: 64} as on the desk.
function mount(hash, { auto = false, colors = LIGHT, make = createMapView } = {}) {
  const doc = makeDoc();
  const win = makeWin();
  const clock = makeClock();
  const raf = makeRaf();
  const location = { hash: "#" + hash };
  const history = makeHistory(location);
  const storage = makeStorage();
  if (auto) storage.data.set("oc.route.map", "auto");
  const loadImage = makeLoader();
  const canvas = doc.getElementById("route-map");
  canvas.rect = { left: 0, top: 64, width: 1440, height: 836 };
  const maphit = doc.getElementById("route-maphit");
  const hovers = [];
  const opens = [];
  let view = null;
  const state = createRouteState({
    D,
    hash,
    history,
    location,
    clock,
    storage,
    onChange: (reason) => view && view.draw(reason),
  });
  view = make({
    doc,
    win,
    D,
    state,
    env: { raf, clock, loadImage },
    colors,
    onHover: (target) => hovers.push(target),
    onOpenChange: () => opens.push(view.isOpen()),
  });
  const ctx = canvas.getContext("2d");
  // Requests and runs one frame; returns the canvas calls it recorded.
  const paint = () => {
    ctx.rec.length = 0;
    view.draw("strands");
    raf.flush();
    return [...ctx.rec];
  };
  return { doc, win, clock, raf, history, storage, loadImage, canvas, maphit, ctx, hovers, opens, state, view, paint };
}

// ---------- model helpers (the same inputs the view uses) ----------

const modelOf = (hash, visible, open = true) =>
  mapModel({ D, lanes: restoreLanes(D, hash), visible, open, vw: 1440, vh: 900 });
const strandOf = (M, q) => {
  const S = M.strands.find((s) => s.q === q);
  assert.ok(S, `strand ${q} exists in the model`);
  return S;
};
const itemOf = (S, id) => {
  const it = S.layout.items.find((x) => x.i === idx(id));
  assert.ok(it, `strand ${S.q} has an item for ${id}`);
  return it;
};
// Pointer event at desk coordinates (x, y); the canvas sits 64 px below the viewport top.
const at64 = (x, y, extra = {}) => ({ clientX: x, clientY: y + 64, button: 0, ...extra });

// ---------- record helpers ----------

const has = (rec, op, args, state) =>
  rec.some((r) => r.op === op && isDeepStrictEqual(r.args, args) && (!state || Object.entries(state).every(([k, v]) => r.state[k] === v)));
const texts = (rec) => rec.filter((r) => r.op === "fillText").map((r) => r.args[0]);
// Gutter labels (tip name, strand names) start at x = 44.
const gutterLabels = (rec) => rec.filter((r) => r.op === "fillText" && r.args[1] === 44).map((r) => r.args[0]);
// Hover underline of a photo item (spec Hover): ink bar 1.5 px high under the photo.
const photoBar = (S, it) => [it.x - it.w / 2, S.y + Math.max(it.h, 4) / 2 + 4, Math.max(it.w, 4), 1.5];
// The grown underline of p1 while the pointer rests at (854.03, 737): the bar in hoverModel(M, {q 1, x 854.03}).
const growBar = (M, x = 854.03) => {
  const G = hoverModel(M, { q: 1, x });
  const S = strandOf(G, 1);
  const it = S.grown.items.find((n) => n.i === idx("p1"));
  assert.ok(it, "grown p1");
  return photoBar(S, it);
};
const near = (a, b, eps = 0.01) => a.length === b.length && a.every((v, n) => Math.abs(v - b[n]) <= eps);

// ---------- tests ----------

test("a burst of draw('structure') shares one frame that sets up the canvas then paints the model", () => {
  // GIVEN fixture F, the map view over the Snow lane with light colours
  const t = mount(SNOW);
  // WHEN draw('structure') is called three times and raf.flush() runs
  t.view.draw("structure");
  t.view.draw("structure");
  t.view.draw("structure");
  t.ctx.rec.length = 0;
  t.raf.flush();
  const rec = [...t.ctx.rec];
  // THEN one frame was requested and painted
  assert.equal(t.raf.requests.length, 1, "raf.request called once");
  assert.equal(rec.filter((r) => r.op === "clearRect").length, 1, "one frame painted");
  // the canvas is vw x (vh - 64) css px at dpr 2
  assert.equal(t.canvas.width, 2880);
  assert.equal(t.canvas.height, 1672);
  // the transform and the clear come before any paint
  const iT = rec.findIndex((r) => r.op === "setTransform");
  const iC = rec.findIndex((r) => r.op === "clearRect");
  const iFirstPaint = rec.findIndex((r) => ["fillRect", "fillText", "arc", "drawImage", "strokeRect"].includes(r.op));
  assert.ok(iT >= 0 && iC >= 0, "setTransform and clearRect were recorded");
  assert.deepEqual(rec[iT].args, [2, 0, 0, 2, 0, 0]);
  assert.deepEqual(rec[iC].args, [0, 0, 1440, 836]);
  assert.ok(iFirstPaint >= 0 && iT < iC && iC < iFirstPaint, "setTransform, clearRect, then painting");
  // the tip label and the strand labels were drawn
  const labels = gutterLabels(rec);
  assert.ok(labels.includes("Snow"), "tip label Snow");
  assert.ok(labels.includes("Alps"), "strand label Alps");
  assert.ok(labels.includes("Everything"), "strand label Everything");
  // the overlay covers the map rows of the same model
  const M = modelOf(SNOW, [0, 1]);
  assert.equal(t.maphit.style.top, M.top + "px");
  assert.equal(t.maphit.style.height, M.maph + "px");
  assert.deepEqual(t.hovers, [], "no hover was set, so onHover is not called");
});

test("a restored route with the focus outside the Alps set draws only the Everything strand from the first frame", () => {
  // GIVEN fixture F, a map view over the Snow route restored at p3 (outside the Alps set)
  const t = mount("/r/t%3Aalps~p2/t%3Asnow~p2?at=p3");
  // WHEN the first frame is painted
  t.view.draw("structure");
  t.ctx.rec.length = 0;
  t.raf.flush();
  const labels = gutterLabels(t.ctx.rec);
  // THEN Everything is a strand label and Alps is not
  assert.ok(labels.includes("Everything"), "Everything strand label");
  assert.ok(!labels.includes("Alps"), "no Alps strand label");
});

test("strand photos request thumbs once per URL and a loaded image schedules a redraw", () => {
  // GIVEN fixture F, the Snow lane map view with an image loader returning unloaded images
  const t = mount(SNOW);
  // WHEN two frames are painted and then one onload is called
  t.paint();
  t.paint();
  const urls = t.loadImage.calls.map((c) => c.url);
  // THEN every URL is a thumb (strand photos are under 160 px), each requested once
  assert.ok(urls.length > 0, "images were requested");
  assert.ok(urls.every((u) => u.startsWith("/thumbs/")), `all thumbs: ${urls}`);
  assert.equal(new Set(urls).size, urls.length, "each URL requested once across both frames");
  assert.deepEqual([...urls].sort(), ["/thumbs/p1.jpg", "/thumbs/p2.jpg", "/thumbs/p3.jpg"]);
  // and the onload requested a new frame
  assert.equal(t.raf.pending(), 0, "no frame pending before the onload");
  t.loadImage.calls[0].onload();
  assert.equal(t.raf.pending(), 1, "onload requested a frame");
});

// The real geometry never draws a map photo 160 px or taller (strand photos top out at 42 px), so
// the full-size branch of img() cannot be reached through the real drawer. This loads a second copy
// of the map view whose route-draw.js is a stub that hands the test the view's img() and lets it
// ask for a photo the way drawMap does for h >= 160 (big) and h < 160 (thumb).
register(
  "data:text/javascript," +
    encodeURIComponent(`export async function resolve(spec, ctx, next) {
      if (spec === "./route-draw.js" && String(ctx.parentURL).endsWith("?stub-draw")) {
        return { url: "data:text/javascript," + encodeURIComponent("export const drawMap = (...a) => globalThis.__stubDrawMap(...a);"), shortCircuit: true };
      }
      return next(spec, ctx);
    }`),
);
const { createMapView: createStubDrawMapView } = await import(new URL("../site/route-map-view.js?stub-draw", import.meta.url));

test("a map photo drawn 160 px or taller loads its url once, cached apart from the same photo's thumb", () => {
  // GIVEN fixture F, a map view whose drawer asks img() for p1 as a big photo, then as a small one
  const t = mount(SNOW, { make: createStubDrawMapView });
  const got = [];
  let ask = (img) => got.push(img({ id: "p1", url: "/images/p1.jpg", thumb: "/thumbs/p1.jpg" }, true));
  globalThis.__stubDrawMap = (ctx, M, C, { img }) => ask(img);
  try {
    // WHEN two frames are painted
    t.paint();
    t.paint();
    // THEN the loader was asked for the full-size url, once, and both frames got the same image
    assert.deepEqual(t.loadImage.calls.map((c) => c.url), ["/images/p1.jpg"]);
    assert.equal(got.length, 2);
    assert.equal(got[0], got[1], "the cached image is reused");
    // WHEN the same photo is then asked for small
    ask = (img) => got.push(img({ id: "p1", url: "/images/p1.jpg", thumb: "/thumbs/p1.jpg" }, false));
    t.paint();
    t.paint();
    // THEN its thumb is requested once, as a separate image from the full-size one
    assert.deepEqual(t.loadImage.calls.map((c) => c.url), ["/images/p1.jpg", "/thumbs/p1.jpg"]);
    assert.notEqual(got[2], got[0], "thumb and full-size are cached separately");
    assert.equal(got[2], got[3]);
    // and a loaded full-size image schedules a redraw
    assert.equal(t.raf.pending(), 0);
    t.loadImage.calls[0].onload();
    assert.equal(t.raf.pending(), 1, "onload requested a frame");
  } finally {
    delete globalThis.__stubDrawMap;
  }
});

test("hover on a strand photo reports it once, shows the pointer cursor and underlines it; leaving clears all", () => {
  // GIVEN fixture F, the Snow lane map view focused on p2 and the Alps strand's item for p1
  const t = mount(SNOW);
  const M = modelOf(SNOW, [0, 1]);
  const S = strandOf(M, 1);
  const p1 = itemOf(S, "p1");
  t.paint();
  // WHEN maphit receives pointermove at p1 twice
  t.maphit.dispatch("pointermove", at64(p1.x, S.y));
  const afterFirst = t.paint();
  t.maphit.dispatch("pointermove", at64(p1.x, S.y));
  const rec = t.paint();
  const bar = growBar(M, p1.x);
  assert.ok(near(bar, [845.38, 763.4, 67.2, 1.5]), "the grown bar of p1: " + bar);
  // THEN onHover named p1 once and the cursor is pointer
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }]);
  assert.equal(t.maphit.style.cursor, "pointer");
  // and the frame underlines the photo with an ink bar 1.5 px high
  assert.ok(has(afterFirst, "fillRect", bar, { fillStyle: INK }), "bar after the first move");
  assert.ok(has(rec, "fillRect", bar, { fillStyle: INK }), "bar after the second move");
  // WHEN the pointer moves into the empty area beside the map
  t.maphit.dispatch("pointermove", at64(M.sc.gx1 + 40, M.top + M.maph - 1));
  const after = t.paint();
  // THEN the hover is cleared: null reported, default cursor, no bar
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }, null]);
  assert.equal(t.maphit.style.cursor, "default");
  assert.ok(!has(after, "fillRect", photoBar(S, p1)), "no bar after leaving the photo");
  assert.ok(!has(after, "fillRect", bar), "no grown bar after leaving the photo");
});

test("hover and click on a fold marker agree: the panel names the folded lane's photo and the click returns to it", () => {
  // GIVEN fixture F, lanes with the Alps strand folded and the fold marker of lane 1
  const hash = "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6";
  const t = mount(hash);
  const M = modelOf(hash, [0, 2]);
  const marker = M.markers.find((m) => m.lane === 1);
  assert.ok(marker, "the model has the fold marker of lane 1");
  t.paint();
  // WHEN the pointer moves onto the marker and a frame is painted
  t.maphit.dispatch("pointermove", at64(marker.x, marker.y));
  const rec = t.paint();
  // THEN the panel target is the lane's photo and the marker ring is drawn in ink
  assert.deepEqual(t.hovers, [{ lane: 1, i: marker.i }]);
  assert.equal(marker.i, idx("p2"));
  const arcAt = rec.findIndex((r) => r.op === "arc" && r.args[0] === marker.x && r.args[1] === marker.y && r.args[2] === 2.6);
  assert.ok(arcAt >= 0, "the marker was drawn");
  const ring = rec.slice(arcAt).find((r) => r.op === "stroke");
  assert.ok(ring, "the marker ring was stroked");
  assert.equal(ring.state.strokeStyle, INK);
  // WHEN the click lands on the same point
  t.maphit.dispatch("click", at64(marker.x, marker.y));
  // THEN the route returns to lane 1 at p2 and the history gets the new hash
  assert.equal(t.state.lanes.length, 2);
  assert.deepEqual(t.state.lanes.map((L) => laneName(D, L)), ["Everything", "Alps"]);
  assert.equal(t.state.focusId(), "p2");
  assert.deepEqual(t.history.pushes, ["#/r/t%3Aalps~p2?at=p2"]);
});

test("a click returns to the photo, the hovered photo or the lane's last focus", () => {
  const M = modelOf(SNOW, [0, 1]);
  const S = strandOf(M, 1);
  const p4 = itemOf(S, "p4");
  const p1 = itemOf(S, "p1");
  const names = (t) => t.state.lanes.map((L) => laneName(D, L));

  // GIVEN the Snow lane map view WHEN maphit receives a click on p4's point
  const a = mount(SNOW);
  a.paint();
  a.maphit.dispatch("click", at64(890, S.y));
  // THEN lanes are Everything -> Alps focused on p4
  assert.deepEqual(names(a), ["Everything", "Alps"]);
  assert.equal(a.state.focusId(), "p4");
  assert.deepEqual(a.history.pushes, ["#/r/t%3Aalps~p2?at=p4"]);

  // GIVEN a fresh view WHEN pointermove then click, without moving, on p1's point
  const b = mount(SNOW);
  b.maphit.dispatch("pointermove", at64(p1.x, S.y));
  b.paint();
  b.maphit.dispatch("click", at64(p1.x, S.y));
  // THEN Alps is focused on the hovered photo p1
  assert.deepEqual(names(b), ["Everything", "Alps"]);
  assert.equal(b.state.focusId(), "p1");

  // GIVEN a fresh view WHEN the click is left of the strand grid (the gutter) on the Alps row
  const c = mount(SNOW);
  c.paint();
  c.maphit.dispatch("click", at64(M.sc.gx0 - 20, S.y));
  // THEN Alps is focused on its last focus p2
  assert.deepEqual(names(c), ["Everything", "Alps"]);
  assert.equal(c.state.focusId(), "p2");
  assert.deepEqual(c.history.pushes, ["#/r/t%3Aalps~p2?at=p2"]);

  // GIVEN a fresh view painted over the Snow lane, then a structure change not yet painted
  // (the Alps strand's row is empty in a model built now, so only the painted model has p4 there)
  const d = mount(SNOW);
  d.paint();
  d.state.returnTo(1, 0);
  const pushesBefore = d.history.pushes.length;
  assert.notEqual(d.state.focusId(), "p4", "the structure change moved the focus off p4");
  // WHEN maphit receives a click on p4's point of the painted map
  d.maphit.dispatch("click", at64(890, S.y));
  // THEN the click lands where the painted map shows p4: Alps focused on p4
  assert.equal(d.state.focusId(), "p4");
  assert.deepEqual(names(d), ["Everything", "Alps"]);
  assert.equal(d.history.pushes.length, pushesBefore + 1);
  assert.equal(d.history.pushes[d.history.pushes.length - 1], "#/r/t%3Aalps~p2?at=p4");
});

test("press and drag in the tip row scrub the focus; after release a move no longer scrubs", () => {
  // GIVEN fixture F, the Snow lane map view (lane length 6)
  const t = mount(SNOW);
  const M = modelOf(SNOW, [0, 1]);
  const { gx0, gx1, gw } = M.sc;
  const tipRow = M.tipY;
  t.paint();
  // WHEN pointerdown (button 0) lands in the tip row at 0.6 of the grid
  t.maphit.dispatch("pointerdown", at64(gx0 + 0.6 * gw, tipRow));
  t.paint();
  // THEN the focus is k 3 (p1)
  assert.equal(t.state.lanes[2].focus, 3);
  assert.equal(t.state.focusId(), "p1");
  // WHEN the pointer drags to the right edge of the grid
  t.maphit.dispatch("pointermove", at64(gx1, tipRow));
  t.paint();
  // THEN the focus is k 5 (p5)
  assert.equal(t.state.lanes[2].focus, 5);
  assert.equal(t.state.focusId(), "p5");
  // WHEN the pointer is released and then moves to the left edge of the tip row
  t.win.dispatch("pointerup", at64(gx1, tipRow));
  t.maphit.dispatch("pointermove", at64(gx0, tipRow));
  t.paint();
  // THEN the focus stays k 5
  assert.equal(t.state.lanes[2].focus, 5);
});

test("in auto-hide the map shows dots until the pointer enters and closes 280 ms after it leaves", () => {
  // GIVEN fixture F, the Snow lane map view with auto-hide on
  const t = mount(SNOW, { auto: true });
  assert.equal(t.state.autoHide, true);
  const closed = modelOf(SNOW, [0, 1], false);
  const open = modelOf(SNOW, [0, 1], true);
  const dots = (rec) => {
    for (const S of closed.strands) {
      for (const it of S.layout.items) assert.ok(has(rec, "arc", [it.x, S.y, 2, 0, TAU]), `dot for strand ${S.q} item ${it.i}`);
      if (S.layout.entry != null) assert.ok(has(rec, "arc", [S.layout.XE, S.y, 2, 0, TAU]), `dot for the echo of strand ${S.q}`);
    }
  };
  const noPhotos = (rec) => {
    assert.ok(!rec.some((r) => r.op === "drawImage"), "no drawImage");
    assert.ok(!rec.some((r) => r.op === "fillRect" && r.state.fillStyle === PLACEHOLDER_LIGHT), "no placeholder rect");
  };
  const j = open.strands.find((S) => S.q === 1).layout.items.find((it) => it.k === open.strands.find((S) => S.q === 1).layout.s);
  assert.equal(j.h, 42);
  const junctionRect = [j.x - j.w / 2, strandOf(open, 1).y - j.h / 2, j.w, j.h];

  // WHEN a frame is painted with the pointer outside
  const first = t.paint();
  // THEN every strand photo is a dot, no image and no placeholder
  dots(first);
  noPhotos(first);

  // WHEN the pointer enters the map
  t.maphit.dispatch("pointerenter", at64(600, 700));
  const entered = t.paint();
  // THEN the Alps junction is a 42 px tall placeholder
  assert.ok(has(entered, "fillRect", junctionRect, { fillStyle: PLACEHOLDER_LIGHT }), "junction placeholder at rest height");

  // WHEN the pointer leaves and 279 ms pass
  t.maphit.dispatch("pointerleave", at64(600, 700));
  t.clock.advance(279);
  const still = t.paint();
  // THEN the map is still open
  assert.ok(has(still, "fillRect", junctionRect, { fillStyle: PLACEHOLDER_LIGHT }), "still open at 279 ms");

  // WHEN 1 ms more passes
  t.clock.advance(1);
  const shut = t.paint();
  // THEN only dots are drawn again
  dots(shut);
  noPhotos(shut);
});

test("a structure change clears the hover: null reported, no underline, default cursor", () => {
  // GIVEN fixture F, the Snow lane map view with the pointer resting on the Everything strand's p6 dot;
  // after the structure change below the same point lies on p1 of the new model, so a hover
  // re-evaluated at the old pointer would not be null
  const t = mount(SNOW);
  const px = 588;
  const py = 770;
  t.paint();
  t.maphit.dispatch("pointermove", at64(px, py));
  t.paint();
  const reported = t.hovers.length;
  // WHEN state.returnTo(1, 0) runs (onChange calls draw('structure')) and a frame is painted
  t.state.returnTo(1, 0);
  const rec = t.paint();
  // THEN onHover was called once more, with null
  assert.equal(t.hovers[t.hovers.length - 1], null);
  assert.equal(t.hovers.length, reported + 1, "onHover was called once more");
  const M2 = mapModel({ D, lanes: t.state.lanes, visible: t.state.visibleStrands(), open: true, vw: 1440, vh: 900 });
  assert.equal(M2.d, 1);
  const S2 = strandOf(M2, 0);
  const it2 = itemOf(S2, "p1");
  assert.ok(Math.abs(px - it2.x) < it2.w / 2 && Math.abs(py - S2.y) < it2.h / 2, "the old pointer lies on p1 in the new model");
  // and no photo of the new model carries a hover bar, p1 under the old pointer included
  assert.ok(!has(rec, "fillRect", photoBar(S2, it2), { fillStyle: INK }), "no bar under p1");
  for (const S3 of M2.strands) {
    for (const it of S3.layout.items) assert.ok(!has(rec, "fillRect", photoBar(S3, it), { fillStyle: INK }), `no bar under item ${it.i} of strand ${S3.q}`);
  }
  assert.equal(t.maphit.style.cursor, "default");
});

test("setColors redraws with the dark theme colours", () => {
  // GIVEN fixture F, the map view over '/r/t%3Aalps~p2/t%3Asnow~p2?at=p1' with light colours
  const hash = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1";
  const t = mount(hash);
  const M = modelOf(hash, [0, 1]);
  const pastTicks = M.photoTicks.filter((p) => p.past);
  assert.ok(pastTicks.length > 0, "the model has tip-row ticks past the set");
  // WHEN setColors(dark) is called and the next frame is painted
  t.view.setColors(DARK);
  assert.equal(t.raf.pending(), 1, "setColors requested a frame");
  t.ctx.rec.length = 0;
  t.raf.flush();
  const rec = [...t.ctx.rec];
  // THEN the continuation hairline, past ticks, placeholders, position marker and wall use the dark values
  for (const S of M.strands) {
    assert.ok(has(rec, "fillRect", [S.layout.XJ, S.y - 0.5, M.sc.gx1 - S.layout.XJ, 1], { fillStyle: D_CONT }), `continuation hairline of strand ${S.q}`);
  }
  for (const p of pastTicks) assert.ok(has(rec, "fillRect", [p.x - 0.5, M.tipY - 2, 1.2, 4], { fillStyle: D_TICK_PAST }), "past tick");
  assert.ok(rec.some((r) => r.op === "fillRect" && r.state.fillStyle === D_PLACEHOLDER), "unloaded photo placeholder");
  assert.ok(has(rec, "fillRect", [M.posX - 1, M.tipY - 9, 2, 18], { fillStyle: D_INK }), "position marker");
  assert.ok(rec.some((r) => (r.op === "fillRect" || r.op === "fill") && r.state.fillStyle === D_WALL), "a fill in the wall colour");
  // and nothing is filled with a light value any more
  const light = new Set([LIGHT.wall, LIGHT.ink, LIGHT.muted, LIGHT.hairline, LIGHT.placeholder, LIGHT.cont, LIGHT.tickPast]);
  assert.ok(!rec.some((r) => light.has(r.state.fillStyle) && r.op !== "fillText"), "no light fill remains");
});

test("destroy cancels the pending frame and the close timer, detaches listeners and silences draw", () => {
  // GIVEN fixture F, the Snow lane map view in auto-hide with a frame requested and the close timer pending
  const t = mount(SNOW, { auto: true });
  t.maphit.dispatch("pointerenter", at64(600, 700));
  t.maphit.dispatch("pointerleave", at64(600, 700));
  const frameId = t.raf.pendingIds()[0];
  // WHEN destroy() is called, 300 ms pass and draw() is called
  t.view.destroy();
  t.clock.advance(300);
  const requestsBefore = t.raf.requests.length;
  t.view.draw("structure");
  t.raf.flush();
  // THEN the pending frame was cancelled and nothing is painted afterwards
  assert.deepEqual(t.raf.cancels, [frameId]);
  assert.equal(t.raf.requests.length, requestsBefore, "draw() after destroy requests no frame");
  assert.equal(t.ctx.rec.length, 0, "nothing was painted");
  // and every listener is gone
  for (const type of ["pointermove", "pointerdown", "pointerenter", "pointerleave", "click"]) {
    assert.equal(t.maphit.count(type), 0, `maphit no longer listens to ${type}`);
  }
  assert.equal(t.win.count("pointerup"), 0);
});

// ---------- pointer behaviour: leaving, presses, drags, resting pointer, close timer, canvas offset ----------

test("pointerleave clears the hover: null reported, default cursor, no underline on the next frame", () => {
  // GIVEN fixture F, the Snow lane map view with p1 of the Alps strand hovered
  const t = mount(SNOW);
  const M = modelOf(SNOW, [0, 1]);
  const S = strandOf(M, 1);
  const p1 = itemOf(S, "p1");
  t.paint();
  t.maphit.dispatch("pointermove", at64(p1.x, S.y));
  const hot = t.paint();
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }]);
  const bar = growBar(M, p1.x);
  assert.ok(has(hot, "fillRect", bar, { fillStyle: INK }), "p1 is underlined (grown) while hovered");
  // WHEN the pointer leaves the map and a frame is painted
  t.maphit.dispatch("pointerleave", at64(p1.x, S.y));
  const rec = t.paint();
  // THEN onHover was called with null, the cursor is default and the pointer is forgotten (no bar)
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }, null]);
  assert.equal(t.maphit.style.cursor, "default");
  assert.ok(!has(rec, "fillRect", photoBar(S, p1)), "no bar after the pointer left");
  assert.ok(!has(rec, "fillRect", bar), "no grown bar after the pointer left");
});

test("only a primary press inside the tip row starts a scrub", () => {
  const M = modelOf(SNOW, [0, 1]);
  const { gx0, gx1, gw } = M.sc;
  const S = strandOf(M, 1);
  const startFocus = restoreLanes(D, SNOW)[2].focus;
  const scrubX = gx0 + 0.6 * gw;

  // GIVEN the Snow lane map view WHEN a non-primary button presses in the tip row and the pointer moves
  const a = mount(SNOW);
  a.paint();
  a.maphit.dispatch("pointerdown", at64(scrubX, M.tipY, { button: 2 }));
  // THEN the focus did not move, and no drag follows
  assert.equal(a.state.lanes[2].focus, startFocus, "a right press does not scrub");
  a.maphit.dispatch("pointermove", at64(gx1, M.tipY));
  assert.equal(a.state.lanes[2].focus, startFocus, "no drag after a right press");
  assert.deepEqual(a.history.pushes, []);

  // GIVEN a fresh view WHEN the press lands below the tip row (on the Alps strand) and the pointer drags into the tip row
  const b = mount(SNOW);
  b.paint();
  b.maphit.dispatch("pointerdown", at64(scrubX, S.y));
  // THEN the focus did not move and the later move does not scrub either
  assert.equal(b.state.lanes[2].focus, startFocus, "a press outside the tip row does not move the focus");
  b.maphit.dispatch("pointermove", at64(gx1, M.tipY));
  assert.equal(b.state.lanes[2].focus, startFocus, "no drag after a press outside the tip row");
  assert.deepEqual(b.history.pushes, []);
});

test("a drag keeps scrubbing along the tip row whatever height the pointer has", () => {
  // GIVEN fixture F, the Snow lane map view with a scrub started in the tip row
  const t = mount(SNOW);
  const M = modelOf(SNOW, [0, 1]);
  const { gx0, gx1, gw } = M.sc;
  const S = strandOf(M, 1);
  t.paint();
  t.maphit.dispatch("pointerdown", at64(gx0 + 0.6 * gw, M.tipY));
  assert.equal(t.state.lanes[2].focus, 3);
  // WHEN the pointer drags to the right edge but down on the Alps strand row
  t.maphit.dispatch("pointermove", at64(gx1, S.y));
  // THEN the focus is still the tip-row position k 5
  assert.equal(t.state.lanes[2].focus, 5);
  assert.equal(t.state.focusId(), "p5");
});

test("a resting pointer is re-evaluated on every frame, so a strand change updates the hover", () => {
  // GIVEN fixture F, the Snow lane map view with the pointer resting on p1 of the Alps strand
  const t = mount(SNOW);
  const M = modelOf(SNOW, [0, 1]);
  const S = strandOf(M, 1);
  const p1 = itemOf(S, "p1");
  t.paint();
  t.maphit.dispatch("pointermove", at64(p1.x, S.y));
  t.paint();
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }]);
  // WHEN the focus moves to p3 (outside the Alps set, so the Alps strand goes) and a frame is painted
  t.state.setFocus(restoreLanes(D, "/r/t%3Aalps~p2/t%3Asnow~p2?at=p3")[2].focus);
  assert.equal(t.state.focusId(), "p3");
  t.clock.advance(200);
  assert.deepEqual(t.state.visibleStrands(), [0], "only the Everything strand remains");
  const rec = t.paint();
  // THEN the hover was re-evaluated at the resting pointer without a move: it is no longer p1 of the Alps strand
  const after = t.hovers[t.hovers.length - 1];
  assert.notDeepEqual(after, { lane: 1, i: idx("p1") }, "the Alps hover was dropped");
  assert.ok(!has(rec, "fillRect", photoBar(S, p1)), "no bar for the vanished Alps photo");
});

test("re-entering the map cancels the pending 280 ms close", () => {
  // GIVEN fixture F, the Snow lane map view in auto-hide, entered and left
  const t = mount(SNOW, { auto: true });
  const open = modelOf(SNOW, [0, 1], true);
  const S1 = open.strands.find((S) => S.q === 1);
  const j = S1.layout.items.find((it) => it.k === S1.layout.s);
  const junctionRect = [j.x - j.w / 2, strandOf(open, 1).y - j.h / 2, j.w, j.h];
  t.maphit.dispatch("pointerenter", at64(600, 700));
  t.paint();
  t.maphit.dispatch("pointerleave", at64(600, 700));
  assert.equal(t.clock.pending(), 1, "the close timer is pending");
  // WHEN the pointer comes back after 100 ms and 300 ms pass
  t.clock.advance(100);
  t.maphit.dispatch("pointerenter", at64(600, 700));
  assert.equal(t.clock.pending(), 0, "re-entering cleared the close timer");
  t.clock.advance(300);
  const rec = t.paint();
  // THEN the map is still open
  assert.ok(has(rec, "fillRect", junctionRect, { fillStyle: PLACEHOLDER_LIGHT }), "the map stayed open");
});

test("pointer x and y are taken relative to the canvas rect, left offset included", () => {
  // GIVEN fixture F, the Snow lane map view whose canvas starts 30 px from the viewport's left edge
  const t = mount(SNOW);
  t.canvas.rect = { left: 30, top: 64, width: 1440, height: 836 };
  const M = modelOf(SNOW, [0, 1]);
  const S = strandOf(M, 1);
  const p1 = itemOf(S, "p1");
  t.paint();
  // WHEN the pointer moves to p1's desk position expressed in viewport coordinates
  t.maphit.dispatch("pointermove", { clientX: p1.x + 30, clientY: S.y + 64, button: 0 });
  // THEN p1 is hovered
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }]);
  // and a click there returns to it
  t.maphit.dispatch("click", { clientX: p1.x + 30, clientY: S.y + 64, button: 0 });
  assert.equal(t.state.focusId(), "p1");
});

// ---------- open state reported through onOpenChange (D22) ----------

test("the first pointerenter in auto-hide reports one open change; a second pointerenter reports nothing", () => {
  // GIVEN fixture F, the Snow lane map view with auto-hide on and an onOpenChange recorder
  const t = mount(SNOW, { auto: true });
  assert.equal(t.view.isOpen(), false, "closed before the pointer enters");
  // WHEN #route-maphit receives pointerenter, then pointerenter again
  t.maphit.dispatch("pointerenter", at64(600, 700));
  t.maphit.dispatch("pointerenter", at64(600, 700));
  // THEN onOpenChange was called exactly once, and the view is open (already so when it was called)
  assert.deepEqual(t.opens, [true]);
  assert.equal(t.view.isOpen(), true);
});

test("the close fires one open change at 280 ms after pointerleave, not at 279 ms", () => {
  // GIVEN fixture F, the Snow lane map view in auto-hide, opened by pointerenter
  const t = mount(SNOW, { auto: true });
  t.maphit.dispatch("pointerenter", at64(600, 700));
  // WHEN pointerleave arrives and the clock advances 279 ms
  t.maphit.dispatch("pointerleave", at64(600, 700));
  t.clock.advance(279);
  // THEN there is still one call and the view is open
  assert.equal(t.opens.length, 1, "no close notification at 279 ms");
  assert.equal(t.view.isOpen(), true);
  // WHEN 1 ms more passes
  t.clock.advance(1);
  // THEN there are two calls, the second made once the view reads closed
  assert.deepEqual(t.opens, [true, false]);
  assert.equal(t.view.isOpen(), false);
});

test("re-entering within the close delay keeps the map open and reports nothing more", () => {
  // GIVEN fixture F, the Snow lane map view in auto-hide, opened by pointerenter
  const t = mount(SNOW, { auto: true });
  t.maphit.dispatch("pointerenter", at64(600, 700));
  // WHEN pointerleave arrives, 100 ms later pointerenter arrives, and 500 ms pass
  t.maphit.dispatch("pointerleave", at64(600, 700));
  t.clock.advance(100);
  t.maphit.dispatch("pointerenter", at64(600, 700));
  t.clock.advance(500);
  // THEN onOpenChange has exactly one call and the view is open
  assert.equal(t.opens.length, 1);
  assert.equal(t.view.isOpen(), true);
});

test("with auto-hide off the view is always open and pointer enter and leave report nothing", () => {
  // GIVEN fixture F, the Snow lane map view with auto-hide off and an onOpenChange recorder
  const t = mount(SNOW);
  assert.equal(t.state.autoHide, false);
  // WHEN pointerenter and pointerleave arrive and 300 ms pass
  const before = t.view.isOpen();
  t.maphit.dispatch("pointerenter", at64(600, 700));
  t.maphit.dispatch("pointerleave", at64(600, 700));
  t.clock.advance(300);
  // THEN isOpen() is true before and after and onOpenChange was never called
  assert.equal(before, true);
  assert.equal(t.view.isOpen(), true);
  assert.deepEqual(t.opens, []);
});

test("the hit box follows the painted map: 734/82 closed, 652/164 open, the open box containing the closed one", () => {
  // GIVEN fixture F, the Snow lane map view in auto-hide
  const t = mount(SNOW, { auto: true });
  // WHEN a frame is painted with the map closed, then pointerenter arrives and a frame is painted
  t.paint();
  const closed = [t.maphit.style.top, t.maphit.style.height];
  t.maphit.dispatch("pointerenter", at64(600, 700));
  t.paint();
  const open = [t.maphit.style.top, t.maphit.style.height];
  // THEN the box is 734px/82px closed and 652px/164px open
  assert.deepEqual(closed, ["734px", "82px"]);
  assert.deepEqual(open, ["652px", "164px"]);
});

// ---------- integration: junction stubs, tip-row branches and the fork note (route-map-extras) ----------

const SNOW_P1 = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p1";
const laneNames = (t) => t.state.lanes.map((L) => laneName(D, L));
const noteBox = (t) => t.doc.getElementById("route-fnote-box");
const NOTE_CLOSED =
  '<button type="button" class="route-note" data-fnote="1" aria-expanded="false">Alpine journal 2 · all forks</button>';
// A target whose closest() answers the note's selectors; `fork` is the [data-fork] dataset, if any.
const noteTarget = ({ fnote = false, fork = null } = {}) => ({
  closest: (sel) => {
    if (sel === "#route-fnote-box") return {};
    if (sel === "[data-fnote]") return fnote ? {} : null;
    if (sel === "[data-fork]") return fork ? { dataset: fork } : null;
    return null;
  },
});

test("integration: a stub hover shows its label and pointer cursor without a panel change, and a click forks at the junction photo", () => {
  // GIVEN fixture F's map view on the Snow lane, painted
  const t = mount(SNOW_P1);
  t.paint();
  // WHEN the pointer moves onto the Everything stub 'Snow', a frame is painted, then it clicks
  t.maphit.dispatch("pointermove", at64(496, 804));
  const rec = t.paint();
  // THEN the cursor is a pointer, onHover was not called and the label is drawn
  assert.equal(t.maphit.style.cursor, "pointer");
  assert.deepEqual(t.hovers, []);
  assert.ok(has(rec, "fillText", ["Snow  3 in all", 511, 794]), "stub label");
  t.maphit.dispatch("click", at64(496, 804));
  assert.deepEqual(laneNames(t), ["Everything", "Snow"]);
  assert.equal(t.state.focusId(), "p2");
  assert.deepEqual(t.history.pushes, ["#/r/t%3Asnow~p2?at=p2"]);
});

test("integration: a tip-row branch click on the root lane forks that lane at the branch photo", () => {
  // GIVEN fixture F's map view on the root lane, painted
  const t = mount("/");
  t.paint();
  // WHEN the Alps branch is clicked
  t.maphit.dispatch("click", at64(220, 806));
  // THEN the lanes are Everything -> Alps, focused on p1
  assert.deepEqual(laneNames(t), ["Everything", "Alps"]);
  assert.equal(t.state.focusId(), "p1");
  assert.deepEqual(t.history.pushes, ["#/r/t%3Aalps~p1?at=p1"]);
});

test("integration: pressing a branch or a stub starts no scrub; the branch click forks", () => {
  // GIVEN the root-lane view, painted
  const t = mount("/");
  t.paint();
  // WHEN a primary pointerdown lands on the Snow branch, the pointer moves along, 250 ms pass, then it clicks
  t.maphit.dispatch("pointerdown", at64(420, 806));
  t.maphit.dispatch("pointermove", at64(600, 780));
  t.clock.advance(250);
  // THEN no focus changed
  assert.equal(t.state.focusId(), "p1");
  assert.deepEqual(t.history.replaces, []);
  t.maphit.dispatch("click", at64(420, 806));
  assert.deepEqual(laneNames(t), ["Everything", "Snow"]);
  assert.equal(t.state.focusId(), "p2");
  assert.deepEqual(t.history.pushes, ["#/r/t%3Asnow~p2?at=p2"]);
  // AND on the Snow lane a press on the Everything stub starts no scrub
  const u = mount(SNOW_P1);
  u.paint();
  u.maphit.dispatch("pointerdown", at64(496, 804));
  u.maphit.dispatch("pointermove", at64(600, 680));
  u.clock.advance(250);
  assert.equal(u.state.focusId(), "p1");
  assert.deepEqual(u.history.replaces, []);
});

test("integration: a hovered tick moves no branch hit box, so a click inside the City branch forks it", () => {
  // GIVEN fixture F's map view on the Snow lane, painted
  const t = mount("/r/t%3Aalps~p2/t%3Asnow~p2?at=p1");
  t.paint();
  // WHEN the pointer moves onto the tick at (376, 670), a frame is painted, then (580, 698) is clicked
  t.maphit.dispatch("pointermove", at64(376, 670));
  t.paint();
  t.maphit.dispatch("click", at64(580, 698));
  // THEN City is forked from the Snow lane at p6
  assert.deepEqual(laneNames(t), ["Everything", "Alps", "Snow", "City"]);
  assert.equal(t.state.focusId(), "p6");
  assert.deepEqual(t.history.pushes, ["#/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6"]);
});

test("integration: the note box is written once for a dropped fork and never when nothing was dropped", () => {
  // GIVEN the root view and a Snow-lane view, each painted three times
  const root = mount("/");
  const snow = mount(SNOW_P1);
  for (let n = 0; n < 3; n++) {
    root.paint();
    snow.paint();
  }
  // THEN the root note was written once with the closed button and the Snow box never
  assert.equal(noteBox(root).writes.length, 1);
  assert.equal(noteBox(root).innerHTML, NOTE_CLOSED);
  assert.equal(noteBox(snow).writes.length, 0);
  assert.equal(noteBox(snow).innerHTML, "");
});

test("integration: the note toggles open, a list item forks, and the list is gone after the next paint", () => {
  // GIVEN the painted root view
  const t = mount("/");
  t.paint();
  // WHEN the note button is clicked
  t.maphit.dispatch("click", { ...at64(0, 0), target: noteTarget({ fnote: true }) });
  // THEN the list is open and nothing was forked
  const open = noteBox(t).innerHTML;
  assert.match(open, /Alpine journal 2 · hide/);
  assert.match(open, /aria-expanded="true"/);
  assert.equal((open.match(/class="route-fitem"/g) || []).length, 1);
  assert.match(open, /data-fork="c:c1" data-li="0" data-i="0">Alpine journal<span>2 in all<\/span>/);
  assert.equal(t.state.focusId(), "p1");
  assert.deepEqual(t.history.pushes, []);
  // WHEN the note button is clicked a second time
  t.maphit.dispatch("click", { ...at64(0, 0), target: noteTarget({ fnote: true }) });
  // THEN the list is closed again and nothing was forked
  assert.equal(noteBox(t).innerHTML, NOTE_CLOSED);
  assert.match(noteBox(t).innerHTML, /aria-expanded="false"/);
  assert.ok(!noteBox(t).innerHTML.includes("route-fmore"));
  assert.deepEqual(t.history.pushes, []);
  // WHEN it is opened once more and the list item is clicked and a frame is painted
  t.maphit.dispatch("click", { ...at64(0, 0), target: noteTarget({ fnote: true }) });
  t.maphit.dispatch("click", { ...at64(0, 0), target: noteTarget({ fork: { fork: "c:c1", li: "0", i: "0" } }) });
  assert.deepEqual(laneNames(t), ["Everything", "Alpine journal"]);
  assert.equal(t.state.focusId(), "p1");
  assert.deepEqual(t.history.pushes, ["#/r/c%3Ac1~p1?at=p1"]);
  t.paint();
  // THEN the box holds no list
  assert.ok(!noteBox(t).innerHTML.includes("route-fmore"));
});

test("integration: events inside the note reach no canvas hit, scrub or fork", () => {
  // GIVEN the Snow lane view with a hovered strand photo reported to onHover
  const t = mount(SNOW_P1);
  t.paint();
  t.maphit.dispatch("pointermove", at64(854.03, 737));
  t.paint();
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }]);
  const target = noteTarget();
  // WHEN a pointerdown on the scrub row, a pointermove and a click on the stub all come from inside the note
  t.maphit.dispatch("pointerdown", { ...at64(1000, 662), target });
  t.clock.advance(250);
  assert.equal(t.state.focusId(), "p1");
  assert.deepEqual(t.history.replaces, []);
  t.maphit.dispatch("pointermove", { ...at64(600, 700), target });
  assert.deepEqual(t.hovers.at(-1), null);
  assert.equal(t.maphit.style.cursor, "default");
  t.maphit.dispatch("click", { ...at64(496, 804), target });
  // THEN nothing forked
  assert.deepEqual(t.history.pushes, []);
});

test("integration: pointing at the open list in auto-hide keeps the map open and the list unchanged", () => {
  // GIVEN the root view in auto-hide, entered, painted and its note opened
  const t = mount("/", { auto: true });
  t.maphit.dispatch("pointerenter", at64(600, 700));
  t.paint();
  t.maphit.dispatch("click", { ...at64(0, 0), target: noteTarget({ fnote: true }) });
  assert.match(noteBox(t).innerHTML, /route-fmore/);
  // WHEN the pointer moves over a list item and 280 ms pass
  t.maphit.dispatch("pointermove", { ...at64(600, 700), target: noteTarget() });
  t.clock.advance(280);
  // THEN the map stayed open, nothing was hovered and the list is still there
  assert.deepEqual(t.opens, [true]);
  assert.deepEqual(t.hovers, []);
  assert.equal(t.maphit.style.cursor, "default");
  assert.match(noteBox(t).innerHTML, /route-fmore/);
});

test("integration: the auto-hide close timer closes the open list", () => {
  // GIVEN the root view in auto-hide with the list open
  const t = mount("/", { auto: true });
  t.maphit.dispatch("pointerenter", at64(600, 700));
  t.paint();
  t.maphit.dispatch("click", { ...at64(0, 0), target: noteTarget({ fnote: true }) });
  assert.match(noteBox(t).innerHTML, /route-fmore/);
  // WHEN the pointer leaves and 280 ms pass
  t.maphit.dispatch("pointerleave", at64(600, 700));
  t.clock.advance(280);
  // THEN the map closed and the note is the closed button
  assert.deepEqual(t.opens, [true, false]);
  assert.ok(!noteBox(t).innerHTML.includes("route-fmore"));
  assert.equal(noteBox(t).innerHTML, NOTE_CLOSED);
});

test("integration: draw('structure') closes the list and clears the branch boxes", () => {
  // GIVEN the painted root view with the list open
  const t = mount("/");
  t.paint();
  t.maphit.dispatch("click", { ...at64(0, 0), target: noteTarget({ fnote: true }) });
  assert.match(noteBox(t).innerHTML, /route-fmore/);
  // WHEN draw('structure') runs and (220, 806) is clicked before any paint
  t.view.draw("structure");
  t.maphit.dispatch("click", at64(220, 806));
  // THEN nothing forked, and after the flush the box holds no list
  assert.deepEqual(t.history.pushes, []);
  t.raf.flush();
  assert.ok(!noteBox(t).innerHTML.includes("route-fmore"));
});

test("integration: a dropped fork on a deeper lane forwards its own lane and photo index through the list", () => {
  // GIVEN the Snow lane (lane 2 of 3) on a 700 px wide desk, where the City branch no longer fits the tip row
  const t = mount(SNOW_P1);
  t.win.innerWidth = 700;
  t.paint();
  assert.equal(t.state.lanes.length, 3);
  // WHEN the note is opened
  t.maphit.dispatch("click", { ...at64(0, 0), target: noteTarget({ fnote: true }) });
  // THEN the item carries the deepest lane (2) and the photo index of City's first photo, p6 (5), not 0
  const open = noteBox(t).innerHTML;
  assert.equal(idx("p6"), 5);
  assert.match(open, /data-fork="t:city" data-li="2" data-i="5">City<span>6 in all<\/span>/);
  // WHEN the item is clicked with the attributes the browser would report
  const m = /data-fork="([^"]+)" data-li="(\d+)" data-i="(\d+)"/.exec(open);
  t.maphit.dispatch("click", { ...at64(0, 0), target: noteTarget({ fork: { fork: m[1], li: m[2], i: m[3] } }) });
  // THEN City forks from the Snow lane at p6
  assert.deepEqual(laneNames(t), ["Everything", "Alps", "Snow", "City"]);
  assert.equal(t.state.focusId(), "p6");
  assert.deepEqual(t.history.pushes, ["#/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6"]);
});

test("integration: the lane's fork candidates are computed once per structure change, not on every paint", () => {
  // GIVEN a map view whose data counts photo-key lookups (stubs also look keys up on every paint)
  let lookups = 0;
  const counting = { ...D, keysOfPhoto: (i) => (lookups++, D.keysOfPhoto(i)) };
  const t = mount(SNOW_P1, { make: (o) => createMapView({ ...o, D: counting }) });
  const perPaint = () => {
    const before = lookups;
    t.paint();
    return lookups - before;
  };
  // WHEN three frames are painted on the same lane
  const first = perPaint();
  const second = perPaint();
  const third = perPaint();
  // THEN only the first builds the lane's candidates: later frames do the same, smaller amount of lookups
  assert.equal(second, third);
  assert.ok(first > second, `first paint ${first} builds the candidates, later paints ${second} reuse them`);
  // WHEN the lanes change, the next frame builds the new lane's candidates once
  t.state.fork(2, idx("p6"), "t:city");
  const forked = perPaint();
  const after = perPaint();
  assert.ok(forked > after, `forked paint ${forked} builds, next paint ${after} reuses`);
});

// ---------- magnification wiring (spec Magnification, Click reuse) ----------

const rectsOf = (rec) => rec.filter((r) => r.op === "fillRect").map((r) => r.args);
const hasNear = (rec, args) => rectsOf(rec).some((a) => near(a, args));
const bar1 = [845.38, 763.4, 67.2, 1.5];

test("integration: a hovered strand grows under the pointer, keeps the hover within its reach and rests again after pointerleave", () => {
  // GIVEN fixture F's Snow lane map view at p1 (Alps strand at y 737)
  const t = mount(SNOW_P1);
  t.paint();
  // WHEN the pointer moves onto p1 and a frame is painted
  t.maphit.dispatch("pointermove", at64(854.03, 737));
  const first = t.paint();
  // THEN p1 is reported and drawn grown with its underline
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }]);
  assert.ok(hasNear(first, [845.38, 714.6, 67.2, 44.8]), "grown p1 placeholder");
  assert.ok(hasNear(first, bar1), "grown underline");
  // WHEN the pointer drops to y 760 and a frame is painted
  t.maphit.dispatch("pointermove", at64(854.03, 760));
  const second = t.paint();
  // THEN the hover is kept: nothing new reported, pointer cursor, same underline
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }]);
  assert.equal(t.maphit.style.cursor, "pointer");
  assert.ok(hasNear(second, bar1), "underline kept");
  // WHEN the pointer leaves
  t.maphit.dispatch("pointerleave", at64(854.03, 760));
  const left = t.paint();
  // THEN null is reported and the strand is drawn at rest
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }, null]);
  assert.ok(!hasNear(left, [845.38, 714.6, 67.2, 44.8]), "no grown placeholder");
  assert.ok(!hasNear(left, bar1), "no underline");
  assert.ok(has(left, "fillRect", [764.5, 716, 63, 42]), "rest junction placeholder");
});

test("integration: a click reuses the hit of the last move within 1 px and tests afresh otherwise", () => {
  const names = (t) => t.state.lanes.map((L) => laneName(D, L));
  // GIVEN a pointer move to (838.5, 737) and a frame
  const a = mount(SNOW_P1);
  a.paint();
  a.maphit.dispatch("pointermove", at64(838.5, 737));
  a.paint();
  // WHEN the click lands at (838, 737) THEN it returns to the hovered p1
  a.maphit.dispatch("click", at64(838, 737));
  assert.deepEqual(names(a), ["Everything", "Alps"]);
  assert.equal(a.state.focusId(), "p1");
  assert.deepEqual(a.history.pushes, ["#/r/t%3Aalps~p2?at=p1"]);
  // in contrast a fresh view's click at (838, 737) lands on p2
  const b = mount(SNOW_P1);
  b.paint();
  b.maphit.dispatch("click", at64(838, 737));
  assert.deepEqual(b.history.pushes, ["#/r/t%3Aalps~p2?at=p2"]);
  // a click 2 px away from the move tests afresh
  const c = mount(SNOW_P1);
  c.paint();
  c.maphit.dispatch("pointermove", at64(838.5, 737));
  c.paint();
  c.maphit.dispatch("click", at64(836, 737));
  assert.deepEqual(c.history.pushes, ["#/r/t%3Aalps~p2?at=p2"]);
  // a structure change clears the stored hit
  const d = mount(SNOW_P1);
  d.paint();
  d.maphit.dispatch("pointermove", at64(838.5, 737));
  d.paint();
  d.view.draw("structure");
  d.paint();
  d.maphit.dispatch("click", at64(838, 737));
  assert.deepEqual(d.history.pushes, ["#/r/t%3Aalps~p2?at=p2"]);
  // fresh views at the rest x of p1 and a point right of the grown junction
  const e = mount(SNOW_P1);
  e.paint();
  e.maphit.dispatch("click", at64(883, 737));
  assert.deepEqual(e.history.pushes, ["#/r/t%3Aalps~p2?at=p1"]);
  const f = mount(SNOW_P1);
  f.paint();
  f.maphit.dispatch("click", at64(890, 737));
  assert.deepEqual(f.history.pushes, ["#/r/t%3Aalps~p2?at=p4"]);
});

test("integration: a stub click after a move forks, and only the moved view's hit is reused", () => {
  // GIVEN the Snow lane view, no strand hovered
  const t = mount(SNOW_P1);
  t.paint();
  // WHEN the pointer moves onto the Everything stub's box edge and a click follows 1 px away
  t.maphit.dispatch("pointermove", at64(505, 804));
  t.maphit.dispatch("click", at64(506, 804));
  // THEN the Everything lane forks at p2 with Snow
  assert.deepEqual(laneNames(t), ["Everything", "Snow"]);
  assert.equal(t.state.focusId(), "p2");
  assert.deepEqual(t.history.pushes, ["#/r/t%3Asnow~p2?at=p2"]);
  // a fresh view's click at (506, 804) pushes nothing
  const u = mount(SNOW_P1);
  u.paint();
  u.maphit.dispatch("click", at64(506, 804));
  assert.deepEqual(u.history.pushes, []);
});

test("integration: the stub under a grown junction stays under the pointer and a click on it forks", () => {
  // GIVEN the Snow lane view
  const t = mount(SNOW_P1);
  t.paint();
  // WHEN the pointer hovers the Everything strand at (496, 775.5)
  t.maphit.dispatch("pointermove", at64(496, 775.5));
  const first = t.paint();
  assert.deepEqual(t.hovers, [{ lane: 0, i: idx("p2") }]);
  assert.ok(hasNear(first, [458.8, 750.7, 74.4, 49.6]), "grown Everything junction");
  // WHEN the pointer moves onto the stub below it
  t.maphit.dispatch("pointermove", at64(496, 813));
  const rec = t.paint();
  // THEN the hover is cleared, the cursor stays a pointer and the stub hangs under the grown junction
  assert.deepEqual(t.hovers, [{ lane: 0, i: idx("p2") }, null]);
  assert.equal(t.maphit.style.cursor, "pointer");
  assert.ok(hasNear(rec, [458.8, 750.7, 74.4, 49.6]), "junction still grown");
  const m = rec.findIndex((r) => r.op === "moveTo" && near(r.args, [496, 802.3]));
  assert.ok(m >= 0, "stub starts under the grown junction");
  assert.ok(near(rec[m + 1].args, [496, 813.3]) && rec[m + 1].op === "lineTo", "stub path");
  // AND the click forks Everything with Snow
  t.maphit.dispatch("click", at64(496, 813));
  assert.deepEqual(t.history.pushes, ["#/r/t%3Asnow~p2?at=p2"]);
});

test("integration: a lane change leaves no hovered strand behind", () => {
  // GIVEN the Everything strand hovered and drawn grown
  const t = mount(SNOW_P1);
  t.paint();
  t.maphit.dispatch("pointermove", at64(496, 775.5));
  const grown = t.paint();
  assert.ok(hasNear(grown, [458.8, 750.7, 74.4, 49.6]), "grown Everything junction");
  // WHEN the route returns to the Everything lane and a frame is painted
  t.state.returnTo(1, 1);
  const rec = t.paint();
  // THEN the lanes are Everything -> Alps and the Everything strand is at rest
  assert.deepEqual(laneNames(t), ["Everything", "Alps"]);
  assert.ok(has(rec, "fillRect", [614.5, 749, 63, 42]), "rest junction placeholder at y 770");
  assert.ok(!hasNear(rec, [458.8, 750.7, 74.4, 49.6]), "no grown junction");
  // the only 1.5 px bar is the Everything strand's own solid line (x 196), never a photo underline
  assert.ok(!rectsOf(rec).some((a) => a[3] === 1.5 && a[0] !== 196), "no 1.5 px underline");
});

// ---------- click reuse and hover ownership: boundaries and branches (spec R31, Magnification) ----------

test("integration: the click reuse tolerance is 1 px on each axis, so a click 1.5 px away tests afresh", () => {
  // the Snow stub of the Everything strand hits x 487 to 505 and y up to 813; just outside it hits nothing
  const forked = (t) => t.history.pushes.length === 1 && t.history.pushes[0] === "#/r/t%3Asnow~p2?at=p2";
  const clickAfterMove = (move, click) => {
    const t = mount(SNOW_P1);
    t.paint();
    t.maphit.dispatch("pointermove", at64(...move));
    t.paint();
    t.maphit.dispatch("click", at64(...click));
    return t;
  };
  // GIVEN a move onto the stub's bottom edge (496, 813)
  // WHEN the click lands exactly 1 px below (496, 814), outside the stub, THEN the stored stub hit is reused
  assert.ok(forked(clickAfterMove([496, 813], [496, 814])), "1 px below reuses");
  // WHEN the click lands 1.5 px below THEN it tests afresh, finds nothing and forks nothing
  assert.deepEqual(clickAfterMove([496, 813], [496, 814.5]).history.pushes, [], "1.5 px below tests afresh");
  // WHEN the click lands far below with the same x THEN it tests afresh too
  assert.deepEqual(clickAfterMove([496, 813], [496, 830]).history.pushes, [], "far below tests afresh");
  // GIVEN a move onto the stub's right edge (505, 804)
  // WHEN the click lands 1.5 px to the right (506.5, 804) THEN it tests afresh and forks nothing
  assert.deepEqual(clickAfterMove([505, 804], [506.5, 804]).history.pushes, [], "1.5 px right tests afresh");
  // WHEN it lands exactly 1 px to the right THEN the stored stub hit is reused
  assert.ok(forked(clickAfterMove([505, 804], [506, 804])), "1 px right reuses");
});

test("integration: a click reuses a null hit of the last move instead of testing afresh", () => {
  // GIVEN a move to (506, 804), just right of the Snow stub's box, which hits nothing
  const t = mount(SNOW_P1);
  t.paint();
  t.maphit.dispatch("pointermove", at64(506, 804));
  t.paint();
  assert.deepEqual(t.hovers, [], "nothing hovered");
  // WHEN a click follows at (505, 804), where a fresh test would hit the stub
  t.maphit.dispatch("click", at64(505, 804));
  // THEN the stored null is reused: nothing forks
  assert.deepEqual(laneNames(t), ["Everything", "Alps", "Snow"]);
  assert.deepEqual(t.history.pushes, []);
  // in contrast a fresh view's click at (505, 804) forks the stub
  const u = mount(SNOW_P1);
  u.paint();
  u.maphit.dispatch("click", at64(505, 804));
  assert.deepEqual(u.history.pushes, ["#/r/t%3Asnow~p2?at=p2"]);
});

test("integration: a paint re-hit that finds a new strand grows it, and the click reuses that refreshed hit", () => {
  // GIVEN p1 of the Alps strand hovered at (854.03, 737) and drawn grown
  const t = mount(SNOW_P1);
  t.paint();
  t.maphit.dispatch("pointermove", at64(854.03, 737));
  const first = t.paint();
  assert.ok(hasNear(first, bar1), "Alps grown");
  // WHEN the pointer moves to (462.5, 761), where the grown Alps model hits nothing but the rest model hits Everything
  t.maphit.dispatch("pointermove", at64(462.5, 761));
  assert.deepEqual(t.hovers, [{ lane: 1, i: idx("p1") }, null], "the move itself hit nothing");
  const rec = t.paint();
  // THEN the paint re-hit hovers the Everything photo, and the frame is drawn with that strand grown
  assert.equal(t.hovers.length, 3);
  assert.equal(t.hovers[2].lane, 0);
  assert.ok(hasNear(rec, [461.71, 752.64, 68.57, 45.71]), "grown Everything junction in the same frame");
  assert.ok(hasNear(rec, [461.71, 802.36, 68.57, 1.5]), "Everything underline in the same frame");
  assert.ok(!hasNear(rec, bar1), "Alps strand back at rest");
  // AND a click at the same point lands on that photo rather than on the stale null
  t.maphit.dispatch("click", at64(462.5, 761));
  assert.equal(t.history.pushes.length, 1, "the click returned to the re-hit photo");
  assert.deepEqual(laneNames(t), ["Everything"]);
});

test("integration: a hit that is not a photo or the hovered strand's stub ends the hover", () => {
  const grownAlps = [845.38, 714.6, 67.2, 44.8];
  const hoverAlps = () => {
    const t = mount(SNOW_P1);
    t.paint();
    t.maphit.dispatch("pointermove", at64(854.03, 737));
    assert.ok(hasNear(t.paint(), grownAlps), "Alps grown first");
    return t;
  };
  // WHEN the pointer moves from the hovered Alps photo onto another strand's stub
  const a = hoverAlps();
  a.maphit.dispatch("pointermove", at64(496, 804));
  const rec = a.paint();
  // THEN the Alps strand is drawn at rest and the stub is hovered
  assert.ok(!hasNear(rec, grownAlps), "no grown Alps photo");
  assert.ok(!hasNear(rec, bar1), "no Alps underline");
  assert.ok(has(rec, "fillRect", [764.5, 716, 63, 42]), "rest Alps junction");
  assert.equal(a.maphit.style.cursor, "pointer");
  // WHEN the pointer moves from the hovered Alps photo onto a tick of the main lane
  const b = hoverAlps();
  const M = modelOf(SNOW_P1, [0, 1]);
  const tick = M.ticks[0];
  b.maphit.dispatch("pointermove", at64(tick.x, M.top + 2));
  const rec2 = b.paint();
  // THEN the Alps strand is drawn at rest too
  assert.ok(!hasNear(rec2, grownAlps), "no grown Alps photo after a tick");
  assert.ok(!hasNear(rec2, bar1), "no Alps underline after a tick");
  assert.ok(has(rec2, "fillRect", [764.5, 716, 63, 42]), "rest Alps junction after a tick");
});

test("integration: a scrub drag forgets the stored move hit, so the click that ends it tests afresh", () => {
  // GIVEN a move onto p1 at (838.5, 737) and a frame
  const t = mount(SNOW_P1);
  const M = modelOf(SNOW_P1, [0, 1]);
  t.paint();
  t.maphit.dispatch("pointermove", at64(838.5, 737));
  t.paint();
  // WHEN a scrub starts in the tip row, drags along it and ends, and a frame is painted
  t.maphit.dispatch("pointerdown", at64(M.sc.gx0 + 0.5 * M.sc.gw, M.tipY));
  t.maphit.dispatch("pointermove", at64(M.sc.gx0 + 0.55 * M.sc.gw, M.tipY));
  t.win.dispatch("pointerup", at64(M.sc.gx0 + 0.55 * M.sc.gw, M.tipY));
  t.paint();
  const before = t.history.pushes.length;
  // AND a click lands within 1 px of the old move point
  t.maphit.dispatch("click", at64(838, 737));
  // THEN it tests afresh on the painted map (p2 of the Alps strand), not the stale p1
  assert.equal(t.history.pushes.length, before + 1);
  assert.match(t.history.pushes[before], /at=p2$/);
});
