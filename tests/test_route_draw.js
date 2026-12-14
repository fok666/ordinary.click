// Unit tests for site/route-draw.js: Route's theme colours and canvas drawing of the route map.
// Run: node --test tests/test_route_draw.js

import test from "node:test";
import assert from "node:assert/strict";

import { buildRouteData } from "../site/route-data.js";
import { restoreLanes } from "../site/route-hash.js";
import { mapModel, hoverModel } from "../site/route-geometry.js";
import { mapCandidates } from "../site/route-forks.js";
import { MONO, alpha, themeColors, fitText, tickLabel, drawMap, drawStrip } from "../site/route-draw.js";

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
const D = buildRouteData(F, { collections: [{ id: "c1", title: "alpine journal" }] });
const DL = buildRouteData(F, { collections: [{ id: "c1", title: "alpine journal of the long winter" }] });
const idx = (id) => D.idx.get(id);

const build = (hash, visible, open = true, data = D) =>
  mapModel({ D: data, lanes: restoreLanes(data, hash), visible, open, vw: 1440, vh: 900 });
const buildM2a = () => build("/r/t%3Aalps~p2/t%3Asnow~p2?at=p1", [0, 1]);
const buildM2z = () => build("/r/t%3Aalps~p2/t%3Asnow~p2?at=p1", [0, 1], false);
const buildM2b = () => build("/r/t%3Aalps~p2/t%3Asnow~p2?at=p3", [0]);
const buildM2c = () => build("/r/t%3Aalps~p2/t%3Asnow~p2?at=p5", [0]);
const buildM3 = () => build("/r/t%3Aalps~p2/t%3Asnow~p2/t%3Acity~p6?at=p6", [0, 2]);
const buildM1 = () => build("/r/t%3Aalps~p2?at=p2", [0]);
// A model with the tip-row fork candidates of its current lane, as the map view attaches them.
const withCands = (hash, visible, open = true) => {
  const lanes = restoreLanes(D, hash);
  const M = mapModel({ D, lanes, visible, open, vw: 1440, vh: 900 });
  M.cands = mapCandidates(D, lanes[M.d]);
  return M;
};
const buildM2aC = () => withCands("/r/t%3Aalps~p2/t%3Asnow~p2?at=p1", [0, 1]);
const buildRootC = () => withCands("/?at=p1", [0]);
const buildML = () => build("/r/c%3Ac1~p1?at=p1", [0], true, DL);

const DARK_TOKENS = {
  "--bg": " #171512",
  "--fg": " #ece7df",
  "--muted": " #a39c92",
  "--border": " #322e28",
  "--border-strong": " #423d36",
  "--serif": " Georgia, serif",
};
const LIGHT_TOKENS = {
  "--bg": "#faf9f7",
  "--fg": "#201d1a",
  "--muted": "#736c64",
  "--border": "#e7e2da",
  "--border-strong": "#d8d2c8",
  "--serif": "Georgia, serif",
};
const reader = (tokens) => (name) => tokens[name] ?? "";
const C = themeColors(reader(DARK_TOKENS));

const WALL = "#171512";
const INK = "#ece7df";
const MUTED = "#a39c92";
const HAIRLINE = "#423d36";
const PLACEHOLDER = "#322e28";
const CONT = "rgba(236, 231, 223, 0.2)";
const TICK_PAST = "rgba(163, 156, 146, 0.45)";
const MONO_10_5 = '10.5px ui-monospace, "SF Mono", Menlo, monospace';
const SERIF_14 = "14px Georgia, serif";
const SERIF_13 = "13px Georgia, serif";
const SERIF_12 = "12px Georgia, serif";
const JOIN_12 = "italic 12px Georgia, serif";
const TAU = Math.PI * 2;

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

// img stubs that record their arguments.
const imgNone = () => {
  const calls = [];
  const fn = (photo, big) => {
    calls.push({ photo, big });
    return null;
  };
  fn.calls = calls;
  return fn;
};
const imgLoaded = () => {
  const calls = [];
  const image = { complete: true, naturalWidth: 1500 };
  const fn = (photo, big) => {
    calls.push({ photo, big });
    return image;
  };
  fn.calls = calls;
  return fn;
};

function draw(M, { hover = null, img = imgNone() } = {}) {
  const ctx = makeCtx();
  const frame = drawMap(ctx, M, C, { hover, img });
  return { rec: ctx.rec, img, ctx, frame };
}

// Arguments within eps for numbers, strictly otherwise. drawImage ignores its image argument.
function argsMatch(r, expected, eps) {
  // drawImage ignores its image argument; arc is matched on (x, y, r), its angles are not part of the key.
  const a = r.op === "drawImage" ? r.args.slice(1, 1 + expected.length) : r.op === "arc" ? r.args.slice(0, expected.length) : r.args;
  if (a.length !== expected.length) return false;
  return expected.every((e, i) => (typeof e === "number" ? typeof a[i] === "number" && Math.abs(a[i] - e) <= eps : a[i] === e));
}
const findAll = (rec, op, args, eps = 0.01) => rec.filter((r) => r.op === op && argsMatch(r, args, eps));
const find = (rec, op, args, eps = 0.01) => rec.find((r) => r.op === op && argsMatch(r, args, eps));
const indexOf = (rec, op, args, eps = 0.01) => rec.findIndex((r) => r.op === op && argsMatch(r, args, eps));
const after = (rec, from, op) => rec.slice(from + 1).find((r) => r.op === op);

// The record found, asserted present first so a missing draw fails as an assertion.
function must(rec, op, args, what, eps = 0.01) {
  const r = find(rec, op, args, eps);
  assert.ok(r, `${what}: expected ${op}(${args.join(", ")}) to be drawn`);
  return r;
}

// A marker or dot: the arc and the fill/stroke record that follows it.
function mustArc(rec, x, y, radius, what) {
  const i = indexOf(rec, "arc", [x, y, radius]);
  assert.ok(i >= 0, `${what}: expected arc(${x}, ${y}, ${radius}) to be drawn`);
  return { i, fill: after(rec, i, "fill"), stroke: after(rec, i, "stroke") };
}

test("1. themeColors derives the colour set from the tokens, and alpha makes rgba", () => {
  assert.equal(typeof MONO, "string");
  assert.equal(MONO, 'ui-monospace, "SF Mono", Menlo, monospace');

  assert.deepEqual(themeColors(reader(DARK_TOKENS)), {
    wall: "#171512",
    ink: "#ece7df",
    muted: "#a39c92",
    hairline: "#423d36",
    placeholder: "#322e28",
    cont: "rgba(236, 231, 223, 0.2)",
    tickPast: "rgba(163, 156, 146, 0.45)",
    serif: "Georgia, serif",
  });

  const light = themeColors(reader(LIGHT_TOKENS));
  assert.equal(light.cont, "rgba(32, 29, 26, 0.2)");
  assert.equal(light.tickPast, "rgba(115, 108, 100, 0.45)");
  assert.equal(light.placeholder, "#e7e2da");
  assert.equal(light.wall, "#faf9f7");
  assert.equal(light.ink, "#201d1a");
  assert.equal(light.muted, "#736c64");
  assert.equal(light.hairline, "#d8d2c8");

  assert.equal(alpha("#abc", 0.5), "rgba(170, 187, 204, 0.5)");
});

