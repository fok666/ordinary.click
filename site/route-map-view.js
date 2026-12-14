// Route map view: paints the route map on the desk canvas and forwards pointer events.
import { mapModel, hoverModel } from "./route-geometry.js";
import { hitTest, panelTarget, returnTarget, forkTarget, cursorFor, scrubAt } from "./route-hit.js";
import { drawMap } from "./route-draw.js";
import { mapCandidates } from "./route-forks.js";
import { noteHtml } from "./route-tiprow.js";

const HEAD = 64;
const CLOSE_MS = 280;

const sameHov = (a, b) => a === b || (a && b && a.q === b.q && a.x === b.x);
const sameTarget = (a, b) => (a && b ? a.lane === b.lane && a.i === b.i : a === b);

export function createMapView({ doc, win, D, state, env, colors, onHover, onOpenChange = () => {} } = {}) {
  const canvas = doc.getElementById("route-map");
  const maphit = doc.getElementById("route-maphit");
  const box = doc.getElementById("route-fnote-box");
  const ctx = canvas.getContext("2d");
  let C = colors;
  let M = null; // the painted model
  let frame = null;
  let pf = { branches: [], dropped: [] }; // the last painted frame's branches and dropped forks
  let noteOpen = false;
  let noteWritten = "";
  const candsOf = new WeakMap();
  let opened = false;
  let closeTimer = null;
  let pointer = null;
  let hover = null; // the hit under the pointer
  let hov = null; // the hovered strand {q, x}: grown while a strand photo is under the pointer
  let moveHit = null; // {x, y, hit}: the hit the last pointermove applied, reused by a click on the same point
  let target = null; // the panel target reported for it
  let dragging = false;
  let dead = false;
  const images = new Map();

  const isOpen = () => !state.autoHide || opened;

  // drawMap reads photos through M.D, which mapModel does not carry
  const model = () => {
    const lanes = state.lanes;
    const lane = lanes[lanes.length - 1];
    if (!candsOf.has(lane)) candsOf.set(lane, mapCandidates(D, lane));
    return {
      ...mapModel({
        D,
        lanes,
        visible: state.visibleStrands(),
        open: isOpen(),
        vw: win.innerWidth,
        vh: win.innerHeight,
      }),
      D,
      cands: candsOf.get(lane),
    };
  };

  const hitAt = (m, x, y) => hitTest(m, x, y, { branches: pf.branches });

  const inNote = (ev) => !!(ev.target && ev.target.closest && ev.target.closest("#route-fnote-box"));

  function writeNote() {
    if (!M) return;
    const html = noteHtml(pf.dropped, noteOpen, M.d, M.lanes[M.d]);
    if (html === noteWritten) return;
    noteWritten = html;
    box.innerHTML = html;
  }

  function closeNote() {
    if (!noteOpen) return;
    noteOpen = false;
    writeNote();
  }

  const painted = () => M || model();

  const xy = (ev) => {
    const r = canvas.getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  };

  function setHover(hit) {
    hover = hit;
    const next = panelTarget(hit);
    if (!sameTarget(next, target)) {
      target = next;
      onHover(next);
    }
    maphit.style.cursor = cursorFor(hit);
  }

  // Applies a hit: sets the hover and keeps or moves the hovered strand (a stub on it keeps it).
  function applyHit(hit) {
    setHover(hit);
    if (hit && hit.kind === "photo") hov = { q: hit.strand, x: pointer[0] };
    else if (!(hit && hit.kind === "stub" && hov && hov.q === hit.strand)) hov = null;
  }

  function clearHover() {
    pointer = null;
    hover = null;
    hov = null;
    moveHit = null;
    maphit.style.cursor = "default";
    if (target) {
      target = null;
      onHover(null);
    }
  }

  function img(photo, big) {
    const url = big ? photo.url : photo.thumb;
    if (!images.has(url)) images.set(url, env.loadImage(url, () => draw("image")));
    return images.get(url);
  }

  function paint() {
    frame = null;
    if (dead) return;
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const dpr = win.devicePixelRatio || 1;
    const base = model();
    M = hoverModel(base, hov);
    const w = Math.round(vw * dpr);
    const h = Math.round((vh - HEAD) * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh - HEAD);
    if (pointer) {
      const was = hov;
      const hit = hitAt(M, pointer[0], pointer[1]);
      applyHit(hit);
      if (moveHit && moveHit.x === pointer[0] && moveHit.y === pointer[1]) moveHit.hit = hit;
      if (!sameHov(hov, was)) M = hoverModel(base, hov);
    }
    const f = drawMap(ctx, M, C, { hover, img });
    pf = { branches: (f && f.branches) || [], dropped: (f && f.dropped) || [] };
    writeNote();
    maphit.style.top = M.top + "px";
    maphit.style.height = M.maph + "px";
  }

  function draw(reason) {
    if (dead) return;
    if (reason === "structure") {
      clearHover();
      pf.branches = [];
      closeNote();
    }
    if (frame == null) frame = env.raf.request(paint);
  }

  const onMove = (ev) => {
    if (inNote(ev)) {
      clearHover();
      draw();
      return;
    }
    const [x, y] = xy(ev);
    pointer = [x, y];
    const m = painted();
    if (dragging) {
      moveHit = null;
      state.setFocus(scrubAt(m, x, m.top + 1));
      return;
    }
    const hit = hitAt(m, x, y);
    applyHit(hit);
    moveHit = { x, y, hit };
    draw();
  };
  const onDown = (ev) => {
    if (ev.button !== 0 || inNote(ev)) return;
    const [x, y] = xy(ev);
    const m = painted();
    if (forkTarget(hitAt(m, x, y))) return;
    const k = scrubAt(m, x, y);
    if (k == null) return;
    dragging = true;
    state.setFocus(k);
  };
  const onUp = () => {
    dragging = false;
  };
  const onEnter = () => {
    env.clock.clearTimeout(closeTimer);
    closeTimer = null;
    if (state.autoHide && !opened) {
      opened = true;
      onOpenChange();
      draw();
    }
  };
  const onLeave = () => {
    clearHover();
    if (state.autoHide && opened) {
      closeTimer = env.clock.setTimeout(() => {
        closeTimer = null;
        opened = false;
        closeNote();
        onOpenChange();
        draw();
      }, CLOSE_MS);
    }
  };
  const onClick = (ev) => {
    if (inNote(ev)) {
      if (ev.target.closest("[data-fnote]")) {
        noteOpen = !noteOpen;
        writeNote();
        return;
      }
      const f = ev.target.closest("[data-fork]");
      if (f) state.fork(+f.dataset.li, +f.dataset.i, f.dataset.fork);
      return;
    }
    const [x, y] = xy(ev);
    const reuse = moveHit && Math.abs(x - moveHit.x) <= 1 && Math.abs(y - moveHit.y) <= 1;
    const hit = reuse ? moveHit.hit : hitAt(painted(), x, y);
    const f = forkTarget(hit);
    if (f) {
      state.fork(f.lane, f.i, f.key);
      return;
    }
    const r = returnTarget(state.lanes, hit);
    if (r) state.returnTo(r.lane, r.k);
  };

  const handlers = {
    pointermove: onMove,
    pointerdown: onDown,
    pointerenter: onEnter,
    pointerleave: onLeave,
    click: onClick,
  };
  for (const [type, fn] of Object.entries(handlers)) maphit.addEventListener(type, fn);
  win.addEventListener("pointerup", onUp);

  return {
    draw,
    isOpen,
    setColors(next) {
      C = next;
      draw("colors");
    },
    destroy() {
      dead = true;
      if (frame != null) env.raf.cancel(frame);
      frame = null;
      env.clock.clearTimeout(closeTimer);
      closeTimer = null;
      for (const [type, fn] of Object.entries(handlers)) maphit.removeEventListener(type, fn);
      win.removeEventListener("pointerup", onUp);
    },
  };
}
