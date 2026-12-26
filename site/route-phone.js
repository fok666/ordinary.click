// ordinary.click — Route phone layout, pure parts
//
// DOM-free geometry, hint text and escaped HTML for the phone column, parent strip and sheet.

import { fmtNum, shorten } from "./route-data.js";
import { posText, laneName, laneTitle, jointOf } from "./route-lanes.js";
import { forksFor } from "./route-forks.js";
import { esc, leadHtml, fitSize, groupForkRows } from "./route-panel.js";

export const FOCUS_LINE = 0.38;

const SHOWN = 6;
const DATE_FMT = { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }; // p.t is a wall time read as UTC
const NAME_MAX = 26;

export function phoneColumn(D, L, vw) {
  const W = vw - 36;
  const starts = new Set(L.marks.map((m) => m.k));
  const hk = [];
  const py = [];
  let y = 0;
  for (let k = 0; k < L.arr.length; k++) {
    if (starts.has(k)) y += 34;
    hk[k] = Math.round(W / D.P[L.arr[k]].ar);
    py[k] = y;
    y += hk[k] + 60;
  }
  return { W, hk, py, height: y };
}

export function phoneFocus(py, line) {
  let f = 0;
  for (let k = 0; k < py.length; k++) if (py[k] <= line) f = k;
  return f;
}

export function phoneScrollTop(pTop, py, k, vh, rootFirst) {
  return rootFirst ? 0 : Math.ceil(pTop + py[k] - FOCUS_LINE * vh);
}

export function phoneHint(D, L) {
  const f = L.focus;
  if (L.path.length && f >= L.setN) return "Everything · " + fmtNum(D.P[L.arr[f]].i + 1) + " of " + fmtNum(D.N);
  return laneName(D, L) + " · " + fmtNum(f + 1) + " of " + fmtNum(L.setN);
}

export function pleadHtml(D, L) {
  if (!L.path.length) return leadHtml(D, { phone: true });
  const t = laneTitle(D, L, L.focus, 0);
  return '<div class="pttl"><h1>' + esc(t.name) + '</h1><div class="lm">' + esc(t.count) + " · " + esc(t.sub) + "</div></div>";
}

export function pboxHtml(D, L, col, from, to) {
  const marks = new Map(L.marks.map((m) => [m.k, m]));
  let h = "";
  for (let k = from; k < to; k++) {
    const m = marks.get(k);
    if (m)
      h +=
        '<div class="pdv' + (m.join ? " jo" : "") + '"><span>' + esc(m.label) + "</span><i></i>" +
        (m.join ? "" : "<b>" + fmtNum(m.n) + "</b>") + "</div>";
    const p = D.P[L.arr[k]];
    const dims = p.w > 0 && p.h > 0 ? ' width="' + p.w + '" height="' + p.h + '"' : "";
    h +=
      '<figure class="pv" data-k="' + k + '"><img src="' + esc(p.url) + '"' + dims +
      ' alt="" loading="lazy" decoding="async" style="height:' + col.hk[k] + 'px"><figcaption class="pc">' +
      esc(p.desc) + "</figcaption></figure>";
  }
  return h;
}

export function pstripHtml(D, lanes) {
  const d = lanes.length - 1;
  if (!d) return "";
  const par = lanes[d - 1];
  return (
    '<div class="pslab"><span>Parent · tap to return</span><b>' + esc(shorten(laneName(D, par), NAME_MAX)) + " · " +
    fmtNum(par.setN) + '</b></div><canvas class="pcv" id="route-pcv"></canvas>' +
    (d >= 2 ? '<button type="button" class="pmore">' + (d - 1) + " earlier</button>" : "")
  );
}