test("2. fitText keeps the whole text, else leading words with an ellipsis, else cuts characters", () => {
  const ctx = makeCtx("14px serif"); // 8.4 px per character
  assert.equal(fitText(ctx, "Snow", 100), "Snow");
  assert.equal(fitText(ctx, "Alpine journal of the long winter", 123.7), "Alpine …");
  assert.equal(fitText(ctx, "Supercalifragilistic", 60), "Superc…");
});

test("3. tickLabel picks the first label that fits, never a count alone, nothing under 40 px", () => {
  const mono = makeCtx("10.5px mono"); // 6.3 px per character
  const snow = { label: "Snow in Alps", n: 1, join: false };
  assert.equal(tickLabel(mono, snow, 120), "Snow in Alps · 1");
  assert.equal(tickLabel(mono, snow, 90), "Snow in Alps");
  assert.equal(tickLabel(mono, snow, 70), "");
  assert.equal(tickLabel(mono, snow, 39), "");
  assert.equal(tickLabel(mono, { label: "Big", n: 1247, join: false }, 120), "Big · 1,247");

  const italic = makeCtx("italic 12px serif"); // 7.2 px per character
  const join = { label: "Back into Everything", n: 0, join: true };
  assert.equal(tickLabel(italic, join, 150), "Back into Everything");
  assert.equal(tickLabel(italic, join, 100), "Everything");
});

test("4. the map draws continuation hairlines, the tip hairline, photo ticks and placeholders from the theme", () => {
  const { rec } = draw(buildM2a());

  const c1 = must(rec, "fillRect", [796, 736.5, 300, 1], "Alps continuation");
  assert.equal(c1.state.fillStyle, CONT);
  const c0 = must(rec, "fillRect", [496, 775, 600, 1], "Everything continuation");
  assert.equal(c0.state.fillStyle, CONT);

  const hair = must(rec, "fillRect", [196, 680, 900, 1], "tip hairline");
  assert.equal(hair.state.fillStyle, HAIRLINE);

  for (const x of [195.5, 375.5, 555.5, 735.5, 915.5]) {
    const tick = must(rec, "fillRect", [x, 678, 1.2, 4], `photo tick at ${x}`);
    assert.equal(tick.state.fillStyle, MUTED, `photo tick at ${x}`);
  }
  const past = must(rec, "fillRect", [1095.5, 678, 1.2, 4], "past photo tick");
  assert.equal(past.state.fillStyle, TICK_PAST);

  const ph = must(rec, "fillRect", [764.5, 716, 63, 42], "Alps junction placeholder");
  assert.equal(ph.state.fillStyle, PLACEHOLDER);
  assert.equal(findAll(rec, "drawImage", [0, 0, 0, 0], Infinity).length, 0, "no image is drawn when none is loaded");
});

test("5. loaded photos are drawn as images with the shadow rule, dots as arcs, smallest first", () => {
  const { rec, img } = draw(buildM2a(), { img: imgLoaded() });

  const line1 = must(rec, "fillRect", [512.4, 736.25, 283.6, 1.5], "Alps strand line");
  assert.equal(line1.state.fillStyle, INK);
  const line0 = must(rec, "fillRect", [196, 774.85, 300, 1.3], "Everything strand line");
  assert.equal(line0.state.fillStyle, INK);

  const dot = mustArc(rec, 882.56, 737, 2, "first Alps dot");
  assert.ok(dot.fill, "dot is filled");
  assert.equal(dot.fill.state.fillStyle, MUTED);
  assert.ok(Math.abs(dot.fill.state.globalAlpha - 0.7159) <= 0.0001, `dot alpha ${dot.fill.state.globalAlpha}`);

  const p2 = must(rec, "drawImage", [764.5, 716, 63, 42], "p2 junction image");
  assert.equal(p2.state.shadowColor, "rgba(50,35,20,0.3)");
  assert.equal(p2.state.shadowBlur, 14);
  assert.equal(p2.state.shadowOffsetY, 6);
  const p1 = must(rec, "drawImage", [834.5, 723.98, 39.06, 26.04], "p1 image");
  assert.equal(p1.state.shadowBlur, 0);

  assert.ok(img.calls.length > 0, "img was asked for photos");
  assert.ok(img.calls.every((c) => c.big === false), "every map photo is under 160 px");
  // drawMap only holds photo indexes (strand items carry `i`), so img receives either the index or a record with `i`.
  const asked = img.calls.map((c) => (typeof c.photo === "number" ? c.photo : c.photo && c.photo.i));
  assert.ok(asked.includes(idx("p1")) && asked.includes(idx("p2")), `img asked for p1 and p2, got ${asked}`);

  const iP1 = indexOf(rec, "drawImage", [834.5, 723.98, 39.06, 26.04]);
  const iP2 = indexOf(rec, "drawImage", [764.5, 716, 63, 42]);
  for (const x of [882.56, 889.56, 896.56, 903.56]) {
    const iDot = indexOf(rec, "arc", [x, 737, 2]);
    assert.ok(iDot >= 0, `Alps dot at ${x}`);
    assert.ok(iDot < iP1, `dot at ${x} is drawn before p1`);
  }
  assert.ok(iP1 < iP2, "p1 is drawn before the larger p2");
});

test("6. the entry echo is a framed photo when open and a dot when the map is closed", () => {
  const open = draw(buildM2a());
  const echo = must(open.rec, "fillRect", [476.5, 724, 39, 26], "open echo placeholder");
  assert.equal(echo.state.globalAlpha, 0.85);
  assert.equal(echo.state.fillStyle, PLACEHOLDER);
  const frame = must(open.rec, "strokeRect", [474, 721.5, 44, 31], "open echo frame");
  assert.equal(frame.state.strokeStyle, MUTED);
  assert.equal(frame.state.lineWidth, 1);
  assert.deepEqual(frame.state.dash, [2, 2]);

  const M2z = buildM2z();
  const closed = draw(M2z);
  const echoDot = mustArc(closed.rec, 496, 796, 2, "closed echo dot");
  assert.ok(echoDot.fill, "closed echo dot is filled");
  assert.equal(echoDot.fill.state.fillStyle, MUTED);
  assert.equal(echoDot.fill.state.globalAlpha, 0.85);
  assert.equal(findAll(closed.rec, "strokeRect", [0, 0, 0, 0], Infinity).filter((r) => r.state.dash.join() === "2,2").length, 0);

  const photos = M2z.strands.reduce((n, s) => n + s.layout.items.length, 0) + M2z.strands.filter((s) => s.layout.entry != null).length;
  const arcs = closed.rec.filter((r) => r.op === "arc" && r.args[2] === 2);
  assert.ok(photos > 0 && arcs.length === photos, `every strand photo and echo is a radius 2 arc: ${arcs.length} of ${photos}`);

  const atLabel = closed.rec.filter((r) => r.op === "fillText" && r.args[1] === 44);
  assert.equal(atLabel.length, 1, "only the tip label sits at x 44 when closed");
  assert.deepEqual(atLabel[0].args, ["Snow", 44, 767]);
});

test("7. only the nearest parent's junction carries the 1.5 px frame", () => {
  const m2a = draw(buildM2a(), { img: imgLoaded() }).rec.filter((r) => r.op === "strokeRect" && r.state.lineWidth === 1.5);
  assert.equal(m2a.length, 1, "one frame on M2a");
  assert.ok(argsMatch(m2a[0], [760.5, 712, 71, 50], 0.01), `M2a frame ${m2a[0].args}`);
  assert.equal(m2a[0].state.strokeStyle, INK);

  const m3 = draw(buildM3(), { img: imgLoaded() }).rec.filter((r) => r.op === "strokeRect" && r.state.lineWidth === 1.5);
  assert.equal(m3.length, 1, "one frame on M3");
  assert.ok(argsMatch(m3[0], [835.5, 723, 71, 50], 0.01), `M3 frame ${m3[0].args}`);
});

