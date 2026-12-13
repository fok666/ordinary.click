// Route view: mounts Route in #app and wires its parts.
// One mount function owns the lifecycle and all teardown, so leaving Route is one call.
import { buildRouteData } from "./route-data.js";
import { createRouteState } from "./route-state.js";
import { themeColors } from "./route-draw.js";
import { esc } from "./route-panel.js";
import { createMenu } from "./route-menu.js";
import { createDesk } from "./route-desk.js";
import { createMapView } from "./route-map-view.js";

const LOADING = '<section class="loading"><p>Loading photos…</p></section>';
const EMPTY =
  '<section class="empty"><p>Nothing here yet. Visit the <a href="/admin/">Admin Portal</a> to upload your first photos.</p></section>';

const SHELL =
  '<div id="route" class="route"><header id="route-bar" class="route-bar">' +
  '<a id="route-brand" class="route-brand" href="#/">my.ordinary<i>.click</i></a>' +
  '<div id="route-title" class="route-title"></div>' +
  '<div id="route-hint" class="route-hint"></div>' +
  '<button type="button" id="route-toggle" class="route-toggle" title="Press M"></button>' +
  '<div class="route-menu-wrap">' +
  '<button type="button" id="route-menu-btn" class="route-menu-btn" aria-haspopup="true" aria-expanded="false">Menu</button>' +
  '<div id="route-menu" class="route-menu" hidden></div></div></header>' +
  '<div id="route-desk" class="route-desk"><div id="route-track" class="route-track"><div id="route-strip" class="route-strip"></div></div>' +
  '<canvas id="route-map" class="route-map" aria-hidden="true"></canvas>' +
  '<div id="route-maphit" class="route-maphit" aria-label="Photo map"></div>' +
  '<aside id="route-panel" class="route-panel" aria-live="polite"></aside></div></div>';

const errorHtml = (err) =>
  '<section class="empty" id="route-error"><p>Couldn\'t load photos: ' +
  esc((err && err.message) || String(err)) +
  '</p><p><button type="button" id="route-retry" class="primary">Retry</button></p></section>';

export function mountRoute(env) {
  const { doc, win, app, body } = env;
  let dead = false;
  let latestHash = env.hash;
  let parts = null; // set once the shell is shown
  let retryBtn = null;
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));

  function dropRetry() {
    if (retryBtn) retryBtn.removeEventListener("click", onRetry);
    retryBtn = null;
  }

  function onRetry() {
    dropRetry();
    load(true);
  }

  function showShell(D) {
    const clock = env.clock;
    let desk = null;
    let map = null;
    let menu = null;
    let C = null;

    const dispatch = (reason) => {
      if (desk) desk.render(reason);
      if (map) map.draw(reason);
    };

    app.innerHTML = SHELL;
    const state = createRouteState({
      D,
      hash: latestHash,
      history: env.history,
      location: env.location,
      clock,
      storage: env.storage,
      onChange: dispatch,
    });
    menu = createMenu({
      doc,
      button: doc.getElementById("route-menu-btn"),
      list: doc.getElementById("route-menu"),
      getLinks: () =>
        Array.from(doc.querySelectorAll("#site-nav a")).map((a) => ({
          href: a.getAttribute("href"),
          text: a.textContent.trim(),
          hidden: a.hidden,
        })),
      themeLabel: env.themeLabel,
      onTheme: env.onTheme,
      onHelp: env.onHelp,
    });
    C = themeColors(env.readToken);
    desk = createDesk({
      doc,
      win,
      D,
      state,
      env: { clock, isOverlayOpen: env.isOverlayOpen, menuOpen: () => menu.isOpen() },
      notify: dispatch,
    });
    map = createMapView({
      doc,
      win,
      D,
      state,
      env: { raf: env.raf, clock, loadImage: env.loadImage },
      colors: C,
      onHover: (view) => desk.showHover(view),
    });

    const onTheme = () => {
      C = themeColors(env.readToken);
      map.setColors(C);
    };
    const onResize = () => {
      desk.render("resize");
      map.draw("resize");
    };
    env.events.on("theme:change", onTheme);
    win.addEventListener("resize", onResize);

    parts = { state, menu, desk, map, onTheme, onResize };
    dispatch("structure");
  }

  function load(force) {
    app.innerHTML = LOADING;
    const photos = force ? env.getPhotos(true) : env.getPhotos();
    const catalog = (force ? env.getCatalog(true) : env.getCatalog()).catch(() => null);
    Promise.all([photos, catalog]).then(
      ([ph, cat]) => {
        if (dead) return;
        const D = buildRouteData(ph, cat);
        if (!D.P.length) app.innerHTML = EMPTY;
        else showShell(D);
        resolveReady();
      },
      (err) => {
        if (dead) return;
        app.innerHTML = errorHtml(err);
        retryBtn = doc.getElementById("route-retry");
        retryBtn.addEventListener("click", onRetry);
        resolveReady();
      }
    );
  }

  body.classList.add("is-route");
  load(false);

  return {
    handleHash(fullHash) {
      if (dead) return;
      latestHash = fullHash;
      if (parts) parts.state.restore(fullHash);
    },
    destroy() {
      if (dead) return;
      dead = true;
      dropRetry();
      if (parts) {
        parts.state.destroy();
        parts.menu.destroy();
        parts.desk.destroy();
        parts.map.destroy();
        env.events.off("theme:change", parts.onTheme);
        win.removeEventListener("resize", parts.onResize);
      }
      body.classList.remove("is-route");
      env.onLeave();
      resolveReady();
    },
    ready,
  };
}
