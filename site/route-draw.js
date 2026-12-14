// ordinary.click — Route draw
//
// Theme colours and canvas drawing of the route map against any canvas-like
// 2D context; no DOM, no Image creation (images come from an injected img()).

import { fmtNum } from "./route-data.js";
import { laneName } from "./route-lanes.js";
import { stubEnds, junctionH } from "./route-geometry.js";
import { tickLayout, placeBranches } from "./route-tiprow.js";

export const MONO = 'ui-monospace, "SF Mono", Menlo, monospace';

const LEFT = 44;
const SHADOW = "rgba(50,35,20,0.3)";
const TAU = Math.PI * 2;

export function alpha(color, a) {
  let h = color.replace("#", "");
  if (h.length === 3) h = h.replace(/./g, "$&$&");
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export function themeColors(read) {
  const v = (name) => String(read(name)).trim();
  const ink = v("--fg");
  const muted = v("--muted");
  return {
    wall: v("--bg"),
    ink,
    muted,
    hairline: v("--border-strong"),
    placeholder: v("--border"),
    cont: alpha(ink, 0.2),
    tickPast: alpha(muted, 0.45),
    serif: v("--serif"),
  };
}

export function fitText(ctx, text, maxW) {
  const fits = (s) => ctx.measureText(s).width <= maxW;
  if (fits(text)) return text;
  const words = text.split(" ");
  for (let n = words.length - 1; n >= 1; n--) {
    const s = words.slice(0, n).join(" ") + " …";
    if (fits(s)) return s;
  }
  for (let n = text.length - 1; n >= 1; n--) {
    const s = text.slice(0, n) + "…";
    if (fits(s)) return s;
  }
  return "…";
}

export function tickLabel(ctx, mark, maxW) {
  if (maxW < 40) return "";
  const options = mark.join ? [mark.label, "Everything"] : [mark.label + " · " + fmtNum(mark.n), mark.label];
  return options.find((s) => ctx.measureText(s).width <= maxW) || "";
}

const circle = (ctx, x, y, r) => {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
};

// The photo record for a photo index: the model's data when it carries any.
const photoOf = (M, i) => (M.D ? M.D.P[i] : { i });

// The items a strand draws: its grown ones while hovered, else its rest layout's.
const shownItems = (S) => (S.grown ? S.grown.items : S.layout.items);

// A photo of height h centred at (x, y): a dot under 10 px, else its image or a placeholder.
function paintPhoto(ctx, C, img, photo, x, y, w, h, a, shadow) {
  ctx.save();
  ctx.globalAlpha = a;
  if (h < 10) {
    ctx.fillStyle = C.muted;
    circle(ctx, x, y, 2);
    ctx.fill();
  } else {
    if (shadow) {
      ctx.shadowColor = SHADOW;
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 6;
    } else {
      ctx.shadowBlur = 0;
    }
    const im = img(photo, h >= 160);
    if (im && im.complete && im.naturalWidth > 0) {
      ctx.drawImage(im, x - w / 2, y - h / 2, w, h);
    } else {
      ctx.fillStyle = C.placeholder;
      ctx.fillRect(x - w / 2, y - h / 2, w, h);
    }
  }
  ctx.restore();
}

// Name in serif then count in mono beside it, the name fitted to the gutter.
function nameAndCount(ctx, C, name, count, namePx, countPx, y, gx0) {
  ctx.font = `${countPx}px ${MONO}`;
  const countW = ctx.measureText(count).width;
  ctx.font = `${namePx}px ${C.serif}`;
  const shown = fitText(ctx, name, gx0 - LEFT - 22 - countW);
  ctx.fillStyle = C.ink;
  ctx.fillText(shown, LEFT, y);
  const nameW = ctx.measureText(shown).width;
  ctx.font = `${countPx}px ${MONO}`;
  ctx.fillStyle = C.muted;
  ctx.fillText(count, LEFT + nameW + 8, y);
}

// Fonts of the measured tip-row text kinds.
const fontOf = (C, kind) => (kind === "mono" ? `10.5px ${MONO}` : kind === "join" ? `italic 12px ${C.serif}` : `12px ${C.serif}`);

function drawBranch(ctx, C, b) {
  ctx.save();
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = b.lineW;
  ctx.setLineDash(b.geo ? [3, 3] : []);
  ctx.beginPath();
  ctx.moveTo(b.xs, b.tipY);
  ctx.lineTo(b.xs, b.row);
  ctx.lineTo(b.xs + 6 * b.side, b.row);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = C.wall;
  ctx.fillRect(b.lx - 3, b.row - 11, b.w + 6, 16);
  ctx.font = fontOf(C, b.geo ? "mono" : "serif");
  ctx.fillStyle = C.ink;
  ctx.fillText(b.label, b.lx, b.row + 4);
  ctx.font = fontOf(C, "mono");
  ctx.fillStyle = C.muted;
  ctx.fillText(fmtNum(b.total), b.lx + b.lw + 8, b.row + 4);
}

function drawTipRow(ctx, M, C, hover) {
  const { gx0, gw } = M.sc;
  const { tipY } = M;
  ctx.fillStyle = C.ink;
  ctx.fillRect(M.entryX - 0.5, tipY - 4, 1, 8);
  nameAndCount(ctx, C, M.tip.name, M.tip.count, 14, 10.5, tipY + 5, gx0);
  ctx.fillStyle = C.hairline;
  ctx.fillRect(gx0, tipY, gw, 1);
  for (const t of M.photoTicks) {
    ctx.fillStyle = t.past ? C.tickPast : C.muted;
    ctx.fillRect(t.x - 0.5, tipY - 2, 1.2, 4);
  }
  const ticks = [...M.ticks.filter((t) => t.join), ...M.ticks.filter((t) => !t.join)];
  for (const t of ticks) {
    ctx.fillStyle = t.join ? C.ink : C.muted;
    ctx.fillRect(t.x - 0.5, tipY - 7, 1, 14);
  }
  const measure = (text, kind) => {
    ctx.font = fontOf(C, kind);
    return ctx.measureText(text).width;
  };
  const layout = tickLayout(M, measure, hover && hover.kind === "tick" ? hover.mi : null);
  for (const l of layout.labels) {
    const color = l.join ? C.ink : C.muted;
    const kind = l.join ? "join" : "mono";
    const width = measure(l.text, kind);
    ctx.fillStyle = C.wall;
    ctx.fillRect(l.x + 1, M.top + 2, width + 9, 14);
    ctx.fillStyle = color;
    ctx.fillText(l.text, l.x + 5, M.top + 13);
  }
  const N = M.D ? M.D.N : M.lanes[0].total;
  const { placed, dropped } = placeBranches(M, M.cands || [], measure, layout.obstacles, N);
  for (const b of placed) drawBranch(ctx, C, { ...b, tipY });
  const h = layout.hovered;
  if (h) {
    ctx.fillStyle = C.wall;
    ctx.fillRect(h.box.x1, h.box.y1, h.box.x2 - h.box.x1, h.box.y2 - h.box.y1);
    ctx.font = fontOf(C, h.join ? "join" : "mono");
    ctx.fillStyle = C.ink;
    ctx.fillText(h.text, h.lx, h.ly);
  }
  ctx.fillStyle = C.ink;
  ctx.fillRect(M.posX - 1, tipY - 9, 2, 18);
  const branches = placed.map((b) => ({
    key: b.key,
    label: b.label,
    total: b.total,
    lane: b.lane,
    i: b.i,
    x1: b.hit.x1,
    x2: b.hit.x2,
    y1: b.hit.y1,
    y2: b.hit.y2,
  }));
  return { branches, dropped };
}

// Short lines under a strand's junction, each ending in a dot.
function drawStubs(ctx, C, S) {
  for (const e of stubEnds(S, junctionH(S))) {
    ctx.save();
    ctx.globalAlpha = 0.8;
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1;
    ctx.setLineDash(e.geo ? [2, 2] : []);
    ctx.beginPath();
    ctx.moveTo(e.jx, e.by);
    ctx.lineTo(e.ex, e.ey);
    ctx.stroke();
    ctx.fillStyle = C.ink;
    circle(ctx, e.ex, e.ey, 2);
    ctx.fill();
    ctx.restore();
  }
}

// Name of a fold marker's lane: from the data when the model carries it, else from the step key.
function markerLaneName(M, L) {
  if (M.D) return laneName(M.D, L);
  const name = L.path[L.path.length - 1].slice(2);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// Floating label of a hovered stub: fork label and count on a knock-out.
function drawStubLabel(ctx, M, C, hover) {
  const S = M.strands.find((s) => s.q === hover.strand);
  const e = S && stubEnds(S, junctionH(S))[hover.j];
  if (!e) return;
  ctx.font = fontOf(C, "serif");
  const text = e.label + "  " + e.count;
  const tw = ctx.measureText(text).width + 12;
  const lx = e.ex + 15 + tw > M.sc.gx1 ? e.ex - 15 - tw : e.ex + 15;
  const ly = e.ey - 11;
  ctx.fillStyle = C.wall;
  ctx.fillRect(lx - 4, ly - 12, tw + 8, 18);
  ctx.fillStyle = C.ink;
  ctx.fillText(text, lx, ly + 1);
}

// Floating label of a hovered fold marker: lane name and set size beside it.
function drawMarkerLabel(ctx, M, C, hover) {
  const L = M.lanes[hover.lane];
  const name = markerLaneName(M, L);
  const count = fmtNum(L.setN);
  ctx.font = fontOf(C, "serif");
  const nameW = ctx.measureText(name).width;
  ctx.font = fontOf(C, "mono");
  const countW = ctx.measureText(count).width;
  const tw = nameW + countW + 10;
  const lx = hover.x + 8 + tw > M.sc.gx1 ? hover.x - 8 - tw : hover.x + 8;
  ctx.fillStyle = C.wall;
  ctx.fillRect(lx - 4, hover.y - 9, tw + 8, 18);
  ctx.font = fontOf(C, "serif");
  ctx.fillStyle = C.ink;
  ctx.fillText(name, lx, hover.y + 4);
  ctx.font = fontOf(C, "mono");
  ctx.fillStyle = C.muted;
  ctx.fillText(count, lx + nameW + 8, hover.y + 4);
}

// Floating labels of a hovered stub or fold marker, drawn after the markers.
function drawHoverLabels(ctx, M, C, hover) {
  if (hover && hover.kind === "stub") drawStubLabel(ctx, M, C, hover);
  else if (hover && hover.kind === "marker") drawMarkerLabel(ctx, M, C, hover);
}

function drawStep(ctx, C, st) {
  const dy = (st.y2 - st.y1) / 2;
  ctx.save();
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 1;
  ctx.globalAlpha = 0.9;
  ctx.setLineDash(st.dashed ? [2, 3] : []);
  ctx.beginPath();
  ctx.moveTo(st.x1, st.y1);
  ctx.bezierCurveTo(st.x1, st.y1 + dy, st.x2, st.y2 - dy, st.x2, st.y2);
  ctx.stroke();
  ctx.restore();
}

function drawEcho(ctx, M, C, img, S) {
  const { entry, XE, EH, EW: w } = S.layout;
  paintPhoto(ctx, C, img, photoOf(M, entry), XE, S.y, w, EH, 0.85, EH >= 40);
  if (EH < 10) return;
  ctx.save();
  ctx.strokeStyle = C.muted;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 2]);
  ctx.strokeRect(XE - w / 2 - 2.5, S.y - EH / 2 - 2.5, w + 5, EH + 5);
  ctx.restore();
}