test("8. steps are curves, dashed over folded lanes, with fold markers and an entry tick", () => {
  const b = draw(buildM2b()).rec;
  const iMove = b.findIndex((r, n) => r.op === "moveTo" && argsMatch(r, [496, 758], 0.01) && b[n + 1] && b[n + 1].op === "bezierCurveTo");
  assert.ok(iMove >= 0, "moveTo(496, 758) is followed by the curve");
  assert.ok(argsMatch(b[iMove + 1], [496, 741, 496, 741, 496, 724], 0.01), `curve ${b[iMove + 1].args}`);
  const stroke = after(b, iMove + 1, "stroke");
  assert.ok(stroke, "the step is stroked");
  assert.equal(stroke.state.strokeStyle, INK);
  assert.equal(stroke.state.globalAlpha, 0.9);
  assert.deepEqual(stroke.state.dash, [2, 3]);

  const marker = mustArc(b, 514, 741, 2.6, "fold marker");
  assert.ok(marker.fill && marker.stroke, "marker is filled and stroked");
  assert.equal(marker.fill.state.fillStyle, WALL);
  assert.equal(marker.stroke.state.strokeStyle, MUTED);
  assert.equal(marker.stroke.state.lineWidth, 1);

  const entry = must(b, "fillRect", [795.5, 720, 1, 8], "entry tick");
  assert.equal(entry.state.fillStyle, INK);

  const a = draw(buildM2a()).rec;
  const iMoveA = a.findIndex((r, n) => r.op === "moveTo" && argsMatch(r, [796, 714], 0.01) && a[n + 1] && a[n + 1].op === "bezierCurveTo");
  assert.ok(iMoveA >= 0, "moveTo(796, 714) is followed by the curve");
  assert.ok(argsMatch(a[iMoveA + 1], [796, 698.5, 796, 698.5, 796, 683], 0.01), `curve ${a[iMoveA + 1].args}`);
  const strokeA = after(a, iMoveA + 1, "stroke");
  assert.ok(strokeA, "the solid step is stroked");
  assert.deepEqual(strokeA.state.dash, []);
  assert.equal(a.filter((r) => r.op === "arc" && r.args[2] === 2.6).length, 0, "no folded lanes, no markers");
});

test("9. labels name each strand and the tip row, and past the join the tip reads Everything", () => {
  const a = draw(buildM2a()).rec;
  const text = (t, x, y, font, color) => {
    const r = must(a, "fillText", [t, x, y], `label ${t}`);
    assert.equal(r.state.font, font, `font of ${t}`);
    assert.equal(r.state.fillStyle, color, `colour of ${t}`);
  };
  text("Snow", 44, 685, SERIF_14, INK);
  text("5", 85.6, 685, MONO_10_5, MUTED);
  text("Alps", 44, 736, SERIF_14, INK);
  text("3", 85.6, 736, MONO_10_5, MUTED);
  text("from Everything", 44, 750, "italic 11px Georgia, serif", MUTED);
  text("Everything", 44, 780.18, SERIF_13, INK);
  text("6", 130, 780.18, MONO_10_5, MUTED);

  const c = draw(buildM2c()).rec;
  must(c, "fillText", ["Everything", 44, 729], "past-join tip name");
  must(c, "fillText", ["6", 136, 729], "past-join tip count");
  assert.equal(c.filter((r) => r.op === "fillText" && Math.abs(r.args[2] - 780.18) < 0.01).length, 0, "no strand label past the join");
});

test("10. the join tick, its knocked-out label and the position marker are drawn on the tip row", () => {
  const { rec } = draw(buildM1());
  const tick = must(rec, "fillRect", [735.5, 706, 1, 14], "join tick");
  assert.equal(tick.state.fillStyle, INK);

  const iKnock = indexOf(rec, "fillRect", [737, 687, 81, 14]);
  assert.ok(iKnock >= 0, "knock-out rect is drawn");
  assert.equal(rec[iKnock].state.fillStyle, WALL);
  assert.equal(findAll(rec, "fillText", ["Back into Everything", 741, 698]).length, 0, "the full join label collides with the note area and is not drawn");
  const iText = indexOf(rec, "fillText", ["Everything", 741, 698]);
  assert.ok(iText >= 0, "join label is drawn");
  assert.ok(iKnock < iText, "knock-out precedes the label");
  assert.equal(rec[iText].state.font, "italic 12px Georgia, serif");
  assert.equal(rec[iText].state.fillStyle, INK);

  const pos = must(rec, "fillRect", [195, 704, 2, 18], "position marker");
  assert.equal(pos.state.fillStyle, INK);
});

test("11. hovering a photo, an echo or a marker highlights it; ticks and gutters add nothing", () => {
  const M2a = buildM2a();
  const none = draw(M2a, { img: imgLoaded() }).rec;
  assert.ok(none.length > 0, "the map draws without a hover");

  const Mg = hoverModel(M2a, { q: 1, x: 854.03 });
  const photo = draw(Mg, { hover: { kind: "photo", strand: 1, lane: 1, k: 1, i: idx("p1") }, img: imgLoaded() }).rec;
  const underline = must(photo, "fillRect", [845.38, 763.4, 67.2, 1.5], "grown photo underline");
  assert.equal(underline.state.fillStyle, INK);
  assert.ok(indexOf(photo, "fillRect", [845.38, 763.4, 67.2, 1.5]) > indexOf(photo, "drawImage", [845.38, 714.6, 67.2, 44.8]), "the underline follows the grown photo");
  assert.equal(findAll(photo, "fillRect", [834.5, 754.02, 39.06, 1.5]).length, 0, "the rest underline is not drawn");
  assert.equal(findAll(none, "fillRect", [845.38, 763.4, 67.2, 1.5]).length, 0, "no underline without a hover");

  const echo = draw(M2a, { hover: { kind: "echo", strand: 1, lane: 0, k: 1, i: idx("p2") }, img: imgLoaded() }).rec;
  const knock = must(echo, "fillRect", [472.5, 720, 47, 34], "echo knock-out");
  assert.equal(knock.state.fillStyle, WALL);
  const strong = findAll(echo, "drawImage", [476.5, 724, 39, 26]).filter((r) => r.state.shadowBlur === 14);
  assert.ok(strong.length > 0, "echo is painted again with the shadow");
  assert.equal(strong[strong.length - 1].state.globalAlpha, 1);
  const outline = must(echo, "strokeRect", [473.5, 721, 45, 32], "echo outline");
  assert.equal(outline.state.strokeStyle, INK);
  assert.equal(outline.state.lineWidth, 1);
  const under = must(echo, "fillRect", [476.5, 755, 39, 1.5], "echo underline");
  assert.equal(under.state.fillStyle, INK);
  assert.equal(findAll(none, "fillRect", [472.5, 720, 47, 34]).length, 0, "no echo knock-out without a hover");

  const tick = draw(M2a, { hover: { kind: "tick", mi: 1 }, img: imgLoaded() }).rec;
  const gutter = draw(M2a, { hover: { kind: "gutter", lane: 1 }, img: imgLoaded() }).rec;
  const floating = must(tick, "fillText", ["More Snow · 2", 381, 665], "hovered tick label");
  assert.equal(floating.state.fillStyle, INK, "a hovered tick draws its label in ink");
  assert.ok(findAll(tick, "fillRect", [377, 653, 89.9, 16]).length > 0, "a hovered tick knocks out its floating label");
  assert.equal(findAll(none, "fillRect", [377, 653, 89.9, 16]).length, 0, "no floating label without a hover");
  assert.deepEqual(gutter, none);

  const M3 = buildM3();
  const hovered = draw(M3, { hover: { kind: "marker", lane: 1, k: 0, i: idx("p2"), x: 533.5, y: 767 }, img: imgLoaded() }).rec;
  const plain = draw(M3, { hover: null, img: imgLoaded() }).rec;
  const hm = mustArc(hovered, 533.5, 767, 2.6, "hovered marker");
  assert.ok(hm.stroke, "hovered marker is stroked");
  assert.equal(hm.stroke.state.strokeStyle, INK);
  const pm = mustArc(plain, 533.5, 767, 2.6, "plain marker");
  assert.ok(pm.stroke, "plain marker is stroked");
  assert.equal(pm.stroke.state.strokeStyle, MUTED);
});

