// Route desktop view outside the canvas: bar title/hint/toggle, main-lane strip, info panel.
import { deskScale, mapRows, mainGeom, mainTrack, trackFocus, trackScroll } from "./route-geometry.js";
import { esc, panelHtml, leadHtml, titleHtml } from "./route-panel.js";
import { shouldHandleKey } from "./route-state.js";
import { fmtNum } from "./route-data.js";

export const HINT = "← → move · ↓ parent · hover a strand, click to return";

const AHEAD = 60;
const TOP = 20;
const SEL_GAP = 7;
const HOVER_MS = 60;

const r2 = (n) => Math.round(n * 100) / 100;

export function stripHtml(D, L, T, { ph, upto, isRoot } = {}) {
  let h = isRoot ? leadHtml(D) : "";
  const last = Math.min(upto, L.total - 1);
  for (let k = 0; k <= last; k++) {
    h +=
      '<figure class="route-ph" data-k="' + k + '" style="left:' + r2(T.px[k]) + "px;top:" + TOP + "px;width:" +
      r2(T.pw[k]) + "px;height:" + r2(ph) + 'px"><img src="' + esc(D.P[L.arr[k]].url) +
      '" alt="" loading="lazy" decoding="async"></figure>';
  }
  L.marks.forEach((m, mi) => {
    if (m.k > upto) return;
    h +=
      '<div class="route-dv' + (m.join ? " jo" : "") + '" style="left:' + r2(T.mx[mi]) + "px;width:" + r2(T.dw[mi]) + 'px">' +
      (T.fits[mi] ? "<span>" + esc(m.label) + "</span>" + (m.join ? "" : "<b>" + fmtNum(m.n) + "</b>") : "") +
      "</div>";
  });
  return h + '<div id="route-sel" class="route-sel"></div>';
}

export function createDesk({ doc, win, D, state, env, notify } = {}) {
  const el = (id) => doc.getElementById(id);
  const track = el("route-track");
  const strip = el("route-strip");
  const panel = el("route-panel");
  const toggle = el("route-toggle");

  let T = null;
  let ph = 0;
  let tw = 0;
  let upto = 0;
  let hover = null;
  let more = false;
  let hoverTimer = null;
  let fromScroll = false;

  const cur = () => state.lanes[state.lanes.length - 1];
  const isRoot = () => state.lanes.length === 1;

  function renderStrip() {
    const L = cur();
    upto = L.focus + AHEAD;
    strip.innerHTML = stripHtml(D, L, T, { ph, upto, isRoot: isRoot() });
  }

  function layout() {
    const d = state.lanes.length - 1;
    const sc = deskScale(win.innerWidth, win.innerHeight);
    const maph = mapRows(d, state.visibleStrands(), !state.autoHide, sc.mainRow).maph;
    const g = mainGeom(win.innerHeight, maph);
    ph = g.mainPh;
    tw = track.clientWidth;
    T = mainTrack(cur(), ph, tw, isRoot(), D);
    renderStrip();
    strip.style.width = T.totalW + "px";
    track.style.height = g.mainH + "px";
  }

  function recentre() {
    const L = cur();
    if (L.total) track.scrollLeft = trackScroll(T, L.focus, tw, isRoot());
  }

  function renderPanel() {
    const L = cur();
    panel.innerHTML = L.total ? panelHtml(D, state.lanes, hover || { lane: state.lanes.length - 1, i: L.arr[L.focus] }, { more }) : "";
  }

  function updateFocus() {
    const L = cur();
    el("route-title").innerHTML = titleHtml(D, L, state.hiddenCount());
    el("route-hint").textContent = HINT;
    toggle.textContent = state.autoHideLabel();
    if (L.total) {
      const sel = el("route-sel").style;
      sel.left = T.px[L.focus] + "px";
      sel.width = T.pw[L.focus] + "px";
      sel.top = TOP + ph + SEL_GAP + "px";
    }
    renderPanel();
  }

  function render(reason) {
    if (reason === "focus") {
      if (cur().focus + AHEAD > upto) renderStrip();
      if (!fromScroll) recentre();
    } else {
      if (reason === "structure" || reason === "resize") {
        hover = null;
        more = false;
      }
      layout();
      recentre();
    }
    updateFocus();
  }

  function toggleAutoHide() {
    state.toggleAutoHide();
    toggle.textContent = state.autoHideLabel();
    notify("autohide");
  }

  function fork(btn) {
    const { fork: key, li, i } = btn.dataset;
    state.fork(+li, i === "" ? null : +i, key);
  }

  function onKey(e) {
    if (!shouldHandleKey(e, { overlayOpen: env.isOverlayOpen(), menuOpen: env.menuOpen() })) return;
    if (e.key === "ArrowLeft") state.moveFocus(-1);
    else if (e.key === "ArrowRight") state.moveFocus(1);
    else if (e.key === "ArrowDown") state.arrowDown();
    else toggleAutoHide();
    e.preventDefault();
  }

  function onWheel(e) {
    if (e.ctrlKey) return;
    e.preventDefault();
    track.scrollLeft += Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
  }

  function onScroll() {
    fromScroll = true;
    try {
      state.setFocus(trackFocus(T, track.scrollLeft, tw));
    } finally {
      fromScroll = false;
    }
  }

  function onTrackClick(e) {
    const f = e.target.closest("[data-fork]");
    if (f) return fork(f);
    const fig = e.target.closest("figure[data-k]");
    if (fig) state.setFocus(+fig.dataset.k);
  }

  function onPanelClick(e) {
    const f = e.target.closest("[data-fork]");
    if (f) return fork(f);
    if (e.target.closest("[data-more]")) {
      more = true;
      renderPanel();
    }
  }

  doc.addEventListener("keydown", onKey);
  track.addEventListener("wheel", onWheel, { passive: false });
  track.addEventListener("scroll", onScroll);
  track.addEventListener("click", onTrackClick);
  panel.addEventListener("click", onPanelClick);
  toggle.addEventListener("click", toggleAutoHide);

  return {
    render,
    showHover(view) {
      if (hoverTimer !== null) env.clock.clearTimeout(hoverTimer);
      hoverTimer = env.clock.setTimeout(() => {
        hoverTimer = null;
        hover = view;
        renderPanel();
      }, HOVER_MS);
    },
    destroy() {
      doc.removeEventListener("keydown", onKey);
      track.removeEventListener("wheel", onWheel);
      track.removeEventListener("scroll", onScroll);
      track.removeEventListener("click", onTrackClick);
      panel.removeEventListener("click", onPanelClick);
      toggle.removeEventListener("click", toggleAutoHide);
      if (hoverTimer !== null) env.clock.clearTimeout(hoverTimer);
      hoverTimer = null;
    },
  };
}
