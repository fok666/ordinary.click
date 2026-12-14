// ordinary.click — Route geometry
//
// Pure, DOM-free map model: desk scale, rows, strand layout, steps, markers,
// ticks and the main-lane track. One model feeds both drawing and hit tests.

import { fmtNum } from "./route-data.js";
import { jointOf, laneName } from "./route-lanes.js";
import { stubForks, countText } from "./route-forks.js";

export const GX0 = 196;
export const RGT = 44;
export const PANEL = 300;
export const HEAD = 64;

const DOT = 4;
const DOTMIN = 10;
const DIVW = 28;
const GAPX = 14;
const LEADW = 520;
const LEADMIN = 400;
const DEFAULT_AR = 1.5;
const STUB_MIN = 5;
const STUB_MAX = 11;
const STUB_GAP = 12;

const isShort = (vh) => vh < 800;

// x of the strand anchor k when the route is d lanes deep.
const anchorX = (sc, d, k) => sc.gx0 + (sc.gw * k) / (d + 1);

export function deskScale(vw, vh) {
  const short = isShort(vh);
  const gx1 = vw - PANEL - RGT;
  return { short, botpad: short ? 16 : 20, mainRow: short ? 50 : 56, gx0: GX0, gx1, gw: gx1 - GX0 };
}

export function jhOf(g) {
  return g <= 6 ? [42, 31, 23, 17, 13, 11][g - 1] : Math.max(10, 11 - 2 * (g - 6));
}

export function ehOf(jh) {
  return jh <= DOT ? DOT : Math.max(DOTMIN, Math.round(0.62 * jh));
}

export function mapRows(d, visible, open, mainRow) {
  const rows = [];
  let prev = null;
  for (let q = d - 1; q >= 0; q--) {
    if (!visible.includes(q)) continue;
    const g = d - q;
    const jh = open ? jhOf(g) : DOT;
    let c;
    if (!open) c = mainRow + 6 + 12 * rows.length;
    else if (!prev) c = mainRow + 8 + jh / 2;
    else c = prev.c + jh / 2 + ehOf(prev.jh) / 2 + 8 + (g === 2 || g === 3 ? 2 : 0);
    prev = { q, g, jh, c };
    rows.push(prev);
  }
  if (!prev) return { maph: mainRow, rows };
  const maph = open
    ? prev.c + prev.jh / 2 + (prev.jh >= 20 ? Math.round(Math.max(5, Math.min(11, 0.35 * prev.jh))) + 4 : 4) + 10
    : prev.c + 8;
  return { maph, rows };
}

export function mainGeom(vh, maph) {
  const H = vh - HEAD - (isShort(vh) ? 16 : 20);
  const layTop = H - maph;
  const mainH = Math.max(160, layTop - 8);
  return { H, layTop, mainH, mainPh: mainH - 22 };
}

// Gap between neighbouring items: tight between two dots.
function itemGap(h1, h2) {
  return h1 < DOTMIN && h2 < DOTMIN ? 3 : 7;
}

// Dots right of the junction fade with their distance from it.
function fadeAlpha(side, dist, h) {
  return side > 0 && dist > 1 && h < DOTMIN ? Math.max(0.05, 0.8 * Math.exp(-(dist - 1) / 9)) : 1;
}

export function strandLayout(D, lanes, q, jh, sc) {
  const d = lanes.length - 1;
  const anchor = (k) => anchorX(sc, d, k);
  const L = lanes[q];
  const s = jointOf(lanes, q);
  const EH = ehOf(jh);
  const entry = q >= 1 ? (L.J != null ? L.J : L.rootJ) : null;
  const XE = q >= 1 ? anchor(q) : sc.gx0;
  const XJ = anchor(q + 1);
  // Echo width: the entry photo's own aspect ratio; a 4 px dot below DOTMIN.
  const EW = entry == null ? 0 : EH < DOTMIN ? DOT : EH * D.P[entry].ar;
  const minX = q >= 1 ? XE + 0.4 * EH + 6 : sc.gx0;

  const list = [];
  for (let k = Math.max(0, s - 64); k <= Math.min(L.total - 1, s + 44); k++) {
    const i = L.arr[k];
    if (k !== s && i === entry) continue;
    const dist = Math.abs(k - s);
    const h = dist === 0 ? jh : dist === 1 ? Math.max(DOT, 0.62 * jh) : DOT;
    list.push({ k, i, dist, h, ar: D.P[i].ar, w: h < DOTMIN ? DOT : h * D.P[i].ar, side: Math.sign(k - s) });
  }
  const Q = [];
  let ju = 0;
  list.forEach((it, n) => {
    if (it.k === s) ju = n;
    Q.push(n ? Q[n - 1] + list[n - 1].w / 2 + itemGap(it.h, list[n - 1].h) + it.w / 2 : 0);
  });
  const shift = list.length ? XJ - Q[ju] : 0;
  const hg = growH(jh);
  const full = [];
  const items = [];
  list.forEach((it, n) => {
    const x = Q[n] + shift;
    const grow = it.dist === 0 ? hg : it.dist === 1 ? Math.max(Math.max(DOT, 0.62 * jh), 0.7 * hg) : Math.max(DOT, Math.min(28, 0.4 * hg));
    full.push({ k: it.k, i: it.i, dist: it.dist, side: it.side, ar: it.ar, h: it.h, hGrow: Math.max(it.h, grow), x });
    if (x < minX - it.w / 2 || x > sc.gx1 + it.w / 2) return;
    items.push({
      k: it.k,
      i: it.i,
      x,
      w: it.w,
      h: it.h,
      dist: it.dist,
      side: it.side,
      alpha: fadeAlpha(it.side, it.dist, it.h),
    });
  });
  return { q, s, entry, XE, XJ, EH, EW, minX, items, list: full, ju, gx1: sc.gx1 };
}