test("12. a long lane name in the tip row is fitted and its count follows", () => {
  const { rec } = draw(buildML());
  const iName = indexOf(rec, "fillText", ["Alpine …", 44, 718]);
  assert.ok(iName >= 0, "fitted tip name is drawn");
  assert.equal(rec[iName].state.font, SERIF_14);
  assert.equal(rec[iName].state.fillStyle, INK);
  const iCount = indexOf(rec, "fillText", ["2", 119.2, 718]);
  assert.ok(iCount >= 0, "tip count is drawn");
  assert.ok(iName < iCount, "the count follows the name");
  assert.equal(rec[iCount].state.font, MONO_10_5);
  assert.equal(rec[iCount].state.fillStyle, MUTED);
  assert.equal(rec.filter((r) => r.op === "fillText" && r.args[1] === 44 && r.args[0].includes("journal")).length, 0);
});

const lastIndex = (rec, pred) => rec.reduce((n, r, i) => (pred(r) ? i : n), -1);

test("13. hover highlights are painted over the strands, fold markers after their strand's step, and drawMap leaves the context as it found it", () => {
  const M3 = buildM3();
  const echoHover = { kind: "echo", strand: 2, lane: 1, k: 0, i: idx("p2") };
  const { rec, ctx } = draw(M3, { hover: echoHover, img: imgLoaded() });

  const iMarker = indexOf(rec, "arc", [533.5, 767, 2.6]);
  const iEverything = indexOf(rec, "drawImage", [403.75, 771, 34.5, 23]);
  assert.ok(iEverything >= 0, "the Everything junction is drawn");
  assert.ok(iMarker > iEverything, "a fold marker is painted after its strand's step and photos");

  const iEchoPaint = indexOf(rec, "drawImage", [626.5, 735, 39, 26]);
  assert.ok(iEchoPaint >= 0 && rec[iEchoPaint].state.globalAlpha === 0.85, "the strand's own echo is painted at 0.85");
  const iKnock = indexOf(rec, "fillRect", [622.5, 731, 47, 34]);
  assert.ok(iKnock > iMarker, "the echo knock-out is painted after the markers");
  assert.ok(iKnock > iEchoPaint, "the echo knock-out is painted after the strand's own echo");
  const iStrong = lastIndex(rec, (r) => r.op === "drawImage" && argsMatch(r, [626.5, 735, 39, 26], 0.01) && r.state.globalAlpha === 1);
  assert.ok(iStrong > iKnock, "the strong echo is painted over its knock-out");
  assert.ok(indexOf(rec, "fillRect", [626.5, 766, 39, 1.5]) > iStrong, "the echo underline is painted last");

  assert.equal(ctx.fillStyle, "#000000", "fillStyle is restored");
  assert.equal(ctx.strokeStyle, "#000000", "strokeStyle is restored");
  assert.equal(ctx.font, "10px serif", "font is restored");
  assert.equal(ctx.globalAlpha, 1, "globalAlpha is restored");
  assert.equal(ctx.shadowBlur, 0, "shadowBlur is restored");

  const M2a = buildM2a();
  const photo = draw(hoverModel(M2a, { q: 1, x: 854.03 }), { hover: { kind: "photo", strand: 1, lane: 1, k: 1, i: idx("p1") }, img: imgLoaded() }).rec;
  const iImage = indexOf(photo, "drawImage", [845.38, 714.6, 67.2, 44.8]);
  const iUnder = indexOf(photo, "fillRect", [845.38, 763.4, 67.2, 1.5]);
  assert.ok(iImage >= 0 && iUnder > iImage, "the photo underline is painted after the photo");
  assert.ok(iUnder > lastIndex(photo, (r) => r.op === "fillText"), "the photo underline is painted after the strand labels");
});

test("14. a photo whose image is not loaded yet draws the placeholder, never the image", () => {
  const states = [
    { complete: false, naturalWidth: 1500 },
    { complete: true, naturalWidth: 0 },
    { complete: false, naturalWidth: 0 },
  ];
  for (const image of states) {
    const { rec } = draw(buildM2a(), { img: () => image });
    assert.equal(findAll(rec, "drawImage", [0, 0, 0, 0], Infinity).length, 0, `no image drawn for ${JSON.stringify(image)}`);
    const ph = must(rec, "fillRect", [764.5, 716, 63, 42], `placeholder for ${JSON.stringify(image)}`);
    assert.equal(ph.state.fillStyle, PLACEHOLDER);
    const small = must(rec, "fillRect", [834.5, 723.98, 39.06, 26.04], `small placeholder for ${JSON.stringify(image)}`);
    assert.equal(small.state.fillStyle, PLACEHOLDER);
  }
  const { rec } = draw(buildM2a(), { img: imgLoaded() });
  assert.equal(findAll(rec, "fillRect", [764.5, 716, 63, 42]).length, 0, "a loaded image leaves no placeholder");
});

test("15. divider tick labels outside the join: mono muted text on a knock-out, skipped when nothing fits", () => {
  const M = buildM2a();
  const { rec } = draw(M);
  const expected = [
    ["Snow in Alps · 1", 196],
    ["More Snow · 2", 376],
    ["Rest of Alps", 736],
  ];
  for (const [label, x] of expected) {
    const iText = indexOf(rec, "fillText", [label, x + 5, M.top + 13]);
    assert.ok(iText >= 0, `tick label ${label}`);
    assert.equal(rec[iText].state.font, MONO_10_5, `font of ${label}`);
    assert.equal(rec[iText].state.fillStyle, MUTED, `colour of ${label}`);
    const width = label.length * 10.5 * 0.6;
    const iKnock = indexOf(rec, "fillRect", [x + 1, M.top + 2, width + 9, 14]);
    assert.ok(iKnock >= 0 && iKnock < iText, `knock-out of ${label} precedes it`);
    assert.equal(rec[iKnock].state.fillStyle, WALL);
  }
  assert.equal(findAll(rec, "fillText", ["Rest of Alps · 2", 741, M.top + 13]).length, 0, "the count form no longer fits beside the note area");
  // The join tick (maxW < 40) has no label: no empty text and no knock-out for it.
  assert.equal(rec.filter((r) => r.op === "fillText" && r.args[0] === "").length, 0, "no empty label is drawn");
  assert.equal(findAll(rec, "fillRect", [1097, M.top + 2, 9, 14]).length, 0, "no knock-out for an empty label");
});

