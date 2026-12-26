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
    "test_route_tiprow.js",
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

  for (const c of [hashChange({ routeShown: false, hash: "#/r/t%3Aalps~p2?at=p2" }), hashChange({ routeShown: true, hash: "#/search" })]) {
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
    "renderRoute", "renderSpatial", "renderIndex", "renderMap",
    "renderRandom", "renderFavorites", "renderSearch", "renderNearby",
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
  // Recent merged into the stream: the old hashes open it narrowed to the past week's uploads
  assert.deepEqual(rendered(routeAt("#/recent")), [["renderHome", "/stream", "week"]]);
  assert.deepEqual(rendered(routeAt("#/latest")), [["renderHome", "/stream", "week"]]);
  // Tags and Collections merged into the Index: the old hashes open it at their section
  assert.deepEqual(rendered(routeAt("#/index")), [["renderIndex"]]);
  assert.deepEqual(rendered(routeAt("#/cloud")), [["renderIndex", "tags", "The tag cloud has been retired — browse tags here."]]);
  assert.deepEqual(rendered(routeAt("#/tags")), [["renderIndex", "tags"]]);
  assert.deepEqual(rendered(routeAt("#/categories")), [["renderIndex", "tags"]]);
  assert.deepEqual(rendered(routeAt("#/collections")), [["renderIndex", "collections"]]);

  const search = routeAt("#/search", { routeShown: true });
  assert.deepEqual(search.names().filter((n) => n === "destroy" || n === "renderSearch"), ["destroy", "renderSearch"]);
  assert.equal(search.names().filter((n) => n === "destroy").length, 1);
});

