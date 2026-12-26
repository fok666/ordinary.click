// Unit tests for site/route-menu.js: contents and open/close behaviour of Route's Menu.
// Run: node --test tests/test_route_menu.js

import test from "node:test";
import assert from "node:assert/strict";

import { menuHtml, createMenu } from "../site/route-menu.js";

const NINE = [
  { href: "#/", text: "Home", hidden: false },
  { href: "#/stream", text: "Stream", hidden: false },
  { href: "#/index", text: "Index", hidden: false },
  { href: "#/favorites", text: "Favorites", hidden: true },
  { href: "#/search", text: "Search", hidden: false },
  { href: "#/map", text: "Map", hidden: false },
];

// Strip tags until none are left, so a tag split by an inner tag (e.g. "<scr<b>ipt>") cannot survive.
const stripTags = (s) => {
  let prev;
  do {
    prev = s;
    s = s.replace(/<[^>]*>/g, "");
  } while (s !== prev);
  return s;
};
const text = (html) => stripTags(html).replace(/\s+/g, " ").trim();

// Every anchor in the html as {attrs, text}, in document order.
function anchors(html) {
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) out.push({ attrs: m[1], text: text(m[2]) });
  return out;
}
const attr = (a, name) => {
  const m = new RegExp("\\b" + name + '="([^"]*)"').exec(a.attrs);
  return m ? m[1] : null;
};
const navAnchors = (html) => anchors(html).filter((a) => /route-menu-link/.test(a.attrs));

// ---- test-local fakes -------------------------------------------------------------------------

function makeEl(id, doc) {
  const listeners = new Map();
  const el = {
    id,
    innerHTML: "",
    hidden: true,
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    getAttribute(k) {
      return k in this.attrs ? this.attrs[k] : null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, ev) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
    },
    count(type) {
      return listeners.get(type)?.size ?? 0;
    },
    focus() {
      if (doc) doc.activeElement = el;
    },
  };
  return el;
}

function makeDoc() {
  const doc = makeEl("doc");
  doc.activeElement = null;
  return doc;
}

// Event whose target.closest(sel) answers from a selector -> element map.
function clickOn(map) {
  let prevented = 0;
  return {
    target: { closest: (sel) => map[sel] ?? null },
    preventDefault() {
      prevented++;
    },
    get prevented() {
      return prevented;
    },
  };
}

function keyEvent(key) {
  let prevented = 0;
  return {
    key,
    target: { tagName: "BODY", isContentEditable: false },
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    preventDefault() {
      prevented++;
    },
    get prevented() {
      return prevented;
    },
  };
}

function setup(overrides = {}) {
  const doc = makeDoc();
  const button = makeEl("route-menu-btn", doc);
  const list = makeEl("route-menu", doc);
  const labels = overrides.labels ?? ["Theme: Warm Light"];
  let labelCalls = 0;
  const calls = { theme: [], help: [] };
  const menu = createMenu({
    doc,
    button,
    list,
    getLinks: () => NINE,
    themeLabel: () => labels[Math.min(labelCalls++, labels.length - 1)],
    onTheme: () => calls.theme.push({ listHiddenAtCall: list.hidden }),
    onHelp: (b) => calls.help.push({ arg: b }),
  });
  return { doc, button, list, menu, calls };
}

const click = (button) => button.dispatch("click", clickOn({ "#route-menu-btn, #route-menu": button }));

// ---- menuHtml ---------------------------------------------------------------------------------