test("16. tickLabel and fitText keep exact fits and the 40 px floor", () => {
  const mono = makeCtx("10.5px mono");
  const tick = { label: "Hi", n: 1, join: false };
  assert.equal(tickLabel(mono, tick, 39), "");
  assert.equal(tickLabel(mono, tick, 40), "Hi · 1");

  const snow = { label: "Snow in Alps", n: 1, join: false };
  const full = mono.measureText("Snow in Alps · 1").width;
  const short = mono.measureText("Snow in Alps").width;
  assert.equal(tickLabel(mono, snow, full), "Snow in Alps · 1");
  assert.equal(tickLabel(mono, snow, full - 0.01), "Snow in Alps");
  assert.equal(tickLabel(mono, snow, short), "Snow in Alps");
  assert.equal(tickLabel(mono, snow, short - 0.01), "");

  const ctx = makeCtx("14px serif");
  const text = "Alpine journal of the long winter";
  assert.equal(fitText(ctx, text, ctx.measureText(text).width), text);
  assert.equal(fitText(ctx, text, ctx.measureText("Alpine …").width), "Alpine …");
  assert.equal(fitText(ctx, "Supercalifragilistic", ctx.measureText("Superc…").width), "Superc…");
  assert.equal(fitText(ctx, "Supercalifragilistic", 1), "…");
});

test("17. strand labels shrink with generation: 14, 13, 12 then 11 px serif, count 10.5 px up to g 2 and 10 px after", () => {
  const MONO_10 = `10px ${MONO}`;
  const M3 = buildM3();
  const withG = (g) => ({ ...M3, strands: M3.strands.map((S) => (S.q === 0 ? { ...S, g } : S)) });
  const label = (rec, x, y, font, color, what) => {
    const r = must(rec, "fillText", [what.text, x, y], what.text);
    assert.equal(r.state.font, font, `font of ${what.text} (${what.g})`);
    assert.equal(r.state.fillStyle, color, `colour of ${what.text} (${what.g})`);
  };

  const g3 = draw(M3).rec;
  label(g3, 44, 786.82, "12px Georgia, serif", INK, { text: "Everything", g: 3 });
  label(g3, 124, 786.82, MONO_10, MUTED, { text: "6", g: 3 });

  for (const g of [4, 5]) {
    const rec = draw(withG(g)).rec;
    label(rec, 44, 786.46, "11px Georgia, serif", INK, { text: "Everything", g });
    label(rec, 118, 786.46, MONO_10, MUTED, { text: "6", g });
  }

  const g2 = draw(withG(2)).rec;
  label(g2, 44, 787.18, SERIF_13, INK, { text: "Everything", g: 2 });
  label(g2, 130, 787.18, MONO_10_5, MUTED, { text: "6", g: 2 });
});

// Fixture F with the fork photo p2 (the Alps strand's entry echo) given its own size.
function buildEntryAr(width, height) {
  const data = buildRouteData(F.map((p) => (p.id === "p2" ? { ...p, width, height } : p)), { collections: [{ id: "c1", title: "alpine journal" }] });
  return build("/r/t%3Aalps~p2/t%3Asnow~p2?at=p1", [0, 1], true, data);
}

test("18. the entry echo's placeholder, image, dashed frame and hover highlight use its own aspect ratio", () => {
  // echo at XE 496, strand y 737, EH 26: portrait 2:3 is 17.33 wide, panorama 3:1 is 78 wide (a 3:2 echo is 39)
  for (const [name, width, height, w] of [
    ["portrait", 1000, 1500, 26 * (2 / 3)],
    ["panorama", 3000, 1000, 78],
  ]) {
    const M = buildEntryAr(width, height);
    const left = 496 - w / 2;
    const placeholder = must(draw(M).rec, "fillRect", [left, 724, w, 26], `${name} echo placeholder`);
    assert.equal(placeholder.state.fillStyle, PLACEHOLDER);
    const frame = must(draw(M).rec, "strokeRect", [left - 2.5, 721.5, w + 5, 31], `${name} echo frame`);
    assert.deepEqual(frame.state.dash, [2, 2]);
    must(draw(M, { img: imgLoaded() }).rec, "drawImage", [left, 724, w, 26], `${name} echo image`);

    const hover = draw(M, { hover: { kind: "echo", strand: 1, lane: 0, k: 1, i: idx("p2") }, img: imgLoaded() }).rec;
    must(hover, "fillRect", [left - 4, 720, w + 8, 34], `${name} echo knock-out`);
    assert.ok(findAll(hover, "drawImage", [left, 724, w, 26]).some((r) => r.state.shadowBlur === 14), `${name} echo is painted again with the shadow`);
    must(hover, "strokeRect", [left - 3, 721, w + 6, 32], `${name} echo outline`);
    must(hover, "fillRect", [left, 755, w, 1.5], `${name} echo underline`);
  }
});

// Phone parent strip (drawStrip): a stripRow result painted with the light colours and an img stub.
const CL = themeColors(reader(LIGHT_TOKENS));
const stripRow = (tick = null) => ({
  yc: 38,
  tick,
  items: [
    { k: 0, i: idx("p2"), x: 86.5, w: 84, h: 56 },
    { k: 5, i: idx("p6"), x: 333, w: 4, h: 4 },
  ],
});

function strip(row, img) {
  const ctx = makeCtx();
  drawStrip(ctx, D, row, CL, { img });
  return { rec: ctx.rec, ctx };
}

test("19. drawStrip paints an unloaded photo as the placeholder and a photo under 10 px as a muted dot", () => {
  const img = imgNone();
  const { rec } = strip(stripRow(), img);

  const ph = must(rec, "fillRect", [44.5, 10, 84, 56], "p2 placeholder");
  assert.equal(ph.state.fillStyle, "#e7e2da");
  assert.equal(findAll(rec, "drawImage", [0, 0, 0, 0], Infinity).length, 0, "no image is drawn when it is not loaded");

  const iDot = rec.findIndex((r) => r.op === "arc" && r.args.length === 5 && r.args[0] === 333 && r.args[1] === 38 && r.args[2] === 2 && r.args[3] === 0 && Math.abs(r.args[4] - 2 * Math.PI) < 1e-9);
  assert.ok(iDot >= 0, "expected arc(333, 38, 2, 0, 2π) for the p6 dot");
  const fill = after(rec, iDot, "fill");
  assert.ok(fill, "the dot is filled");
  assert.equal(fill.state.fillStyle, "#736c64");

  assert.equal(img.calls.length, 1, "the dot asks for no image");
  assert.equal(img.calls[0].photo, D.P[idx("p2")]);
  assert.equal(img.calls[0].big, false);
});

test("20. drawStrip draws a loaded photo's image in place of its placeholder", () => {
  const img = imgLoaded();
  const { rec } = strip(stripRow(), img);
  const drawn = findAll(rec, "drawImage", [44.5, 10, 84, 56]);
  assert.equal(drawn.length, 1, "p2's image is drawn at its box");
  assert.equal(drawn[0].args[0], img(D.P[idx("p2")], false), "the loaded image is the one drawn");
  assert.equal(findAll(rec, "fillRect", [44.5, 10, 84, 56]).length, 0, "no placeholder for p2");
});

test("21. drawStrip draws the 1x6 ink tick above the junction photo only when the row has one", () => {
  const withTick = strip(stripRow({ x: 86, y: 2 }), imgNone()).rec;
  const tick = must(withTick, "fillRect", [86, 2, 1, 6], "junction tick");
  assert.equal(tick.state.fillStyle, "#201d1a");

  const without = strip(stripRow(null), imgNone()).rec;
  assert.equal(without.filter((r) => r.op === "fillRect" && r.args[2] === 1 && r.args[3] === 6).length, 0, "no tick without row.tick");
});

