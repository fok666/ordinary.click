// Integration tests for site/route-phone-view.js: createPhone wires the phone layout's DOM part
// over the real route state and the real data, lane, hash, fork, panel, phone and draw modules.
// Fake only the DOM, window, canvas context, clock and image loader.
// Run: node --test tests/test_route_phone_view.js

// Pin the local time zone before any date is built (Node applies a runtime TZ change).
process.env.TZ = "UTC";

import test from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { buildRouteData } from "../site/route-data.js";
import { themeColors } from "../site/route-draw.js";
import { createRouteState } from "../site/route-state.js";
import { phoneColumn } from "../site/route-phone.js";
import { createPhone } from "../site/route-phone-view.js";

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

// 150 untagged photos.
const fixtureBig = (n = 150) => Array.from({ length: n }, (_, n) => api(n + 1, "u" + (n + 1)));

const ALPS = "/r/t%3Aalps~p2?at=p2";
const SNOW = "/r/t%3Aalps~p2/t%3Asnow~p2?at=p2";
const ROOT_P4 = "/?at=p4";
const DEEP = "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6";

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
const lightColors = () => themeColors((n) => LIGHT_TOKENS[n] ?? "");
const darkColors = () => themeColors((n) => DARK_TOKENS[n] ?? "");

// ---------- test-local fakes ----------

function makeCtx() {
  const rec = [];
  const stack = [];
  const ctx = { fillStyle: "#000000", strokeStyle: "#000000", globalAlpha: 1, lineWidth: 1, shadowBlur: 0 };
  const snap = () => ({ fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, globalAlpha: ctx.globalAlpha });
  ctx.save = () => stack.push(snap());
  ctx.restore = () => Object.assign(ctx, stack.pop() || {});
  for (const op of ["fillRect", "strokeRect", "drawImage", "beginPath", "arc", "fill", "stroke", "setTransform", "clearRect"])
    ctx[op] = (...args) => rec.push({ op, args, state: snap() });
  for (const op of ["closePath", "moveTo", "lineTo", "rect", "clip", "translate", "scale", "setLineDash"]) ctx[op] = () => {};
  ctx.rec = rec;
  return ctx;
}

function makeEl(id) {
  const listeners = new Map();
  let html = "";
  const el = {
    id,
    writes: [],
    inserts: [],
    listenerOpts: [],
    textContent: "",
    style: {},
    dataset: {},
    clientWidth: 0,
    clientHeight: 0,
    width: 0,
    height: 0,
    rect: { left: 0, top: 0, width: 0, height: 0 },
    getBoundingClientRect() {
      return this.rect;
    },
    getContext() {
      if (!this.ctx) this.ctx = makeCtx();
      return this.ctx;
    },
    insertAdjacentHTML(pos, h) {
      this.inserts.push([pos, h]);
      html += h;
    },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
      el.listenerOpts.push([type, opts]);
    },
    removeEventListener(type, fn) {
      const a = listeners.get(type) || [];
      const n = a.indexOf(fn);
      if (n >= 0) a.splice(n, 1);
    },
    dispatch(type, ev) {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    count: (type) => (listeners.get(type) || []).length,
  };
  Object.defineProperty(el, "innerHTML", {
    get: () => html,
    set: (v) => {
      html = String(v);
      el.writes.push(html);
    },
  });
  return el;
}

// #route-pcv exists only while the strip markup carries it (the strip is empty at the root).
function makeDoc() {
  const els = new Map();
  const raw = (id) => {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  };
  return {
    raw,
    getElementById(id) {
      if (id === "route-pcv" && !raw("route-pstrip").innerHTML.includes('id="route-pcv"')) return null;
      return raw(id);
    },
  };
}

