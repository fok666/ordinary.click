// Integration tests for the Route home wiring in site/app.js, index.html, styles.css and test.sh.
// app.js reads the real DOM at import, so (as tests/test_site.js does for wireThemeModal) the
// function bodies are extracted from the source and run with recording stubs for every free
// identifier. The route-router decisions run as built.
// Run: node --test tests/test_route_home.js

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { routeClaims, hashAction } from "../site/route-router.js";

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const appJs = read("site/app.js");

function extract(name) {
  const m = appJs.match(new RegExp(`function ${name}\\(([^)]*)\\)\\s*\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `site/app.js defines function ${name}()`);
  return { params: m[1].split(",").map((p) => p.trim()).filter(Boolean), body: m[2] };
}

// Runs the extracted body with `scope` as its free identifiers and `args` as its parameters.
// Names in `expose` (module-level `let`s the body assigns) are read back after the run.
function run(name, scope, { args = [], expose = [] } = {}) {
  const { params, body } = extract(name);
  const keys = Object.keys(scope);
  const out = {};
  const exposeCode = expose.map((n) => `__out.${n} = ${n};`).join(" ");
  const fn = new Function(...keys, "__out", ...params, `try {${body}\n} finally { ${exposeCode} }`);
  const result = fn(...keys.map((k) => scope[k]), out, ...args);
  return expose.length ? { result, out } : result;
}

// Every flag is on except spatialHome; routeHome is overridable per case.
function flagsStub(overrides = {}) {
  return { isEnabled: (n) => (n in overrides ? overrides[n] : n !== "spatialHome") };
}

function recorder() {
  const calls = [];
  const fn = (name) => (...args) => calls.push([name, ...args]);
  return { calls, fn, names: () => calls.map((c) => c[0]) };
}

// ---- 1. test.sh -----------------------------------------------------------

test("1. test.sh names every Route test plus the existing frontend tests", () => {
  const sh = read("test.sh");
  const line = sh.split("\n").filter((l) => l.startsWith("node --test") || /^\s+tests\//.test(l)).join(" ");
  for (const f of [
    "test_route_flag.js", "test_route_router.js", "test_route_menu.js", "test_route_desk.js",
    "test_route_map_view.js", "test_route_view.js", "test_route_home.js",
    "test_site.js", "test_home.js", "test_route_view_logic.js", "test_admin_pending_poll.js",
  ]) {
    assert.ok(line.includes(`tests/${f}`), `test.sh names tests/${f}`);
  }
});

// ---- 2. imports and removed definitions -----------------------------------

test("2. app.js imports the shared helpers and no longer defines its own", () => {
  assert.match(appJs, /import\s*\{[^}]*\bfoldTag\b[^}]*\}\s*from\s*"\.\/route-data\.js"/);
  assert.match(appJs, /import\s*\{[^}]*\besc\b[^}]*\}\s*from\s*"\.\/route-panel\.js"/);
  assert.match(appJs, /import\s*\{[^}]*\brouteClaims\b[^}]*\}\s*from\s*"\.\/route-router\.js"/);
  assert.match(appJs, /import\s*\{[^}]*\bhashAction\b[^}]*\}\s*from\s*"\.\/route-router\.js"/);
  assert.match(appJs, /import\s*\{[^}]*\bmountRoute\b[^}]*\}\s*from\s*"\.\/route-view\.js"/);
  assert.equal(appJs.includes("const foldTag ="), false);
  assert.equal(appJs.includes("const esc ="), false);
  assert.equal(appJs.includes("const ESC ="), false);
});

// ---- 3. onHashChange ------------------------------------------------------

function hashChange({ routeShown, hash }) {
  const r = recorder();
  const routeView = routeShown ? { handleHash: r.fn("handleHash") } : null;
  run("onHashChange", {
    location: { hash },
    routeView,
    hashAction,
    Flags: flagsStub(),
    lightbox: { hidden: false },
    closeLightbox: r.fn("closeLightbox"),
    scrollTo: r.fn("scrollTo"),
    route: r.fn("route"),
  });
  return r;
}

test("3. hashchange hands a Route hash to the shown Route and otherwise re-renders", () => {
  const first = hashChange({ routeShown: true, hash: "#/r/t%3Aalps~p2?at=p2" });
  assert.deepEqual(first.calls, [["handleHash", "/r/t%3Aalps~p2?at=p2"]]);

  for (const c of [hashChange({ routeShown: false, hash: "#/r/t%3Aalps~p2?at=p2" }), hashChange({ routeShown: true, hash: "#/cloud" })]) {
    assert.deepEqual(c.calls, [["closeLightbox", { restoreFocus: false }], ["scrollTo", 0, 0], ["route"]]);
  }
});

test("3b. hashchange registration uses the named listener on window", () => {
  assert.ok(appJs.includes('window.addEventListener("hashchange", onHashChange)'));
  assert.equal((appJs.match(/addEventListener\("hashchange"/g) || []).length, 1);
});

// ---- 4. route() -----------------------------------------------------------

function routeAt(hash, { routeShown = false, routeHome = true } = {}) {
  const r = recorder();
  const toggles = [];
  const routeView = routeShown ? { destroy: r.fn("destroy") } : null;
  const scope = {
    location: { hash },
    events: { emit: () => {} },
    Flags: flagsStub({ routeHome }),
    spatialCleanup: null,
    cleanupHome: r.fn("cleanupHome"),
    homeRenderSeq: 0,
    document: { body: { classList: { toggle: (...a) => toggles.push(a) } } },
    routeView,
    routeClaims,
  };
  for (const n of [
    "renderRoute", "renderSpatial", "renderTags", "renderTagCloud", "renderCollections", "renderMap",
    "renderRandom", "renderLatest", "renderRecent", "renderFavorites", "renderSearch", "renderNearby",
    "renderTag", "renderCollection", "renderHome",
  ]) scope[n] = r.fn(n);
  const { out } = run("route", scope, { expose: ["routeView"] });
  r.routeViewAfter = out.routeView;
  return r;
}

const rendered = (r) => r.calls.filter((c) => c[0].startsWith("render"));

test("4. route() sends claimed hashes to Route and the rest down the existing ladder", () => {
  assert.deepEqual(rendered(routeAt("")), [["renderRoute", "/"]]);
  assert.deepEqual(rendered(routeAt("#/r/t%3Aalps~p2?at=p4")), [["renderRoute", "/r/t%3Aalps~p2?at=p4"]]);
  assert.deepEqual(rendered(routeAt("#/nope")), [["renderRoute", "/nope"]]);
  assert.deepEqual(rendered(routeAt("#/stream")), [["renderHome", "/stream"]]);
  assert.deepEqual(rendered(routeAt("#/tags")), [["renderTags"]]);

  const cloud = routeAt("#/cloud", { routeShown: true });
  assert.deepEqual(cloud.names().filter((n) => n === "destroy" || n === "renderTagCloud"), ["destroy", "renderTagCloud"]);
  assert.equal(cloud.names().filter((n) => n === "destroy").length, 1);
});

test("4c. route() drops the destroyed Route handle so the next Route hash mounts fresh", () => {
  // renderRoute is stubbed, so only route() itself can have cleared the handle.
  assert.equal(routeAt("#/cloud", { routeShown: true }).routeViewAfter, null);
  assert.equal(routeAt("#/r/t%3Aalps~p2?at=p4", { routeShown: true }).routeViewAfter, null);
  assert.equal(routeAt("#/stream", { routeShown: true }).routeViewAfter, null);
  assert.equal(routeAt("#/cloud").routeViewAfter, null);
});

test("4b. route() with routeHome off renders the stream for #/ and Route hashes", () => {
  assert.deepEqual(rendered(routeAt("", { routeHome: false })), [["renderHome"]]);
  assert.deepEqual(rendered(routeAt("#/", { routeHome: false })), [["renderHome"]]);
  assert.deepEqual(rendered(routeAt("#/r/t%3Aalps~", { routeHome: false })), [["renderHome"]]);
});

// ---- 5. closeThemeModal ---------------------------------------------------

test("5. closing the theme modal focuses Route's Menu when Route is shown", () => {
  for (const withRoute of [true, false]) {
    const r = recorder();
    const els = {
      "theme-modal": { hidden: false },
      "header-menu-btn": { focus: r.fn("header-menu-btn") },
    };
    if (withRoute) els["route-menu-btn"] = { focus: r.fn("route-menu-btn") };
    run("closeThemeModal", { document: { getElementById: (id) => els[id] || null } });
    assert.equal(els["theme-modal"].hidden, true);
    assert.deepEqual(r.names(), [withRoute ? "route-menu-btn" : "header-menu-btn"]);
  }
});

// ---- 6. app.js wiring -----------------------------------------------------

test("6. app.js wires setHeaderVar, renderHome(navRoute) and mountRoute", () => {
  assert.match(appJs, /function setHeaderVar\(\)\s*\{[^}]*"--header-h"[^}]*offsetHeight/);
  assert.ok(appJs.includes('document.querySelector(".site-header")'));
  assert.match(appJs, /async function renderHome\(navRoute = "\/"\)\s*\{[\s\S]*?markActiveNav\(navRoute\);/);
  const m = appJs.match(/function renderRoute\(fullHash\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(m, "renderRoute is defined");
  const body = m[1];
  assert.ok(body.includes("mountRoute({"));
  for (const frag of [
    "getPhotos,", "getCatalog,", "events,", "onTheme: toggleTheme", "onHelp: openHelpModal",
    "isOverlayOpen: isAnyOverlayOpen", "onLeave: setHeaderVar",
  ]) assert.ok(body.includes(frag), `mountRoute call passes ${frag}`);
  assert.ok(appJs.includes("themeLabel()"));
  assert.match(appJs, /setHeaderVar\(\);\s*\n\s*addEventListener\("resize", setHeaderVar\)/);
});

// ---- 6b. renderRoute env ----------------------------------------------------

function renderRouteWith(fullHash) {
  const r = recorder();
  const envs = [];
  const handle = { destroy() {}, handleHash() {} };
  const images = [];
  class Image {
    constructor() {
      images.push(this);
    }
  }
  const document = {
    body: { id: "body" },
    documentElement: { id: "root" },
  };
  const scope = {
    mountRoute: (env) => (envs.push(env), handle),
    document,
    window: { id: "window" },
    app: { id: "app" },
    getPhotos: () => "photos",
    getCatalog: () => "catalog",
    history: { id: "history" },
    location: { id: "location" },
    localStorage: { id: "storage" },
    events: { id: "events" },
    setTimeout: (f, ms) => (r.calls.push(["setTimeout", f, ms]), "timer-1"),
    clearTimeout: (t) => r.calls.push(["clearTimeout", t]),
    requestAnimationFrame: (f) => (r.calls.push(["raf", f]), 7),
    cancelAnimationFrame: (id) => r.calls.push(["cancelRaf", id]),
    getComputedStyle: (el) => ({ getPropertyValue: (n) => `${el.id}:${n}` }),
    Image,
    themeLabel: () => "theme",
    toggleTheme: () => {},
    openHelpModal: () => {},
    isAnyOverlayOpen: () => false,
    setHeaderVar: () => {},
  };
  const { out } = run("renderRoute", scope, { args: [fullHash], expose: ["routeView"] });
  assert.equal(envs.length, 1, "mountRoute called once");
  return { env: envs[0], scope, r, images, handle, routeView: out.routeView };
}

test("6b. renderRoute hands mountRoute the live page, the full hash and working adapters", () => {
  const { env, scope, r, images, handle, routeView } = renderRouteWith("/r/t%3Aalps~p2?at=p2");
  assert.equal(routeView, handle, "mountRoute's handle is kept for hashchange hand-off");
  assert.equal(env.doc, scope.document);
  assert.equal(env.win, scope.window);
  assert.equal(env.app, scope.app);
  assert.equal(env.body, scope.document.body);
  assert.equal(env.hash, "/r/t%3Aalps~p2?at=p2");
  assert.equal(env.getPhotos, scope.getPhotos);
  assert.equal(env.getCatalog, scope.getCatalog);
  assert.equal(env.history, scope.history);
  assert.equal(env.location, scope.location);
  assert.equal(env.storage, scope.localStorage);
  assert.equal(env.events, scope.events);
  assert.equal(env.themeLabel, scope.themeLabel);
  assert.equal(env.onTheme, scope.toggleTheme);
  assert.equal(env.onHelp, scope.openHelpModal);
  assert.equal(env.isOverlayOpen, scope.isAnyOverlayOpen);
  assert.equal(env.onLeave, scope.setHeaderVar);

  const f = () => {};
  assert.equal(env.clock.setTimeout(f, 250), "timer-1");
  env.clock.clearTimeout("timer-1");
  assert.equal(env.raf.request(f), 7);
  env.raf.cancel(7);
  assert.deepEqual(r.calls, [["setTimeout", f, 250], ["clearTimeout", "timer-1"], ["raf", f], ["cancelRaf", 7]]);

  assert.equal(env.readToken("--accent"), "root:--accent");

  const loaded = [];
  const img = env.loadImage("/images/a.jpg", (i) => loaded.push(i));
  assert.equal(images.length, 1);
  assert.equal(img, images[0]);
  assert.equal(img.src, "/images/a.jpg");
  assert.deepEqual(loaded, []);
  img.onload();
  assert.deepEqual(loaded, [img]);
});

// ---- 7. index.html (neutral) ----------------------------------------------

test("7. index.html carries the Stream link, the Route help rows and the untouched ads tag", () => {
  const html = read("site/index.html");
  assert.ok(html.includes('<a href="#/" data-route="/">Home</a>\n      <a href="#/stream" data-route="/stream">Stream</a>'));
  const help = html.slice(html.indexOf('id="help-modal"'));
  for (const text of ["Move along the route", "Back to the parent lane", "Thumbnails auto-hide"]) {
    assert.ok(help.includes(`<tr class="route-help"><td>`) && help.includes(`<td>${text}</td>`), text);
  }
  assert.ok(help.includes("<kbd>←</kbd> <kbd>→</kbd>"));
  assert.ok(help.includes("<kbd>↓</kbd>"));
  assert.ok(help.includes("<kbd>M</kbd>"));
  assert.ok(html.includes("site-header"));
  assert.ok(html.includes('id="site-nav"'));
  assert.ok(html.includes("<footer>"));
  assert.equal((html.match(/<script[^>]*adsbygoogle\.js[^>]*><\/script>/g) || []).length, 1);
  const tag = html.match(/<script[^>]*adsbygoogle\.js[^>]*><\/script>/)[0];
  assert.ok(tag.includes("pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6408560320940215"));
  assert.ok(tag.includes('crossorigin="anonymous"'));
});

// ---- 8. styles.css (neutral) ----------------------------------------------

test("8. styles.css hides the shell on Route, caps z-index below modals and uses no hex colours", () => {
  const css = read("site/styles.css");
  assert.ok(css.includes("body.is-route .site-header, body.is-route #site-nav, body.is-route footer { display: none; }"));
  assert.ok(css.includes("body:not(.is-route) .route-help { display: none; }"));
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const bar = rules.find((r) => r.sel === "#route-bar");
  assert.ok(bar && /height:\s*64px/.test(bar.body));
  const routeRules = rules.filter((r) => r.sel.includes("#route") || r.sel.includes(".route-"));
  assert.ok(routeRules.length > 5);
  for (const r of routeRules) {
    for (const z of r.body.matchAll(/z-index:\s*(-?\d+)/g)) assert.ok(Number(z[1]) < 200, `${r.sel} z-index ${z[1]}`);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(r.body), false, `${r.sel} has a hex colour`);
  }
  assert.match(css, /\.modal\s*\{[^}]*z-index:\s*200/);
});

// ---- 9. Route modules stay out of the router and auth ----------------------

test("9. Route modules contain no admin, auth, fetch or history-listener strings", () => {
  const forbidden = [
    "/api/admin", "/api/config", "oc.tokens", "oc.pkce", "oc.state", "oc.return", "oc.recent-locations",
    "fetch(", "hashchange", "popstate", "location.hash =",
  ];
  for (const f of ["route-router", "route-menu", "route-desk", "route-map-view", "route-view"]) {
    // comments may name the events; only code is checked
    const src = read(`site/${f}.js`).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const s of forbidden) assert.equal(src.includes(s), false, `${f}.js contains ${s}`);
  }
});

// ---- 10. closeHelpModal ---------------------------------------------------

test("10. closing help returns focus to Route's Menu, else to the opener", () => {
  const cases = [
    { menu: true, opener: true, focused: ["menu"] },
    { menu: true, opener: false, focused: ["menu"] },
    { menu: false, opener: true, focused: ["opener"] },
  ];
  for (const c of cases) {
    const r = recorder();
    const modal = { hidden: false };
    const els = { "help-modal": modal };
    if (c.menu) els["route-menu-btn"] = { focus: r.fn("menu") };
    const helpOpener = c.opener ? { isConnected: true, focus: r.fn("opener") } : null;
    run("closeHelpModal", { document: { getElementById: (id) => els[id] || null }, helpOpener });
    assert.equal(modal.hidden, true);
    assert.deepEqual(r.names(), c.focused);
  }
});