function drawStrandLabel(ctx, S, C, gx0) {
  const { label } = S;
  const namePx = [14, 13, 12, 11][Math.min(S.g, 4) - 1];
  ctx.save();
  ctx.globalAlpha = label.alpha;
  const y = label.from !== null ? S.y - 1 : S.y + 0.36 * namePx;
  nameAndCount(ctx, C, label.name, label.count, namePx, S.g <= 2 ? 10.5 : 10, y, gx0);
  if (label.from !== null) {
    ctx.font = `italic 11px ${C.serif}`;
    ctx.fillStyle = C.muted;
    ctx.fillText(fitText(ctx, "from " + label.from, gx0 - LEFT - 16), LEFT, S.y + 13);
  }
  ctx.restore();
}

function drawStrand(ctx, M, C, img, S) {
  const { gx0, gx1 } = M.sc;
  const L = S.layout;
  const shown = shownItems(S);
  ctx.fillStyle = C.ink;
  ctx.fillRect(L.minX, S.y - S.lineW / 2, L.XJ - L.minX, S.lineW);
  ctx.fillStyle = C.cont;
  ctx.fillRect(L.XJ, S.y - 0.5, gx1 - L.XJ, 1);
  drawStep(ctx, C, M.steps.find((st) => st.from === S.q));
  if (L.entry != null) drawEcho(ctx, M, C, img, S);
  const items = shown.map((it, n) => [it, n]).sort((a, b) => a[0].h - b[0].h || a[1] - b[1]);
  for (const [it] of items) {
    paintPhoto(ctx, C, img, photoOf(M, it.i), it.x, S.y, it.w, it.h, it.alpha, it.h >= 40);
  }
  const junction = shown.find((it) => it.k === L.s);
  if (S.frame && junction) {
    const jh = junctionH(S);
    const jw = S.grown ? S.grown.jw : junction.w;
    ctx.save();
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.strokeRect(L.XJ - jw / 2 - 4, S.y - jh / 2 - 4, jw + 8, jh + 8);
    ctx.restore();
  }
  if (S.label) drawStrandLabel(ctx, S, C, gx0);
}