// Index of the first record after `from` of the given op and args, or -1.
const indexAfter = (rec, from, op, args, eps = 0.01) => {
  const i = rec.slice(from + 1).findIndex((r) => r.op === op && argsMatch(r, args, eps));
  return i < 0 ? -1 : from + 1 + i;
};
const near = (a, b, eps = 0.001) => typeof a === "number" && Math.abs(a - b) <= eps;

// A stub or branch stem: beginPath, moveTo(first), lineTo each next point, then the stroke that follows.
function mustPath(rec, points, what) {
  const [start, ...rest] = points;
  const iMove = rec.findIndex((r, n) => r.op === "moveTo" && argsMatch(r, start, 0.01) && rec[n - 1] && rec[n - 1].op === "beginPath");
  assert.ok(iMove >= 0, `${what}: expected beginPath then moveTo(${start.join(", ")})`);
  let at = iMove;
  for (const p of rest) {
    assert.ok(rec[at + 1] && rec[at + 1].op === "lineTo" && argsMatch(rec[at + 1], p, 0.01), `${what}: expected lineTo(${p.join(", ")}) next, got ${JSON.stringify(rec[at + 1] && [rec[at + 1].op, rec[at + 1].args])}`);
    at++;
  }
  const stroke = after(rec, at, "stroke");
  assert.ok(stroke, `${what}: the path is stroked`);
  return stroke;
}

test("22. every drawn strand's junction stubs are short ink lines ending in a dot, none when closed", () => {
  const open = draw(buildM2a()).rec;
  const stroke = mustPath(open, [[496, 793], [496, 804]], "Everything stub");
  assert.equal(stroke.state.strokeStyle, INK);
  assert.equal(stroke.state.lineWidth, 1);
  assert.equal(stroke.state.globalAlpha, 0.8);
  assert.deepEqual(stroke.state.dash, []);
  const dot = mustArc(open, 496, 804, 2, "stub end dot");
  assert.ok(dot.fill, "the stub end is filled");
  assert.equal(dot.fill.state.fillStyle, INK);
  assert.equal(dot.fill.state.globalAlpha, 0.8);
  assert.ok(find(open, "arc", [496, 804, 2, 0, TAU]), "the dot is a full circle");
  assert.equal(findAll(open, "moveTo", [796, 760]).length, 0, "the Alps junction has no stub");

  const closed = draw(buildM2z()).rec;
  assert.equal(closed.filter((r) => r.op === "lineTo").length, 0, "a closed map draws no stub and no branch");
});

test("23. a hovered stub shows its label and count on a knock-out beside its end", () => {
  const hover = { kind: "stub", strand: 0, lane: 0, j: 0, i: idx("p2"), key: "t:snow" };
  const { rec } = draw(buildM2a(), { hover });
  const iKnock = indexOf(rec, "fillRect", [507, 781, 120.8, 18]);
  assert.ok(iKnock >= 0, "the stub label knock-out is drawn");
  assert.equal(rec[iKnock].state.fillStyle, WALL);
  const iText = indexAfter(rec, iKnock, "fillText", ["Snow  3 in all", 511, 794]);
  assert.ok(iText >= 0, "the stub label follows its knock-out");
  assert.equal(rec[iText].state.font, SERIF_12);
  assert.equal(rec[iText].state.fillStyle, INK);

  const none = draw(buildM2a()).rec;
  assert.equal(findAll(none, "fillText", ["Snow  3 in all", 511, 794]).length, 0, "no stub label without a hover");
});

test("24. a geo fork stub is dashed 2 2", () => {
  const M = buildM2a();
  const geo = { key: "g:" + "a".repeat(64) + "@25", label: "Within 25 km", total: 3, here: 3, geo: true };
  const Mg = { ...M, strands: M.strands.map((S) => (S.q === 0 ? { ...S, stubs: [geo] } : S)) };
  const { rec } = draw(Mg);
  const stroke = mustPath(rec, [[496, 793], [496, 804]], "geo stub");
  assert.deepEqual(stroke.state.dash, [2, 2]);
});

test("25. root lane branches: stem, knock-out, label and count on the tip row, largest first, the rest dropped", () => {
  const M = buildRootC();
  const { rec, frame } = draw(M);

  const stroke = mustPath(rec, [[196, 788], [196, 806], [202, 806]], "Alps stem");
  assert.equal(stroke.state.strokeStyle, INK);
  assert.ok(near(stroke.state.lineWidth, 2.4556), `stem width ${stroke.state.lineWidth}`);
  assert.deepEqual(stroke.state.dash, []);

  const iKnock = indexOf(rec, "fillRect", [200, 795, 53.1, 16]);
  assert.ok(iKnock >= 0, "the Alps label knock-out is drawn");
  assert.equal(rec[iKnock].state.fillStyle, WALL);
  const label = must(rec, "fillText", ["Alps", 203, 810], "Alps label");
  assert.equal(label.state.font, SERIF_12);
  assert.equal(label.state.fillStyle, INK);
  const count = must(rec, "fillText", ["3", 239.8, 810], "Alps count");
  assert.equal(count.state.font, MONO_10_5);
  assert.equal(count.state.fillStyle, MUTED);
  must(rec, "fillText", ["Snow", 383, 810], "Snow label");
  must(rec, "fillText", ["City", 923, 810], "City label");
  assert.equal(rec.filter((r) => r.op === "fillText" && String(r.args[0]).includes("Alpine journal")).length, 0, "the dropped fork is not drawn");

  assert.deepEqual(frame.dropped.map((c) => c.key), ["c:c1"]);
  assert.equal(frame.branches.length, 3);
  const b = frame.branches[0];
  assert.equal(b.key, "t:alps");
  assert.equal(b.label, "Alps");
  assert.equal(b.total, 3);
  assert.equal(b.lane, 0);
  assert.equal(b.i, idx("p1"));
  assert.ok(near(b.x1, 193) && near(b.x2, 253.1) && near(b.y1, 794) && near(b.y2, 812), `hit box ${b.x1}, ${b.x2}, ${b.y1}, ${b.y2}`);
});

test("26. a branch on a deeper lane sits where it fits and nothing is dropped", () => {
  const { rec, frame } = draw(buildM2aC());
  const stroke = mustPath(rec, [[556, 680], [556, 698], [562, 698]], "City stem");
  assert.equal(stroke.state.strokeStyle, INK);
  const label = must(rec, "fillText", ["City", 563, 702], "City label");
  assert.equal(label.state.font, SERIF_12);
  assert.equal(label.state.fillStyle, INK);
  const count = must(rec, "fillText", ["6", 599.8, 702], "City count");
  assert.equal(count.state.font, MONO_10_5);
  assert.equal(count.state.fillStyle, MUTED);
  assert.deepEqual(frame.dropped, []);
  assert.equal(frame.branches.length, 1);
  assert.equal(frame.branches[0].key, "t:city");
});

test("27. a geo branch is labelled in mono and its stem is dashed 3 3", () => {
  const M = buildRootC();
  M.cands = [{ key: "g:" + "a".repeat(64) + "@25", label: "Within 25 km", total: 3, here: 3, first: 0, geo: true }];
  const { rec } = draw(M);
  const label = must(rec, "fillText", ["Within 25 km", 203, 810], "geo label");
  assert.equal(label.state.font, MONO_10_5);
  assert.equal(label.state.fillStyle, INK);
  const stroke = mustPath(rec, [[196, 788], [196, 806], [202, 806]], "geo stem");
  assert.deepEqual(stroke.state.dash, [3, 3]);
});

