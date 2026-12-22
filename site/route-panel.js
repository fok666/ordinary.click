// ordinary.click — Route panel
//
// Pure, DOM-free escaped HTML for the info panel, root lead and title bar.

import { fmtNum, coordsText, proseText } from "./route-data.js";
import { posText, laneName, laneTitle } from "./route-lanes.js";
import { forksFor, countText, startsList } from "./route-forks.js";
import { timeForks, whenHref } from "./time-forks.js";

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
}

const SHOWN = 6;
// Fork ranks from route-forks.js: geo forks sort first (rank <= 1), collections are rank 2.
const GEO_MAX_RANK = 1;
const COLLECTION_RANK = 2;
const DATE_FMT = { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }; // p.t is a wall time read as UTC

export function panelHtml(D, lanes, view, { more = false } = {}) {
  const L = lanes[view.lane];
  const i = view.i;
  const p = D.P[i];
  let h = '<div class="no">' + posText(D, L, L.pos[i]) + "</div>";
  if (view.lane !== lanes.length - 1) h += '<div class="pin">in ' + esc(laneName(D, L)) + "</div>";
  h += '<div class="ptitle">' + new Date(p.t * 1000).toLocaleDateString("en", DATE_FMT) + "</div>";
  if (p.gps) h += '<div class="coord">' + coordsText(p.lat, p.lng) + "</div>";
  h += whenHtml(D, i);
  const prose = proseText(p.desc);
  if (/[\p{L}\p{N}]/u.test(prose)) h += '<p class="pdesc">' + esc(prose) + "</p>";
  h += '<div class="rule"></div>';
  const forks = forksFor(D, L, i);
  if (!forks.length) return h + '<p class="none">Nothing further to open from this photo.</p>';
  h += '<div class="exh">Drill into</div><div class="exits">';
  for (const f of (more ? forks : forks.slice(0, SHOWN))) {
    const geo = f.rank <= GEO_MAX_RANK;
    h +=
      '<button type="button" class="exit' + (geo ? " geo" : "") + '" data-fork="' + esc(f.key) +
      '" data-li="' + view.lane + '" data-i="' + i + '" title="' + esc(f.names.join(" / ")) + '">' +
      '<span class="en" style="font-size:' + fitSize(f.label) + 'px">' + (geo ? '<i class="ring"></i>' : "") + esc(f.label) + "</span> " +
      '<span class="ec">' + (f.sub ? esc(f.sub) + " · " : "") + esc(countText(f)) + "</span></button>";
  }
  if (!more && forks.length > SHOWN)
    h += '<button type="button" class="more" data-more="1">+' + (forks.length - SHOWN) + " more</button>";
  return h + '</div><p class="legend">here = top group of the new lane · in all = its set</p>';
}

const WHEN_LABELS = { day: "that day", week: "that week", month: "that month" };

// "around that day (n) · that week (n) · that month (n)" links to #/when/ pages (docs/specs/time-forks.md D5).
// ponytail: scans all photos per render (3 windows); fine for a few thousand, precompute per date if it lags.
export function whenHtml(D, i) {
  const t = D.P[i].takenAt;
  const forks = t ? timeForks(D.P, t.slice(0, 10)) : [];
  if (!forks.length) return "";
  return '<div class="when">around ' + forks.map((f) =>
    '<a href="' + esc(whenHref(f.date, f.unit)) + '">' + WHEN_LABELS[f.unit] + " (" + fmtNum(f.count) + ")</a>").join(" · ") + "</div>";
}

export function fitSize(label, maxPx = 222, base = 16) {
  const w = Math.max(1, ...String(label).split(/\s+/).map((x) => x.length));
  return Math.max(11, Math.min(base, Math.floor(maxPx / (0.52 * w))));
}

export function leadHtml(D, { width, phone } = {}) {
  const years = D.P.map((p) => new Date(p.t * 1000).getUTCFullYear());
  let h =
    '<section class="lead' + (phone ? " ph" : "") + '"' + (!phone && width != null ? ' style="width:' + width + 'px"' : "") + '><div class="lm">' + fmtNum(D.N) + " photographs · " +
    Math.min(...years) + "–" + Math.max(...years) +
    '</div><h2>Everything</h2><div class="lm sh">Start from</div><div class="starts">';
  for (const s of startsList(D)) {
    const collection = s.rank === COLLECTION_RANK;
    h +=
      '<button type="button" class="start" data-fork="' + esc(s.key) + '" data-li="0" data-i="" title="' +
      esc((collection ? "Collection " : "") + s.label) + '">' +
      '<span class="lbl">' + (collection ? '<span class="pre">Collection</span> ' : "") + esc(s.label) + "</span> " +
      '<span class="ec">' + fmtNum(s.total) + "</span></button>";
  }
  return h + "</div></section>";
}

// Titles this short never shrink or ellipsize in the lane header.
const SHORT_TITLE_MAX = 7;

export function titleHtml(D, L, hidden) {
  if (!L.path.length) return "";
  const t = laneTitle(D, L, L.focus, hidden);
  const open = Array.from(t.name).length <= SHORT_TITLE_MAX ? '<div class="t" style="min-width: 0; flex-shrink: 0">' : '<div class="t">';
  return open + esc(t.name) + '</div><div class="sub">' + esc(t.sub) + '</div><div class="c">' + esc(t.count) + "</div>";
}