test("menu #1: visible links in order, then icon toolbar, structured legal block, nothing third-party", () => {
  const html = menuHtml({ links: NINE, themeLabel: "Theme: Warm Light" });

  assert.ok(html.includes('<nav class="route-menu-nav" aria-label="Sections">'), "nav wrapper");
  const nav = navAnchors(html);
  assert.deepEqual(
    nav.map((a) => a.text),
    ["Home", "Stream", "Index", "Search", "Map"],
  );
  assert.deepEqual(
    nav.map((a) => attr(a, "href")),
    ["#/", "#/stream", "#/index", "#/search", "#/map"],
  );

  assert.ok(html.includes('<div class="route-menu-actions" role="group" aria-label="Tools">'), "actions toolbar");
  assert.match(
    html,
    /<button type="button" class="route-menu-icon" data-menu="theme" title="Theme: Warm Light" aria-label="Theme: Warm Light"><svg\b[^>]*aria-hidden="true">[\s\S]*?<\/svg><\/button>/,
    "theme icon button",
  );
  assert.match(
    html,
    /<button type="button" class="route-menu-icon" data-menu="help" title="Shortcuts &amp; Help" aria-label="Shortcuts &amp; Help"><svg\b[^>]*aria-hidden="true">[\s\S]*?<\/svg><\/button>/,
    "help icon button",
  );
  assert.match(
    html,
    /<a class="route-menu-icon" href="\/admin\/" title="Admin Portal" aria-label="Admin Portal"><svg\b[^>]*aria-hidden="true">[\s\S]*?<\/svg><\/a>/,
    "admin icon link",
  );

  const licence = anchors(html).find((a) => attr(a, "href") === "/license.html");
  assert.ok(licence, "licence link");
  assert.equal(licence.text, "CC BY-SA 4.0 + AI Training Openness Addendum");
  assert.equal(attr(licence, "rel"), "license");

  const gh = anchors(html).find((a) => attr(a, "href") === "https://github.com/fok666/ordinary.click");
  assert.ok(gh, "GitHub link");
  assert.equal(gh.text, "GitHub");
  assert.ok(anchors(html).some((a) => attr(a, "href") === "https://opensource.org/licenses/MIT"), "MIT link");

  assert.ok(html.includes('<div class="route-menu-legal">'), "legal container");
  assert.ok(html.includes('<div class="route-menu-copy">© my.ordinary.click</div>'), "copyright line");
  assert.ok(html.includes('<span class="route-menu-legal-k">Images</span>'), "images key");
  assert.ok(html.includes('<span class="route-menu-legal-k">Code</span>'), "code key");
  assert.ok(
    html.includes('<div class="route-menu-legal-row"><span class="route-menu-legal-k">Images</span><a href="/license.html" rel="license">CC BY-SA 4.0 + AI Training Openness Addendum</a></div>'),
    "images license row",
  );
  assert.ok(
    html.includes('<div class="route-menu-legal-row"><span class="route-menu-legal-k">Code</span><span><a href="https://opensource.org/licenses/MIT">MIT</a> · <a href="https://github.com/fok666/ordinary.click">GitHub</a></span></div>'),
    "code license row",
  );
  assert.ok(text(html).includes("© my.ordinary.click"), "copyright text");
  assert.ok(!/<img/i.test(html), "no image, so no third-party request");
});

test("menu #1: link text and themeLabel containing markup are escaped", () => {
  const html = menuHtml({
    links: [{ href: "#/x", text: "<b>", hidden: false }],
    themeLabel: 'Theme: "Dark" <1>',
  });
  assert.ok(html.includes("&lt;b&gt;"), "escaped link text present");
  assert.ok(!html.includes("<b>"), "no raw <b>");
  assert.ok(html.includes('title="Theme: &quot;Dark&quot; &lt;1&gt;"'), "escaped theme title");
  assert.ok(html.includes('aria-label="Theme: &quot;Dark&quot; &lt;1&gt;"'), "escaped theme aria-label");
});

test("menu #2: only links whose hidden is false are listed, in page order", () => {
  const links = NINE.map((l) => ({
    ...l,
    hidden: l.text === "Index" || l.text === "Search",
  }));
  const nav = navAnchors(menuHtml({ links, themeLabel: "Theme: Warm Light" }));
  assert.deepEqual(
    nav.map((a) => a.text),
    ["Home", "Stream", "Favorites", "Map"],
  );
});

