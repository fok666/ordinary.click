// Route map view: paints the route map on the desk canvas and forwards pointer events.
import { mapModel } from "./route-geometry.js";
import { hitTest, panelTarget, returnTarget, cursorFor, scrubAt } from "./route-hit.js";
import { drawMap } from "./route-draw.js";

const HEAD = 64;
const CLOSE_MS = 280;

const sameTarget = (a, b) => (a && b ? a.lane === b.lane && a.i === b.i : a === b);

export function createMapView({ doc, win, D, state, env, colors, onHover, onOpenChange = () => {} } = {}) {
  const canvas = doc.getElementById("route-map");
  const maphit = doc.getElementById("route-maphit");
  const ctx = canvas.getContext("2d");
  let C = colors;
  let M = null; // the painted model
  let frame = null;
  let opened = false;
  let closeTimer = null;
  let pointer = null;
  let hover = null; // the hit under the pointer
  let target = null; // the panel target reported for it
  let dragging = false;
  let dead = false;
  const images = new Map();

  const isOpen = () => !state.autoHide || opened;

  // drawMap reads photos through M.D, which mapModel does not carry
  const model = () => ({
    ...mapModel({
      D,
      lanes: state.lanes,
      visible: state.visibleStrands(),
      open: isOpen(),
      vw: win.innerWidth,
      vh: win.innerHeight,
    }),
    D,
  });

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

  function clearHover() {
    pointer = null;
    hover = null;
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
    M = model();
    const w = Math.round(vw * dpr);
    const h = Math.round((vh - HEAD) * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh - HEAD);
    if (pointer) setHover(hitTest(M, pointer[0], pointer[1]));
    drawMap(ctx, M, C, { hover, img });
    maphit.style.top = M.top + "px";
    maphit.style.height = M.maph + "px";
  }

  function draw(reason) {
    if (dead) return;
    if (reason === "structure") clearHover();
    if (frame == null) frame = env.raf.request(paint);
  }

  const onMove = (ev) => {
    const [x, y] = xy(ev);
    pointer = [x, y];
    const m = painted();
    if (dragging) {
      state.setFocus(scrubAt(m, x, m.top + 1));
      return;
    }
    setHover(hitTest(m, x, y));
    draw();
  };
  const onDown = (ev) => {
    if (ev.button !== 0) return;
    const [x, y] = xy(ev);
    const k = scrubAt(painted(), x, y);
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
        onOpenChange();
        draw();
      }, CLOSE_MS);
    }
  };
  const onClick = (ev) => {
    const [x, y] = xy(ev);
    const r = returnTarget(state.lanes, hitTest(painted(), x, y));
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