// The markers on strand n's step: lanes between it and the strand above (or the top lane).
function drawMarkers(ctx, M, C, hover, n) {
  const upQ = n ? M.strands[n - 1].q : M.lanes.length - 1;
  const q = M.strands[n].q;
  for (const m of M.markers) {
    if (m.lane <= q || m.lane >= upQ) continue;
    const hot = hover && hover.kind === "marker" && hover.lane === m.lane && hover.k === m.k;
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = C.wall;
    ctx.strokeStyle = hot ? C.ink : C.muted;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    circle(ctx, m.x, m.y, 2.6);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

function drawHover(ctx, M, C, img, hover) {
  if (!hover) return;
  const S = M.strands.find((s) => s.q === hover.strand);
  if (!S) return;
  if (hover.kind === "photo") {
    const it = shownItems(S).find((x) => x.k === hover.k && x.i === hover.i);
    if (!it) return;
    ctx.fillStyle = C.ink;
    ctx.fillRect(it.x - it.w / 2, S.y + Math.max(it.h, 4) / 2 + 4, Math.max(it.w, 4), 1.5);
  } else if (hover.kind === "echo") {
    const { XE, EH, EW: w } = S.layout;
    ctx.fillStyle = C.wall;
    ctx.fillRect(XE - w / 2 - 4, S.y - EH / 2 - 4, w + 8, EH + 8);
    paintPhoto(ctx, C, img, photoOf(M, hover.i), XE, S.y, w, EH, 1, true);
    ctx.save();
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.strokeRect(XE - w / 2 - 3, S.y - EH / 2 - 3, w + 6, EH + 6);
    ctx.restore();
    ctx.fillStyle = C.ink;
    ctx.fillRect(XE - w / 2, S.y + EH / 2 + 5, w, 1.5);
  }
}

export function drawMap(ctx, M, C, { hover, img } = {}) {
  ctx.save();
  const frame = drawTipRow(ctx, M, C, hover);
  // Strands in model order, the hovered one last so its grown photos overlay the others.
  const order = M.strands.map((S, n) => n);
  if (M.hov) order.sort((a, b) => (M.strands[a].q === M.hov.q) - (M.strands[b].q === M.hov.q));
  for (const n of order) {
    const S = M.strands[n];
    drawStrand(ctx, M, C, img, S);
    drawStubs(ctx, C, S);
    drawMarkers(ctx, M, C, hover, n);
  }
  drawHover(ctx, M, C, img, hover);
  drawHoverLabels(ctx, M, C, hover);
  ctx.restore();
  return frame;
}

// Paints the phone parent strip from a stripRow result: its photos, then the junction tick.
export function drawStrip(ctx, D, row, C, { img } = {}) {
  for (const it of row.items) paintPhoto(ctx, C, img, D.P[it.i], it.x, row.yc, it.w, it.h, 1, false);
  if (row.tick) {
    ctx.fillStyle = C.ink;
    ctx.fillRect(row.tick.x, row.tick.y, 1, 6);
  }
}