function makeWin() {
  return Object.assign(makeEl("window"), {
    innerWidth: 375,
    innerHeight: 812,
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

// Real route state with onChange wired to phone.render, over fake browser parts.
function setup({ photos = fixtureF(), catalog = CATALOG, hash = "/", top = 0, colors = lightColors() } = {}) {
  const D = buildRouteData(photos, catalog);
  const doc = makeDoc();
  const win = makeWin();
  const clock = makeClock();
  const location = { hash: "#" + hash };
  const history = makeHistory(location);
  const loadImage = makeLoader();
  const storage = { getItem: () => null, setItem() {} };
  const el = (id) => doc.raw(id);
  el("route-pbox").rect = { left: 0, top, width: 339, height: 0 };
  let phone = null;
  const state = createRouteState({
    D,
    hash,
    history,
    location,
    clock,
    storage,
    onChange: (reason) => phone && phone.render(reason),
  });
  phone = createPhone({ doc, win, D, state, env: { clock, loadImage }, colors });
  const lane = () => state.lanes[state.lanes.length - 1];
  return {
    D, doc, win, clock, history, loadImage, state, phone, el, lane,
    idx: (id) => D.idx.get(id),
    hint: () => el("route-hint").textContent,
    pbox: el("route-pbox"),
    plead: el("route-plead"),
    pstrip: el("route-pstrip"),
    psheet: el("route-psheet"),
    ids: () => state.lanes.map((L) => L.path.join("/")),
    focusId: () => state.focusId(),
  };
}

const click = (map, extra = {}) => ({
  target: { closest: (sel) => (sel in map ? map[sel] : null) },
  preventDefault() {},
  ...extra,
});

// The last innerHTML write; fails as an assertion (not a crash) when the element was never written.
const written = (el) => {
  assert.ok(el.writes.length > 0, el.id + " was never written");
  return el.writes[el.writes.length - 1];
};

const text = (html) => String(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const heights = (html) => [...html.matchAll(/height:(\d+)px/g)].map((m) => Number(m[1]));
const figureKs = (html) => [...html.matchAll(/<figure class="pv" data-k="(\d+)"/g)].map((m) => Number(m[1]));
const forkChips = (html) => [...html.matchAll(/data-fork="([^"]*)"/g)].map((m) => m[1]);
const retChips = (html) => [...html.matchAll(/<button[^>]*data-ret="\d+"[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]));

const near = (a, b, tol = 0.01) => a.length === b.length && a.every((v, n) => Math.abs(v - b[n]) <= tol);
const rects = (ctx, args, style) =>
  ctx.rec.filter((r) => r.op === "fillRect" && near(r.args, args) && (!style || r.state.fillStyle === style));

// ---------- tests ----------

test("render('structure') at the root writes the column, the lead, an empty strip and the hint, then scrolls to the top", () => {
  const t = setup();
  t.phone.render("structure");
  assert.ok(written(t.pbox).startsWith('<figure class="pv" data-k="0">'));
  assert.ok(heights(t.pbox.innerHTML).length > 0);
  assert.ok(heights(t.pbox.innerHTML).every((h) => h === 226));
  assert.ok(t.pbox.innerHTML.includes('<figcaption class="pc">Hut at dawn</figcaption>'));
  assert.ok(written(t.plead).startsWith('<section class="lead ph">'));
  assert.equal(written(t.pstrip), "");
  assert.equal(t.hint(), "Everything · 1 of 6");
  assert.deepEqual(t.win.scrolls, [{ top: 0, behavior: "instant" }]);
});

test("render('structure') on the Snow lane writes the divider, the strip, the sheet and the hint, then scrolls to the focus line", () => {
  const t = setup({ hash: SNOW, top: 400 });
  t.phone.render("structure");
  const box = written(t.pbox);
  assert.ok(box.indexOf("Snow in Alps") >= 0);
  assert.ok(box.indexOf("Snow in Alps") < box.indexOf('data-k="0"'));
  assert.ok(heights(box).length > 0);
  assert.ok(heights(box).every((h) => h === 226));
  const strip = written(t.pstrip);
  assert.ok(text(strip).includes("Parent · tap to return"));
  assert.ok(text(strip).includes("Alps · 3"));
  assert.ok(strip.includes('<button type="button" class="pmore">1 earlier</button>'));
  const sheet = written(t.psheet);
  assert.ok(text(sheet).includes("No. 1 / 5"));
  assert.ok(text(sheet).includes("Nothing further to open from this photo."));
  assert.equal(t.hint(), "Snow · 1 of 5");
  assert.deepEqual(t.win.scrolls, [{ top: 126, behavior: "instant" }]); // Math.ceil(400 + 34 - 308.56)
});

test("a tap on a photo sets the focus and scrolls once, instantly; the scroll event after the lock keeps the focus", () => {
  const t = setup({ hash: ALPS, top: 264 });
  t.phone.render("structure");
  t.clock.advance(300);
  t.win.scrolls.length = 0;
  t.pbox.dispatch("click", click({ "figure[data-k]": { dataset: { k: "1" } } }));
  assert.deepEqual(t.win.scrolls, [{ top: 242, behavior: "instant" }]);
  assert.equal(t.hint(), "Alps · 2 of 3");
  t.win.scrollY = 242;
  t.clock.advance(300);
  t.win.dispatch("scroll", {});
  assert.equal(t.hint(), "Alps · 2 of 3");
  assert.equal(t.win.scrolls.length, 1);
});

test("scroll events are ignored for 250 ms after a tap and then set the focus from the focus line", () => {
  const t = setup({ hash: ALPS, top: 264 });
  t.phone.render("structure");
  t.clock.advance(300);
  t.pbox.dispatch("click", click({ "figure[data-k]": { dataset: { k: "1" } } }));
  t.clock.advance(100);
  t.win.scrollY = 2000;
  t.win.dispatch("scroll", {});
  assert.equal(t.hint(), "Alps · 2 of 3");
  t.clock.advance(200);
  t.win.dispatch("scroll", {});
  assert.equal(t.hint(), "Everything · 6 of 6"); // line 2000 + 308.56 - 264 = 2044.56 >= py 1464
  t.clock.advance(250);
  assert.equal(t.history.replaces.at(-1), "#/r/t%3Aalps~p2?at=p6");
});

test("a tap on the strip canvas returns to the parent lane at the nearest strip photo", () => {
  const t = setup({ hash: SNOW });
  t.el("route-pcv").rect = { left: 18, top: 0, width: 339, height: 76 };
  t.phone.render("structure");
  t.pstrip.dispatch("click", click({ "#route-pcv": t.el("route-pcv") }, { clientX: 18 + 240.27 })); // p4's centre in stripRow(D, lanes, 339)
  assert.deepEqual(t.ids(), ["", "t:alps"]);
  assert.equal(t.lane().focus, 2);
  assert.equal(t.focusId(), "p4");
  assert.equal(t.hint(), "Alps · 3 of 3");
});

test("'.pmore' reveals the earlier chips and a chip returns to its lane at its last focus", () => {
  const t = setup({ hash: DEEP });
  t.phone.render("structure");
  const stripBefore = t.pstrip.innerHTML;
  const chipsBefore = retChips(t.psheet.innerHTML);
  t.pstrip.dispatch("click", click({ ".pmore": { dataset: {} } }));
  assert.deepEqual(retChips(t.psheet.innerHTML), ["Alps 3", "Everything 6"]);
  assert.ok(t.pstrip.innerHTML.includes('class="pmore">2 earlier</button>'));
  assert.ok(stripBefore.includes('<button type="button" class="pmore">2 earlier</button>'));
  assert.deepEqual(chipsBefore, []);
  t.psheet.dispatch("click", click({ "[data-ret]": { dataset: { ret: "1" } } }));
  assert.deepEqual(t.ids(), ["", "t:alps"]);
  assert.equal(t.lane().focus, 0);
  assert.equal(t.focusId(), "p2");
  assert.equal(t.hint(), "Alps · 1 of 3");
});

test("a chip returns to the lane at its last focus, not at its first photo", () => {
  // In DEEP the Everything lane was left at p2 (k 1) and the Snow lane at p6 (k 2).
  const t = setup({ hash: DEEP });
  t.phone.render("structure");
  t.pstrip.dispatch("click", click({ ".pmore": { dataset: {} } }));
  t.psheet.dispatch("click", click({ "[data-ret]": { dataset: { ret: "0" } } }));
  assert.deepEqual(t.ids(), [""]);
  assert.equal(t.lane().focus, 1);
  assert.equal(t.focusId(), "p2");
  const u = setup({ hash: DEEP });
  u.phone.render("structure");
  u.pstrip.dispatch("click", click({ ".pmore": { dataset: {} } }));
  u.psheet.dispatch("click", click({ "[data-ret]": { dataset: { ret: "2" } } }));
  assert.deepEqual(u.ids(), ["", "t:alps", "t:alps/t:snow"]);
  assert.equal(u.lane().focus, 2);
  assert.equal(u.focusId(), "p6");
});

test("a fork chip in the sheet forks from that photo and scrolls once, instantly", () => {
  const t = setup({ hash: ALPS });
  t.phone.render("structure");
  t.win.scrolls.length = 0;
  t.psheet.dispatch("click", click({ "[data-fork]": { dataset: { fork: "t:snow", li: "1", i: String(t.idx("p2")) } } }));
  assert.deepEqual(t.ids(), ["", "t:alps", "t:alps/t:snow"]);
  assert.equal(t.win.scrolls.length, 1);
  assert.equal(t.win.scrolls[0].behavior, "instant");
});

test("'+N more' shows every fork, and a fork resets the sheet to six chips plus the rest", () => {
  const t = setup({ photos: fixtureM(), catalog: null });
  t.phone.render("structure");
  const sheetBefore = t.psheet.innerHTML;
  t.psheet.dispatch("click", click({ "[data-more]": { dataset: { more: "1" } } }));
  assert.equal(forkChips(t.psheet.innerHTML).length, 8);
  assert.ok(!t.psheet.innerHTML.includes("chip more"));
  assert.equal(t.focusId(), "x1");
  assert.equal(forkChips(sheetBefore).length, 6);
  assert.ok(text(sheetBefore).includes("+2 more"));
  t.psheet.dispatch("click", click({ "[data-fork]": { dataset: { fork: "t:t1", li: "0", i: String(t.idx("x1")) } } }));
  assert.deepEqual(t.ids(), ["", "t:t1"]);
  assert.equal(t.lane().focus, 0);
  assert.equal(t.focusId(), "x1");
  const sheet = t.psheet.innerHTML;
  assert.deepEqual(forkChips(sheet), ["t:t2", "t:t3", "t:t4", "t:t5", "t:t6", "t:t7"]);
  assert.ok(sheet.endsWith('<button type="button" class="chip more" data-more="1">+1 more</button></div>'));
});

test("the strip canvas is sized for the device pixel ratio and drawn with the light placeholder and ink", () => {
  const t = setup({ hash: SNOW });
  t.phone.render("structure");
  const canvas = t.el("route-pcv");
  assert.equal(canvas.width, 678);
  assert.equal(canvas.height, 152);
  const ctx = canvas.getContext();
  const first = (op, args) => ctx.rec.findIndex((r) => r.op === op && isDeepStrictEqual(r.args, args));
  assert.ok(first("setTransform", [2, 0, 0, 2, 0, 0]) >= 0);
  assert.ok(first("clearRect", [0, 0, 339, 76]) >= 0);
  assert.ok(first("setTransform", [2, 0, 0, 2, 0, 0]) < first("clearRect", [0, 0, 339, 76]));
  const L = lightColors();
  const photo = rects(ctx, [44.61, 10, 84, 56], L.placeholder);
  assert.ok(photo.length > 0);
  const tick = rects(ctx, [86.11, 2, 1, 6], L.ink);
  assert.ok(tick.length > 0);
  assert.ok(ctx.rec.indexOf(photo[0]) > first("clearRect", [0, 0, 339, 76]));
  assert.ok(t.loadImage.calls.length > 0);
});

test("a width change within the phone re-lays out the column and scrolls once, instantly", () => {
  const t = setup({ hash: ALPS, top: 264 });
  t.phone.render("structure");
  t.state.setFocus(1);
  t.clock.advance(300);
  t.win.scrolls.length = 0;
  const before = t.pbox.writes.length;
  t.win.innerWidth = 390;
  t.phone.render("resize");
  assert.ok(t.pbox.writes.length > before);
  const box = written(t.pbox);
  assert.ok(heights(box).length > 0);
  assert.ok(heights(box).every((h) => h === 236)); // 354 / 1.5
  assert.equal(t.win.scrolls.length, 1);
  assert.equal(t.win.scrolls[0].behavior, "instant");
  assert.equal(t.win.scrolls[0].top, Math.ceil(264 + 296 - 308.56)); // py[1] = 236 + 60 at width 390
});

test("onRestore hides the earlier chips again while the strip keeps its button", () => {
  const t = setup({ hash: DEEP });
  t.phone.render("structure");
  t.pstrip.dispatch("click", click({ ".pmore": { dataset: {} } }));
  const shown = retChips(t.psheet.innerHTML);
  t.phone.onRestore();
  t.state.restore(DEEP);
  assert.ok(t.pstrip.innerHTML.includes('class="pmore">2 earlier</button>'));
  assert.deepEqual(retChips(t.psheet.innerHTML), []);
  assert.ok(!t.psheet.innerHTML.includes("data-ret"));
  assert.equal(shown.length, 2); // the chips were revealed before onRestore
});

test("destroy removes the five listeners and the lock timer, and later scrolls change nothing", () => {
  const t = setup({ hash: SNOW });
  t.phone.render("structure");
  assert.equal(t.win.count("scroll"), 1);
  assert.deepEqual(t.win.listenerOpts.filter(([type]) => type === "scroll"), [["scroll", { passive: true }]]);
  for (const el of [t.plead, t.pbox, t.pstrip, t.psheet]) assert.equal(el.count("click"), 1);
  assert.ok(t.clock.pending() >= 1);
  const focus = t.focusId();
  const hint = t.hint();
  t.phone.destroy();
  assert.equal(t.win.count("scroll"), 0);
  for (const el of [t.plead, t.pbox, t.pstrip, t.psheet]) assert.equal(el.count("click"), 0);
  assert.equal(t.clock.pending(), 0);
  t.clock.advance(300);
  t.win.scrollY = 3000;
  t.win.dispatch("scroll", {});
  assert.equal(t.focusId(), focus);
  assert.equal(t.hint(), hint);
});

test("setColors redraws the strip with the dark placeholder and ink", () => {
  const t = setup({ hash: SNOW });
  t.phone.render("structure");
  const ctx = t.el("route-pcv").getContext();
  const D = darkColors();
  assert.equal(rects(ctx, [44.61, 10, 84, 56], D.placeholder).length, 0);
  assert.equal(rects(ctx, [86.11, 2, 1, 6], D.ink).length, 0);
  const n = ctx.rec.length;
  t.phone.setColors(D);
  const fresh = ctx.rec.slice(n);
  assert.ok(fresh.some((r) => r.op === "fillRect" && near(r.args, [44.61, 10, 84, 56]) && r.state.fillStyle === "#322e28"));
  assert.ok(fresh.some((r) => r.op === "fillRect" && near(r.args, [86.11, 2, 1, 6]) && r.state.fillStyle === "#ece7df"));
});

test("a long column renders 80 photos and a scroll past the window extends it by one insert", () => {
  const t = setup({ photos: fixtureBig(), catalog: null });
  t.phone.render("structure");
  assert.deepEqual(figureKs(written(t.pbox)), Array.from({ length: 80 }, (_, k) => k));
  assert.equal(t.pbox.inserts.length, 0);
  t.clock.advance(300);
  const col = phoneColumn(t.D, t.state.lanes[0], 375);
  t.win.scrollY = col.py[50] + 10 - Math.round(0.38 * 812 * 100) / 100; // focus line lands 10 px into photo k 50
  t.win.dispatch("scroll", {});
  assert.equal(t.lane().focus, 50);
  assert.equal(t.pbox.inserts.length, 1);
  assert.equal(t.pbox.inserts[0][0], "beforeend");
  assert.deepEqual(figureKs(t.pbox.inserts[0][1]), Array.from({ length: 70 }, (_, k) => k + 80));
});

test("a 'Start from' button in the lead forks from the root lane and scrolls once, instantly", () => {
  const t = setup();
  t.phone.render("structure");
  t.win.scrolls.length = 0;
  t.plead.dispatch("click", click({ "[data-fork]": { dataset: { fork: "t:city", li: "0", i: "" } } }));
  assert.deepEqual(t.ids(), ["", "t:city"]);
  assert.equal(t.lane().focus, 0);
  assert.equal(t.focusId(), "p5");
  assert.equal(t.hint(), "City · 1 of 2");
  assert.equal(t.win.scrolls.length, 1);
  assert.equal(t.win.scrolls[0].behavior, "instant");
});

// ---------- details pinned beyond the behaviors ----------

test("a new Route scroll replaces the running lock: scroll events stay ignored for 250 ms after the latest tap", () => {
  const t = setup({ hash: ALPS, top: 264 });
  t.phone.render("structure");
  t.clock.advance(300);
  t.pbox.dispatch("click", click({ "figure[data-k]": { dataset: { k: "1" } } }));
  t.clock.advance(200);
  t.pbox.dispatch("click", click({ "figure[data-k]": { dataset: { k: "2" } } }));
  t.clock.advance(100); // 300 ms after the first tap, 100 ms after the second
  t.win.scrollY = 2000;
  t.win.dispatch("scroll", {});
  assert.equal(t.hint(), "Alps · 3 of 3");
  t.clock.advance(150);
  t.win.dispatch("scroll", {});
  assert.equal(t.hint(), "Everything · 6 of 6");
});

test("a tap on the first photo of the root lane scrolls to the very top", () => {
  const t = setup({ top: 400 });
  t.phone.render("structure");
  t.clock.advance(300);
  t.win.scrolls.length = 0;
  t.pbox.dispatch("click", click({ "figure[data-k]": { dataset: { k: "0" } } }));
  assert.deepEqual(t.win.scrolls, [{ top: 0, behavior: "instant" }]);
});

test("a strip image that finishes loading redraws the strip", () => {
  const t = setup({ hash: SNOW });
  t.phone.render("structure");
  const ctx = t.el("route-pcv").getContext();
  const n = ctx.rec.length;
  assert.ok(t.loadImage.calls.length > 0);
  t.loadImage.calls[0].onload();
  assert.ok(ctx.rec.slice(n).some((r) => r.op === "clearRect" && isDeepStrictEqual(r.args, [0, 0, 339, 76])));
});

test("the lead title follows the focus past the join", () => {
  const t = setup({ hash: ALPS, top: 264 });
  t.phone.render("structure");
  assert.ok(text(written(t.plead)).startsWith("Alps"));
  t.clock.advance(300);
  t.state.setFocus(3); // Alps has three photographs; k 3 is the first photo flowing on
  assert.ok(text(written(t.plead)).startsWith("Everything"));
  assert.ok(!text(written(t.plead)).startsWith("Alps"));
});

// ---------- review-panel pins ----------

// The focus line is measured from the column's page offset (pTop = rect.top + scrollY), not from the page top.
test("the scroll focus line is taken relative to the column's top: the photo flips exactly where line - pTop crosses py", () => {
  const t = setup({ hash: ALPS, top: 264 }); // py = [0, 286, 572, ...]; line = scrollY + 308.56 - 264
  t.phone.render("structure");
  t.clock.advance(300);
  t.win.scrollY = 240; // line 284.56 < 286
  t.win.dispatch("scroll", {});
  assert.equal(t.lane().focus, 0);
  assert.equal(t.hint(), "Alps · 1 of 3");
  t.win.scrollY = 242; // line 286.56 >= 286
  t.win.dispatch("scroll", {});
  assert.equal(t.lane().focus, 1);
  assert.equal(t.hint(), "Alps · 2 of 3");
});

test("a re-render while the page is scrolled adds scrollY to the column's top before the focus-line scroll", () => {
  const t = setup({ hash: ALPS, top: 264 });
  t.phone.render("structure");
  t.state.setFocus(1);
  t.clock.advance(300);
  t.win.scrolls.length = 0;
  t.win.scrollY = 100; // the fake rect keeps top 264, so pTop = 364
  t.phone.render("resize");
  assert.deepEqual(t.win.scrolls, [{ top: Math.ceil(364 + 286 - 308.56), behavior: "instant" }]); // 342
});

// rootFirst is only the root lane's first photo (k 0).
test("a root-lane render at a later photo and a tap on a later photo scroll to the focus line, not to the top", () => {
  const t = setup({ hash: ROOT_P4, top: 400 }); // root py = [0, 286, 572, 858, 1144, 1430]
  t.phone.render("structure");
  assert.equal(t.lane().focus, 3);
  assert.deepEqual(t.win.scrolls, [{ top: Math.ceil(400 + 858 - 308.56), behavior: "instant" }]); // 950
  t.clock.advance(300);
  t.win.scrolls.length = 0;
  t.pbox.dispatch("click", click({ "figure[data-k]": { dataset: { k: "4" } } }));
  assert.deepEqual(t.win.scrolls, [{ top: Math.ceil(400 + 1144 - 308.56), behavior: "instant" }]); // 1236
});

// The rendering window: FIRST photos from the focus, AHEAD triggers an extension of EXTEND from the scroll focus.
test("a render with the focus deep in a long lane writes every photo up to focus + 80, capped at the total", () => {
  const t = setup({ photos: fixtureBig(), catalog: null, hash: "/?at=u101" });
  t.phone.render("structure");
  assert.equal(t.lane().focus, 100);
  assert.deepEqual(figureKs(written(t.pbox)), Array.from({ length: 150 }, (_, k) => k)); // min(150, 100 + 80)
  const u = setup({ photos: fixtureBig(300), catalog: null, hash: "/?at=u101" });
  u.phone.render("structure");
  assert.deepEqual(figureKs(written(u.pbox)), Array.from({ length: 180 }, (_, k) => k)); // 100 + 80
});

test("the column extends only when the focus is within 40 photos of the end, and then by 120 past the focus", () => {
  const t = setup({ photos: fixtureBig(300), catalog: null });
  t.phone.render("structure"); // k 0..79 written
  t.clock.advance(300);
  const col = phoneColumn(t.D, t.state.lanes[0], 375);
  const lineOn = (k) => (t.win.scrollY = col.py[k] + 10 - Math.round(0.38 * 812 * 100) / 100);
  lineOn(40); // 40 + 40 = 80 = rendered: still covered
  t.win.dispatch("scroll", {});
  assert.equal(t.lane().focus, 40);
  assert.equal(t.pbox.inserts.length, 0);
  lineOn(41); // 41 + 40 = 81 > 80
  t.win.dispatch("scroll", {});
  assert.equal(t.lane().focus, 41);
  assert.equal(t.pbox.inserts.length, 1);
  assert.deepEqual(figureKs(t.pbox.inserts[0][1]), Array.from({ length: 81 }, (_, k) => k + 80)); // rendered = 41 + 120 = 161 (exclusive)
});

// The strip's image adapter.
test("the strip asks the loader for each thumbnail once, however often it redraws", () => {
  const t = setup({ hash: SNOW });
  t.phone.render("structure");
  const urls = t.loadImage.calls.map((c) => c.url);
  assert.ok(urls.length > 0);
  assert.ok(urls.includes("/thumbs/p2.jpg"));
  assert.ok(urls.every((u) => u.startsWith("/thumbs/"))); // strip photos are far under 160 px high
  assert.equal(new Set(urls).size, urls.length);
  t.phone.setColors(darkColors());
  t.phone.setColors(lightColors());
  t.phone.render("resize");
  assert.deepEqual(t.loadImage.calls.map((c) => c.url), urls);
});

// A canvas whose left edge is not at 0: only the corrected x finds the right photo.
test("the strip tap subtracts the canvas's left edge from clientX", () => {
  const t = setup({ hash: SNOW });
  t.el("route-pcv").rect = { left: 60, top: 0, width: 339, height: 76 };
  t.phone.render("structure");
  // x 240.27 is p4 (k 2); the raw clientX 300.27 would be nearest to k 3 (x 287.0).
  t.pstrip.dispatch("click", click({ "#route-pcv": t.el("route-pcv") }, { clientX: 60 + 240.27 }));
  assert.deepEqual(t.ids(), ["", "t:alps"]);
  assert.equal(t.lane().focus, 2);
  assert.equal(t.focusId(), "p4");
});