export function psheetHtml(D, lanes, { earlier = false, more = false } = {}) {
  const d = lanes.length - 1;
  const L = lanes[d];
  const i = L.arr[L.focus];
  const p = D.P[i];
  let h =
    '<div class="shead"><span>' + posText(D, L, L.focus) + "</span><span>" +
    new Date(p.t * 1000).toLocaleDateString("en", DATE_FMT) + "</span></div>";
  if (/[\p{L}\p{N}]/u.test(p.desc)) h += '<p class="pdesc">' + esc(p.desc) + "</p>";
  if (earlier && d >= 2) {
    h += '<div class="chips">';
    for (let q = d - 2; q >= 0; q--)
      h +=
        '<button type="button" class="chip" data-ret="' + q + '">' + esc(shorten(laneName(D, lanes[q]), NAME_MAX)) +
        "<span>" + fmtNum(lanes[q].setN) + "</span></button>";
    h += "</div>";
  }
  const forks = forksFor(D, L, i);
  if (!forks.length) return h + '<p class="none">Nothing further to open from this photo.</p>';
  h += '<div class="chips">';
  const rows = groupForkRows(forks);
  for (const row of more ? rows : rows.slice(0, SHOWN)) {
    if (row.kind === "time-pair") {
      const { day, week } = row;
      h +=
        '<span class="chip chip-pair"><span class="chip-pair-pre">around that</span>' +
        '<button type="button" class="chip-part" data-fork="' + esc(day.key) +
        '" data-li="' + d + '" data-i="' + i + '" aria-label="around that day">' +
        '<span class="en">day</span><span class="ec">' + fmtNum(day.total) + "</span></button>" +
        '<span class="chip-pair-sep" aria-hidden="true">/</span>' +
        '<button type="button" class="chip-part" data-fork="' + esc(week.key) +
        '" data-li="' + d + '" data-i="' + i + '" aria-label="around that week">' +
        '<span class="en">week</span><span class="ec">' + fmtNum(week.total) + "</span></button></span>";
    } else {
      const f = row.fork;
      h +=
        '<button type="button" class="chip' + (f.rank <= 1 ? " geo" : "") + '" data-fork="' + esc(f.key) +
        '" data-li="' + d + '" data-i="' + i + '" style="font-size:' + fitSize(f.label, 300, 15) + 'px">' +
        esc(f.label) + "<span>" + fmtNum(f.total) + "</span></button>";
    }
  }
  if (!more && rows.length > SHOWN)
    h += '<button type="button" class="chip more" data-more="1">+' + (rows.length - SHOWN) + " more</button>";
  return h + "</div>";
}

const bump = (t) => 0.85 * Math.exp((-t * t) / 6.48) + 0.15 * Math.exp((-t * t) / 20.48);

export function stripRow(D, lanes, W) {
  const d = lanes.length - 1;
  if (!d) return { items: [], tick: null, yc: 38 };
  const par = lanes[d - 1];
  const j = jointOf(lanes, d - 1);
  const lo = Math.max(0, j - 160);
  const hi = Math.min(par.total - 1, j + 160);
  const row = [];
  for (let k = lo; k <= hi; k++) {
    let h = 4 + 52 * bump(k - j);
    let w;
    if (h < 10) h = w = 4;
    else w = h * D.P[par.arr[k]].ar;
    const prev = row[row.length - 1];
    row.push({ k, i: par.arr[k], x: prev ? prev.x + prev.w / 2 + 6 + w / 2 : 0, w, h });
  }
  let rest = W / 2 - row[j - lo].x;
  const first = row[0];
  const last = row[row.length - 1];
  const left = first.x - first.w / 2 + rest;
  const right = last.x + last.w / 2 + rest;
  if (lo === 0 && left > 4 && right > W - 4) rest -= Math.min(left - 4, right - (W - 4));
  else if (hi === par.total - 1 && right < W - 4 && left < 4) rest += Math.min(W - 4 - right, 4 - left);
  const items = row
    .map((r) => ({ ...r, x: r.x + rest }))
    .filter((r) => r.x - r.w / 2 >= 4 && r.x + r.w / 2 <= W - 4);
  const cur = lanes[d];
  const jp = cur.J ?? cur.rootJ;
  const at = jp != null && par.pos[jp] >= 0 ? items.find((r) => r.k === par.pos[jp]) : null;
  return { items, tick: at ? { x: at.x - 0.5, y: 38 - at.h / 2 - 8 } : null, yc: 38 };
}

export function nearestStrip(row, x) {
  let best = null;
  let bd = Infinity;
  for (const r of row.items) {
    const dist = Math.abs(r.x - x);
    if (dist < bd) {
      bd = dist;
      best = r.k;
    }
  }
  return best;
}
