// ordinary.click — Route panel
//
// Pure, DOM-free escaped HTML for the info panel, root lead and title bar.

import { fmtNum, coordsText, proseText } from "./route-data.js";
import { posText, laneName, laneTitle } from "./route-lanes.js";
import { forksFor, countText, startsList } from "./route-forks.js";

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
}

const SHOWN = 6;
const LEGEND = "here = top group of the new lane · in all = its set";
const DAY_KEY_RE = /^d:(\d{4}-\d{2}-\d{2}),day$/;
// Fork ranks from route-forks.js: geo forks sort first (rank <= 1), collections are rank 2.
const GEO_MAX_RANK = 1;
const COLLECTION_RANK = 2;
const DATE_FMT = { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }; // p.t is a wall time read as UTC

export function groupForkRows(forks) {
  const rows = [];
  for (let k = 0; k < forks.length; k++) {
    const f = forks[k];
    const next = forks[k + 1];
    const m = DAY_KEY_RE.exec(f.key);
    if (m && next && next.key === `d:${m[1]},week`) {
      rows.push({ kind: "time-pair", day: f, week: next });
      k++;
    } else {
      rows.push({ kind: "single", fork: f });
    }
  }
  return rows;
}

export function panelHtml(D, lanes, view, { more = false } = {}) {
  const L = lanes[view.lane];
  const i = view.i;
  const p = D.P[i];
  let h = '<div class="no">' + posText(D, L, L.pos[i]) + "</div>";
  if (view.lane !== lanes.length - 1) h += '<div class="pin">in ' + esc(laneName(D, L)) + "</div>";
  h += '<div class="ptitle">' + new Date(p.t * 1000).toLocaleDateString("en", DATE_FMT) + "</div>";
  if (p.gps) h += '<div class="coord">' + coordsText(p.lat, p.lng) + "</div>";
  const prose = proseText(p.desc);
  if (/[\p{L}\p{N}]/u.test(prose)) h += '<p class="pdesc">' + esc(prose) + "</p>";
  h += '<div class="rule"></div>';
  const forks = forksFor(D, L, i);
  if (!forks.length) return h + '<p class="none">Nothing further to open from this photo.</p>';
  const tip = esc(LEGEND);
  h +=
    '<div class="exh"><span>More</span>' +
    '<button type="button" class="legend-tip" aria-label="' + tip +
    '" data-tip="' + tip + '">?</button></div><div class="exits">';
  const rows = groupForkRows(forks);
  for (const row of (more ? rows : rows.slice(0, SHOWN))) {
    if (row.kind === "time-pair") {
      const { day, week } = row;
      h +=
        '<div class="exit exit-pair">' +
        '<span class="exit-pair-pre">around that</span>' +
        '<button type="button" class="exit-part" data-fork="' + esc(day.key) +
        '" data-li="' + view.lane + '" data-i="' + i + '" title="' + esc(day.names.join(" / ")) +
        '" aria-label="' + esc(day.label) + '"><span class="en">day</span><span class="ec" title="' + tip + '">' +
        esc(countText(day)) + "</span></button>" +
        '<span class="exit-pair-sep" aria-hidden="true">/</span>' +
        '<button type="button" class="exit-part" data-fork="' + esc(week.key) +
        '" data-li="' + view.lane + '" data-i="' + i + '" title="' + esc(week.names.join(" / ")) +
        '" aria-label="' + esc(week.label) + '"><span class="en">week</span><span class="ec" title="' + tip + '">' +
        esc(countText(week)) + "</span></button></div>";
    } else {
      const f = row.fork;
      const geo = f.rank <= GEO_MAX_RANK;
      h +=
        '<button type="button" class="exit' + (geo ? " geo" : "") + '" data-fork="' + esc(f.key) +
        '" data-li="' + view.lane + '" data-i="' + i + '" title="' + esc(f.names.join(" / ")) + '">' +
        '<span class="en" style="font-size:' + fitSize(f.label) + 'px">' + (geo ? '<i class="ring"></i>' : "") + esc(f.label) + "</span> " +
        '<span class="ec" title="' + tip + '">' + (f.sub ? esc(f.sub) + " · " : "") + esc(countText(f)) + "</span></button>";
    }
  }
  h += "</div>";
  if (!more && rows.length > SHOWN)
    h += '<button type="button" class="more" data-more="1">+' + (rows.length - SHOWN) + " more</button>";
  return h;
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