test("27b. a branch at the right edge sits left of its stem: the stem foot and label go left", () => {
  const M = buildRootC();
  M.cands = [{ key: "t:alps", label: "Alps", total: 3, here: 3, first: 5 }];
  const { rec, frame } = draw(M);
  // xs = 1096 (the last photo); w = 28.8 + 6.3 + 12 = 47.1, so lx = 1096 - 7 - 47.1.
  mustPath(rec, [[1096, 788], [1096, 806], [1090, 806]], "left stem");
  assert.equal(findAll(rec, "lineTo", [1102, 806]).length, 0, "the stem foot does not point right");
  must(rec, "fillText", ["Alps", 1041.9, 810], "left label");
  assert.equal(frame.branches.length, 1);
});

test("28. a hovered divider tick draws its full label in ink over the branches, the branches unchanged", () => {
  const M = buildM2aC();
  const plain = draw(M);
  const hovered = draw(M, { hover: { kind: "tick", mi: 1 } });
  const { rec } = hovered;

  const iCity = indexOf(rec, "fillText", ["City", 563, 702]);
  assert.ok(iCity >= 0, "the City branch label is drawn");
  const iKnock = indexAfter(rec, iCity, "fillRect", [377, 653, 89.9, 16]);
  assert.ok(iKnock >= 0, "the floating label knock-out follows the branches");
  assert.equal(rec[iKnock].state.fillStyle, WALL);
  const iText = indexAfter(rec, iKnock, "fillText", ["More Snow · 2", 381, 665]);
  assert.ok(iText >= 0, "the full label follows its knock-out");
  assert.equal(rec[iText].state.font, MONO_10_5);
  assert.equal(rec[iText].state.fillStyle, INK);

  const muted = rec.filter((r) => r.op === "fillText" && r.state.fillStyle === MUTED && String(r.args[0]).startsWith("More Snow"));
  assert.equal(muted.length, 0, "the hovered tick's muted label is not drawn");
  assert.equal(findAll(rec, "fillText", ["More Snow", 381, 665]).length, 0, "no short form of the hovered label");
  must(rec, "fillText", ["Snow in Alps · 1", 201, 665], "the other tick labels stay");
  assert.deepEqual(hovered.frame.branches, plain.frame.branches);
  assert.equal(hovered.frame.branches.length, 1);
});

test("29. the join tick's hovered label is the full 'Back into Everything' in italic ink", () => {
  const { rec } = draw(buildM1(), { hover: { kind: "tick", mi: 0 } });
  const iKnock = indexOf(rec, "fillRect", [737, 686, 152, 16]);
  assert.ok(iKnock >= 0, "the join hover knock-out is drawn");
  assert.equal(rec[iKnock].state.fillStyle, WALL);
  const iText = indexAfter(rec, iKnock, "fillText", ["Back into Everything", 741, 698]);
  assert.ok(iText >= 0, "the full join label follows its knock-out");
  assert.equal(rec[iText].state.font, JOIN_12);
  assert.equal(rec[iText].state.fillStyle, INK);
});

test("30. a hovered fold marker shows its lane name and set size beside it, flipped left near the right edge", () => {
  const M3 = buildM3();
  const { rec } = draw(M3, { hover: { kind: "marker", lane: 1, k: 0, i: idx("p2"), x: 533.5, y: 767 } });
  const iKnock = indexOf(rec, "fillRect", [537.5, 758, 53.1, 18]);
  assert.ok(iKnock >= 0, "the marker label knock-out is drawn");
  assert.equal(rec[iKnock].state.fillStyle, WALL);
  const name = must(rec, "fillText", ["Alps", 541.5, 771], "marker lane name");
  assert.equal(name.state.font, SERIF_12);
  assert.equal(name.state.fillStyle, INK);
  const size = must(rec, "fillText", ["3", 578.3, 771], "marker set size");
  assert.equal(size.state.font, MONO_10_5);
  assert.equal(size.state.fillStyle, MUTED);
  const hm = mustArc(rec, 533.5, 767, 2.6, "hovered marker");
  assert.equal(hm.stroke.state.strokeStyle, INK);

  const marker = { x: 1080, y: 767, lane: 1, k: 0, i: idx("p2") };
  const Mr = { ...M3, markers: [...M3.markers, marker] };
  const right = draw(Mr, { hover: { kind: "marker", ...marker } }).rec;
  must(right, "fillRect", [1022.9, 758, 53.1, 18], "flipped knock-out");
  must(right, "fillText", ["Alps", 1026.9, 771], "flipped lane name");
});

test("31. without candidates drawMap returns no branches and no dropped forks", () => {
  const { frame } = draw(buildM2a());
  assert.deepEqual(frame, { branches: [], dropped: [] });
});

// Two plain forks on the Everything strand, as a junction with two other forks would carry.
const forkOf = (key, label, total) => ({ key, label, total, here: total, geo: false });
const withStubs = (M, stubs, layout = {}) => ({
  ...M,
  strands: M.strands.map((S) => (S.q === 0 ? { ...S, stubs, layout: { ...S.layout, ...layout } } : S)),
});

test("32. a hovered second stub is labelled with its own fork, not the first", () => {
  const M = withStubs(buildM2a(), [forkOf("t:snow", "Snow", 3), forkOf("t:hut", "Hut", 2)]);
  const hover = { kind: "stub", strand: 0, lane: 0, j: 1, i: idx("p2"), key: "t:hut" };
  const { rec } = draw(M, { hover });
  // Stub 1 of 2 ends at x 496 + 6 and y 804; its label sits 15 px right and 11 px above.
  const text = must(rec, "fillText", ["Hut  2 in all", 517, 794], "second stub label");
  assert.equal(text.state.font, SERIF_12);
  assert.equal(text.state.fillStyle, INK);
  must(rec, "fillRect", [513, 781, 113.6, 18], "second stub knock-out");
  assert.equal(findAll(rec, "fillText", ["Snow  3 in all", 505, 794]).length, 0, "the first stub's label is not drawn");
  assert.equal(rec.filter((r) => r.op === "fillText" && String(r.args[0]).startsWith("Snow  ")).length, 0, "no first-stub label at all");
});

test("33. a hovered stub near the right edge flips its label to the left of the stub", () => {
  const M = withStubs(buildM2a(), [forkOf("t:snow", "Snow", 3)], { XJ: 1070 });
  const hover = { kind: "stub", strand: 0, lane: 0, j: 0, i: idx("p2"), key: "t:snow" };
  const { rec } = draw(M, { hover });
  // tw = 14 chars x 7.2 + 12 = 112.8; 1070 + 15 + 112.8 passes GX1 (1096), so lx = 1070 - 15 - 112.8.
  must(rec, "fillRect", [938.2, 781, 120.8, 18], "flipped stub knock-out");
  const text = must(rec, "fillText", ["Snow  3 in all", 942.2, 794], "flipped stub label");
  assert.equal(text.state.fillStyle, INK);
  assert.equal(findAll(rec, "fillText", ["Snow  3 in all", 1085, 794]).length, 0, "not drawn to the right");
});