// Grown junction height while a strand photo is hovered.
export function growH(jh) {
  return jh <= 4.5 ? jh : Math.min(64, Math.max(46, 1.6 * jh));
}

// Fractional list index of x over a strand's rest centres.
export function restIndex(layout, x) {
  const L = layout.list;
  if (!L.length || x <= L[0].x) return 0;
  const last = L.length - 1;
  if (x >= L[last].x) return last;
  let n = 0;
  while (x > L[n + 1].x) n++;
  return n + (x - L[n].x) / (L[n + 1].x - L[n].x);
}

// Magnified layout of a strand around list index u (m = 1, instant).
export function magnify(layout, u) {
  const L = layout.list;
  const hs = L.map((it, n) => it.h + (it.hGrow - it.h) * Math.exp(-((n - u) ** 2) / 2.4));
  const ws = L.map((it, n) => (hs[n] < DOTMIN ? DOT : hs[n] * it.ar));
  const Q = [];
  L.forEach((_, n) => {
    Q.push(n ? Q[n - 1] + ws[n - 1] / 2 + itemGap(hs[n], hs[n - 1]) + ws[n] / 2 : 0);
  });
  const shift = L.length ? layout.XJ - Q[layout.ju] : 0;
  const items = [];
  L.forEach((it, n) => {
    const x = Q[n] + shift;
    if (x < layout.minX - ws[n] / 2 || x > layout.gx1 + ws[n] / 2) return;
    items.push({
      k: it.k,
      i: it.i,
      x,
      w: ws[n],
      h: hs[n],
      dist: it.dist,
      side: it.side,
      alpha: fadeAlpha(it.side, it.dist, hs[n]),
    });
  });
  return { u, jh: hs[layout.ju], jw: ws[layout.ju], items };
}

// Junction height as drawn: grown when the strand is hovered.
export function junctionH(S) {
  return S.grown ? S.grown.jh : S.jh;
}

// Model with the hovered strand grown; hov = {q, x}.
export function hoverModel(M, hov) {
  const hovered = hov && M.strands.find((S) => S.q === hov.q);
  if (!hovered) return M;
  const u = restIndex(hovered.layout, hov.x);
  const strands = M.strands.map((S) => (S.q === hov.q ? { ...S, grown: magnify(S.layout, u) } : S));
  const { steps, markers } = stepsAndMarkers(M.lanes, strands, M.sc, M.tipY);
  return { ...M, hov: { q: hov.q, x: hov.x, u }, strands, steps, markers };
}

// Stub ends of strand S under a junction drawn h tall; the length follows the rest jh.
export function stubEnds(S, h) {
  const n = S.stubs.length;
  const jx = S.layout.XJ;
  const by = S.y + h / 2 + 2;
  const len = Math.round(Math.max(STUB_MIN, Math.min(STUB_MAX, 0.35 * S.jh)));
  return S.stubs.map((f, j) => ({
    j,
    key: f.key,
    label: f.label,
    count: countText(f),
    geo: f.geo,
    jx,
    by,
    ex: jx + (j - (n - 1) / 2) * STUB_GAP,
    ey: by + len,
  }));
}

// Steps and fold markers of the strands; a step starts at the (grown) junction's top.
function stepsAndMarkers(lanes, strands, sc, tipY) {
  const d = lanes.length - 1;
  const anchor = (k) => anchorX(sc, d, k);
  const steps = [];
  const markers = [];
  strands.forEach((S, n) => {
    const up = n ? strands[n - 1] : null;
    const upQ = up ? up.q : d;
    const s = upQ - S.q - 1;
    const XJ = S.layout.XJ;
    const x1 = XJ;
    const y1 = S.y - junctionH(S) / 2 - 2;
    const straight = !up && s >= 1;
    const x2 = straight ? XJ : anchor(upQ);
    const y2 = straight ? tipY : up ? up.y + up.layout.EH / 2 + 4 : tipY + 3;
    steps.push({ from: S.q, x1, y1, x2, y2, dashed: s > 0, straight });
    for (let i = 1; i <= s; i++) {
      let x, y;
      if (straight) {
        const dir = XJ + 18 + 10 * (s - 1) + 4 <= sc.gx1 ? 1 : -1;
        x = XJ + dir * (18 + 10 * (i - 1));
        y = (y1 + tipY) / 2;
      } else {
        const dy = (y2 - y1) / 2;
        const t = i / (s + 1);
        const u = 1 - t;
        x = u * u * u * x1 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x2;
        y = u * u * u * y1 + 3 * u * u * t * (y1 + dy) + 3 * u * t * t * (y2 - dy) + t * t * t * y2;
      }
      const lane = S.q + i;
      const k = jointOf(lanes, lane);
      markers.push({ x, y, lane, k, i: lanes[lane].arr[k] });
    }
  });
  return { steps, markers };
}