test("4c. route() drops the destroyed Route handle so the next Route hash mounts fresh", () => {
  // renderRoute is stubbed, so only route() itself can have cleared the handle.
  assert.equal(routeAt("#/search", { routeShown: true }).routeViewAfter, null);
  assert.equal(routeAt("#/r/t%3Aalps~p2?at=p4", { routeShown: true }).routeViewAfter, null);
  assert.equal(routeAt("#/stream", { routeShown: true }).routeViewAfter, null);
  assert.equal(routeAt("#/search").routeViewAfter, null);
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
  assert.match(appJs, /async function renderHome\(navRoute = "\/", added = ""\)\s*\{[\s\S]*?markActiveNav\(navRoute\);/);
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
  assert.match(html, /<a href="#\/" data-route="\/">Home<\/a>\s+<a href="#\/stream" data-route="\/stream">Stream<\/a>/);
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

const normCtx = (p) => collapse(p).replace(/\s*:\s*/g, ":");

// Comments stripped; every rule with ctx '' at the top level and ctx = the normalised prelude of
// the @media block it sits in.
function parseRules(cssText) {
  const blocks = parseCss(cssText.replace(/\/\*[\s\S]*?\*\//g, ""));
  return blocks.flatMap((b) =>
    b.prelude.startsWith("@")
      ? flatRules(parseCss(b.body)).map((r) => ({ ctx: normCtx(b.prelude), ...r }))
      : flatRules([b]).map((r) => ({ ctx: "", ...r })));
}

function loadCss() {
  const contexts = parseRules(read("site/styles.css"));
  const top = contexts.filter((r) => r.ctx === "");
  const media = contexts.filter((r) => r.ctx === "@media (max-width:760px)");
  const every = contexts;
  // rules inside the @media blocks whose prelude equals `prelude` after whitespace and ':' spacing collapse
  const inMedia = (prelude) => contexts.filter((r) => r.ctx === normCtx(prelude));
  return { top, media, every, inMedia, contexts };
}

// R26 checks over CSS text (spec Interfaces: Hover check, Start hover scope check, Layout-affecting properties)
const HOVER_CTX = "@media (hover:hover) and (pointer:fine)";
const ROUTE_SCOPE = /#route(?![\w-])|#route-|\.route-/;
const LAYOUT_PROP = new RegExp(
  "^(font(-style|-size|-weight|-family|-stretch)?|letter-spacing|word-spacing|line-height|text-transform|white-space" +
  "|padding(-.+)?|margin(-.+)?|border(-(width|style))?|border-(top|right|bottom|left)(-(width|style))?|display" +
  "|width|height|min-width|min-height|max-width|max-height)$");

function hoverReports(cssText) {
  const out = [];
  for (const r of parseRules(cssText)) {
    if (r.ctx === HOVER_CTX) continue;
    for (const sel of r.sels) {
      if (!sel.includes(":hover") || !ROUTE_SCOPE.test(sel)) continue;
      for (const [p] of r.decls) if (LAYOUT_PROP.test(p)) out.push([sel, p]);
    }
  }
  return out;
}

function startHoverReports(cssText) {
  return parseRules(cssText).flatMap((r) => r.sels).filter((s) => s.includes(".start:hover") && !s.startsWith("#route-desk "));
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
    ["#route-title .t", `font: 24px/1 var(--serif); flex: 0 1000 auto; min-width: 6ch; overflow: hidden; text-overflow: ellipsis;
      white-space: nowrap`],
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

const NARROW_1099 = "@media (min-width: 761px) and (max-width: 1099px)";
const NARROW_899 = "@media (min-width: 761px) and (max-width: 899px)";

test("12b. styles.css narrow desktop: hint and sub-line drop out at 1099 and 899 px, toggle takes the push right", () => {
  const { inMedia } = loadCss();
  assert.deepEqual(mismatches(inMedia(NARROW_1099), [
    ["#route-hint", "display: none"],
    ["#route-toggle", "margin-left: auto"],
  ]), []);
  assert.deepEqual(mismatches(inMedia(NARROW_899), [["#route-title .sub", "display: none"]]), []);
});

test("12c. styles.css only the 761-1099 block hides the hint and no bar rule draws a border (neutral)", () => {
  const { contexts } = loadCss();
  const hidesHint = contexts
    .filter((r) => r.sels.includes("#route-hint") && r.ctx !== NARROW_1099.replace(/\s*:\s*/g, ":"))
    .flatMap((r) => r.decls.filter(([p, v]) => p === "display" && v === "none").map(() => `${r.ctx || "top"} #route-hint`));
  assert.deepEqual(hidesHint, []);
  const borders = contexts
    .filter((r) => r.sels.includes("#route-bar"))
    .flatMap((r) => r.decls.filter(([p, v]) => (p === "border" || p === "border-bottom") && v !== "0" && v !== "none")
      .map(([p, v]) => `${r.ctx || "top"} #route-bar { ${p}: ${v} }`));
  assert.deepEqual(borders, []);
});

test("13. styles.css phone: the 760px query carries every Phone presentation declaration", () => {
  const { media } = loadCss();
  assert.deepEqual(mismatches(media, [
    ["#route-desk", "display: none"],
    ["#route-phone", "display: block"],
    ["#route-title", "display: none"],
    ["#route-toggle", "display: none"],
    ["#route-bar", "position: sticky; top: 0; height: auto; display: block; padding: 14px 18px 8px"],
    ["#route-brand", "font-size: 18px; display: block"],
    ["#route-menu-btn", "position: absolute; top: 14px; right: 18px"],
    ["#route-menu", "top: 44px"],
    ["#route-hint", `margin: 6px 0 0; white-space: normal; overflow: visible; font: italic 15px/1.3 var(--serif); letter-spacing: 0;
      text-transform: none; color: var(--muted)`],
    ["#route-plead", "padding: 0 18px"],
    ["#route .lead.ph", "position: static; width: auto; height: auto; padding: 8px 0 0; display: block"],
    ["#route .lead.ph h2", "font-size: 42px; margin: 12px 0 18px"],
    ["#route .pttl", "padding: 16px 0 4px"],
    ["#route .pttl h1", "font: 400 34px/1.1 var(--serif); margin: 0 0 6px"],
    ["#route .starts", "display: flex; flex-wrap: wrap; gap: 8px"],
    ["#route .start", "border: 1px solid var(--border-strong); border-radius: 999px; padding: 6px 13px; font-size: 15px; max-width: 100%"],
    ["#route .start .ec", "display: none"],
    ["#route .start .pre", "font-size: 9px"],
    ["#route-pmain", "padding: 14px 18px calc(30vh + 64px)"],
    ["#route .pv", "margin: 0 0 30px"],
    ["#route .pv img", `display: block; width: 100%; background: var(--border);
      box-shadow: 0 1px 2px rgba(0,0,0,.06), 0 24px 40px -26px rgba(50,35,20,.5)`],
    ["#route .pc", `height: 22px; margin-top: 8px; font: italic 14px/22px var(--serif); color: var(--muted); white-space: nowrap;
      overflow: hidden; text-overflow: ellipsis`],
    ["#route .pdv", "display: flex; align-items: center; gap: 8px; height: 34px; font: italic 14px var(--serif)"],
    ["#route .pdv i", "order: 2; flex: 1; height: 1px; background: var(--border-strong)"],
    ["#route .pdv span", "order: 1; white-space: nowrap"],
    ["#route .pdv b", "order: 3; font: 11px var(--route-mono); font-weight: 400; color: var(--muted)"],
    ["#route .pdv.jo i", "background: var(--fg)"],
    ["#route-dock", `position: fixed; left: 0; right: 0; bottom: 0; background: var(--bg); border-top: 1px solid var(--border-strong);
      box-shadow: 0 -10px 30px -18px rgba(50,35,20,.45)`],
    ["#route-pstrip", "padding: 6px 18px 0"],
    ["#route-pstrip:empty", "display: none"],
    ["#route .pslab", `font: 9.5px/1.35 var(--sans); letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted);
      display: flex; justify-content: space-between; align-items: baseline; gap: 8px`],
    ["#route .pslab b", `font: italic 14px/1.2 var(--serif); letter-spacing: 0; text-transform: none; color: var(--fg);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis`],
    ["#route .pcv", "display: block; width: 100%; height: 76px"],
    ["#route .pmore", `font: 10px var(--sans); letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted);
      border: 1px solid var(--border-strong); border-radius: 999px; padding: 4px 10px; white-space: nowrap`],
    ["#route-psheet", "max-height: 18vh; overflow-y: auto; padding: 8px 18px 12px; scrollbar-width: none"],
    ["#route .shead", `display: flex; justify-content: space-between; gap: 12px; align-items: baseline; font: 11px var(--route-mono);
      color: var(--muted)`],
    ["#route-psheet .pdesc", `font: italic 15px/1.35 var(--serif); color: var(--muted); margin: 6px 0 0; overflow-wrap: break-word;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; max-height: none`],
    ["#route .chips", "display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px"],
    ["#route .chip", `max-width: 100%; border: 1px solid var(--border-strong); border-radius: 999px; padding: 5px 12px;
      font: 15px/1.25 var(--serif); text-align: left`],
    ["#route .chip span", "font: 11px var(--route-mono); color: var(--muted); margin-left: 7px"],
    ["#route .chip.geo", "border-style: dashed"],
    ["#route .chip.more", "font: 10.5px var(--sans); letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted)"],
    ["#route .chip.chip-pair", "display: inline-flex; align-items: flex-start; gap: 6px; padding: 5px 12px; border-radius: 18px"],
    ["#route .chip-pair span", "font: inherit; color: inherit; margin-left: 0"],
    ["#route .chip-pair .chip-pair-sep", "color: var(--muted)"],
    ["#route .chip-part", "display: inline-flex; flex-direction: column; align-items: center; gap: 1px; font: inherit"],
    ["#route .chip-part .ec", "font: 10px/1.15 var(--route-mono); color: var(--muted)"],
  ]), []);
});

test("13b. styles.css phone container is hidden outside the phone query and the dock sits between the column and the modals", () => {
  const { top, media } = loadCss();
  assert.equal(effective(top, "#route-phone", "display"), "none");
  const z = effective(media, "#route-dock", "z-index");
  assert.match(z ?? "", /^\d+$/, "#route-dock declares an integer z-index in the phone query");
  assert.ok(Number(z) >= 1 && Number(z) <= 199, `#route-dock z-index ${z} is within 1..199`);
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
    ["#route-panel .exh", `display: flex; align-items: center; justify-content: space-between; position: relative;
      font: 10px var(--sans); letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted);
      margin-bottom: 4px`],
    ["#route-panel .legend-tip", `display: inline-flex; align-items: center; justify-content: center;
      width: 15px; height: 15px; border: 1px solid var(--border-strong); border-radius: 50%;
      font: 10px/1 var(--route-mono); color: var(--muted); text-transform: none; letter-spacing: 0`],
    ["#route-panel .legend-tip::after", `content: attr(data-tip); position: absolute; right: 0; bottom: calc(100% + 6px);
      z-index: 60; width: max-content; max-width: 226px; padding: 6px 10px;
      background: var(--surface); color: var(--fg); border: 1px solid var(--border-strong);
      box-shadow: 0 12px 28px -16px rgba(50,35,20,.45);
      font: italic 12px/1.35 var(--serif); letter-spacing: 0; text-transform: none; white-space: normal;
      opacity: 0; visibility: hidden; pointer-events: none`],
    ["#route-panel .exits", "display: flex; flex-direction: column"],
    ["#route-panel .exit", `display: flex; flex-direction: column; align-items: stretch; gap: 3px; width: 100%;
      border-top: 1px solid var(--border-strong); padding: 9px 0; font: 16px/1.3 var(--serif); text-align: left`],
    ["#route-panel .exits > .exit:last-child", "border-bottom: 1px solid var(--border-strong)"],
    ["#route-panel .exit .en", "display: block; min-width: 0"],
    ["#route-panel .exit.geo .en", "font-size: 14px"],
    ["#route-panel .exit .ec", "font: 11px/1.35 var(--route-mono); color: var(--muted); white-space: normal; text-align: left"],
    ["#route-panel .exit.exit-pair", `display: grid; grid-template-columns: auto minmax(0,1fr) auto minmax(0,1fr);
      align-items: start; column-gap: 6px; row-gap: 0`],
    ["#route-panel .exit-pair-pre", "font: 16px/1.3 var(--serif); white-space: nowrap"],
    ["#route-panel .exit-pair-sep", "font: 16px/1.3 var(--serif); white-space: nowrap; color: var(--muted)"],
    ["#route-panel .exit-part", `display: flex; flex-direction: column; align-items: flex-start; gap: 3px; min-width: 0;
      font: 16px/1.3 var(--serif)`],
    ["#route-panel .ring", `display: inline-block; width: 8px; height: 8px; border: 1px solid var(--fg); border-radius: 50%;
      margin-right: 9px; vertical-align: 0.12em`],
    ["#route-panel .more", `margin-top: 8px; font: 10.5px var(--sans); letter-spacing: 0.14em; text-transform: uppercase;
      color: var(--muted)`],
    ["#route-panel .more:hover", "color: var(--fg)"],
    ["#route .none", "font: italic 14px/1.4 var(--serif); color: var(--muted); margin: 14px 0 0"],
  ]), []);
  assert.deepEqual(naming(top, "#route-panel .legend"), []);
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

test("19. hoverReports reads literal CSS text (neutral)", () => {
  assert.deepEqual(hoverReports("#route .start:hover .lbl { font-style: italic; }"), [["#route .start:hover .lbl", "font-style"]]);
  assert.deepEqual(hoverReports(
    "@media (hover: hover) and (pointer: fine) { #route .start:hover .lbl { font-style: italic; } }\n#route-toggle:hover { color: var(--fg); }"), []);
});

test("20. startHoverReports reads literal CSS text (neutral)", () => {
  assert.deepEqual(startHoverReports(
    "@media (hover: hover) and (pointer: fine) { #route .start:hover .lbl { font-style: italic; } }"), ["#route .start:hover .lbl"]);
});

test("21. styles.css layout-affecting hover rules sit only in the fine-pointer hover block, start hover only on the desk", () => {
  const css = read("site/styles.css");
  assert.deepEqual(hoverReports(css), []);
  assert.deepEqual(startHoverReports(css), []);
  const { top, inMedia, contexts } = loadCss();
  const hov = inMedia("@media (hover: hover) and (pointer: fine)");
  assert.equal(effective(hov, "#route-desk .start:hover .lbl", "font-style"), "italic");
  assert.equal(effective(hov, "#route-panel .exit:hover .en", "font-style"), "italic");
  assert.equal(effective(hov, "#route-panel .exit.exit-pair:hover .en", "font-style"), "normal");
  assert.equal(effective(hov, "#route-panel .exit-part:hover .en", "font-style"), "italic");
  assert.equal(effective(hov, "#route-menu .route-menu-link:hover", "font-style"), "italic");
  const named = [
    "#route-desk .start:hover .lbl",
    "#route-panel .exit:hover .en",
    "#route-panel .exit-part:hover .en",
    "#route-menu .route-menu-link:hover",
    "#route .start:hover .lbl",
  ];
  assert.deepEqual(contexts.filter((r) => r.ctx !== HOVER_CTX).flatMap((r) => r.sels).filter((s) => named.includes(s)), []);
  assert.deepEqual(naming(top, "#route-desk .start:hover .lbl").concat(naming(top, "#route-panel .exit:hover .en")), []);
});

test("22. styles.css colour-only hover rules stay unconditional and the phone block has no hover rule (neutral)", () => {
  const { top, media } = loadCss();
  assert.deepEqual(mismatches(top, [
    [":where(#route) button:hover", "color: inherit"],
    ["#route-toggle:hover", "color: var(--fg)"],
    ["#route-menu-btn:hover", "color: var(--fg)"],
    ["#route-panel .more:hover", "color: var(--fg)"],
  ]), []);
  assert.deepEqual(media.flatMap((r) => r.sels).filter((s) => s.includes(":hover")), []);
});

test("23. styles.css State screen CSS: desktop rules at the top level, phone overrides in the 760px block", () => {
  const { top, media } = loadCss();
  assert.deepEqual(mismatches(top, [
    ["#route[data-state] .route-menu-wrap", "margin-left: auto"],
    ["#route-msg", `position: fixed; top: 64px; left: 0; right: 0; bottom: 0; z-index: 10; padding: 0 44px; overflow-y: auto;
      display: flex; flex-direction: column`],
    ["#route-msg section", "padding: 0; color: var(--fg)"],
    ["#route-msg section > p:first-child", "font: 400 60px/1 var(--serif); letter-spacing: -0.01em; margin: 14px 0 24px; max-width: 480px"],
    ["#route-msg section > p + p", "margin: 0"],
    ["#route-msg #route-retry", "display: inline-flex; padding: .45rem .9rem; border: 1px solid var(--accent); border-radius: 999px"],
  ]), []);
  assert.deepEqual(
    naming(top, "#route-msg").flatMap((r) => r.decls).filter(([p]) => p === "justify-content").map(([, v]) => v),
    ["center", "safe center"]);
  assert.deepEqual(mismatches(media, [
    ["#route-msg", "position: static; display: block; padding: 8px 18px 0"],
    ["#route-msg section > p:first-child", "font-size: 42px; margin: 12px 0 18px; max-width: none"],
  ]), []);
});

// ---- 24. Fork note CSS (route-fnote-css) -----------------------------------

// every declaration of the top-level rules naming `sel`, last one wins per property, as sorted [prop, value] pairs
function topDecls(top, sel) {
  const m = new Map();
  for (const r of naming(top, sel)) for (const [p, v] of r.decls) m.set(p, v);
  return [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
const declsOf = (text) => parseDecls(text).sort((a, b) => (a[0] < b[0] ? -1 : 1));

test("24. styles.css Fork note CSS: top-level Route rules carry exactly the declared properties", () => {
  const { top } = loadCss();
  const table = [
    ["#route-fnote-box", "position: absolute; right: 44px; top: 4px; z-index: 4"],
    [".route-note", "font: 10px var(--sans); letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); white-space: nowrap; cursor: pointer"],
    [".route-note:hover", "color: var(--fg)"],
    [".route-fmore", `position: absolute; right: 0; width: 340px; max-height: 50vh; overflow-y: auto; background: var(--bg);
      border: 1px solid var(--border-strong); box-shadow: 0 20px 40px -24px rgba(50,35,20,.5); padding: 6px 14px;
      scrollbar-width: none; bottom: 100%`],
    [".route-fitem", `display: flex; justify-content: space-between; align-items: baseline; gap: 12px; width: 100%;
      border-top: 1px solid var(--border-strong); padding: 7px 0; font: 15px/1.25 var(--serif); min-width: 0`],
    [".route-fitem:first-child", "border-top: 0"],
    [".route-fitem span", "font: 11px var(--route-mono); color: var(--muted); white-space: nowrap"],
  ];
  for (const [sel, text] of table) assert.deepEqual(topDecls(top, sel), declsOf(text), sel);
  assert.equal(effective(top, ".route-fmore", "top"), undefined, ".route-fmore opens upward: no top");
  assert.equal(effective(top, ".route-note", "max-width"), undefined, ".route-note has no max-width");
});

test("25. styles.css Fork note CSS: .route-fitem:hover italic only inside the fine-pointer hover block", () => {
  const { top, inMedia, contexts } = loadCss();
  const hov = inMedia("@media (hover: hover) and (pointer: fine)");
  assert.equal(effective(hov, ".route-fitem:hover", "font-style"), "italic");
  assert.deepEqual(naming(top, ".route-fitem:hover"), []);
  assert.deepEqual(contexts.filter((r) => r.ctx !== HOVER_CTX && r.sels.includes(".route-fitem:hover")), []);
});

test("26. styles.css #route-menu uses editorial serif layout, icon bar and structured legal rows", () => {
  const { top } = loadCss();
  assert.deepEqual(mismatches(top, [
    ["#route-menu", `position: fixed; top: 64px; right: var(--gutter); z-index: 120; width: 260px;
      max-width: calc(100vw - 2 * var(--gutter)); padding: 10px 16px 14px; background: var(--surface);
      color: var(--fg); border: 1px solid var(--border-strong); font-family: var(--serif)`],
    [".route-menu-nav", "display: flex; flex-direction: column"],
    [".route-menu-link", `display: block; width: 100%; padding: 7px 0; text-align: left; color: var(--fg);
      border-top: 1px solid var(--border-strong); font: 16px/1.25 var(--serif)`],
    [".route-menu-actions", `display: flex; align-items: center; gap: 6px; border-top: 1px solid var(--border-strong);
      border-bottom: 1px solid var(--border-strong); padding: 8px 0; margin: 4px 0 10px`],
    [".route-menu-icon", `display: inline-flex; align-items: center; justify-content: center; width: 34px;
      height: 34px; color: var(--muted); cursor: pointer`],
    [".route-menu-legal", "display: flex; flex-direction: column; gap: 6px; font: 11.5px/1.4 var(--sans); color: var(--muted)"],
    [".route-menu-legal-row", "display: grid; grid-template-columns: 46px 1fr; align-items: baseline; gap: 8px"],
    [".route-menu-legal-k", "font: 9.5px/1.4 var(--sans); letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted)"],
  ]), []);
});
