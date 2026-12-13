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

// ---- 11-18. styles.css Route presentation (route-css) -----------------------
// The stylesheet is parsed without comments into top-level rules and the rules inside
// '@media (max-width: 760px)' blocks. A rule names selector S when one of its comma-separated
// selectors equals S after whitespace collapsing; the effective value of a property for S is the
// last declaration of it among the rules naming S in that context. Values compare normalised.

function parseCss(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{", i);
    if (open < 0) break;
    let depth = 1;
    let j = open + 1;
    while (j < text.length && depth > 0) {
      if (text[j] === "{") depth++;
      else if (text[j] === "}") depth--;
      j++;
    }
    out.push({ prelude: text.slice(i, open).trim(), body: text.slice(open + 1, j - 1) });
    i = j;
  }
  return out;
}

const collapse = (s) => s.replace(/\s+/g, " ").trim();

function normValue(v) {
  const s = v.replace(/!important/g, "").replace(/("[^"]*"|'[^']*')|([^"']+)/g, (m, q, u) =>
    q ? q : u.toLowerCase().replace(/\s*,\s*/g, ",").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")")
      .replace(/(^|[^\d])\.(\d)/g, "$10.$2"));
  return collapse(s);
}

function parseDecls(body) {
  return body.split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
    const k = d.indexOf(":");
    return [d.slice(0, k).trim().toLowerCase(), normValue(d.slice(k + 1))];
  });
}

function flatRules(blocks) {
  return blocks.map((b) => ({ sels: b.prelude.split(",").map(collapse), decls: parseDecls(b.body) }));
}