export function mapModel({ D, lanes, visible, open, vw, vh }) {
  const sc = deskScale(vw, vh);
  const d = lanes.length - 1;
  const cur = lanes[d];
  const { maph, rows } = mapRows(d, visible, open, sc.mainRow);
  const top = mainGeom(vh, maph).H - maph;
  const tipY = top + sc.mainRow / 2;
  const anchor = (k) => anchorX(sc, d, k);
  const past = d > 0 && cur.focus >= cur.setN;

  const strands = rows.map((r) => {
    const L = lanes[r.q];
    return {
      q: r.q,
      g: r.g,
      jh: r.jh,
      c: r.c,
      y: top + r.c,
      lineW: r.g === 1 ? 1.5 : r.g === 2 ? 1.3 : r.g === 3 ? 1.1 : 1,
      layout: strandLayout(D, lanes, r.q, r.jh, sc),
      stubs: r.jh >= 20 ? stubForks(D, lanes, r.q) : [],
      frame: r.q === d - 1 && r.jh >= 20,
      label:
        !open || (r.q === 0 && past)
          ? null
          : {
              name: laneName(D, L),
              count: fmtNum(L.setN),
              from: r.g <= 2 && r.q >= 1 ? laneName(D, lanes[r.q - 1]) : null,
              alpha: Math.min(1, Math.max(0, (r.jh - 5) / 6)),
            },
    };
  });

  const { steps, markers } = stepsAndMarkers(lanes, strands, sc, tipY);

  const n = cur.total;
  const X = (k) => sc.gx0 + (n > 1 ? k / (n - 1) : 0) * sc.gw;
  const ticks = cur.marks.map((m, mi) => {
    const x = X(m.k);
    const next = cur.marks[mi + 1];
    return { mi, x, join: m.join, label: m.label, n: m.n, maxW: (next ? X(next.k) : sc.gx1) - x - 10 };
  });
  const photoTicks = [];
  for (let k = 0; k < n; k++) photoTicks.push({ x: X(k), past: d > 0 && k >= cur.setN });

  const everything = d === 0 || past;
  return {
    sc,
    d,
    lanes,
    maph,
    top,
    tipY,
    strands,
    steps,
    markers,
    ticks,
    photoTicks,
    posX: X(cur.focus),
    entryX: anchor(d),
    tip: {
      name: everything ? "Everything" : laneName(D, cur),
      count: fmtNum(everything ? D.N : cur.setN),
    },
  };
}

// D is optional: without it every photo takes the default aspect ratio.
export function mainTrack(L, ph, tw, isRoot, D) {
  const n = L.total;
  const arOf = (k) => (D ? D.P[L.arr[k]].ar : DEFAULT_AR);
  const markAt = new Map(L.marks.map((m, mi) => [m.k, mi]));
  const px = [];
  const pw = [];
  const mx = L.marks.map(() => 0);
  const x0 = isRoot && n ? Math.max(LEADMIN, Math.min(LEADW, tw - ph * arOf(0) - 12)) : 0;
  let x = x0;
  for (let k = 0; k < n; k++) {
    if (markAt.has(k)) {
      mx[markAt.get(k)] = x;
      x += DIVW;
    }
    const w = Math.max(6, ph * arOf(k));
    px.push(x);
    pw.push(w);
    x += w + GAPX;
  }
  const totalW = x + 40;
  const dw = mx.map((m, i) => (i + 1 < mx.length ? mx[i + 1] : totalW) - m);
  const fits = L.marks.map((m, i) => {
    const txt = m.join ? m.label : m.label + " · " + fmtNum(m.n);
    return txt.length * 6.4 + 12 <= dw[i] - 10;
  });
  return { px, pw, mx, dw, fits, totalW, x0 };
}

export function trackFocus(T, scrollLeft, tw) {
  const mid = scrollLeft + tw / 2;
  let best = 0;
  let bd = Infinity;
  T.px.forEach((p, k) => {
    const dd = Math.abs(p + T.pw[k] / 2 - mid);
    if (dd < bd) {
      bd = dd;
      best = k;
    }
  });
  return best;
}

export function scrollFocus(T, scrollLeft, tw, focus, isRoot) {
  const atEnd = scrollLeft <= 1 || scrollLeft >= T.totalW - tw - 1;
  if (atEnd && T.px[focus] >= scrollLeft && T.px[focus] + T.pw[focus] <= scrollLeft + tw) return focus;
  return trackFocus(T, scrollLeft, tw);
}

export function trackScroll(T, k, tw, isRoot) {
  if (isRoot && k === 0) return 0;
  return Math.max(0, T.px[k] + T.pw[k] / 2 - tw / 2);
}
