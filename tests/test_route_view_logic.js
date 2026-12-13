// Integration tests for Route's view logic (slice 2): route-geometry, route-hit, route-draw and
// route-panel wired to the real route-state, and test.sh naming the suites.
// Run: node --test tests/test_route_view_logic.js

process.env.TZ = "UTC";

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildRouteData } from "../site/route-data.js";
import { createRouteState } from "../site/route-state.js";
import { mapModel } from "../site/route-geometry.js";
import { hitTest, panelTarget, returnTarget } from "../site/route-hit.js";
import { themeColors, drawMap } from "../site/route-draw.js";
import { panelHtml, titleHtml } from "../site/route-panel.js";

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

const DARK_TOKENS = {
  "--bg": " #171512",
  "--fg": " #ece7df",
  "--muted": " #a39c92",
  "--border": " #322e28",
  "--border-strong": " #423d36",
  "--serif": " Georgia, serif",
};
const C = themeColors((name) => (DARK_TOKENS[name] ?? "").trim());
const INK = "#ece7df";

// Recording fake 2D context: properties, a save/restore stack and a deterministic measureText.
function makeCtx(font = "10px serif") {
  const rec = [];
  const stack = [];
  let dash = [];
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    globalAlpha: 1,
    lineWidth: 1,
    font,
    shadowColor: "rgba(0, 0, 0, 0)",
    shadowBlur: 0,
    shadowOffsetY: 0,
  };
  const snap = () => ({
    fillStyle: ctx.fillStyle,
    strokeStyle: ctx.strokeStyle,
    globalAlpha: ctx.globalAlpha,
    lineWidth: ctx.lineWidth,
    font: ctx.font,
    shadowColor: ctx.shadowColor,
    shadowBlur: ctx.shadowBlur,
    shadowOffsetY: ctx.shadowOffsetY,
    dash: [...dash],
  });
  const restoreFrom = (s) => {
    const { dash: d, ...props } = s;
    Object.assign(ctx, props);
    dash = [...d];
  };
  ctx.save = () => stack.push(snap());
  ctx.restore = () => {
    const s = stack.pop();
    if (s) restoreFrom(s);
  };
  ctx.setLineDash = (d) => {
    dash = [...d];
    rec.push({ op: "setLineDash", args: [[...d]], state: snap() });
  };
  for (const op of ["fillRect", "strokeRect", "fillText", "drawImage", "beginPath", "moveTo", "lineTo", "bezierCurveTo", "arc", "fill", "stroke"]) {
    ctx[op] = (...args) => rec.push({ op, args, state: snap() });
  }
  for (const op of ["clearRect", "closePath", "rect", "clip", "translate", "scale", "setTransform"]) ctx[op] = () => {};
  ctx.measureText = (t) => {
    const m = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
    return { width: String(t).length * (m ? Number(m[1]) : 10) * 0.6 };
  };
  ctx.rec = rec;
  return ctx;
}

// Manual timer queue; no real timers.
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
    clearTimeout: (id) => void timers.delete(id),
    timers,
  };
}

// Recording history whose calls also set location.hash, like the browser.
function makeHistory(location) {
  const push = [];
  const replace = [];
  return {
    push,
    replace,
    history: {
      pushState(s, t, url) {
        push.push([s, t, url]);
        location.hash = url;
      },
      replaceState(s, t, url) {
        replace.push([s, t, url]);
        location.hash = url;
      },
    },
  };
}

function makeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k) };
}

function wire(hash) {
  const D = buildRouteData(F, CATALOG);
  const location = { hash: "#" + hash };
  const h = makeHistory(location);
  const state = createRouteState({ D, hash, history: h.history, location, clock: makeClock(), storage: makeStorage(), onChange: () => {} });
  return { D, state, push: h.push, replace: h.replace };
}

const model = (D, state, open) =>
  mapModel({ D, lanes: state.lanes, visible: state.visibleStrands(), open, vw: 1440, vh: 900 });

test("1. test.sh runs the route view suites in its node --test command", () => {
  const sh = readFileSync(new URL("../test.sh", import.meta.url), "utf8");
  const cmd = sh.replace(/\\\n/g, " ").split("\n").find((l) => l.includes("node --test"));
  assert.ok(cmd, "node --test command present");
  for (const f of [
    "test_route_geometry", "test_route_hit", "test_route_draw", "test_route_panel", "test_route_view_logic",
    "test_route_core", "test_route_state",
  ]) {
    assert.ok(cmd.includes(`tests/${f}.js`), `${f}.js is named`);
  }
});

test("2. hovering a fold marker drives panel, drawing and the return through real route-state", () => {
  const hash = "/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6";
  const { D, state, push } = wire(hash);
  assert.deepEqual(state.visibleStrands(), [0, 2]);
  const M = model(D, state, !state.autoHide);

  const hit = hitTest(M, 534, 766);
  assert.ok(hit);
  assert.equal(hit.kind, "marker");
  assert.equal(hit.lane, 1);

  const html = panelHtml(D, state.lanes, panelTarget(hit));
  assert.ok(html.includes("No. 1 / 3"), html);
  assert.ok(html.includes('<div class="pin">in Alps</div>'), html);

  const ctx = makeCtx();
  drawMap(ctx, M, C, { hover: hit, img: () => null });
  const arc = ctx.rec.findIndex((r) => r.op === "arc" && r.args[0] === 533.5 && r.args[1] === 767 && r.args[2] === 2.6);
  assert.ok(arc >= 0, "marker arc drawn");
  const stroke = ctx.rec.slice(arc).find((r) => r.op === "stroke");
  assert.ok(stroke);
  assert.equal(stroke.state.strokeStyle, INK);

  const r = returnTarget(state.lanes, hit);
  assert.ok(r);
  state.returnTo(r.lane, r.k);
  assert.deepEqual(state.lanes.map((l) => l.path), [[], ["t:alps"]]);
  assert.equal(state.focusId(), "p2");
  assert.equal(push.length, 1);
  assert.equal(push[0][2], "#/r/t%3Aalps~p2?at=p2");
});

test("3. a deep link whose focus is outside a lane starts with that strand hidden, and the view agrees", () => {
  const { D, state } = wire("/r/t%3Aalps~p2/t%3Asnow~p2?at=p3");
  assert.deepEqual(state.visibleStrands(), [0]);
  const M = model(D, state, true);
  assert.equal(M.strands.length, 1);
  assert.equal(M.strands[0].q, 0);
  assert.equal(M.markers.length, 1);
  assert.equal(M.markers[0].x, 514);
  assert.equal(M.markers[0].y, 741);

  const ctx = makeCtx();
  drawMap(ctx, M, C, { hover: null, img: () => null });
  const curve = ctx.rec.find((r) => r.op === "bezierCurveTo" && r.args.join() === "496,741,496,741,496,724");
  assert.ok(curve, "step curve drawn");
  assert.deepEqual(curve.state.dash, [2, 3]);
  const cont = ctx.rec.find((r) => r.op === "fillRect" && r.args.join() === "496,775,600,1");
  assert.ok(cont, "continuation drawn");
  assert.equal(cont.state.fillStyle, "rgba(236, 231, 223, 0.2)");

  const html = titleHtml(D, state.lanes[2], state.hiddenCount());
  assert.ok(html.includes("5 photographs · 1 fork out of view"), html);
});