function loadCss() {
  const css = read("site/styles.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks = parseCss(css);
  const top = flatRules(blocks.filter((b) => !b.prelude.startsWith("@")));
  const media = blocks
    .filter((b) => collapse(b.prelude).replace(/\s*:\s*/g, ":") === "@media (max-width:760px)")
    .flatMap((b) => flatRules(parseCss(b.body)));
  const every = [...top, ...flatRules(blocks.filter((b) => b.prelude.startsWith("@")).flatMap((b) => parseCss(b.body)))];
  return { top, media, every };
}

const naming = (rules, sel) => rules.filter((r) => r.sels.includes(sel));
const effective = (rules, sel, prop) => {
  let v;
  for (const r of naming(rules, sel)) for (const [p, val] of r.decls) if (p === prop) v = val;
  return v;
};

// table: [[selector, "decl; decl"], ...] -> list of mismatches ("sel prop: got X, want Y")
function mismatches(rules, table) {
  const bad = [];
  for (const [sel, text] of table) {
    for (const [prop, want] of parseDecls(text)) {
      const got = effective(rules, sel, prop);
      if (got !== want) bad.push(`${sel} { ${prop} }: got ${got === undefined ? "nothing" : got}, want ${want}`);
    }
  }
  return bad;
}

// declarations of rules naming `sel` whose value is not one of `allowed` (for the given props)
function forbidden(rules, sel, props, allowed) {
  const bad = [];
  for (const r of naming(rules, sel)) {
    for (const [p, v] of r.decls) if (props.includes(p) && !allowed.includes(v)) bad.push(`${sel} { ${p}: ${v} }`);
  }
  return bad;
}

test("11. styles.css Route base and button reset", () => {
  const { top } = loadCss();
  assert.deepEqual(mismatches(top, [
    ["#route", `font-family: var(--sans); color: var(--fg); --route-mono: ui-monospace, "SF Mono", Menlo, monospace`],
    [":where(#route) button", `font: inherit; color: inherit; background: none; border: 0; padding: 0; border-radius: 0;
      cursor: pointer; text-align: left; display: inline-block; align-items: normal; gap: normal; transition: none`],
    [":where(#route) button:hover", "color: inherit"],
  ]), []);
});

test("12. styles.css bar: type, spacing, narrow-width shrink weights and no border", () => {
  const { top } = loadCss();
  assert.deepEqual(mismatches(top, [
    ["#route-bar", "height: 64px; display: flex; align-items: center; gap: 24px; padding: 0 44px; background: var(--bg)"],
    ["#route-brand", "font: 20px var(--serif); color: var(--fg); text-decoration: none; white-space: nowrap; flex: none"],
    ["#route-brand i", "color: var(--muted); font-style: normal"],
    ["#route-title", `display: flex; align-items: baseline; gap: 12px; min-width: 0; white-space: nowrap;
      border-left: 1px solid var(--border-strong); padding-left: 24px; flex: 0 1 auto; overflow: hidden`],
    ["#route-title:empty", "display: none"],
    ["#route-title .t", "font: 24px/1 var(--serif); flex: 0 1000 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis"],
    ["#route-title .sub", `font: italic 13px var(--serif); color: var(--muted); overflow: hidden; text-overflow: ellipsis;
      flex: 0 1000000 auto; min-width: 0`],
    ["#route-title .c", `font: 10.5px var(--route-mono); color: var(--muted); flex: 0 1 auto; min-width: 0;
      overflow: hidden; text-overflow: ellipsis`],
    ["#route-hint", `margin-left: auto; min-width: 0; font: 10.5px var(--sans); letter-spacing: 0.14em; text-transform: uppercase;
      color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 0 1000000 auto`],
    ["#route-toggle", `font: 10px var(--sans); letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted);
      white-space: nowrap; flex: none`],
    ["#route-toggle:hover", "color: var(--fg)"],
    ["#route-menu-btn", `flex: none; font: 10px var(--sans); letter-spacing: 0.12em; text-transform: uppercase;
      color: var(--muted); white-space: nowrap`],
    ["#route-menu-btn:hover", "color: var(--fg)"],
  ]), []);
  assert.deepEqual(forbidden(top, "#route-bar", ["border", "border-bottom"], ["0", "none"]), []);
});

test("13. styles.css phone: Menu sits top right inside the 760px media query", () => {
  const { media } = loadCss();
  assert.deepEqual(mismatches(media, [["#route-menu-btn", "position: absolute; top: 14px; right: 18px"]]), []);
});

test("14. styles.css panel: type, spacing and hairlines, on the wall without surface", () => {
  const { top } = loadCss();
  assert.deepEqual(mismatches(top, [
    ["#route-desk", "top: 64px"],
    ["#route-panel", `position: absolute; top: 0; right: 0; bottom: 0; width: 300px; padding: 0 40px 0 34px; display: flex;
      flex-direction: column; justify-content: center; overflow-y: auto; scrollbar-width: none`],
    ["#route-panel::-webkit-scrollbar", "display: none"],
    ["#route-panel .no", "font: 11px/1.4 var(--route-mono); letter-spacing: 0.06em; color: var(--muted)"],
    ["#route-panel .pin", "font: italic 13px/1.3 var(--serif); color: var(--muted); margin-top: 4px"],
    ["#route-panel .ptitle", "font: 400 30px/1.12 var(--serif); margin: 12px 0 4px"],
    ["#route-panel .coord", "font: 11px/1.4 var(--route-mono); color: var(--muted); margin: 2px 0 10px"],
    ["#route-panel .pdesc", `font: italic 15px/1.42 var(--serif); color: var(--muted); margin: 6px 0 0;
      overflow-wrap: break-word; max-height: 9.5em; overflow-y: auto`],
    ["#route-panel .rule", "width: 28px; height: 1px; background: var(--fg); margin: 16px 0 14px"],
    ["#route-panel .exh", `font: 10px var(--sans); letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted);
      margin-bottom: 4px`],
    ["#route-panel .exits", "display: flex; flex-direction: column"],
    ["#route-panel .exit", `display: flex; flex-direction: column; align-items: stretch; gap: 3px; width: 100%;
      border-top: 1px solid var(--border-strong); padding: 9px 0; font: 16px/1.3 var(--serif); text-align: left`],
    ["#route-panel .exits .exit:last-of-type", "border-bottom: 1px solid var(--border-strong)"],
    ["#route-panel .exit .en", "display: block; min-width: 0"],
    ["#route-panel .exit:hover .en", "font-style: italic"],
    ["#route-panel .exit.geo .en", "font-size: 14px"],
    ["#route-panel .exit .ec", "font: 11px/1.35 var(--route-mono); color: var(--muted); white-space: normal; text-align: left"],
    ["#route-panel .ring", `display: inline-block; width: 8px; height: 8px; border: 1px solid var(--fg); border-radius: 50%;
      margin-right: 9px; vertical-align: 0.12em`],
    ["#route-panel .more", `margin-top: 8px; font: 10.5px var(--sans); letter-spacing: 0.14em; text-transform: uppercase;
      color: var(--muted)`],
    ["#route-panel .more:hover", "color: var(--fg)"],
    ["#route-panel .legend", "font: italic 12.5px/1.35 var(--serif); color: var(--muted); margin: 12px 0 0"],
    ["#route .none", "font: italic 14px/1.4 var(--serif); color: var(--muted); margin: 14px 0 0"],
  ]), []);
  assert.deepEqual([
    ...forbidden(top, "#route-panel", ["background", "background-color"], ["none", "transparent"]),
    ...forbidden(top, "#route-panel", ["border", "border-left"], ["0", "none"]),
    ...forbidden(top, "#route-panel", ["box-shadow"], ["none"]),
  ], []);
});

test("15. styles.css root lead: bottom-aligned block with one-line two-column start rows", () => {
  const { top, every } = loadCss();
  assert.deepEqual(mismatches(top, [
    ["#route .lead", `position: absolute; top: 0; bottom: 0; left: 0; width: 520px; display: flex; flex-direction: column;
      justify-content: flex-end; padding: 0 40px 16px 0`],
    ["#route .lm", `font: 11px/1.4 var(--route-mono); letter-spacing: 0.06em; color: var(--muted); text-transform: uppercase`],
    ["#route .lead h2", "font: 400 60px/1 var(--serif); margin: 14px 0 24px; letter-spacing: -0.01em"],
    ["#route .lm.sh", "font: 10.5px var(--sans); letter-spacing: 0.14em; margin: 0 0 4px"],
    ["#route .starts", `display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 26px; min-height: 0;
      overflow-y: auto`],
    ["#route .start", `display: flex; justify-content: space-between; align-items: baseline; gap: 10px;
      border-top: 1px solid var(--border-strong); padding: 8px 0; font: 16px/1.25 var(--serif); min-width: 0`],
    ["#route .start .lbl", "white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0"],
    ["#route .start:hover .lbl", "font-style: italic"],
    ["#route .pre", `font: 10px var(--sans); letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted);
      margin-right: 6px`],
    ["#route .ec", "font: 11.5px var(--route-mono); color: var(--muted); white-space: nowrap"],
  ]), []);
  assert.deepEqual(every.flatMap((r) => r.sels).filter((s) => s.includes(".lead.one")), []);
});

test("16. styles.css main lane: photos with shadow and placeholder, full-height 1px dividers", () => {
  const { top } = loadCss();
  assert.deepEqual(mismatches(top, [
    ["#route-strip", "position: absolute; left: 0; top: 0; bottom: 0"],
    [".route-ph", "position: absolute; margin: 0"],
    [".route-ph img", `display: block; width: 100%; height: 100%; background: var(--border);
      box-shadow: 0 1px 2px rgba(0,0,0,.06), 0 30px 60px -30px rgba(50,35,20,.5); cursor: pointer`],
    [".route-dv", "position: absolute; top: 0; bottom: 0; width: 1px"],
    [".route-dv i", "position: absolute; left: 0; top: 0; bottom: 0; width: 1px; background: var(--muted)"],
    [".route-dv.jo i", "background: var(--fg)"],
    [".route-dv span", "position: absolute; left: 7px; top: 2px; white-space: nowrap; font: italic 13px/1.2 var(--serif); color: var(--fg)"],
    [".route-dv span b", "font: 10.5px var(--route-mono); font-style: normal; font-weight: 400; color: var(--muted); margin-left: 7px"],
  ]), []);
  assert.deepEqual([
    ...naming(top, ".route-ph").flatMap((r) => r.decls.filter(([p, v]) => p === "overflow" && v === "hidden").map(() => ".route-ph { overflow: hidden }")),
    ...naming(top, "#route-strip").flatMap((r) => r.decls.filter(([p, v]) => p === "overflow" && v === "hidden").map(() => "#route-strip { overflow: hidden }")),
    ...forbidden(top, ".route-dv", ["border", "border-left"], ["0", "none"]),
  ], []);
});

test("17. styles.css track sits between the 44px gutter and the 300px panel", () => {
  const { top } = loadCss();
  assert.deepEqual(mismatches(top, [
    ["#route-track", "left: 44px; right: 300px; overflow-x: auto; overflow-y: hidden; scrollbar-width: none"],
    ["#route-track::-webkit-scrollbar", "display: none"],
  ]), []);
});

test("18. styles.css Route section stays scoped, hex-free and below z-index 200 (neutral)", () => {
  const raw = read("site/styles.css");
  const at = raw.indexOf("/* --- Route");
  assert.ok(at >= 0, "Route section marker exists");
  const section = raw.slice(at).replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks = parseCss(section);
  const rules = blocks.flatMap((b) =>
    b.prelude.startsWith("@") ? parseCss(b.body).map((x) => ({ sel: x.prelude, body: x.body })) : [{ sel: b.prelude, body: b.body }]);
  assert.ok(rules.length > 5);
  const scoped = /#route(?![\w-])|#route-|\.route-|^body\.is-route|^body:not\(\.is-route\)/;
  for (const r of rules) {
    for (const s of r.sel.split(",").map(collapse)) assert.ok(scoped.test(s), `unscoped selector: ${s}`);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(r.body), false, `${r.sel} has a hex colour`);
    for (const z of r.body.matchAll(/z-index:\s*(-?\d+)/g)) assert.ok(Number(z[1]) < 200, `${r.sel} z-index ${z[1]}`);
  }
});