// ---- createMenu -------------------------------------------------------------------------------

test("menu #3: the button toggles the list and the theme label is re-read on every open", () => {
  const { button, list, menu } = setup({ labels: ["Theme: Warm Light", "Theme: Warm Dark"] });

  click(button);
  assert.equal(list.hidden, false);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.ok(list.innerHTML.includes("Theme: Warm Light"));
  assert.equal(menu.isOpen(), true);

  click(button);
  assert.equal(list.hidden, true);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(menu.isOpen(), false);

  click(button);
  assert.ok(list.innerHTML.includes("Theme: Warm Dark"));
  assert.equal(menu.isOpen(), true);
});

test("menu #4: Escape and an outside click close and refocus the button; an inside click keeps it open", () => {
  const { doc, button, list, menu } = setup();

  menu.open();
  assert.equal(menu.isOpen(), true, "opened before Escape");
  const esc = keyEvent("Escape");
  doc.dispatch("keydown", esc);
  assert.equal(list.hidden, true);
  assert.equal(esc.prevented, 1);
  assert.equal(doc.activeElement, button);

  doc.activeElement = null;
  menu.open();
  assert.equal(menu.isOpen(), true, "reopened before outside click");
  doc.dispatch("click", clickOn({}));
  assert.equal(list.hidden, true);
  assert.equal(doc.activeElement, button);

  menu.open();
  assert.equal(menu.isOpen(), true, "reopened before inside click");
  doc.dispatch("click", clickOn({ "#route-menu-btn, #route-menu": list }));
  assert.equal(list.hidden, false);
  assert.equal(menu.isOpen(), true);
});

test("menu #5: theme and help items close then call their callbacks; a link click closes", () => {
  const { button, list, menu, calls } = setup();
  const themeBtn = { name: "theme-item" };
  const helpBtn = { name: "help-item" };
  const link = { name: "link" };

  menu.open();
  assert.equal(menu.isOpen(), true, "open before theme click");
  list.dispatch("click", clickOn({ '[data-menu="theme"]': themeBtn }));
  assert.equal(calls.theme.length, 1);
  assert.equal(calls.theme[0].listHiddenAtCall, true);
  assert.equal(calls.help.length, 0);

  menu.open();
  assert.equal(menu.isOpen(), true, "open before help click");
  list.dispatch("click", clickOn({ '[data-menu="help"]': helpBtn }));
  assert.equal(calls.help.length, 1);
  assert.equal(calls.help[0].arg, button);
  assert.equal(calls.theme.length, 1);
  assert.equal(list.hidden, true);

  menu.open();
  assert.equal(menu.isOpen(), true, "open before link click");
  list.dispatch("click", clickOn({ a: link }));
  assert.equal(list.hidden, true);
  assert.equal(calls.theme.length, 1);
  assert.equal(calls.help.length, 1);
});

test("menu #6: destroy removes every listener and closes the list", () => {
  const { doc, button, list, menu } = setup();

  assert.ok(doc.count("click") > 0, "doc click listener attached");
  assert.ok(doc.count("keydown") > 0, "doc keydown listener attached");
  assert.ok(button.count("click") > 0, "button click listener attached");
  assert.ok(list.count("click") > 0, "list click listener attached");

  menu.open();
  assert.equal(menu.isOpen(), true, "open before destroy");
  menu.destroy();

  assert.equal(doc.count("click"), 0);
  assert.equal(doc.count("keydown"), 0);
  assert.equal(button.count("click"), 0);
  assert.equal(list.count("click"), 0);
  assert.equal(list.hidden, true);
  assert.equal(menu.isOpen(), false);

  click(button);
  doc.dispatch("keydown", keyEvent("Escape"));
  assert.equal(list.hidden, true);
  assert.equal(menu.isOpen(), false);
});
