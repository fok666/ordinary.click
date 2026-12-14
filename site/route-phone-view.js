// ordinary.click — Route phone layout, DOM part
//
// Writes the phone column, lead, parent strip and fork sheet, draws the strip canvas and turns
// taps and window scrolls into state changes. The pure parts live in route-phone.js.

import { drawStrip } from "./route-draw.js";
import {
  FOCUS_LINE,
  phoneColumn,
  phoneFocus,
  phoneScrollTop,
  phoneHint,
  pleadHtml,
  pboxHtml,
  pstripHtml,
  psheetHtml,
  stripRow,
  nearestStrip,
} from "./route-phone.js";

const LOCK_MS = 250;
const FIRST = 80;
const AHEAD = 40;
const EXTEND = 120;

export function createPhone({ doc, win, D, state, env, colors } = {}) {
  const el = (id) => doc.getElementById(id);
  const plead = el("route-plead");
  const pbox = el("route-pbox");
  const pstrip = el("route-pstrip");
  const psheet = el("route-psheet");
  const hint = el("route-hint");

  let C = colors;
  let col = null;
  let pTop = 0;
  let rendered = 0;
  let earlier = false;
  let more = false;
  let lockTimer = null;
  let row = null;
  const images = new Map();

  const cur = () => state.lanes[state.lanes.length - 1];

  function startLock() {
    if (lockTimer !== null) env.clock.clearTimeout(lockTimer);
    lockTimer = env.clock.setTimeout(() => {
      lockTimer = null;
    }, LOCK_MS);
  }

  function routeScroll(top) {
    startLock();
    win.scrollTo({ top, behavior: "instant" });
  }

  const rootFirst = (k) => state.lanes.length === 1 && k === 0;

  function img(photo, big) {
    const url = big ? photo.url : photo.thumb;
    if (!images.has(url)) images.set(url, env.loadImage(url, drawCanvas));
    return images.get(url);
  }

  function drawCanvas() {
    const canvas = el("route-pcv");
    if (!canvas) return;
    const W = canvas.clientWidth || win.innerWidth - 36;
    const H = canvas.clientHeight || 76;
    const dpr = win.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    row = stripRow(D, state.lanes, W);
    drawStrip(ctx, D, row, C, { img });
  }

  function renderSheet() {
    const lanes = state.lanes;
    const L = cur();
    psheet.innerHTML = psheetHtml(D, lanes, { earlier, more });
    pstrip.innerHTML = pstripHtml(D, lanes);
    if (lanes.length > 1) plead.innerHTML = pleadHtml(D, L);
    hint.textContent = phoneHint(D, L);
    drawCanvas();
  }

  function extend(k) {
    if (k + AHEAD <= rendered) return;
    const L = cur();
    const from = rendered;
    rendered = Math.min(L.total, k + EXTEND);
    pbox.insertAdjacentHTML("beforeend", pboxHtml(D, L, col, from, rendered));
  }

  function renderFull() {
    const L = cur();
    col = phoneColumn(D, L, win.innerWidth);
    plead.innerHTML = pleadHtml(D, L);
    rendered = Math.min(L.total, L.focus + FIRST);
    pbox.innerHTML = pboxHtml(D, L, col, 0, rendered);
    pTop = pbox.getBoundingClientRect().top + win.scrollY;
    routeScroll(phoneScrollTop(pTop, col.py, L.focus, win.innerHeight, rootFirst(L.focus)));
    renderSheet();
  }

  function render(reason) {
    if (reason === "structure" || reason === "resize") {
      if (reason === "structure") more = false;
      renderFull();
    } else if (reason === "focus" && col) {
      extend(cur().focus);
      renderSheet();
    }
  }

  function onScroll() {
    if (lockTimer !== null || !col) return;
    const k = phoneFocus(col.py, win.scrollY + FOCUS_LINE * win.innerHeight - pTop);
    extend(k);
    state.setFocus(k);
  }

  function fork(target) {
    const b = target.closest("[data-fork]");
    if (!b) return false;
    const { fork: key, li, i } = b.dataset;
    state.fork(+li, i === "" ? null : +i, key);
    return true;
  }

  function onBox(e) {
    const f = e.target.closest("figure[data-k]");
    if (!f) return;
    const k = +f.dataset.k;
    state.setFocus(k);
    routeScroll(phoneScrollTop(pTop, col.py, k, win.innerHeight, rootFirst(k)));
  }

  function onStrip(e) {
    if (e.target.closest(".pmore")) {
      earlier = !earlier;
      renderSheet();
      return;
    }
    const canvas = e.target.closest("#route-pcv");
    if (!canvas || !row) return;
    const k = nearestStrip(row, e.clientX - canvas.getBoundingClientRect().left);
    if (k !== null) state.returnTo(state.lanes.length - 2, k);
  }

  function onSheet(e) {
    if (fork(e.target)) return;
    const r = e.target.closest("[data-ret]");
    if (r) {
      const q = +r.dataset.ret;
      state.returnTo(q, state.lanes[q].focus);
      return;
    }
    if (e.target.closest("[data-more]")) {
      more = true;
      renderSheet();
    }
  }

  const onLead = (e) => fork(e.target);

  win.addEventListener("scroll", onScroll, { passive: true });
  plead.addEventListener("click", onLead);
  pbox.addEventListener("click", onBox);
  pstrip.addEventListener("click", onStrip);
  psheet.addEventListener("click", onSheet);

  return {
    render,
    setColors(next) {
      C = next;
      drawCanvas();
    },
    onRestore() {
      earlier = false;
      more = false;
    },
    destroy() {
      win.removeEventListener("scroll", onScroll);
      plead.removeEventListener("click", onLead);
      pbox.removeEventListener("click", onBox);
      pstrip.removeEventListener("click", onStrip);
      psheet.removeEventListener("click", onSheet);
      if (lockTimer !== null) env.clock.clearTimeout(lockTimer);
      lockTimer = null;
    },
  };
}