test("34. a branch's line width scales with the data's photo count, not a fixed one", () => {
  const stemWidth = (data) => {
    const M = buildRootC();
    M.D = data;
    const { rec } = draw(M);
    return mustPath(rec, [[196, 788], [196, 806], [202, 806]], "Alps stem").state.lineWidth;
  };
  // Alps holds 3 photos: 0.9 + 2.2 x sqrt(3 / N).
  assert.ok(near(stemWidth(D), 2.4556), "N 6");
  assert.ok(near(stemWidth({ ...D, N: 12 }), 2), "N 12");
  assert.ok(near(stemWidth({ ...D, N: 3 }), 3.1 > 2.5 ? 2.5 : 3.1), "N 3 caps at 2.5");
});

test("35. a hovered marker names its lane from the data, not from the step key", () => {
  const M = { ...buildML(), D: DL };
  const hover = { kind: "marker", lane: 1, k: 0, i: idx("p1"), x: 300, y: 400 };
  const { rec } = draw(M, { hover });
  const name = rec.find((r) => r.op === "fillText" && r.state.fillStyle === INK && r.args[1] === 308 && r.args[2] === 404);
  assert.ok(name, "the lane name is drawn beside the marker");
  assert.equal(name.args[0], "Alpine journal of the long winter");
  assert.equal(name.state.font, SERIF_12);
});

// Magnification (spec Interfaces, Magnification): drawMap draws a hoverModel result.
const mHover = (M, q, x) => hoverModel(M, { q, x });

test("36. a magnified strand draws its grown photos and the junction frame at the grown size", () => {
  const M = mHover(buildM1(), 0, 646);
  const { rec } = draw(M, { img: imgLoaded() });
  const p2 = must(rec, "drawImage", [598, 738, 96, 64], "grown p2");
  assert.equal(p2.state.shadowBlur, 14);
  must(rec, "drawImage", [533.39, 750.8, 57.61, 38.41], "grown p1");
  must(rec, "drawImage", [701, 750.8, 57.61, 38.41], "grown p3");
  const frame = must(rec, "strokeRect", [594, 734, 104, 72], "grown junction frame");
  assert.equal(frame.state.strokeStyle, INK);
  assert.equal(frame.state.lineWidth, 1.5);
  assert.equal(findAll(rec, "drawImage", [614.5, 749, 63, 42]).length, 0, "the rest junction is not drawn");
});

test("37. the hovered strand is painted after every other strand", () => {
  const Mr = buildM2a();
  const plain = draw(Mr, { img: imgLoaded() }).rec;
  const iAlpsPlain = indexOf(plain, "drawImage", [764.5, 716, 63, 42]);
  const iEveryPlain = indexOf(plain, "drawImage", [472.75, 760, 46.5, 31]);
  assert.ok(iAlpsPlain >= 0 && iEveryPlain >= 0, "both junctions are drawn on the plain model");
  assert.ok(iAlpsPlain < iEveryPlain, "plain: the Alps junction comes before the Everything junction");

  const { rec } = draw(mHover(Mr, 1, 796), { img: imgLoaded() });
  const iAlps = indexOf(rec, "drawImage", [748, 705, 96, 64]);
  const iEvery = indexOf(rec, "drawImage", [472.75, 760, 46.5, 31]);
  assert.ok(iAlps >= 0, "the grown Alps junction is drawn");
  assert.ok(iEvery >= 0, "the Everything junction is drawn");
  assert.ok(iAlps > iEvery, "hovered: the Alps junction comes after the Everything junction");
});

test("38. a fold marker is painted with its strand, before the hovered strand's grown junction", () => {
  const { rec } = draw(mHover(buildM3(), 2, 871), { img: imgLoaded() });
  const iEvery = indexOf(rec, "drawImage", [403.75, 771, 34.5, 23]);
  const iMarker = indexOf(rec, "arc", [533.5, 767, 2.6]);
  const iGrown = indexOf(rec, "drawImage", [823, 716, 96, 64]);
  assert.ok(iEvery >= 0, "the Everything junction is drawn");
  assert.ok(iMarker >= 0, "the fold marker is drawn");
  assert.ok(iGrown >= 0, "the hovered strand's grown junction is drawn");
  assert.ok(iEvery < iMarker, "the marker follows the Everything junction");
  assert.ok(iMarker < iGrown, "the marker precedes the hovered strand's grown junction");
});

test("39. stubs and a hovered stub's label follow the grown junction", () => {
  const M = mHover(buildM2a(), 0, 496);
  const { rec } = draw(M, { img: imgLoaded() });
  mustPath(rec, [[496, 802.3], [496, 813.3]], "grown Snow stub");
  assert.ok(find(rec, "arc", [496, 813.3, 2]), "the stub dot sits at the grown end");
  assert.equal(rec.filter((r, n) => r.op === "moveTo" && argsMatch(r, [496, 793], 0.01) && rec[n + 1] && argsMatch(rec[n + 1], [496, 804], 0.01)).length, 0, "no rest stub is drawn");

  const hover = { kind: "stub", strand: 0, lane: 0, j: 0, i: idx("p2"), key: "t:snow" };
  const { rec: hovered } = draw(M, { hover, img: imgLoaded() });
  const knock = must(hovered, "fillRect", [507, 790.3, 120.8, 18], "grown stub label knock-out");
  assert.equal(knock.state.fillStyle, WALL);
  const text = must(hovered, "fillText", ["Snow  3 in all", 511, 803.3], "grown stub label");
  assert.equal(text.state.font, SERIF_12);
  assert.equal(text.state.fillStyle, INK);
});

test("40. grown neighbours are drawn by the grown height: image, shadow and fade, dots when small", () => {
  const { rec } = draw(mHover(buildM2a(), 1, 854.03), { img: imgLoaded() });
  const p4 = must(rec, "drawImage", [919.58, 727.88, 27.36, 18.24], "grown p4");
  assert.equal(p4.state.shadowBlur, 0);
  const p1 = must(rec, "drawImage", [845.38, 714.6, 67.2, 44.8], "grown p1");
  assert.equal(p1.state.shadowBlur, 14);
  const p3 = must(rec, "arc", [955.94, 737, 2], "grown p3 dot");
  assert.ok(near(p3.state.globalAlpha, 0.6406, 0.0001), `p3 dot alpha ${p3.state.globalAlpha}`);
  assert.equal(p3.state.fillStyle, MUTED);
  const p5 = must(rec, "arc", [962.94, 737, 2], "grown p5 dot");
  assert.ok(near(p5.state.globalAlpha, 0.5732, 0.0001), `p5 dot alpha ${p5.state.globalAlpha}`);
});

test("41. a fold marker is drawn once, with its own strand only: not again for the strands below it, and not when no step owns its lane", () => {
  const M = buildM3();
  const once = (model, what) => assert.equal(findAll(draw(model, { img: imgLoaded() }).rec, "arc", [533.5, 767, 2.6]).length, 1, what);
  once(M, "plain: the lane 1 marker is drawn once");
  once(mHover(M, 2, 871), "hovered: the lane 1 marker is drawn once");
  once(mHover(M, 0, 496), "hovering the lower strand: the lane 1 marker is drawn once");
  // A marker on lane 2 lies above the lower strand's step (its upper bound is the strand on lane 2)
  // and at or above the top strand, so no strand's step owns it.
  const stray = { x: 900.5, y: 701, lane: 2, k: 0, i: idx("p2") };
  const { rec } = draw({ ...M, markers: [...M.markers, stray] }, { img: imgLoaded() });
  assert.equal(findAll(rec, "arc", [900.5, 701, 2.6]).length, 0, "a marker outside every strand's step is not drawn");
  assert.equal(findAll(rec, "arc", [533.5, 767, 2.6]).length, 1, "the owned marker is still drawn once");
});
