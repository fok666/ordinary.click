// ordinary.click — Route tip row
//
// Pure, DOM-free measured layout of the tip row: divider tick labels, fork
// branches and the fork note markup. Text is measured through an injected
// measure(text, font) with font 'mono', 'serif' or 'join'.

import { fmtNum } from "./route-data.js";
import { esc } from "./route-panel.js";
import { countText } from "./route-forks.js";
import { GX0 } from "./route-geometry.js";

const overlaps = (a, b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
const hits = (box, list) => list.some((o) => overlaps(box, o));

// Unhovered label of a tick: the first fallback that fits maxW and clears every earlier obstacle.
function fitLabel(t, top, measure, obstacles) {
  if (t.maxW < 40) return null;
  const options = t.join ? [t.label, "Everything"] : [t.label + " · " + fmtNum(t.n), t.label];
  for (const text of options) {
    const width = measure(text, t.join ? "join" : "mono");
    if (width > t.maxW) continue;
    const box = { x1: t.x + 3, x2: t.x + width + 8, y1: top + 2, y2: top + 16 };
    if (!hits(box, obstacles)) return { text, box };
  }
  return null;
}

// Where the hovered tick's full label floats.
function hoverPlace(M, t, measure) {
  const { top, sc } = M;
  const gx1 = sc.gx1;
  const text = t.join ? t.label : t.label + " · " + fmtNum(t.n);
  const w = measure(text, t.join ? "join" : "mono");
  const joinTick = M.ticks.find((k) => k.join);
  const jr =
    joinTick && joinTick.mi !== t.mi
      ? { x1: joinTick.x + 3, x2: joinTick.x + measure(joinTick.label, "join") + 13, y1: top + 1, y2: top + 17 }
      : null;
  const boxAt = (lx, ly) => ({ x1: lx - 4, x2: lx + w + 4, y1: ly - 12, y2: ly + 4 });
  const places = [
    [t.x + 5, top + 13],
    [t.x - 5 - w, top + 13],
    [t.x + 5, top + 44],
    [t.x - 5 - w, top + 44],
  ];
  let at = null;
  for (const [lx, ly] of places) {
    if (lx >= GX0 && lx + w + 8 <= gx1 && !(jr && overlaps(boxAt(lx, ly), jr))) {
      at = [lx, ly];
      break;
    }
  }
  if (!at) at = [t.x + 5 + w + 8 > gx1 ? t.x - 5 - w : t.x + 5, top + 13];
  return { mi: t.mi, x: t.x, join: !!t.join, text, w, lx: at[0], ly: at[1], box: boxAt(at[0], at[1]) };
}

// Divider tick labels and the hovered tick's floating label.
export function tickLayout(M, measure, hovMi) {
  const { top, tipY, sc } = M;
  const note = { x1: sc.gx1 - 270, x2: sc.gx1 + 4, y1: top, y2: top + 18 };
  const order = [...M.ticks.filter((t) => t.join), ...M.ticks.filter((t) => !t.join)];

  const hoveredTick = hovMi == null ? null : M.ticks.find((t) => t.mi === hovMi);
  const hovered = hoveredTick ? hoverPlace(M, hoveredTick, measure) : null;

  const build = (obstacles, skipMi) => {
    const labels = [];
    for (const t of order) {
      obstacles.push({ x1: t.x - 2, x2: t.x + 2, y1: top, y2: tipY + 8 });
      if (t.mi === skipMi) continue;
      const fit = fitLabel(t, top, measure, obstacles);
      if (!fit) continue;
      obstacles.push(fit.box);
      labels.push({ mi: t.mi, x: t.x, join: !!t.join, text: fit.text });
    }
    return labels;
  };

  const stable = [note];
  const unhovered = build(stable, null);
  if (!hovered) return { obstacles: stable, labels: unhovered, hovered: null };
  const labels = build([note, hovered.box], hovered.mi);
  return { obstacles: stable, labels, hovered };
}

// Places the candidates along the tip row; the rest are dropped.
export function placeBranches(M, cands, measure, obstacles, N) {
  const { top, tipY, sc } = M;
  const L = M.lanes[M.d];
  const taken = obstacles.slice();
  const placed = [];
  const dropped = [];
  for (const c of cands) {
    const lw = measure(c.label, c.geo ? "mono" : "serif");
    const cw = measure(fmtNum(c.total), "mono");
    const w = lw + cw + 12;
    const xs = L.total > 1 ? sc.gx0 + (sc.gw * c.first) / (L.total - 1) : sc.gx0;
    let spot = null;
    for (const row of [top + 46, top + 12]) {
      for (const side of [1, -1]) {
        const lx = side === 1 ? xs + 7 : xs - 7 - w;
        if (lx < GX0 || lx + w > sc.gx1) continue;
        const labelBox = { x1: lx - 3, x2: lx + w + 3, y1: row - 11, y2: row + 5 };
        const stem = { x1: xs - 2, x2: xs + 2, y1: Math.min(tipY, row) - 2, y2: Math.max(tipY, row) + 2 };
        if (hits(labelBox, taken) || hits(stem, taken)) continue;
        spot = { row, side, lx, labelBox, stem };
        break;
      }
      if (spot) break;
    }
    if (!spot) {
      dropped.push(c);
      continue;
    }
    taken.push(spot.labelBox, spot.stem);
    placed.push({
      key: c.key,
      label: c.label,
      total: c.total,
      geo: !!c.geo,
      first: c.first,
      lane: M.d,
      i: L.arr[c.first],
      xs,
      row: spot.row,
      side: spot.side,
      lx: spot.lx,
      lw,
      cw,
      w,
      lineW: Math.max(1, Math.min(2.5, 0.9 + 2.2 * Math.sqrt(c.total / N))),
      labelBox: spot.labelBox,
      hit: { x1: Math.min(spot.lx, xs) - 3, x2: Math.max(spot.lx + w, xs) + 3, y1: spot.row - 12, y2: spot.row + 6 },
    });
  }
  return { placed, dropped };
}

// The fork note button and, when open, the list of dropped forks.
export function noteHtml(dropped, open, li, L) {
  if (!dropped.length) return "";
  const f = dropped[0];
  const more = dropped.length >= 2 ? " and " + (dropped.length - 1) + " more" : "";
  let html =
    '<button type="button" class="route-note" data-fnote="1" aria-expanded="' +
    (open ? "true" : "false") +
    '">' +
    esc(f.label) +
    " " +
    fmtNum(f.total) +
    more +
    " · " +
    (open ? "hide" : "all forks") +
    "</button>";
  if (open) {
    html +=
      '<div class="route-fmore">' +
      dropped
        .map(
          (c) =>
            '<button type="button" class="route-fitem" data-fork="' +
            esc(c.key) +
            '" data-li="' +
            li +
            '" data-i="' +
            L.arr[c.first] +
            '">' +
            esc(c.label) +
            "<span>" +
            countText(c) +
            "</span></button>",
        )
        .join("") +
      "</div>";
  }
  return html;
}
