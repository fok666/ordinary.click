// Unit tests for site/admin/admin.js (the /admin/ dashboard controller on top of auth.js and upload.js).
// Browser globals are replaced per test: a hand-rolled fake DOM (getElementById registry of fake
// elements), a window event target, a recording fetch fake, Map-backed storage, and recorded
// alert/confirm. crypto.subtle, File and FormData stay real; auth.js and upload.js are real.
// Run: node --test tests/test_admin_dashboard.js

import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const NOW_MS = 1700000000000;
const NOW_S = NOW_MS / 1000;
const CATALOG_URL = `/api/catalog?t=${NOW_MS}`;
const S3_URL = "https://bucket.s3.amazonaws.com/";
const NO_PHOTOS_MSG = "Please sign in above to manage photos, uploads, and collections.";

const ID_A = "a".repeat(64);
const ID_B = "b".repeat(64);
const ID_C = "c".repeat(64);
const ID_D = "d".repeat(64);
const ID_1 = "1".repeat(64);
const ID_2 = "2".repeat(64);
const ID_3 = "3".repeat(64);

const REAL_SET_TIMEOUT = globalThis.setTimeout;
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout;

const GLOBAL_NAMES = [
  "fetch",
  "localStorage",
  "sessionStorage",
  "location",
  "history",
  "alert",
  "confirm",
  "document",
  "window",
  "L",
  "setTimeout",
  "clearTimeout",
  "google",
  "open",
];

const CONTROL_IDS = ["upload-section", "admin-dropzone", "upload-file-input", "btn-new-collection", "ig-section"];

let saved;
let env;
let caseNo = 0;

// ---------------------------------------------------------------------------
// Helpers: globals, tokens, responses
// ---------------------------------------------------------------------------
function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

function b64urlJson(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function makeJwt(payload) {
  return `${b64urlJson({ alg: "none" })}.${b64urlJson(payload)}.sig`;
}

const TOKEN = makeJwt({ email: "owner@example.com", exp: NOW_S + 3600 });

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
}

function jsonResponse(body, status = 200, statusText = "OK") {
  return { ok: status >= 200 && status < 300, status, statusText, json: async () => body };
}

const noContent = () => ({ ok: true, status: 204, statusText: "No Content", json: async () => null });

const sha256Hex = (text) => createHash("sha256").update(text).digest("hex");

function header(init, name) {
  const h = init.headers || {};
  const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : h[key];
}

const unescapeHtml = (s) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// ---------------------------------------------------------------------------
// Fake DOM
// ---------------------------------------------------------------------------
function makeEvent(type, target, extra) {
  return {
    type,
    target,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    propagationStopped: false,
    stopPropagationCalls: 0,
    stopPropagation() {
      this.propagationStopped = true;
      this.stopPropagationCalls += 1;
    },
    ...extra,
  };
}

class FakeEl {
  constructor(id, { hidden = false, value = "", html = "", select = false, text = "" } = {}) {
    this.id = id;
    this.hidden = hidden;
    this.className = "";
    this._value = value;
    this._html = html;
    this._explicit = null;
    this.isSelect = select;
    this.textContent = text;
    this.files = [];
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this.registrations = []; // { type, fn, capture } in registration order, for phase-aware dispatch
    this.requestSubmitCalls = []; // the argument list of each requestSubmit() call
    this.clickCalls = 0;
    this.disabled = false;
  }

  get innerHTML() {
    return this._html;
  }

  set innerHTML(v) {
    this._html = String(v);
    this._explicit = null;
  }

  _options() {
    const out = [];
    for (const m of this._html.matchAll(/<option\b([^>]*)>/g)) {
      const v = /\bvalue="([^"]*)"/.exec(m[1]);
      out.push({ value: v ? unescapeHtml(v[1]) : "", selected: /\sselected(?=[\s>=]|$)/.test(m[1]) });
    }
    return out;
  }

  get value() {
    if (!this.isSelect) return this._value;
    const opts = this._options();
    if (this._explicit !== null) return opts.some((o) => o.value === this._explicit) ? this._explicit : "";
    const sel = opts.find((o) => o.selected) ?? opts[0];
    return sel ? sel.value : "";
  }

  set value(v) {
    this._value = String(v);
    this._explicit = String(v);
  }

  addEventListener(type, fn, options) {
    const capture = options === true || options?.capture === true;
    (this.listeners[type] ||= []).push(fn);
    this.registrations.push({ type, fn, capture });
  }

  removeEventListener(type, fn) {
    this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn);
    this.registrations = this.registrations.filter((r) => !(r.type === type && r.fn === fn));
  }

  // Like form.requestSubmit(): fires the submit listeners with the submitter null (no constraint validation to fail here).
  requestSubmit(...args) {
    this.requestSubmitCalls.push(args);
    const ev = makeEvent("submit", this, { submitter: null });
    for (const fn of (this.listeners.submit || []).slice()) fn.call(this, ev);
  }

  // Fires every listener synchronously with a synthetic event; the caller awaits settle().
  dispatch(type, extra = {}) {
    const ev = makeEvent(type, extra.target ?? this, extra);
    for (const fn of (this.listeners[type] || []).slice()) fn.call(this, ev);
    return ev;
  }

  click() {
    this.clickCalls += 1;
  }

  focus() {
    document.activeElement = this;
  }
  setAttribute() {}
  removeAttribute() {}
  reset() {}
  closest() {
    return null;
  }

  get classList() {
    return { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
}

// A control found in rendered HTML, shaped like the DOM element a click would target.
function controlFromTag(tagName, attrs) {
  const dataset = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("data-")) dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
  }
  const control = {
    tagName: tagName.toUpperCase(),
    dataset,
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    closest: (sel) => (/^\[data-action/.test(sel) ? control : null),
    parentElement: null,
    disabled: false,
    textContent: "",
    focus: () => (document.activeElement = control),
  };
  return control;
}

// First tag in `html` whose data-action is `action` (and data-id is `id` when given).
function findControl(html, action, id) {
  for (const m of html.matchAll(/<(\w+)\b([^>]*)>/g)) {
    const attrs = {};
    for (const a of m[2].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]] = unescapeHtml(a[2]);
    if (attrs["data-action"] === action && (id === undefined || attrs["data-id"] === id)) {
      return controlFromTag(m[1], attrs);
    }
  }
  return null;
}

function mustFind(html, action, id) {
  const control = findControl(html, action, id);
  assert.ok(control, `a [data-action="${action}"]${id ? `[data-id="${id.slice(0, 8)}…"]` : ""} control is rendered`);
  return control;
}

// Cards in #photos-grid: { id, html } in document order.
function photoCards(html) {
  const re = /<div class="photo-card[^"]*" data-id="([^"]*)"(?: data-status="[^"]*")?>/g;
  const hits = [...html.matchAll(re)];
  return hits.map((m, i) => ({
    id: unescapeHtml(m[1]),
    html: html.slice(m.index, i + 1 < hits.length ? hits[i + 1].index : html.length),
  }));
}

function uploadEntries(html) {
  return [...html.matchAll(/<p class="(upload-ok|upload-fail)">(.*?)<\/p>/gs)].map((m) => ({
    cls: m[1],
    text: unescapeHtml(m[2]),
  }));
}

function buildDom(signedIn, { tagBar = true } = {}) {
  const els = {};
  const add = (id, opts) => (els[id] = new FakeEl(id, opts));
  add("auth-nav");
  // #auth-nav's Sign in control, as a DOM element a focus() could land on.
  els["auth-nav"].querySelector = (sel) => {
    const control = /data-action="login"/.test(sel) ? findControl(els["auth-nav"].innerHTML, "login") : null;
    if (control) control.focus = () => (document.activeElement = control);
    return control;
  };
  add("dashboard-error", { hidden: true });
  add("meta-error", { hidden: true });
  add("collection-error", { hidden: true });
  add("tag-rename-error", { hidden: true });
  add("upload-retry", { hidden: true });
  add("upload-modal-title");
  add("meta-modal-title");
  add("meta-save", { text: "Save Changes" });
  add("collection-save", { text: "Save" });
  // Controls start in the state opposite to what the dashboard must set, so the test sees the toggle.
  for (const id of CONTROL_IDS) add(id, { hidden: signedIn });
  add("upload-status");
  add("ig-archives-list");
  add("upload-categories");
  add("upload-chips");
  add("upload-tag-input");
  add("upload-collection", { select: true });
  add("upload-desc");
  add("upload-lat");
  add("upload-lng");
  add("upload-location-picker");
  add("upload-location-search");
  add("upload-location-search-btn");
  add("upload-location-attribution");
  add("upload-location-results");
  add("upload-location-map", { hidden: true });
  add("upload-location-map-btn");
  add("upload-location-recent");
  add("upload-meta-clear");
  add("collections-list", { html: "Loading collections…" });
  add("photos-filter-bar", { hidden: true });
  add("undo-toasts");
  add("admin-tag-options");
  // #tag-bar starts visible, opposite to the signed-out state the dashboard must set.
  if (tagBar) {
    add("tag-bar", { hidden: false });
    els["tag-bar"].className = "tag-bar";
  }
  add("photos-grid", { html: "Loading catalog…" });
  add("upload-modal", { hidden: true });
  add("upload-list");
  add("upload-close");
  add("replace-modal", { hidden: true });
  add("replace-modal-title");
  add("replace-thumb-wrap", { hidden: false });
  add("replace-thumb", { src: "" });
  add("replace-file-input");
  add("replace-status");
  add("replace-cancel");
  add("gphotos-upload", { hidden: true });
  add("gphotos-upload-status", { hidden: true });
  add("gphotos-replace", { hidden: true });
  add("dashboard-notice", { hidden: true });
  add("meta-modal", { hidden: true });
  add("meta-form");
  add("meta-id");
  add("meta-desc");
  add("meta-categories");
  add("meta-chips");
  add("meta-tag-input");
  add("meta-enhance");
  add("meta-enhance-note");
  add("meta-ai-tags-section", { hidden: true });
  add("meta-ai-add-all");
  add("meta-ai-dismiss");
  add("meta-ai-tags-list");
  add("meta-collection", { select: true });
  add("meta-lat");
  add("meta-lng");
  add("meta-location-picker");
  add("meta-location-search");
  add("meta-location-search-btn");
  add("meta-location-attribution");
  add("meta-location-results");
  add("meta-location-map", { hidden: true });
  add("meta-location-map-btn");
  add("meta-location-recent");
  add("meta-cancel");
  add("meta-preview", { hidden: true });
  add("meta-thumb-wrap", { hidden: true });
  add("meta-thumb", { src: "", alt: "" });
  add("meta-location-place", { hidden: true });
  add("photo-preview-modal", { hidden: true });
  add("photo-preview-close");
  add("photo-preview-img");
  add("photo-preview-caption", { hidden: true });
  add("bulk-location", { hidden: true });
  add("bulk-location-title");
  add("bulk-location-form");
  add("bulk-location-error", { hidden: true });
  add("bulk-location-picker");
  add("bulk-location-search");
  add("bulk-location-search-btn");
  add("bulk-location-attribution");
  add("bulk-location-results");
  add("bulk-lat");
  add("bulk-lng");
  add("bulk-location-map-btn");
  add("bulk-location-map", { hidden: true });
  add("bulk-location-recent");
  add("bulk-location-cancel");
  add("bulk-location-save");
  add("collection-modal", { hidden: true });
  add("collection-modal-title");
  add("collection-form");
  add("collection-id");
  add("collection-title");
  add("collection-desc");
  add("collection-cover-field", { hidden: true });
  add("collection-cover-picker");
  add("collection-cancel");
  add("drag-drop-overlay", { hidden: true });
  add("tag-rename-modal", { hidden: true });
  add("tag-rename-title");
  add("tag-rename-form");
  add("tag-rename-old");
  add("tag-rename-input");
  add("tag-rename-merge-warning", { hidden: true });
  add("tag-rename-cancel");
  add("tag-rename-save", { text: "Save" });
  add("admin-help-modal", { hidden: true });
  add("admin-help-modal-title");
  add("admin-help-close");
  // The Instagram archive modal; the status filter lists the six states, as in index.html.
  add("ig-archive-modal", { hidden: true });
  for (const id of ["ig-close", "ig-archive-title", "ig-zip-count", "ig-zip-list", "ig-zip-input", "ig-warnings", "ig-browse",
    "ig-empty", "ig-total", "ig-search", "ig-grid", "ig-more", "ig-import-tags", "ig-import-lat", "ig-import-lng",
    "ig-selected-count", "ig-select-new", "ig-clear-selection", "ig-skip", "ig-unskip", "ig-import", "ig-reindex",
    "ig-delete-archive"]) add(id);
  add("ig-status-filter", {
    select: true,
    html: ["all", "new", "imported", "skipped", "removed", "unavailable"].map((v) => `<option value="${v}">${v}</option>`).join(""),
  });
  add("ig-import-collection", { select: true });
  add("ig-reimport-removed").checked = false;
  add("ig-banner", { hidden: true });
  // #ig-grid answers querySelectorAll(".photo-card") with one fake card per card in its innerHTML. Cards are
  // rebuilt when the HTML changes and keep the classList.toggle("selected", on) state a sync records.
  els["ig-grid"].querySelectorAll = function querySelectorAll(sel) {
    if (sel !== ".photo-card") return []; // preview slots stay empty, so no /media/<id> request is made
    if (this._cardsFor !== this._html) {
      this._cardsFor = this._html;
      this._cards = [...this._html.matchAll(/<div class="photo-card( selected)?" data-id="([^"]*)" data-index="(\d+)">/g)].map((m) => {
        const card = {
          dataset: { id: unescapeHtml(m[2]), index: m[3] },
          selected: Boolean(m[1]),
          pressed: null,
          classList: {
            toggle(name, on) {
              if (name === "selected") card.selected = Boolean(on);
            },
          },
          querySelector: (q) => (q === ".photo-select" ? { setAttribute: (n, v) => (card.pressed = v) } : null),
        };
        return card;
      });
    }
    return this._cards;
  };
  return els;
}

// ---------------------------------------------------------------------------
// Fake server and environment
// ---------------------------------------------------------------------------
function makeServer({ photos = [], tags = [], collections = [] } = {}) {
  const s = { photos, tags, collections };
  s.routes = {
    "GET /api/admin/photos": () => jsonResponse({ photos: s.photos }),
    [`GET ${CATALOG_URL}`]: () => jsonResponse({ tags: s.tags, collections: s.collections }),
  };
  return s;
}

function clearEnvTimers() {
  if (env?.timers) {
    for (const id of env.timers) REAL_CLEAR_TIMEOUT(id);
    env.timers.clear();
  }
}

// opts: signedIn, href, routes (extra / overriding "<METHOD> <url>" -> response | fn(init)), confirmAnswer.
function installFakes({ signedIn = true, href = "https://ordinary.click/admin/", routes = {}, confirmAnswer = true, tagBar = true } = {}) {
  clearEnvTimers();
  env = {
    calls: [],
    pending: 0,
    routes,
    local: fakeStorage(),
    session: fakeStorage(),
    alertCalls: [],
    confirmCalls: [],
    undoWindows: [], // 5 s undo timers, held until a test closes them
    assignCalls: [],
    els: buildDom(signedIn, { tagBar }),
    windowListeners: {},
    timers: new Set(),
    appended: [], // elements appended to document.head (the GIS <script>)
  };
  const docListeners = {};
  const doc = {
    readyState: "complete",
    getElementById: (id) => env.els[id] ?? null,
    addEventListener: (type, fn) => (docListeners[type] ||= []).push(fn),
    removeEventListener() {},
    createElement: (tag) => Object.assign(new FakeEl(""), { tagName: String(tag).toUpperCase() }),
    head: { appendChild: (node) => (env.appended.push(node), node) },
    dispatch(type, extra = {}) {
      const ev = makeEvent(type, extra.target ?? doc, extra);
      for (const fn of (docListeners[type] || []).slice()) fn.call(doc, ev);
      return ev;
    },
  };
  const win = {
    addEventListener: (type, fn) => (env.windowListeners[type] ||= []).push(fn),
    removeEventListener() {},
    dispatch(type, extra = {}) {
      const ev = makeEvent(type, win, extra);
      for (const fn of (env.windowListeners[type] || []).slice()) fn.call(win, ev);
      return ev;
    },
  };
  env.window = win;

  setGlobal("fetch", async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    env.calls.push({ method, url: String(url), init });
    env.pending += 1;
    try {
      const route = env.routes[`${method} ${url}`];
      if (route === undefined) return jsonResponse({ error: "unrouted" }, 404, "Not Found");
      return typeof route === "function" ? await route(init) : route;
    } finally {
      env.pending -= 1;
    }
  });
  setGlobal("localStorage", env.local);
  setGlobal("sessionStorage", env.session);
  setGlobal("location", { href, pathname: new URL(href).pathname, assign: (u) => env.assignCalls.push(u) });
  setGlobal("history", { replaceState() {} });
  setGlobal("alert", (m) => env.alertCalls.push(m));
  setGlobal("confirm", (m) => {
    env.confirmCalls.push(m);
    return confirmAnswer;
  });
  setGlobal("document", doc);
  setGlobal("window", win);
  const currentEnv = env;
  setGlobal("setTimeout", (fn, ms, ...args) => {
    if (ms === 5000) {
      const handle = { undo: true };
      currentEnv.undoWindows.push({ handle, fn: () => fn(...args) });
      return handle;
    }
    const id = REAL_SET_TIMEOUT(() => {
      currentEnv.timers.delete(id);
      fn(...args);
    }, ms);
    currentEnv.timers.add(id);
    return id;
  });
  setGlobal("clearTimeout", (id) => {
    if (id?.undo) {
      currentEnv.undoWindows = currentEnv.undoWindows.filter((w) => w.handle !== id);
      return;
    }
    currentEnv.timers.delete(id);
    REAL_CLEAR_TIMEOUT(id);
  });
  if (signedIn) env.local.setItem("oc.tokens", JSON.stringify({ id_token: TOKEN }));
}

async function settle() {
  let idle = 0;
  let last = -1;
  while (idle < 4) {
    await new Promise((r) => REAL_SET_TIMEOUT(r, 8));
    idle = env.pending === 0 && env.calls.length === last ? idle + 1 : 0;
    last = env.calls.length;
  }
}

// Runs each held undo window (its commit: the DELETE, if still pending) and lets the requests settle.
async function closeUndoWindows() {
  while (env.undoWindows.length) {
    env.undoWindows.shift().fn();
    await settle();
  }
}

const undoToastId = () => /data-undo-id="(\d+)"/.exec(el("undo-toasts").innerHTML)?.[1];
function clickUndo(id = undoToastId()) {
  el("undo-toasts").dispatch("click", {
    target: { closest: (sel) => (sel === "[data-undo-id]" ? { dataset: { undoId: id } } : null) },
  });
}

// Imports a fresh admin.js instance (unique query) against the installed fakes.
async function boot() {
  caseNo += 1;
  return import(`../site/admin/admin.js?case=${caseNo}`);
}

// Signed-in boot against a fake server; `extra` routes override the server's.
async function bootSignedIn(server, extra = {}, opts = {}) {
  installFakes({ signedIn: true, routes: { ...server.routes, ...extra }, ...opts });
  const mod = await boot();
  await mod.ready;
  return mod;
}

const el = (id) => env.els[id];
const calls = (method, url) => env.calls.filter((c) => c.method === method && c.url === url);
const indexOfLast = (pred) => env.calls.map(pred).lastIndexOf(true);

// Seeds the four upload/collection controls directly, so a GIVEN never depends on dashboard behavior.
function seedControlsHidden(hidden) {
  for (const id of CONTROL_IDS) el(id).hidden = hidden;
}

function assertControlsHidden(expected) {
  for (const id of CONTROL_IDS) assert.equal(el(id).hidden, expected, `#${id}.hidden`);
}

function photo(id, extra = {}) {
  return {
    id,
    ready: true,
    thumb: `/thumbs/${id.slice(0, 1)}.jpg`,
    url: `/images/${id.slice(0, 1)}.jpg`,
    description: "",
    categories: [],
    tags: [],
    ...extra,
  };
}

const PINE = {
  categories: ["nature"],
  tags: ["nature", "sunlight"],
  ai_tags: ["conifer", "pine", "wilderness"],
  description: "Pine #sunlight",
  collectionId: "c_alps",
};

const ALPS = { id: "c_alps", title: "Summer Alps", count: 1 };

async function openEdit(id = ID_A) {
  // The click target is built from attributes alone, so opening never depends on rendered HTML.
  el("photos-grid").dispatch("click", {
    target: controlFromTag("button", { "data-action": "edit-photo", "data-id": id }),
  });
  await settle();
}

// A click target inside #meta-ai-tags-section: closest("button") resolves to the control itself.
function aiControl({ id = "", attrs = {} } = {}) {
  const control = controlFromTag("button", attrs);
  control.id = id;
  control.closest = (sel) => (/^button\b/.test(sel) ? control : null);
  return control;
}

// <button> chips rendered in #meta-ai-tags-list: { tag, cls, type, action, label } in document order.
function aiChips() {
  return [...el("meta-ai-tags-list").innerHTML.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)].map((m) => {
    const attrs = {};
    for (const a of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]] = unescapeHtml(a[2]);
    return { attrs, label: unescapeHtml(m[2]) };
  });
}

const aiChipTags = () => aiChips().map((c) => c.attrs["data-tag"]);

// Clicks the AI chip for `tag` on #meta-ai-tags-section.
async function clickAiChip(tag) {
  // The target is built from the documented chip attributes, so a missing render never fails here, only the THEN does.
  const attrs = { type: "button", class: "ai-tag-chip", "data-action": "approve-ai-tag", "data-tag": tag };
  el("meta-ai-tags-section").dispatch("click", { target: aiControl({ attrs }) });
  await settle();
}

async function clickAiControl(id) {
  el("meta-ai-tags-section").dispatch("click", { target: aiControl({ id }) });
  await settle();
}

// Tag labels of the stored-tag chips rendered in #meta-chips, in order.
const chipLabels = () =>
  [...el("meta-chips").innerHTML.matchAll(/<span class="chip">#(.*?) <button/g)].map((m) => unescapeHtml(m[1]));

const photoPuts = () => env.calls.filter((c) => c.method === "PUT");

async function openAiModal(aiTags, categories = ["nature"], routes = {}) {
  const server = makeServer({ photos: [photo(ID_A, { ...PINE, categories, ai_tags: aiTags })], collections: [ALPS] });
  await bootSignedIn(server, routes);
  await openEdit();
}

const PUT_OK = { [`PUT /api/admin/photos/${ID_A}`]: () => jsonResponse({ ok: true }) };

function assertRefreshedAfterPut() {
  const puts = calls("PUT", `/api/admin/photos/${ID_A}`);
  const putIdx = env.calls.indexOf(puts[0]);
  assert.ok(env.calls.findIndex((c, i) => i > putIdx && c.method === "GET" && c.url === "/api/admin/photos") > putIdx);
  assert.ok(env.calls.findIndex((c, i) => i > putIdx && c.method === "GET" && c.url === CATALOG_URL) > putIdx);
}

// Requests to /api/admin/tags/*, optionally of one method.
const tagCalls = (method) =>
  env.calls.filter((c) => c.url.startsWith("/api/admin/tags/") && (method === undefined || c.method === method));

const TAG_OK = (url, method) => ({ [`${method} ${url}`]: () => jsonResponse({ ok: true }) });

function tagBadge(name) {
  const b = {
    tagName: "BUTTON",
    dataset: { name },
    focus() {
      document.activeElement = b;
    },
    closest: (sel) => (sel === ".tag-chip" ? b : null),
  };
  return b;
}

function selectTag(name, { shiftKey = false } = {}) {
  el("tag-bar").dispatch("click", { target: tagBadge(name), shiftKey });
}

function dblClickTag(name, opener = tagBadge(name)) {
  el("tag-bar").dispatch("dblclick", { target: opener });
}

function clickTagsMenu(action, opener) {
  const mapped = {
    "filter-selected-tag": "filter-tag",
    "rename-selected-tag": "rename-tag",
    "merge-selected-tags": "merge-tags",
    "delete-selected-tags": "delete-tags",
    "clear-tag-selection": "clear-armed",
  }[action] ?? action;
  el("tag-bar").dispatch("click", { target: opener ?? control(mapped) });
}

// Triggers the tag action through the unified tag-bar UI: double-click to rename, select + toolbar to delete.
async function clickTagControl(action, name) {
  if (action === "rename-tag") {
    dblClickTag(name);
  } else if (action === "delete-tag") {
    selectTag(name);
    clickTagsMenu("delete-tags");
  }
  await settle();
}

async function bootTags(photos, tags, extra = {}, opts = {}) {
  await bootSignedIn(makeServer({ photos, tags }), extra, opts);
}

// Boots signed in, then opens the rename modal for `name`.
async function openRename(photos, tags, name, extra = {}) {
  await bootTags(photos, tags, extra);
  await clickTagControl("rename-tag", name);
}

async function submitRename() {
  el("tag-rename-form").dispatch("submit");
  await settle();
}

function assertRefreshedAfter(call) {
  const idx = env.calls.indexOf(call);
  assert.ok(idx >= 0, "the request was recorded");
  assert.ok(env.calls.findIndex((c, i) => i > idx && c.method === "GET" && c.url === "/api/admin/photos") > idx, "photos re-fetched");
  assert.ok(env.calls.findIndex((c, i) => i > idx && c.method === "GET" && c.url === CATALOG_URL) > idx, "catalog re-fetched");
}

function assertOnePut(url, newName) {
  const puts = tagCalls("PUT");
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, url);
  assert.equal(header(puts[0].init, "authorization"), `Bearer ${TOKEN}`);
  assert.equal(header(puts[0].init, "content-type"), "application/json");
  assert.deepEqual(JSON.parse(puts[0].init.body), { newName });
  assert.equal(el("tag-rename-modal").hidden, true);
  assertRefreshedAfter(puts[0]);
}

const hasTagBadge = (html, name) =>
  [...html.matchAll(/<button\b([^>]*)>/g)].some(
    (m) => /class="tag-chip (?:on|off)"/.test(m[1]) && new RegExp(`data-name="${name}"`).test(m[1]),
  );

const WOODS_NATURE = [photo(ID_1, { categories: ["woods"] }), photo(ID_2, { categories: ["Nature"] })];
const WOODS_NATURE_TAGS = [
  { name: "Nature", count: 2 },
  { name: "woods", count: 1 },
];
const NATURE_ONE = [photo(ID_1, { categories: ["nature"] })];
const NATURE_ONE_TAGS = [{ name: "nature", count: 1 }];

beforeEach(() => {
  saved = {};
  for (const name of GLOBAL_NAMES) saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  saved.dateNow = Date.now;
  Date.now = () => NOW_MS;
});

afterEach(() => {
  clearEnvTimers();
  Date.now = saved.dateNow;
  for (const name of GLOBAL_NAMES) {
    if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
    else delete globalThis[name];
  }
});

// ---------------------------------------------------------------------------
// Sign-in state
// ---------------------------------------------------------------------------
test("admin-dashboard #1: signed out hides the upload controls, prompts to sign in and loads nothing", async () => {
  // GIVEN no tokens at /admin/
  installFakes({ signedIn: false });

  // WHEN admin.js is imported and ready is awaited
  const mod = await boot();
  await mod.ready;

  // THEN a sign-in prompt shows, controls are hidden, lists are cleared and no data was requested
  assert.match(el("auth-nav").innerHTML, /Sign in/);
  assertControlsHidden(true);
  assert.equal(el("drag-drop-overlay").hidden, true);
  assert.ok(el("photos-grid").innerHTML.includes(NO_PHOTOS_MSG));
  assert.equal(el("collections-list").innerHTML, "");
  assert.equal(el("tag-bar").hidden, true);
  assert.equal(el("tag-bar").innerHTML, "");
  const data = env.calls.filter((c) => c.url.startsWith("/api/admin/photos") || c.url.startsWith("/api/catalog"));
  assert.deepEqual(data, []);
});

test("admin-dashboard #2: signed-out drag and drop is ignored", async () => {
  // GIVEN the dashboard is signed out
  installFakes({ signedIn: false });
  const mod = await boot();
  await mod.ready;

  // WHEN a window dragenter and then a drop with an image file fire
  const file = new File(["x"], "a.jpg", { type: "image/jpeg" });
  env.window.dispatch("dragenter", { dataTransfer: { types: ["Files"], files: [file] } });
  env.window.dispatch("drop", { dataTransfer: { types: ["Files"], files: [file] } });
  await settle();

  // THEN no overlay or modal opens, nobody is alerted and nothing is uploaded
  assert.equal(el("drag-drop-overlay").hidden, true);
  assert.equal(el("upload-modal").hidden, true);
  assert.deepEqual(env.alertCalls, []);
  assert.deepEqual(calls("POST", "/api/admin/uploads"), []);
});

test("admin-dashboard #3: a Cognito redirect with a code signs in and loads the photos", async () => {
  // GIVEN a pending PKCE login and a redirect URL carrying a matching code and state
  const server = makeServer();
  installFakes({
    signedIn: false,
    href: "https://ordinary.click/admin/?code=code456&state=state123",
    routes: {
      ...server.routes,
      "GET /api/config": jsonResponse({
        cognito: { domain: "auth.ordinary.click", clientId: "cid", redirectUri: "https://ordinary.click/admin/" },
      }),
      "POST https://auth.ordinary.click/oauth2/token": jsonResponse({ id_token: TOKEN, access_token: "acc" }),
    },
  });
  env.session.setItem("oc.pkce", "verifier1");
  env.session.setItem("oc.state", "state123");
  seedControlsHidden(true);

  // WHEN admin.js is imported and ready is awaited
  const mod = await boot();
  await mod.ready;

  // THEN the controls are unhidden, the nav offers Sign out and the photos were requested
  assertControlsHidden(false);
  assert.match(el("auth-nav").innerHTML, /Sign out/);
  assert.equal(calls("GET", "/api/admin/photos").length >= 1, true);
});

test("admin-dashboard #4: clicking the login control signs in through the dev endpoint", async () => {
  // GIVEN a signed-out dashboard on a dev-mode server
  const server = makeServer();
  installFakes({
    signedIn: false,
    routes: {
      ...server.routes,
      "GET /api/config": jsonResponse({ devMode: true, cognito: { domain: "localhost:8000", clientId: "mock-local-client" } }),
      "GET /api/dev/auth": jsonResponse({ id_token: TOKEN, access_token: "dev" }),
    },
  });
  const mod = await boot();
  await mod.ready;
  seedControlsHidden(true);

  // WHEN the [data-action="login"] control inside #auth-nav is clicked
  el("auth-nav").dispatch("click", { target: controlFromTag("button", { "data-action": "login" }) });
  await settle();

  // THEN the dev endpoint was called, tokens are stored and the signed-in UI shows
  assert.equal(calls("GET", "/api/dev/auth").length, 1);
  assert.ok(env.local.getItem("oc.tokens"), "oc.tokens is set");
  assert.match(el("auth-nav").innerHTML, /Sign out/);
  assertControlsHidden(false);
  assert.equal(calls("GET", "/api/admin/photos").length >= 1, true);
});

test("admin-dashboard #5: clicking the logout control signs out in place in dev mode", async () => {
  // GIVEN a signed-in dashboard on a dev-mode server with a collection listed
  const server = makeServer({ collections: [ALPS] });
  const mod = await bootSignedIn(server, {
    "GET /api/config": jsonResponse({ devMode: true, cognito: { domain: "localhost:8000", clientId: "mock-local-client" } }),
  });
  assert.ok(mod, "module loaded");
  seedControlsHidden(false);
  el("drag-drop-overlay").hidden = false;
  el("collections-list").innerHTML = "<li>Summer Alps</li>";

  // WHEN the [data-action="logout"] control inside #auth-nav is clicked
  el("auth-nav").dispatch("click", { target: controlFromTag("button", { "data-action": "logout" }) });
  await settle();

  // THEN tokens are gone, nothing navigated and the page is back to its signed-out state
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.deepEqual(env.assignCalls, []);
  assert.match(el("auth-nav").innerHTML, /Sign in/);
  assertControlsHidden(true);
  assert.equal(el("drag-drop-overlay").hidden, true);
  assert.equal(el("collections-list").innerHTML, "");
  assert.equal(el("tag-bar").hidden, true);
  assert.equal(el("tag-bar").innerHTML, "");
  assert.ok(el("photos-grid").innerHTML.includes(NO_PHOTOS_MSG));
});

// ---------------------------------------------------------------------------
// Loading and rendering
// ---------------------------------------------------------------------------
test("admin-dashboard #6: signed in loads admin photos and the uncached catalog", async () => {
  // GIVEN a valid token, an empty photo list and a catalog with one collection
  const server = makeServer({ collections: [{ id: "c_alps", title: "Summer Alps", count: 0 }] });

  // WHEN admin.js is imported and ready is awaited
  await bootSignedIn(server);

  // THEN the photo request carried the bearer token and the catalog URL has the cache-buster
  const photosCalls = calls("GET", "/api/admin/photos");
  assert.ok(photosCalls.length >= 1, "GET /api/admin/photos was requested");
  assert.equal(header(photosCalls[0].init, "authorization"), `Bearer ${TOKEN}`);
  assert.equal(calls("GET", CATALOG_URL).length >= 1, true);
  assertControlsHidden(false);
  assert.match(el("auth-nav").innerHTML, /Sign out/);
  assert.ok(el("collections-list").innerHTML.includes("Summer Alps"));
});

test("admin-dashboard #7: ready:false cards have no image, a status line and a delete button", async () => {
  // GIVEN two unprocessed photos (pending, failed) and one processed photo
  const server = makeServer({
    photos: [
      photo(ID_2, { ready: false, thumb: "/thumbs/2.jpg", url: "/images/2.jpg" }),
      photo(ID_3, { ready: false, processingError: "cannot identify image file", thumb: "/thumbs/3.jpg", url: "/images/3.jpg" }),
      photo(ID_1, { ready: true, thumb: "/thumbs/1.jpg" }),
    ],
  });

  // WHEN ready is awaited
  await bootSignedIn(server);

  // THEN the grid holds the cards in API order
  const cards = photoCards(el("photos-grid").innerHTML);
  assert.deepEqual(cards.map((c) => c.id), [ID_2, ID_3, ID_1]);
  // AND the unprocessed cards show no derivative, a status line and a delete control
  for (const card of cards.slice(0, 2)) {
    assert.ok(!card.html.includes("<img"), `card ${card.id.slice(0, 1)} has no <img>`);
    assert.ok(!card.html.includes("/thumbs/") && !card.html.includes("/images/"), "no derivative URL");
    const del = mustFind(card.html, "delete-photo", card.id);
    assert.equal(del.tagName, "BUTTON");
  }
  assert.ok(cards[0].html.startsWith(`<div class="photo-card" data-id="${ID_2}" data-status="pending">`));
  assert.ok(cards[1].html.startsWith(`<div class="photo-card" data-id="${ID_3}" data-status="error">`));
  assert.match(cards[0].html, /<p class="photo-status">[^<]*Pending processing/);
  assert.match(cards[1].html, /<p class="photo-status">[^<]*cannot identify image file/);
  // AND the processed card shows its thumbnail
  assert.match(cards[2].html, /<img[^>]*\bsrc="\/thumbs\/1\.jpg"/);
});

test("admin-dashboard #8: stored tags get Rename and Delete buttons, hashtag-only tags stay read-only badges", async () => {
  // GIVEN two photos storing "Nature"/"solo" and "nature", a hashtag-only tag "sunlight" and a hidden tag "solo"
  const server = makeServer({
    photos: [
      photo(ID_1, { categories: ["Nature", "solo"], description: "Morning #sunlight" }),
      photo(ID_2, { categories: ["nature"], description: "" }),
    ],
    tags: [
      { name: "nature", count: 2 },
      { name: "solo", count: 1, hidden: true },
      { name: "sunlight", count: 1 },
    ],
  });

  // WHEN ready is awaited
  await bootSignedIn(server);

  // THEN each stored tag is a selectable pill with count in #tag-bar, and hashtag-only is a dashed filter chip
  const html = el("tag-bar").innerHTML;
  for (const [name, count] of [["nature", 2], ["solo", 1]]) {
    const expected = `<button type="button" class="tag-chip off" data-name="${name}" aria-pressed="false">${name}<span class="tag-chip-count">(${count})</span></button>`;
    assert.ok(html.includes(expected), `${name} renders selectable pill: ${html}`);
  }
  assert.ok(!html.includes('data-action="rename-tag"'), "rename action hidden until 1 tag selected");
  assert.ok(!html.includes('data-action="delete-tags"'), "delete action hidden until 1+ tags selected");
  assert.ok(
    html.includes('class="tag-chip tag-chip-hashtag" data-name="sunlight" data-hashtag-only="true"'),
    html,
  );
});

test("admin-dashboard #40: no photos and no tags hides #tag-bar", async () => {
  // GIVEN no photos and an empty catalog
  const server = makeServer({ photos: [], tags: [], collections: [] });

  // WHEN ready is awaited
  await bootSignedIn(server);

  // THEN #tag-bar is hidden
  assert.equal(el("tag-bar").hidden, true);
});

test("admin-dashboard #41: signed out leaves the tag bar hidden, the rename modal hidden and sends no tag request", async () => {
  // GIVEN no tokens and the rename modal starting hidden
  installFakes({ signedIn: false });

  // WHEN admin.js is imported and ready is awaited
  const mod = await boot();
  await mod.ready;

  // THEN the tag bar is hidden and empty, the modal is hidden and no tag URL was requested
  assert.equal(el("tag-bar").hidden, true);
  assert.equal(el("tag-bar").innerHTML, "");
  assert.equal(el("tag-rename-modal").hidden, true);
  assert.deepEqual(tagCalls(), []);
});

// ---------------------------------------------------------------------------
// Bulk tag rename, merge and delete
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------
function uploadRoutes() {
  return {
    "POST /api/admin/uploads": (init) => {
      const { hash } = JSON.parse(init.body);
      return jsonResponse({
        url: S3_URL,
        fields: { key: `originals/${hash}.jpg`, policy: "p" },
        key: `originals/${hash}.jpg`,
        id: hash,
      });
    },
    [`POST ${S3_URL}`]: (init) =>
      init.body.get("file").name === "bad.jpg"
        ? { ok: false, status: 403, statusText: "Forbidden", json: async () => null }
        : noContent(),
  };
}

test("admin-dashboard #9: selected files upload one by one, report per-file status and refresh", async () => {
  // GIVEN a signed-in dashboard where bad.jpg is rejected by S3 and sunset.jpg is accepted
  const server = makeServer();
  await bootSignedIn(server, uploadRoutes());
  const bad = new File(["b"], "bad.jpg", { type: "image/jpeg" });
  const sunset = new File(["s"], "sunset.jpg", { type: "image/jpeg" });
  const input = el("upload-file-input");
  input.files = [bad, sunset];
  input.value = "C:\\fakepath\\bad.jpg";

  // WHEN the file input fires change and the uploads settle
  input.dispatch("change");
  await settle();

  // THEN both files were presigned with bearer auth and sunset.jpg's request is exact
  const presigns = calls("POST", "/api/admin/uploads");
  assert.equal(presigns.length, 2);
  for (const c of presigns) assert.equal(header(c.init, "authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(presigns[1].init.body), {
    hash: sha256Hex("s"),
    filename: "sunset.jpg",
    contentType: "image/jpeg",
  });
  // AND the progress modal lists the failure then the success
  assert.equal(el("upload-modal").hidden, false);
  const entries = uploadEntries(el("upload-list").innerHTML);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].cls, "upload-fail");
  assert.ok(entries[0].text.includes("bad.jpg") && entries[0].text.includes("403"), entries[0].text);
  assert.equal(entries[1].cls, "upload-ok");
  assert.ok(entries[1].text.includes("sunset.jpg"), entries[1].text);
  // AND the input is reset and the photos were fetched again after the last S3 POST
  assert.equal(input.value, "");
  const lastS3 = indexOfLast((c) => c.method === "POST" && c.url === S3_URL);
  assert.ok(lastS3 >= 0, "S3 was posted to");
  const refreshed = env.calls.findIndex((c, i) => i > lastS3 && c.method === "GET" && c.url === "/api/admin/photos");
  assert.ok(refreshed > lastS3, "GET /api/admin/photos after the uploads");
});

test("admin-dashboard #10: a drop uploads image files, treating an empty MIME as image/jpeg", async () => {
  // GIVEN a signed-in dashboard whose overlay was shown by a dragenter
  const server = makeServer();
  await bootSignedIn(server, uploadRoutes());
  el("drag-drop-overlay").hidden = false;
  const camera = new File(["c"], "camera-raw.jpg", { type: "" });
  const notes = new File(["t"], "notes.txt", { type: "text/plain" });

  // WHEN a drop carrying both files fires and the upload settles
  env.window.dispatch("drop", { dataTransfer: { types: ["Files"], files: [camera, notes] } });
  await settle();

  // THEN the overlay is hidden and only the image was presigned and posted to S3
  assert.equal(el("drag-drop-overlay").hidden, true);
  const presigns = calls("POST", "/api/admin/uploads");
  assert.equal(presigns.length, 1);
  assert.deepEqual(JSON.parse(presigns[0].init.body), {
    hash: sha256Hex("c"),
    filename: "camera-raw.jpg",
    contentType: "image/jpeg",
  });
  const s3 = calls("POST", S3_URL);
  assert.equal(s3.length, 1);
  assert.ok(s3[0].init.body instanceof FormData);
  const entries = uploadEntries(el("upload-list").innerHTML);
  assert.ok(entries.some((e) => e.cls === "upload-ok" && e.text.includes("camera-raw.jpg")), JSON.stringify(entries));
});

test("admin-dashboard #23: file-input pick filters non-images client-side and treats empty MIME as image/jpeg", async () => {
  // GIVEN a signed-in dashboard and a mixed selection from the file chooser
  const server = makeServer();
  await bootSignedIn(server, uploadRoutes());
  const camera = new File(["c"], "camera-raw.jpg", { type: "" });
  const notes = new File(["t"], "notes.txt", { type: "text/plain" });
  const input = el("upload-file-input");
  input.files = [camera, notes];
  input.value = "C:\\fakepath\\camera-raw.jpg";

  // WHEN the file input fires change and the upload settles
  input.dispatch("change");
  await settle();

  // THEN only the image was presigned and posted to S3, notes.txt was skipped and the input was reset
  const presigns = calls("POST", "/api/admin/uploads");
  assert.equal(presigns.length, 1);
  assert.deepEqual(JSON.parse(presigns[0].init.body), {
    hash: sha256Hex("c"),
    filename: "camera-raw.jpg",
    contentType: "image/jpeg",
  });
  assert.equal(calls("POST", S3_URL).length, 1);
  const entries = uploadEntries(el("upload-list").innerHTML);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].cls, "upload-ok");
  assert.ok(entries[0].text.includes("camera-raw.jpg"), entries[0].text);
  assert.equal(input.value, "");
});

test("admin-dashboard #24: file-input pick of only non-images sends nothing, keeps modal hidden and resets input", async () => {
  // GIVEN a signed-in dashboard and a non-image selection from the file chooser
  const server = makeServer();
  await bootSignedIn(server, uploadRoutes());
  const getsBefore = calls("GET", "/api/admin/photos").length;
  const input = el("upload-file-input");
  input.files = [new File(["t"], "notes.txt", { type: "text/plain" })];
  input.value = "C:\\fakepath\\notes.txt";

  // WHEN the file input fires change and settles
  input.dispatch("change");
  await settle();

  // THEN zero uploads occurred, the modal stayed hidden, nothing refreshed and the input was reset
  assert.equal(calls("POST", "/api/admin/uploads").length, 0);
  assert.equal(calls("POST", S3_URL).length, 0);
  assert.equal(el("upload-modal").hidden, true);
  assert.equal(calls("GET", "/api/admin/photos").length, getsBefore);
  assert.equal(input.value, "");
});

// ---------------------------------------------------------------------------
// Photo metadata modal
// ---------------------------------------------------------------------------
test("admin-dashboard #11: edit opens the modal with stored categories and the AI suggestions as approve chips", async () => {
  // GIVEN a photo with categories, effective tags, AI tags and a hashtag description
  const server = makeServer({ photos: [photo(ID_A, PINE)], collections: [ALPS] });
  await bootSignedIn(server);

  // WHEN its [data-action="edit-photo"] button is clicked in #photos-grid
  await openEdit();

  // THEN the modal is shown with only the stored category as a chip
  assert.equal(el("meta-modal").hidden, false);
  assert.deepEqual(chipLabels(), ["nature"]);
  assert.ok(!el("meta-chips").innerHTML.includes("sunlight"));
  // AND the AI section is visible with one approve button per suggestion, in received order
  assert.equal(el("meta-ai-tags-section").hidden, false);
  const chips = aiChips();
  assert.equal(chips.length, 3);
  assert.deepEqual(chips.map((c) => c.attrs["data-tag"]), ["conifer", "pine", "wilderness"]);
  assert.deepEqual(chips.map((c) => c.label), ["＋ conifer", "＋ pine", "＋ wilderness"]);
  for (const c of chips) {
    assert.equal(c.attrs.type, "button");
    assert.equal(c.attrs.class, "ai-tag-chip");
    assert.equal(c.attrs["data-action"], "approve-ai-tag");
  }
  assert.equal([...el("meta-ai-tags-list").innerHTML.matchAll(/<button\b/g)].length, 3);
});

test("admin-dashboard #25: reopening for a photo without ai_tags hides the AI section and clears its list", async () => {
  // GIVEN the modal was opened for a photo with ai_tags and closed with #meta-cancel
  const server = makeServer({
    photos: [photo(ID_A, { ...PINE, ai_tags: ["conifer"] }), photo(ID_B, { categories: ["street"] })],
    collections: [ALPS],
  });
  await bootSignedIn(server);
  await openEdit(ID_A);
  el("meta-cancel").dispatch("click");

  // WHEN Edit is clicked on a photo with no ai_tags key
  await openEdit(ID_B);

  // THEN the AI section is hidden and its list is empty
  assert.equal(el("meta-ai-tags-section").hidden, true);
  assert.equal(el("meta-ai-tags-list").innerHTML, "");
});

test("admin-dashboard #26: a photo with empty ai_tags keeps the AI section hidden and its list empty", async () => {
  // GIVEN a photo with ai_tags []
  const server = makeServer({ photos: [photo(ID_C, { categories: ["street"], ai_tags: [] })] });
  await bootSignedIn(server);

  // WHEN Edit is clicked on it
  await openEdit(ID_C);

  // THEN the AI section is hidden and its list is empty
  assert.equal(el("meta-ai-tags-section").hidden, true);
  assert.equal(el("meta-ai-tags-list").innerHTML, "");
});

test("admin-dashboard #27: AI tag names are escaped in the suggestion chips", async () => {
  // GIVEN a photo whose only AI tag is an HTML payload
  const server = makeServer({ photos: [photo(ID_D, { ai_tags: ["<img src=x onerror=alert(1)>"] })] });
  await bootSignedIn(server);

  // WHEN Edit is clicked on it
  await openEdit(ID_D);

  // THEN the list holds the escaped text and no raw tag
  const html = el("meta-ai-tags-list").innerHTML;
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!html.includes("<img"));
});

test("admin-dashboard #28: approving one AI chip adds it to the tags and leaves the rest pending", async () => {
  // GIVEN the modal is open with ai_tags conifer and pine
  await openAiModal(["conifer", "pine"]);

  // WHEN the "pine" chip is clicked
  await clickAiChip("pine");

  // THEN pine joins the stored chips, only conifer stays suggested and nothing was sent
  assert.deepEqual(chipLabels(), ["nature", "pine"]);
  assert.deepEqual(aiChipTags(), ["conifer"]);
  assert.equal(el("meta-ai-tags-section").hidden, false);
  assert.equal(photoPuts().length, 0);
});

test("admin-dashboard #29: approving an AI chip matching a stored tag case-insensitively adds no duplicate", async () => {
  // GIVEN the modal is open with stored "Nature" and ai_tags nature and pine
  await openAiModal(["nature", "pine"], ["Nature"]);

  // WHEN the "nature" chip is clicked
  await clickAiChip("nature");

  // THEN the stored spelling stays the only nature chip, only pine stays suggested and nothing was sent
  assert.deepEqual(chipLabels(), ["Nature"]);
  assert.deepEqual(aiChipTags(), ["pine"]);
  assert.equal(photoPuts().length, 0);
});

test("admin-dashboard #30: approving the last AI chip hides the AI section", async () => {
  // GIVEN the modal is open with the single ai_tag pine
  await openAiModal(["pine"]);

  // WHEN the "pine" chip is clicked
  await clickAiChip("pine");

  // THEN pine is a stored chip and the AI section is empty and hidden
  assert.deepEqual(chipLabels(), ["nature", "pine"]);
  assert.equal(el("meta-ai-tags-list").innerHTML, "");
  assert.equal(el("meta-ai-tags-section").hidden, true);
});

test("admin-dashboard #31: add-all approves every suggestion once, skipping existing tags, and hides the section", async () => {
  // GIVEN the modal is open with ai_tags conifer, nature and pine over stored "nature"
  await openAiModal(["conifer", "nature", "pine"]);

  // WHEN #meta-ai-add-all is clicked
  await clickAiControl("meta-ai-add-all");

  // THEN the chips are nature, conifer, pine with one nature, and the AI section is empty and hidden
  assert.deepEqual(chipLabels(), ["nature", "conifer", "pine"]);
  assert.equal(el("meta-ai-tags-list").innerHTML, "");
  assert.equal(el("meta-ai-tags-section").hidden, true);
  assert.equal(photoPuts().length, 0);
});

test("admin-dashboard #32: dismiss clears every suggestion without adding tags and hides the section", async () => {
  // GIVEN the modal is open with ai_tags conifer and pine, both suggestions showing
  await openAiModal(["conifer", "pine"]);
  assert.equal(el("meta-ai-tags-section").hidden, false);
  assert.deepEqual(aiChipTags(), ["conifer", "pine"]);

  // WHEN #meta-ai-dismiss is clicked
  await clickAiControl("meta-ai-dismiss");

  // THEN only the stored chip remains, the AI section is empty and hidden, and nothing was sent
  assert.deepEqual(chipLabels(), ["nature"]);
  assert.equal(el("meta-ai-tags-list").innerHTML, "");
  assert.equal(el("meta-ai-tags-section").hidden, true);
  assert.equal(photoPuts().length, 0);
});

test("admin-dashboard #33: cancelling discards approvals and dismissals so reopening shows every suggestion", async () => {
  // GIVEN the modal is open with ai_tags conifer and pine, "pine" approved, dismiss clicked and Cancel clicked
  await openAiModal(["conifer", "pine"]);
  await clickAiChip("pine");
  await clickAiControl("meta-ai-dismiss");
  el("meta-cancel").dispatch("click");

  // WHEN Edit is clicked on the same photo again
  await openEdit(ID_A);

  // THEN the stored chips are unchanged and both suggestions are back, with no PUT at any point
  assert.equal(el("meta-modal").hidden, false);
  assert.deepEqual(chipLabels(), ["nature"]);
  assert.equal(el("meta-ai-tags-section").hidden, false);
  assert.deepEqual(aiChipTags(), ["conifer", "pine"]);
  assert.equal(photoPuts().length, 0);
});

test("admin-dashboard #34: saving after approving one chip PUTs the new categories and the remaining ai_tags", async () => {
  // GIVEN the modal is open with ai_tags conifer, pine and wilderness, and "pine" approved
  await openAiModal(["conifer", "pine", "wilderness"], ["nature"], PUT_OK);
  await clickAiChip("pine");

  // WHEN the form is submitted
  el("meta-form").dispatch("submit");
  await settle();

  // THEN exactly one authorized PUT carries categories, the remaining ai_tags and the other fields
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, `/api/admin/photos/${ID_A}`);
  assert.equal(header(puts[0].init, "authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(puts[0].init.body), {
    description: "Pine #sunlight",
    categories: ["nature", "pine"],
    ai_tags: ["conifer", "wilderness"],
    collectionId: "c_alps",
    latitude: null,
    longitude: null,
  });
  // AND the modal closed and both lists were refreshed after the PUT
  assert.equal(el("meta-modal").hidden, true);
  assertRefreshedAfterPut();
});

test("admin-dashboard #35: saving after add-all PUTs the merged categories and an empty ai_tags", async () => {
  // GIVEN the modal is open with ai_tags conifer and pine, and add-all clicked
  await openAiModal(["conifer", "pine"], ["nature"], PUT_OK);
  await clickAiControl("meta-ai-add-all");

  // WHEN the form is submitted
  el("meta-form").dispatch("submit");
  await settle();

  // THEN the PUT has the merged categories and ai_tags []
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.deepEqual(body.categories, ["nature", "conifer", "pine"]);
  assert.deepEqual(body.ai_tags, []);
  // AND the modal closed and both lists were refreshed after the PUT
  assert.equal(el("meta-modal").hidden, true);
  assertRefreshedAfterPut();
});

test("admin-dashboard #36: saving after dismiss PUTs the unchanged categories and an empty ai_tags", async () => {
  // GIVEN the modal is open with ai_tags conifer and pine, and dismiss clicked
  await openAiModal(["conifer", "pine"], ["nature"], PUT_OK);
  await clickAiControl("meta-ai-dismiss");

  // WHEN the form is submitted
  el("meta-form").dispatch("submit");
  await settle();

  // THEN the PUT has the stored categories and ai_tags []
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.deepEqual(body.categories, ["nature"]);
  assert.deepEqual(body.ai_tags, []);
  // AND the modal closed and both lists were refreshed after the PUT
  assert.equal(el("meta-modal").hidden, true);
  assertRefreshedAfterPut();
});

test("admin-dashboard #37: saving without touching any AI control omits ai_tags from the PUT", async () => {
  // GIVEN the modal is open with ai_tags conifer and pine, and the description edited to "New"
  await openAiModal(["conifer", "pine"], ["nature"], PUT_OK);
  el("meta-desc").value = "New";

  // WHEN the form is submitted
  el("meta-form").dispatch("submit");
  await settle();

  // THEN the PUT has the new description, the stored categories and no ai_tags key
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.equal(body.description, "New");
  assert.deepEqual(body.categories, ["nature"]);
  assert.ok(!("ai_tags" in body));
});

test("admin-dashboard #39: saving after cancelling and reopening without touching an AI control omits ai_tags", async () => {
  // GIVEN the modal was opened, "pine" approved, and Cancel clicked, then reopened on the same photo
  await openAiModal(["conifer", "pine"], ["nature"], PUT_OK);
  await clickAiChip("pine");
  el("meta-cancel").dispatch("click");
  await openEdit(ID_A);

  // WHEN the form is submitted without clicking any AI control in the reopened modal
  el("meta-form").dispatch("submit");
  await settle();

  // THEN the PUT carries the stored categories and no ai_tags key
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.deepEqual(body.categories, ["nature"]);
  assert.ok(!("ai_tags" in body));
});

test("admin-dashboard #38: a failed save shows an inline banner, keeps the modal open and keeps the staged AI state", async () => {
  // GIVEN the modal is open with ai_tags conifer and pine, "pine" approved, and the PUT answering 500
  await openAiModal(["conifer", "pine"], ["nature"], {
    [`PUT /api/admin/photos/${ID_A}`]: () => jsonResponse({ error: "boom" }, 500, "Internal Server Error"),
  });
  await clickAiChip("pine");

  // WHEN the form is submitted
  el("meta-form").dispatch("submit");
  await settle();

  // THEN #meta-error names the failure, no alert fires and the modal stays open with its staged state
  assert.deepEqual(env.alertCalls, []);
  assert.equal(el("meta-error").hidden, false);
  assert.equal(el("meta-error").innerHTML, "Failed to save metadata: 500 Internal Server Error");
  assert.equal(el("meta-modal").hidden, false);
  assert.deepEqual(chipLabels(), ["nature", "pine"]);
  assert.deepEqual(aiChipTags(), ["conifer"]);
});

test("admin-dashboard #12: blurring the tag input commits its text as a chip", async () => {
  // GIVEN the meta modal is open with the tag input holding 'meadow'
  const server = makeServer({ photos: [photo(ID_A, PINE)], collections: [ALPS] });
  await bootSignedIn(server);
  await openEdit();
  el("meta-tag-input").value = "meadow";

  // WHEN the input fires blur
  el("meta-tag-input").dispatch("blur");

  // THEN 'meadow' is a chip and the input is empty
  assert.ok(el("meta-chips").innerHTML.includes("meadow"));
  assert.equal(el("meta-tag-input").value, "");
});

test("admin-dashboard #13: saving commits pending tag text and PUTs the edited metadata", async () => {
  // GIVEN the modal is open for a photo in a collection, 'alpine' committed with Enter and 'ridge' pending
  const server = makeServer({ photos: [photo(ID_A, PINE)], collections: [ALPS] });
  await bootSignedIn(server, { [`PUT /api/admin/photos/${ID_A}`]: () => jsonResponse({ ok: true }) });
  await openEdit();
  el("meta-tag-input").value = "alpine";
  el("meta-tag-input").dispatch("keydown", { key: "Enter" });
  el("meta-tag-input").value = "ridge";
  el("meta-lat").value = "";
  el("meta-lng").value = "";

  // WHEN the form is submitted
  el("meta-form").dispatch("submit");
  await settle();

  // THEN the pending text became a chip and one PUT carried exactly the editable fields
  assert.ok(el("meta-chips").innerHTML.includes("ridge"));
  assert.equal(el("meta-tag-input").value, "");
  const puts = calls("PUT", `/api/admin/photos/${ID_A}`);
  assert.equal(puts.length, 1);
  assert.equal(header(puts[0].init, "authorization"), `Bearer ${TOKEN}`);
  const body = JSON.parse(puts[0].init.body);
  assert.deepEqual(body, {
    description: "Pine #sunlight",
    categories: ["nature", "alpine", "ridge"],
    collectionId: "c_alps",
    latitude: null,
    longitude: null,
  });
  assert.ok(!("ai_tags" in body));
  // AND the modal closed and both lists were refreshed after the PUT
  assert.equal(el("meta-modal").hidden, true);
  const putIdx = env.calls.indexOf(puts[0]);
  assert.ok(env.calls.findIndex((c, i) => i > putIdx && c.method === "GET" && c.url === "/api/admin/photos") > putIdx);
  assert.ok(env.calls.findIndex((c, i) => i > putIdx && c.method === "GET" && c.url === CATALOG_URL) > putIdx);
});

test("admin-dashboard #19: saving sends edited fields, null collection and GPS as numbers", async () => {
  // GIVEN the modal is open for a photo, then description, collection and GPS are edited
  const server = makeServer({ photos: [photo(ID_A, PINE)], collections: [ALPS] });
  await bootSignedIn(server, { [`PUT /api/admin/photos/${ID_A}`]: () => jsonResponse({ ok: true }) });
  await openEdit();
  el("meta-desc").value = "Ridge walk #dawn";
  el("meta-collection").value = "";
  el("meta-lat").value = "46.5";
  el("meta-lng").value = "7.25";

  // WHEN the form is submitted
  el("meta-form").dispatch("submit");
  await settle();

  // THEN the PUT has the new values, JSON numbers for GPS and no ai_tags
  const puts = calls("PUT", `/api/admin/photos/${ID_A}`);
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.equal(body.description, "Ridge walk #dawn");
  assert.deepEqual(body.categories, ["nature"]);
  assert.equal(body.collectionId, null);
  assert.equal(typeof body.latitude, "number");
  assert.equal(typeof body.longitude, "number");
  assert.equal(body.latitude, 46.5);
  assert.equal(body.longitude, 7.25);
  assert.ok(!("ai_tags" in body));
});

test("admin-dashboard #20: removing a chip drops that stored category from the saved PUT", async () => {
  // GIVEN the modal is open for a photo with stored category 'nature' and 'alpine' added as a chip
  const server = makeServer({ photos: [photo(ID_A, PINE)], collections: [ALPS] });
  await bootSignedIn(server, { [`PUT /api/admin/photos/${ID_A}`]: () => jsonResponse({ ok: true }) });
  await openEdit();
  el("meta-tag-input").value = "alpine";
  el("meta-tag-input").dispatch("keydown", { key: "Enter" });

  // WHEN the [data-action="remove-tag"] control of 'nature' is clicked and the form is submitted
  el("meta-chips").dispatch("click", {
    target: controlFromTag("button", { "data-action": "remove-tag", "data-tag": "nature" }),
  });
  const chipsAfterRemove = el("meta-chips").innerHTML;
  el("meta-form").dispatch("submit");
  await settle();

  // THEN the chip is gone and the PUT categories hold only 'alpine'
  assert.ok(!chipsAfterRemove.includes("nature"));
  assert.ok(chipsAfterRemove.includes("alpine"));
  const puts = calls("PUT", `/api/admin/photos/${ID_A}`);
  assert.equal(puts.length, 1);
  assert.deepEqual(JSON.parse(puts[0].init.body).categories, ["alpine"]);
});

// ---------------------------------------------------------------------------
// Deleting photos
// ---------------------------------------------------------------------------
test("admin-dashboard #14: deleting a failed photo hides it at once and sends DELETE only when the undo window closes", async () => {
  // GIVEN a failed (ready:false) photo in the grid
  const server = makeServer({
    photos: [photo(ID_A, { ready: false, processingError: "cannot identify image file" })],
  });
  await bootSignedIn(server, {
    [`DELETE /api/admin/photos/${ID_A}`]: () => {
      server.photos = [];
      return noContent();
    },
  });

  // WHEN its [data-action="delete-photo"] button is clicked
  el("photos-grid").dispatch("click", {
    target: controlFromTag("button", { "data-action": "delete-photo", "data-id": ID_A }),
  });
  await settle();

  // THEN the card is gone at once, the toast offers Undo and no DELETE has gone out yet
  assert.ok(!el("photos-grid").innerHTML.includes(ID_A));
  assert.match(el("undo-toasts").innerHTML, /Deleted photo /);
  assert.equal(calls("DELETE", `/api/admin/photos/${ID_A}`).length, 0);

  // WHEN the undo window closes
  await closeUndoWindows();

  // THEN one authorized DELETE went out and the card stays gone after the refresh
  const dels = calls("DELETE", `/api/admin/photos/${ID_A}`);
  assert.equal(dels.length, 1);
  assert.equal(header(dels[0].init, "authorization"), `Bearer ${TOKEN}`);
  assert.ok(!el("photos-grid").innerHTML.includes(ID_A));
  assert.equal(el("undo-toasts").innerHTML, "");
});

test("admin-dashboard #21: undoing a photo delete restores the card, refetches nothing and sends no DELETE", async () => {
  // GIVEN a failed photo in the grid
  const server = makeServer({
    photos: [photo(ID_A, { ready: false, processingError: "cannot identify image file" })],
  });
  await bootSignedIn(server, { [`DELETE /api/admin/photos/${ID_A}`]: () => noContent() });
  const getsBefore = calls("GET", "/api/admin/photos").length;
  el("photos-grid").dispatch("click", {
    target: controlFromTag("button", { "data-action": "delete-photo", "data-id": ID_A }),
  });
  await settle();
  assert.ok(!el("photos-grid").innerHTML.includes(ID_A));

  // WHEN Undo is clicked
  clickUndo();
  await settle();

  // THEN the card is back, nothing was re-requested and the closed window sends no DELETE
  assert.ok(el("photos-grid").innerHTML.includes(ID_A));
  assert.equal(el("undo-toasts").innerHTML, "");
  assert.equal(calls("GET", "/api/admin/photos").length, getsBefore);
  await closeUndoWindows();
  assert.equal(calls("DELETE", `/api/admin/photos/${ID_A}`).length, 0);
});

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------
test("admin-dashboard #73: signing out with a delete pending cancels it: no DELETE and no failure banner", async () => {
  // GIVEN a failed photo whose delete waits in the undo window, on a dev-mode server
  const server = makeServer({
    photos: [photo(ID_A, { ready: false, processingError: "cannot identify image file" })],
  });
  await bootSignedIn(server, {
    "GET /api/config": jsonResponse({ devMode: true, cognito: { domain: "localhost:8000", clientId: "mock-local-client" } }),
    [`DELETE /api/admin/photos/${ID_A}`]: () => {
      server.photos = [];
      return noContent();
    },
  });
  el("photos-grid").dispatch("click", {
    target: controlFromTag("button", { "data-action": "delete-photo", "data-id": ID_A }),
  });
  await settle();
  assert.match(el("undo-toasts").innerHTML, /Deleted photo /);

  // WHEN the owner signs out and the undo window then closes
  el("auth-nav").dispatch("click", { target: controlFromTag("button", { "data-action": "logout" }) });
  await settle();
  await closeUndoWindows();

  // THEN no DELETE went out, no "Failed to delete" banner appears and the toast is gone
  assert.equal(calls("DELETE", `/api/admin/photos/${ID_A}`).length, 0);
  assert.ok(!el("dashboard-error").innerHTML.includes("Failed to delete"));
  assert.equal(el("undo-toasts").innerHTML, "");
});

test("admin-dashboard #15: creating a collection POSTs the title and description", async () => {
  // GIVEN a signed-in dashboard with no collections whose server accepts a new one
  const server = makeServer();
  await bootSignedIn(server, {
    "POST /api/admin/collections": (init) => {
      const { title } = JSON.parse(init.body);
      server.collections = [{ id: "c_new", title, count: 0 }];
      return jsonResponse({ id: "c_new", title }, 201, "Created");
    },
  });

  // WHEN the new-collection button is clicked, the fields are filled and the form is submitted
  el("btn-new-collection").dispatch("click");
  await settle();
  const shownAfterClick = el("collection-modal").hidden === false;
  el("collection-title").value = "Summer Alps";
  el("collection-desc").value = "Ridge hikes";
  el("collection-form").dispatch("submit");
  await settle();

  // THEN one POST carried the fields, the modal closed and the refreshed list shows the collection
  assert.equal(shownAfterClick, true, "#collection-modal was shown after the click");
  const posts = calls("POST", "/api/admin/collections");
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].init.body), { title: "Summer Alps", description: "Ridge hikes" });
  assert.equal(el("collection-modal").hidden, true);
  assert.ok(el("collections-list").innerHTML.includes("Summer Alps"));
});

test("admin-dashboard #16: editing a collection seeds the title and PUTs the new one", async () => {
  // GIVEN a listed collection whose server applies the rename
  const server = makeServer({ collections: [ALPS] });
  await bootSignedIn(server, {
    "PUT /api/admin/collections/c_alps": (init) => {
      server.collections = [{ ...ALPS, title: JSON.parse(init.body).title }];
      return jsonResponse({ ok: true });
    },
  });

  // WHEN its [data-action="edit-collection"] control is clicked, the title is changed and the form submitted
  el("collections-list").dispatch("click", {
    target: controlFromTag("button", { "data-action": "edit-collection", "data-id": "c_alps" }),
  });
  await settle();
  const seeded = el("collection-title").value;
  el("collection-title").value = "Winter Alps";
  el("collection-form").dispatch("submit");
  await settle();

  // THEN the modal opened seeded, one PUT carried the new title and the list shows it
  assert.equal(seeded, "Summer Alps");
  const puts = calls("PUT", "/api/admin/collections/c_alps");
  assert.equal(puts.length, 1);
  assert.equal(JSON.parse(puts[0].init.body).title, "Winter Alps");
  assert.equal(el("collection-modal").hidden, true);
  assert.ok(el("collections-list").innerHTML.includes("Winter Alps"));
});

test("admin-dashboard #17: deleting a collection hides it at once, then refreshes photos, which stay listed unlinked", async () => {
  // GIVEN a collection with a member photo; the server unlinks members on delete
  const server = makeServer({ photos: [photo(ID_A, { collectionId: "c_alps" })], collections: [ALPS] });
  await bootSignedIn(server, {
    "DELETE /api/admin/collections/c_alps": () => {
      server.collections = [];
      server.photos = server.photos.map(({ collectionId, ...rest }) => rest);
      return noContent();
    },
  });

  // WHEN its [data-action="delete-collection"] control is clicked
  el("collections-list").dispatch("click", {
    target: controlFromTag("button", { "data-action": "delete-collection", "data-id": "c_alps" }),
  });
  await settle();

  // THEN the row is gone at once and no DELETE has gone out yet
  assert.ok(!el("collections-list").innerHTML.includes("Summer Alps"));
  assert.equal(calls("DELETE", "/api/admin/collections/c_alps").length, 0);

  // WHEN the undo window closes
  await closeUndoWindows();

  // THEN one DELETE went out, the collection stays gone and the photos were re-requested
  const dels = calls("DELETE", "/api/admin/collections/c_alps");
  assert.equal(dels.length, 1);
  assert.ok(!el("collections-list").innerHTML.includes("c_alps"));
  const delIdx = env.calls.indexOf(dels[0]);
  assert.ok(env.calls.findIndex((c, i) => i > delIdx && c.method === "GET" && c.url === "/api/admin/photos") > delIdx);
  assert.ok(photoCards(el("photos-grid").innerHTML).some((c) => c.id === ID_A));
});

test("admin-dashboard #22: undoing a collection delete keeps it listed and sends no DELETE", async () => {
  // GIVEN a listed collection with a member photo
  const server = makeServer({ photos: [photo(ID_A, { collectionId: "c_alps" })], collections: [ALPS] });
  await bootSignedIn(server, { "DELETE /api/admin/collections/c_alps": () => noContent() });
  const getsBefore = calls("GET", "/api/admin/photos").length;
  el("collections-list").dispatch("click", {
    target: controlFromTag("button", { "data-action": "delete-collection", "data-id": "c_alps" }),
  });
  await settle();

  // WHEN Undo is clicked and the closed window is run
  clickUndo();
  await settle();
  await closeUndoWindows();

  // THEN the collection is listed again, nothing was re-requested and no DELETE went out
  assert.ok(el("collections-list").innerHTML.includes("Summer Alps"));
  assert.equal(calls("DELETE", "/api/admin/collections/c_alps").length, 0);
  assert.equal(calls("GET", "/api/admin/photos").length, getsBefore);
});

test("admin-dashboard #18: signed-out dropzone and new-collection clicks do nothing", async () => {
  // GIVEN a signed-out dashboard with the file input's click replaced by a spy
  installFakes({ signedIn: false });
  const mod = await boot();
  await mod.ready;
  let clicks = 0;
  el("upload-file-input").click = () => void (clicks += 1);

  // WHEN the dropzone and then the new-collection button are clicked
  el("admin-dropzone").dispatch("click");
  el("btn-new-collection").dispatch("click");
  await settle();

  // THEN the file chooser never opened and the collection modal stayed hidden
  assert.equal(clicks, 0);
  assert.equal(el("collection-modal").hidden, true);
});

test("admin-dashboard #42: Rename opens the modal seeded with the tag and sends nothing", async () => {
  // GIVEN a stored tag "still life"
  await bootTags([photo(ID_1, { categories: ["still life"] })], [{ name: "still life", count: 2 }]);
  const before = env.calls.length;

  // WHEN its rename-tag control is clicked
  await clickTagControl("rename-tag", "still life");

  // THEN the modal is open and seeded, the warning is hidden, Save is the label and nothing was requested
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.equal(el("tag-rename-title").textContent, 'Rename tag "still life"');
  assert.equal(el("tag-rename-old").value, "still life");
  assert.equal(el("tag-rename-input").value, "still life");
  assert.equal(el("tag-rename-merge-warning").hidden, true);
  assert.equal(el("tag-rename-save").textContent, "Save");
  assert.equal(env.calls.length, before);
});

test("admin-dashboard #43: submitting a new name PUTs it, closes the modal and refreshes", async () => {
  // GIVEN the rename modal open for "still life" with "tabletop" typed
  await openRename([photo(ID_1, { categories: ["still life"] })], [{ name: "still life", count: 2 }], "still life", TAG_OK("/api/admin/tags/still%20life", "PUT"));
  el("tag-rename-input").value = "tabletop";

  // WHEN the form is submitted
  await submitRename();

  // THEN one authorized JSON PUT carries the new name, the modal closed and both lists refreshed
  assertOnePut("/api/admin/tags/still%20life", "tabletop");
});

test("admin-dashboard #44: a diacritic-only rename is sent as typed", async () => {
  // GIVEN the rename modal open for "munchen" with "München" typed
  await openRename([photo(ID_1, { categories: ["munchen"] })], [{ name: "munchen", count: 2 }], "munchen", TAG_OK("/api/admin/tags/munchen", "PUT"));
  el("tag-rename-input").value = "München";

  // WHEN the form is submitted
  await submitRename();

  // THEN one PUT carries "München" and the dashboard refreshed
  assertOnePut("/api/admin/tags/munchen", "München");
});

test("admin-dashboard #45: an unchanged name after stripping # closes the modal without a request", async () => {
  // GIVEN the rename modal open for "nature" with "#nature" typed
  await openRename(NATURE_ONE, NATURE_ONE_TAGS, "nature");
  el("tag-rename-input").value = "#nature";

  // WHEN the form is submitted
  await submitRename();

  // THEN the modal is closed and no tag request was sent
  assert.equal(el("tag-rename-modal").hidden, true);
  assert.deepEqual(tagCalls(), []);
});

test("admin-dashboard #46: a blank name closes the modal without a request", async () => {
  // GIVEN the rename modal open for "nature" with spaces typed
  await openRename(NATURE_ONE, NATURE_ONE_TAGS, "nature");
  el("tag-rename-input").value = "   ";

  // WHEN the form is submitted
  await submitRename();

  // THEN the modal is closed and no tag request was sent
  assert.equal(el("tag-rename-modal").hidden, true);
  assert.deepEqual(tagCalls(), []);
});

test("admin-dashboard #47: Cancel closes the rename modal without a request", async () => {
  // GIVEN the rename modal open for "nature" with "wildlife" typed
  await openRename(NATURE_ONE, NATURE_ONE_TAGS, "nature");
  el("tag-rename-input").value = "wildlife";

  // WHEN Cancel is clicked
  el("tag-rename-cancel").dispatch("click");
  await settle();

  // THEN the modal is closed and no tag request was sent
  assert.equal(el("tag-rename-modal").hidden, true);
  assert.deepEqual(tagCalls(), []);
});

test("admin-dashboard #48: a rejected rename shows an inline banner, keeps the modal open and keeps the views rendered", async () => {
  // GIVEN the rename modal open for "nature" with "---" typed and the server answering 400
  await openRename(NATURE_ONE, NATURE_ONE_TAGS, "nature", {
    "PUT /api/admin/tags/nature": () => jsonResponse({ error: "invalid category name(s)" }, 400, "Bad Request"),
  });
  el("tag-rename-input").value = "---";

  // WHEN the form is submitted
  await submitRename();

  // THEN #tag-rename-error names the failure, no alert fires, the modal stays open and the tag list and photo grid stay rendered
  assert.deepEqual(env.alertCalls, []);
  assert.equal(el("tag-rename-error").hidden, false);
  assert.equal(el("tag-rename-error").innerHTML, "Failed to rename tag: 400 Bad Request");
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.ok(hasTagBadge(el("tag-bar").innerHTML, "nature"));
  assert.ok(photoCards(el("photos-grid").innerHTML).some((c) => c.id === ID_1));
});

test("admin-dashboard #49: leading hashes and spaces are stripped before the PUT", async () => {
  // GIVEN the rename modal open for "nature" with "  ##wildlife " typed
  await openRename(NATURE_ONE, NATURE_ONE_TAGS, "nature", TAG_OK("/api/admin/tags/nature", "PUT"));
  el("tag-rename-input").value = "  ##wildlife ";

  // WHEN the form is submitted
  await submitRename();

  // THEN one PUT carries "wildlife" and the modal closed
  assertOnePut("/api/admin/tags/nature", "wildlife");
});

test("admin-dashboard #50: typing a fold-equal existing tag shows the merge warning and the Merge label", async () => {
  // GIVEN the rename modal open for "woods" while "Nature" exists
  await openRename(WOODS_NATURE, WOODS_NATURE_TAGS, "woods");
  const before = env.calls.length;
  el("tag-rename-input").value = "nature";

  // WHEN the input event fires
  el("tag-rename-input").dispatch("input");
  await settle();

  // THEN the warning shows the canonical spelling, Save reads Merge and nothing was requested
  assert.equal(el("tag-rename-merge-warning").hidden, false);
  assert.equal(el("tag-rename-merge-warning").textContent, '"Nature" already exists — saving will merge "woods" into "Nature".');
  assert.equal(el("tag-rename-save").textContent, "Merge");
  assert.equal(env.calls.length, before);
});

test("admin-dashboard #51: typing a diacritic variant of the tag itself shows no merge warning", async () => {
  // GIVEN the rename modal open for "munchen" with no other tag
  await openRename([photo(ID_1, { categories: ["munchen"] })], [{ name: "munchen", count: 2 }], "munchen");
  el("tag-rename-input").value = "München";

  // WHEN the input event fires
  el("tag-rename-input").dispatch("input");
  await settle();

  // THEN the warning stays hidden and the label stays Save
  assert.equal(el("tag-rename-merge-warning").hidden, true);
  assert.equal(el("tag-rename-save").textContent, "Save");
});

test("admin-dashboard #52: submitting a fold-equal name sends the canonical spelling even without an input event", async () => {
  // GIVEN the rename modal open for "woods" with "nature" set and no input event fired
  await openRename(WOODS_NATURE, WOODS_NATURE_TAGS, "woods", TAG_OK("/api/admin/tags/woods", "PUT"));
  el("tag-rename-input").value = "nature";

  // WHEN the form is submitted
  await submitRename();

  // THEN one PUT carries "Nature", the modal closed and the dashboard refreshed
  assertOnePut("/api/admin/tags/woods", "Nature");
});

test("admin-dashboard #53: Cancel on a visible merge warning sends no request", async () => {
  // GIVEN the rename modal open for "woods" with the merge warning showing
  await openRename(WOODS_NATURE, WOODS_NATURE_TAGS, "woods");
  el("tag-rename-input").value = "nature";
  el("tag-rename-input").dispatch("input");
  await settle();

  // WHEN Cancel is clicked
  el("tag-rename-cancel").dispatch("click");
  await settle();

  // THEN the modal is closed and no tag request was sent
  assert.equal(el("tag-rename-modal").hidden, true);
  assert.deepEqual(tagCalls(), []);
});

test("admin-dashboard #54: a Delete hides the tag at once and sends an encoded DELETE when the undo window closes", async () => {
  // GIVEN a stored tag "münchen"
  await bootTags([photo(ID_1, { categories: ["münchen"] })], [{ name: "münchen", count: 2 }], TAG_OK("/api/admin/tags/m%C3%BCnchen", "DELETE"));

  // WHEN its delete-tag control is clicked
  await clickTagControl("delete-tag", "münchen");

  // THEN the tag is hidden at once, the toast names it and no DELETE has gone out
  assert.ok(!hasTagBadge(el("tag-bar").innerHTML, "münchen"));
  assert.match(el("undo-toasts").innerHTML, /Deleted tag &quot;münchen&quot;\./);
  assert.deepEqual(tagCalls("DELETE"), []);

  // WHEN the undo window closes
  await closeUndoWindows();

  // THEN one authorized DELETE went out and both lists refreshed
  const dels = tagCalls("DELETE");
  assert.equal(dels.length, 1);
  assert.equal(dels[0].url, "/api/admin/tags/m%C3%BCnchen");
  assert.equal(header(dels[0].init, "authorization"), `Bearer ${TOKEN}`);
  assertRefreshedAfter(dels[0]);
});

test("admin-dashboard #55: undoing a tag delete keeps the tag listed and sends no DELETE", async () => {
  // GIVEN a stored tag "nature"
  await bootTags(NATURE_ONE, NATURE_ONE_TAGS);

  // WHEN its delete-tag control is clicked and Undo is pressed
  await clickTagControl("delete-tag", "nature");
  clickUndo();
  await settle();
  await closeUndoWindows();

  // THEN the tag is listed again and no tag request was sent
  assert.ok(hasTagBadge(el("tag-bar").innerHTML, "nature"));
  assert.deepEqual(tagCalls("DELETE"), []);
});

test("admin-dashboard #56: a failed Delete shows a dashboard banner and leaves the views rendered", async () => {
  // GIVEN a stored tag "nature" and the server answering 500 to its DELETE
  await bootTags(NATURE_ONE, NATURE_ONE_TAGS, {
    "DELETE /api/admin/tags/nature": () => jsonResponse({ error: "boom" }, 500, "Internal Server Error"),
  });

  // WHEN its delete-tag control is clicked and the undo window closes
  await clickTagControl("delete-tag", "nature");
  await closeUndoWindows();

  // THEN #dashboard-error names the failure, no alert fires and the tag list and photo grid stay rendered
  assert.deepEqual(env.alertCalls, []);
  assert.equal(el("dashboard-error").hidden, false);
  assert.equal(el("dashboard-error").innerHTML, "Failed to delete tag: 500 Internal Server Error");
  assert.ok(hasTagBadge(el("tag-bar").innerHTML, "nature"));
  assert.ok(photoCards(el("photos-grid").innerHTML).some((c) => c.id === ID_1));
});

test("admin-dashboard #57: tag controls do nothing once the tokens are gone", async () => {
  // GIVEN a rendered stored tag whose tokens were then removed
  await bootTags(NATURE_ONE, NATURE_ONE_TAGS);
  env.local.removeItem("oc.tokens");

  // WHEN rename-tag and then delete-tag are clicked
  await clickTagControl("rename-tag", "nature");
  await clickTagControl("delete-tag", "nature");

  // THEN the modal stays hidden, no undo window opens and no tag request was sent
  assert.equal(el("tag-rename-modal").hidden, true);
  assert.deepEqual(env.undoWindows, []);
  assert.deepEqual(tagCalls(), []);
});

const MUNICH_TAGS = [
  { name: "munchen", count: 2 },
  { name: "munich", count: 1 },
];
const MUNICH_PHOTOS = [photo(ID_1, { categories: ["munich"] }), photo(ID_2, { categories: ["munchen"] })];

test("admin-dashboard #58: typing a diacritic variant of another tag shows the merge warning with its canonical spelling", async () => {
  // GIVEN the rename modal open for "munich" while "munchen" exists
  await openRename(MUNICH_PHOTOS, MUNICH_TAGS, "munich");
  el("tag-rename-input").value = "München";

  // WHEN the input event fires
  el("tag-rename-input").dispatch("input");
  await settle();

  // THEN the warning names "munchen" and Save reads Merge
  assert.equal(el("tag-rename-merge-warning").hidden, false);
  assert.equal(el("tag-rename-merge-warning").textContent, '"munchen" already exists — saving will merge "munich" into "munchen".');
  assert.equal(el("tag-rename-save").textContent, "Merge");
});

test("admin-dashboard #59: submitting a diacritic variant of another tag sends the canonical spelling", async () => {
  // GIVEN the rename modal open for "munich" with "München" typed while "munchen" exists
  await openRename(MUNICH_PHOTOS, MUNICH_TAGS, "munich", TAG_OK("/api/admin/tags/munich", "PUT"));
  el("tag-rename-input").value = "München";

  // WHEN the form is submitted
  await submitRename();

  // THEN one PUT carries "munchen" and the dashboard refreshed
  assertOnePut("/api/admin/tags/munich", "munchen");
});

test("admin-dashboard #60: a catalog tag is editable when its stored match differs only by an accent", async () => {
  // GIVEN the catalog tag "münchen" while the photo stores "munchen"
  await bootTags([photo(ID_1, { categories: ["munchen"] })], [{ name: "münchen", count: 1 }]);

  // THEN it renders as a selectable stored tag chip instead of a hashtag-only badge
  const html = el("tag-bar").innerHTML;
  assert.ok(hasTagBadge(html, "münchen"), html);
  assert.ok(!html.includes("data-hashtag-only"), html);
});

// ---------------------------------------------------------------------------
// Collection cover picker
// ---------------------------------------------------------------------------
const COVER_MSG = "Add photos to this collection to choose a cover.";
const SUMMER = { id: "aabbccdd", title: "Summer Alps", description: "Ridge hikes", coverPhotoId: ID_B, count: 2 };
const EMPTY_SET = { id: "11223344", title: "Empty Set", description: "", coverPhotoId: null, count: 0 };
const PHOTO_B = photo(ID_B, { thumb: `/thumbs/${ID_B}.png`, description: "Peak", createdAt: 1710100000, collectionId: SUMMER.id });
const PHOTO_A = photo(ID_A, { thumb: `/thumbs/${ID_A}.jpg`, description: "Ridge", createdAt: 1710000000, collectionId: SUMMER.id });
const PHOTO_C = photo(ID_C, { ready: false, collectionId: SUMMER.id });
const PHOTO_D = photo(ID_D, { collectionId: null });

const coverTile = (id, { selected = false, thumb = "", alt = "" } = {}) =>
  `<button type="button" class="cover-option${selected ? " is-selected" : ""}" data-action="select-cover" data-id="${id}" aria-pressed="${selected}">` +
  (id === "" ? "Auto" : `<img src="${thumb}" alt="${alt}" loading="lazy" />`) +
  "</button>";
const COVER_AUTO = (selected) => coverTile("", { selected });
const COVER_B = (selected) => coverTile(ID_B, { selected, thumb: `/thumbs/${ID_B}.png`, alt: "Peak" });
const COVER_A = (selected) => coverTile(ID_A, { selected, thumb: `/thumbs/${ID_A}.jpg`, alt: "Ridge" });

async function openCollectionEdit(id) {
  el("collections-list").dispatch("click", {
    target: controlFromTag("button", { "data-action": "edit-collection", "data-id": id }),
  });
  await settle();
}

async function clickCover(id) {
  el("collection-cover-picker").dispatch("click", {
    target: controlFromTag("button", { "data-action": "select-cover", "data-id": id }),
  });
  await settle();
}

async function bootSummer(photos, collection = SUMMER, extra = {}) {
  const server = makeServer({ photos, collections: [collection] });
  await bootSignedIn(server, extra);
  await openCollectionEdit(collection.id);
}

const COLLECTION_PUT_OK = (id) => ({ [`PUT /api/admin/collections/${id}`]: () => jsonResponse({ ok: true }) });

test("admin-dashboard #61: the new-collection button hides the cover field", async () => {
  // GIVEN a signed-in dashboard whose cover field was left visible by an earlier edit
  await bootSignedIn(makeServer({ collections: [SUMMER] }));
  el("collection-cover-field").hidden = false;

  // WHEN the new-collection button is clicked
  el("btn-new-collection").dispatch("click");
  await settle();

  // THEN the modal shows as "New Collection" with the cover field hidden
  assert.equal(el("collection-modal").hidden, false);
  assert.equal(el("collection-modal-title").textContent, "New Collection");
  assert.equal(el("collection-cover-field").hidden, true);
});

test("admin-dashboard #62: editing a collection without ready members shows only the empty-state note", async () => {
  // GIVEN a collection whose only member photo is not ready, with the cover field hidden
  const server = makeServer({ photos: [photo(ID_C, { ready: false, collectionId: EMPTY_SET.id })], collections: [EMPTY_SET] });
  await bootSignedIn(server);
  el("collection-cover-field").hidden = true;

  // WHEN its edit control is clicked
  await openCollectionEdit(EMPTY_SET.id);

  // THEN the field is visible and the picker holds exactly the note, with no buttons or images
  assert.equal(el("collection-modal").hidden, false);
  assert.equal(el("collection-cover-field").hidden, false);
  assert.equal(el("collection-cover-picker").innerHTML, `<p class="cover-picker-empty">${COVER_MSG}</p>`);
});

test("admin-dashboard #63: editing renders Auto plus the ready members in photo-list order with the current cover selected", async () => {
  // GIVEN collection aabbccdd with cover B and photos B, A, a not-ready member C and a non-member D
  const server = makeServer({ photos: [PHOTO_B, PHOTO_A, PHOTO_C, PHOTO_D], collections: [SUMMER] });
  await bootSignedIn(server);
  el("collection-cover-field").hidden = true;

  // WHEN its edit control is clicked
  await openCollectionEdit(SUMMER.id);

  // THEN the picker lists Auto, B (selected) and A only
  assert.equal(el("collection-modal").hidden, false);
  assert.equal(el("collection-cover-field").hidden, false);
  assert.equal(el("collection-cover-picker").innerHTML, COVER_AUTO(false) + COVER_B(true) + COVER_A(false));
});

test("admin-dashboard #64: a collection without a cover selects Auto and falls back to the id as alt text", async () => {
  // GIVEN collection aabbccdd without a cover and one ready member with an empty description
  const bare = photo(ID_A, { thumb: `/thumbs/${ID_A}.jpg`, description: "", collectionId: SUMMER.id });
  await bootSummer([bare], { ...SUMMER, coverPhotoId: null });

  // WHEN the edit control was clicked (GIVEN step above) THEN Auto is selected and the tile alt is the id
  assert.equal(el("collection-cover-field").hidden, false);
  assert.equal(
    el("collection-cover-picker").innerHTML,
    COVER_AUTO(true) + coverTile(ID_A, { thumb: `/thumbs/${ID_A}.jpg`, alt: ID_A }),
  );
});

test("admin-dashboard #65: clicking a cover tile selects it and deselects the others", async () => {
  // GIVEN the modal open for aabbccdd with the B tile selected
  await bootSummer([PHOTO_B, PHOTO_A, PHOTO_C, PHOTO_D]);

  // WHEN the A tile is clicked
  await clickCover(ID_A);

  // THEN only A renders as selected
  assert.equal(el("collection-cover-picker").innerHTML, COVER_AUTO(false) + COVER_B(false) + COVER_A(true));
});

test("admin-dashboard #66: saving after picking a tile PUTs its id as coverPhotoId and refreshes", async () => {
  // GIVEN the modal open for aabbccdd with the A tile selected by a click
  await bootSummer([PHOTO_B, PHOTO_A, PHOTO_C, PHOTO_D], SUMMER, COLLECTION_PUT_OK(SUMMER.id));
  await clickCover(ID_A);

  // WHEN the form is submitted
  el("collection-form").dispatch("submit");
  await settle();

  // THEN one PUT carries title, description and the chosen cover, the modal closes and the lists refresh after it
  const puts = calls("PUT", `/api/admin/collections/${SUMMER.id}`);
  assert.equal(puts.length, 1);
  assert.equal(header(puts[0].init, "authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(puts[0].init.body), { title: "Summer Alps", description: "Ridge hikes", coverPhotoId: ID_A });
  assert.equal(el("collection-modal").hidden, true);
  assertRefreshedAfter(puts[0]);
});

test("admin-dashboard #67: saving after picking Auto PUTs coverPhotoId null and refreshes", async () => {
  // GIVEN the modal open for aabbccdd (cover B) with the Auto tile selected by a click
  await bootSummer([PHOTO_B, PHOTO_A, PHOTO_C, PHOTO_D], SUMMER, COLLECTION_PUT_OK(SUMMER.id));
  await clickCover("");

  // WHEN the form is submitted
  el("collection-form").dispatch("submit");
  await settle();

  // THEN the PUT body clears the cover with null, the modal closes and the lists refresh after it
  const puts = calls("PUT", `/api/admin/collections/${SUMMER.id}`);
  assert.equal(puts.length, 1);
  assert.deepEqual(JSON.parse(puts[0].init.body), { title: "Summer Alps", description: "Ridge hikes", coverPhotoId: null });
  assert.equal(el("collection-modal").hidden, true);
  assertRefreshedAfter(puts[0]);
});

test("admin-dashboard #68: creating a collection POSTs title and description without coverPhotoId", async () => {
  // GIVEN the modal open in create mode with a title and description
  const server = makeServer({ collections: [SUMMER] });
  await bootSignedIn(server, { "POST /api/admin/collections": () => jsonResponse({ id: "c_new" }, 201, "Created") });
  el("btn-new-collection").dispatch("click");
  await settle();
  el("collection-title").value = "Summer Alps";
  el("collection-desc").value = "Ridge hikes";

  // WHEN the form is submitted
  el("collection-form").dispatch("submit");
  await settle();

  // THEN one POST has exactly the two fields, the modal closes and the lists refresh after it
  const posts = calls("POST", "/api/admin/collections");
  assert.equal(posts.length, 1);
  assert.equal(header(posts[0].init, "authorization"), `Bearer ${TOKEN}`);
  assert.equal(posts[0].init.body, JSON.stringify({ title: "Summer Alps", description: "Ridge hikes" }));
  assert.equal(el("collection-modal").hidden, true);
  assertRefreshedAfter(posts[0]);
});

test("admin-dashboard #69: saving a collection with an empty picker omits coverPhotoId from the PUT", async () => {
  // GIVEN the modal open for a collection with zero ready members and a changed title
  await bootSummer([photo(ID_C, { ready: false, collectionId: EMPTY_SET.id })], EMPTY_SET, COLLECTION_PUT_OK(EMPTY_SET.id));
  el("collection-title").value = "Empty Set 2";

  // WHEN the form is submitted
  el("collection-form").dispatch("submit");
  await settle();

  // THEN the PUT body is exactly title and description, and the modal closes
  const puts = calls("PUT", `/api/admin/collections/${EMPTY_SET.id}`);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].init.body, JSON.stringify({ title: "Empty Set 2", description: "" }));
  assert.equal(el("collection-modal").hidden, true);
});

test("admin-dashboard #70: a failed collection save shows an inline banner and keeps the modal open", async () => {
  // GIVEN the modal open for aabbccdd and a server answering the PUT with 500
  await bootSummer([PHOTO_B, PHOTO_A], SUMMER, {
    [`PUT /api/admin/collections/${SUMMER.id}`]: () => jsonResponse({ error: "boom" }, 500, "Internal Server Error"),
  });

  // WHEN the form is submitted
  el("collection-form").dispatch("submit");
  await settle();

  // THEN #collection-error names the failure, no alert fires and the modal stays open
  assert.deepEqual(env.alertCalls, []);
  assert.equal(el("collection-error").innerHTML, "Failed to save collection: 500 Internal Server Error");
  assert.equal(el("collection-modal").hidden, false);
});

test("admin-dashboard #71: a cover that is not a ready member (unready or unknown id) selects Auto and saves null", async () => {
  const unknownId = "e".repeat(64);
  for (const staleCover of [ID_C, unknownId]) {
    // GIVEN collection aabbccdd whose coverPhotoId is stale: an unready member, then an id absent from the photo list
    await bootSummer([PHOTO_B, PHOTO_A, PHOTO_C], { ...SUMMER, coverPhotoId: staleCover }, COLLECTION_PUT_OK(SUMMER.id));

    // THEN the Auto tile is the selected one and no photo tile is
    assert.equal(el("collection-cover-picker").innerHTML, COVER_AUTO(true) + COVER_B(false) + COVER_A(false), `cover ${staleCover}`);

    // WHEN the form is submitted without touching the picker
    el("collection-form").dispatch("submit");
    await settle();

    // THEN the PUT clears the stale cover with null
    const puts = calls("PUT", `/api/admin/collections/${SUMMER.id}`);
    assert.equal(puts.length, 1, `cover ${staleCover}`);
    assert.deepEqual(JSON.parse(puts[0].init.body), { title: "Summer Alps", description: "Ridge hikes", coverPhotoId: null }, `cover ${staleCover}`);
  }
});

test("admin-dashboard #72: picker tiles escape the photo description and thumb URL", async () => {
  // GIVEN a ready member whose description and thumb carry quotes and angle brackets
  const nasty = photo(ID_A, { thumb: `/thumbs/x"y<z>.jpg`, description: `a"b<c>&'d`, collectionId: SUMMER.id });
  await bootSummer([nasty], { ...SUMMER, coverPhotoId: null });

  // THEN the tile markup holds the escaped values and no raw quote or bracket from them
  assert.equal(
    el("collection-cover-picker").innerHTML,
    COVER_AUTO(true) + coverTile(ID_A, { thumb: "/thumbs/x&quot;y&lt;z&gt;.jpg", alt: "a&quot;b&lt;c&gt;&amp;&#39;d" }),
  );
});

// ---------------------------------------------------------------------------
// Pre-upload metadata panel
// ---------------------------------------------------------------------------
const TRAVEL = { id: "c_travel", title: "Urban Exploration" };
const GPS_MSG = "Enter both latitude and longitude as numbers (lat -90..90, lng -180..180), or leave both blank.";
const UP_FIELDS = ["upload-tag-input", "upload-collection", "upload-desc", "upload-lat", "upload-lng"];

// Exact markup of one pre-upload tag chip.
const upChip = (t) => `<span class="chip">#${t} <button type="button" data-action="remove-upload-tag" data-tag="${t}" aria-label="Remove tag ${t}">×</button></span>`;
const jpg = (content, name) => new File([content], name, { type: "image/jpeg" });

// Types `text` into #upload-tag-input and presses Enter; returns the keydown event.
function commitUpChip(text) {
  el("upload-tag-input").value = text;
  return el("upload-tag-input").dispatch("keydown", { key: "Enter" });
}

// Chip "nature" committed plus every other pre-upload field filled; "ridge" is typed but not committed.
function fillUploadMeta() {
  commitUpChip("nature");
  el("upload-tag-input").value = "ridge";
  el("upload-collection").value = "c_travel";
  el("upload-desc").value = "Dawn light #mist";
  el("upload-lat").value = "46.5197";
  el("upload-lng").value = "7.9597";
}

function assertUploadFieldsEmpty() {
  assert.equal(el("upload-chips").innerHTML, "");
  for (const id of UP_FIELDS) assert.equal(el(id).value, "", `#${id}.value`);
}

async function pickFiles(files, value = "C:\\fakepath\\x.jpg") {
  const input = el("upload-file-input");
  input.files = files;
  input.value = value;
  input.dispatch("change");
  await settle();
}

async function dropFiles(files) {
  env.window.dispatch("drop", { dataTransfer: { types: ["Files"], files } });
  await settle();
}

const presignBodies = () => calls("POST", "/api/admin/uploads").map((c) => JSON.parse(c.init.body));
const bodyOf = (name) => presignBodies().find((b) => b.filename === name);
const metaOf = (b) => ({
  categories: b.categories,
  collectionId: b.collectionId,
  description: b.description,
  latitude: b.latitude,
  longitude: b.longitude,
});
const META_KEYS = ["categories", "collectionId", "description", "latitude", "longitude"];

function assertGpsRejected() {
  assert.equal(calls("POST", "/api/admin/uploads").length, 0);
  assert.deepEqual(env.alertCalls, [GPS_MSG]);
  assert.equal(el("upload-modal").hidden, true);
}

test("admin-upload-meta-panel #2: signed out hides the upload section and leaves the pre-upload fields empty", async () => {
  // GIVEN no tokens and #upload-section seeded visible
  installFakes({ signedIn: false });
  el("upload-section").hidden = false;

  // WHEN admin.js is imported and ready is awaited
  const mod = await boot();
  await mod.ready;

  // THEN the section is hidden and every pre-upload field is empty
  assert.equal(el("upload-section").hidden, true);
  assertUploadFieldsEmpty();
});

test("admin-upload-meta-panel #3: signing in fills #upload-collection with (None) and the catalog collections", async () => {
  // GIVEN a valid token and a catalog listing one collection
  const server = makeServer({ collections: [TRAVEL] });

  // WHEN admin.js is imported and ready is awaited
  await bootSignedIn(server);

  // THEN the section is shown and the select holds exactly (None) and the collection, none selected
  assert.equal(el("upload-section").hidden, false);
  assert.equal(
    el("upload-collection").innerHTML,
    `<option value="">(None)</option><option value="c_travel">Urban Exploration</option>`,
  );
  assert.equal(el("upload-collection").value, "");
});

test("admin-upload-meta-panel #4: a reload keeps the selected collection when it still exists", async () => {
  // GIVEN a dashboard with c_travel selected and a catalog that now also lists c_alps
  const server = makeServer({ collections: [TRAVEL] });
  const mod = await bootSignedIn(server);
  el("upload-collection").value = "c_travel";
  server.collections = [TRAVEL, { id: "c_alps", title: "Alpine Passes" }];

  // WHEN the dashboard reloads
  await mod.loadAdminDashboard();

  // THEN the options are rebuilt and c_travel is still selected
  assert.equal(
    el("upload-collection").innerHTML,
    `<option value="">(None)</option><option value="c_travel">Urban Exploration</option><option value="c_alps">Alpine Passes</option>`,
  );
  assert.equal(el("upload-collection").value, "c_travel");
});

test("admin-upload-meta-panel #5: a reload drops a collection that vanished from the catalog", async () => {
  // GIVEN a dashboard with c_travel selected and a catalog that now lists no collections
  const server = makeServer({ collections: [TRAVEL] });
  const mod = await bootSignedIn(server);
  el("upload-collection").value = "c_travel";
  server.collections = [];

  // WHEN the dashboard reloads
  await mod.loadAdminDashboard();

  // THEN only (None) remains and the value is empty
  assert.equal(el("upload-collection").innerHTML, `<option value="">(None)</option>`);
  assert.equal(el("upload-collection").value, "");
});

test("admin-upload-meta-panel #6: Enter commits the typed tag as a chip, strips one leading # and prevents default", async () => {
  // GIVEN a signed-in dashboard with #alpine typed
  await bootSignedIn(makeServer());

  // WHEN Enter is pressed in the tag input
  const ev = commitUpChip("#alpine");

  // THEN one chip renders, the input clears and the key press was prevented
  assert.equal(el("upload-chips").innerHTML, upChip("alpine"));
  assert.equal(el("upload-tag-input").value, "");
  assert.equal(ev.defaultPrevented, true);
});

test("admin-upload-meta-panel #7: a comma commits the trimmed tag as a chip and prevents default", async () => {
  // GIVEN a signed-in dashboard with " ridge " typed
  await bootSignedIn(makeServer());
  el("upload-tag-input").value = " ridge ";

  // WHEN a comma is pressed in the tag input
  const ev = el("upload-tag-input").dispatch("keydown", { key: "," });

  // THEN one chip renders, the input clears and the key press was prevented
  assert.equal(el("upload-chips").innerHTML, upChip("ridge"));
  assert.equal(el("upload-tag-input").value, "");
  assert.equal(ev.defaultPrevented, true);
});

test("admin-upload-meta-panel #8: blur commits pending tag text after the existing chips", async () => {
  // GIVEN chip alpine committed and ridge typed
  await bootSignedIn(makeServer());
  commitUpChip("alpine");
  el("upload-tag-input").value = "ridge";

  // WHEN the tag input loses focus
  el("upload-tag-input").dispatch("blur");

  // THEN both chips render in order and the input is clear
  assert.equal(el("upload-chips").innerHTML, upChip("alpine") + upChip("ridge"));
  assert.equal(el("upload-tag-input").value, "");
});

test("admin-upload-meta-panel #9: clicking a chip's remove button drops that tag", async () => {
  // GIVEN chips alpine and ridge
  await bootSignedIn(makeServer());
  commitUpChip("alpine");
  commitUpChip("ridge");

  // WHEN the remove control of alpine is clicked inside #upload-chips
  el("upload-chips").dispatch("click", {
    target: controlFromTag("button", { "data-action": "remove-upload-tag", "data-tag": "alpine" }),
  });

  // THEN only ridge remains
  assert.equal(el("upload-chips").innerHTML, upChip("ridge"));
});

test("admin-upload-meta-panel #10: collection titles and tag names are HTML-escaped", async () => {
  // GIVEN a catalog collection with markup characters in its title and a markup tag typed
  const server = makeServer({ collections: [{ id: "c_x", title: `<Alps & "Co">` }] });
  await bootSignedIn(server);

  // WHEN the tag is committed with Enter
  commitUpChip("<b>");

  // THEN the option and the chip carry escaped text
  assert.ok(
    el("upload-collection").innerHTML.includes(`<option value="c_x">&lt;Alps &amp; &quot;Co&quot;&gt;</option>`),
    el("upload-collection").innerHTML,
  );
  assert.equal(el("upload-chips").innerHTML, upChip("&lt;b&gt;"));
});

test("admin-upload-meta-panel #11: Clear empties every pre-upload field and the chips", async () => {
  // GIVEN every pre-upload field filled
  await bootSignedIn(makeServer({ collections: [TRAVEL] }));
  fillUploadMeta();

  // WHEN Clear is clicked
  el("upload-meta-clear").dispatch("click");

  // THEN everything is empty
  assertUploadFieldsEmpty();
});

test("admin-upload-meta-panel #12: signing out clears the pre-upload fields and hides the section", async () => {
  // GIVEN a signed-in dev-mode dashboard with every pre-upload field filled
  await bootSignedIn(makeServer({ collections: [TRAVEL] }), {
    "GET /api/config": jsonResponse({ devMode: true, cognito: { domain: "localhost:8000", clientId: "mock-local-client" } }),
  });
  fillUploadMeta();
  el("upload-section").hidden = false;

  // WHEN the logout control in #auth-nav is clicked
  el("auth-nav").dispatch("click", { target: controlFromTag("button", { "data-action": "logout" }) });
  await settle();

  // THEN the section is hidden and the fields are empty
  assert.equal(el("upload-section").hidden, true);
  assertUploadFieldsEmpty();
});

test("admin-upload-meta-panel #13: the pre-upload fields never touch localStorage or sessionStorage", async () => {
  // GIVEN a signed-in dashboard whose storages record writes made after boot
  await bootSignedIn(makeServer({ collections: [TRAVEL] }), uploadRoutes());
  const writes = [];
  for (const [name, store] of [["localStorage", env.local], ["sessionStorage", env.session]]) {
    const orig = store.setItem;
    store.setItem = (k, v) => {
      writes.push(`${name}.${k}`);
      orig(k, v);
    };
  }

  // WHEN a tag and description are entered, Clear is clicked and a file is uploaded
  commitUpChip("nature");
  el("upload-desc").value = "Dawn light";
  el("upload-meta-clear").dispatch("click");
  await pickFiles([jpg("s", "sunset.jpg")]);

  // THEN no storage write happened
  assert.deepEqual(writes, []);
});

test("admin-upload-meta-panel #14: every file of a batch carries the metadata and the fields stay filled", async () => {
  // GIVEN every pre-upload field filled and an empty photo list
  await bootSignedIn(makeServer({ collections: [TRAVEL] }), uploadRoutes());
  fillUploadMeta();

  // WHEN two images are picked
  await pickFiles([jpg("a", "a.jpg"), jpg("b", "b.jpg")]);

  // THEN both presign bodies carry the metadata (the pending tag was committed first)
  const bodies = presignBodies();
  assert.equal(bodies.length, 2);
  for (const b of bodies) {
    assert.deepEqual(metaOf(b), {
      categories: ["nature", "ridge"],
      collectionId: "c_travel",
      description: "Dawn light #mist",
      latitude: 46.5197,
      longitude: 7.9597,
    });
  }
  // AND the fields stay populated
  assert.equal(el("upload-chips").innerHTML, upChip("nature") + upChip("ridge"));
  assert.equal(el("upload-tag-input").value, "");
  assert.equal(el("upload-collection").value, "c_travel");
  assert.equal(el("upload-desc").value, "Dawn light #mist");
  assert.equal(el("upload-lat").value, "46.5197");
  assert.equal(el("upload-lng").value, "7.9597");
});

test("admin-upload-meta-panel #15: coordinates 0 and 0 are sent as numbers", async () => {
  // GIVEN latitude 0 and longitude 0 with every other field blank
  await bootSignedIn(makeServer(), uploadRoutes());
  el("upload-lat").value = "0";
  el("upload-lng").value = "0";

  // WHEN a file is dropped
  await dropFiles([jpg("e", "equator.jpg")]);

  // THEN the body carries the zeros
  assert.deepEqual(presignBodies(), [
    { hash: sha256Hex("e"), filename: "equator.jpg", contentType: "image/jpeg", latitude: 0, longitude: 0 },
  ]);
});

test("admin-upload-meta-panel #16: blank fields send the plain Slice 1 body", async () => {
  // GIVEN every pre-upload field blank
  await bootSignedIn(makeServer(), uploadRoutes());

  // WHEN one file is picked
  await pickFiles([jpg("s", "sunset.jpg")]);

  // THEN the body has only hash, filename and contentType
  assert.deepEqual(presignBodies(), [{ hash: sha256Hex("s"), filename: "sunset.jpg", contentType: "image/jpeg" }]);
});

test("admin-upload-meta-panel #17: a failing file does not stop the batch and the list refreshes once", async () => {
  // GIVEN chip nature, S3 rejecting fail.jpg and accepting ok.jpg
  const routes = {
    ...uploadRoutes(),
    [`POST ${S3_URL}`]: (init) =>
      init.body.get("file").name === "fail.jpg"
        ? { ok: false, status: 403, statusText: "Forbidden", json: async () => null }
        : noContent(),
  };
  await bootSignedIn(makeServer(), routes);
  commitUpChip("nature");

  // WHEN both files are picked
  await pickFiles([jpg("f", "fail.jpg"), jpg("o", "ok.jpg")]);

  // THEN the list shows the failure then the success and ok.jpg carried the tag
  const entries = uploadEntries(el("upload-list").innerHTML);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].cls, "upload-fail");
  assert.ok(entries[0].text.includes("fail.jpg"), entries[0].text);
  assert.deepEqual(entries[1], { cls: "upload-ok", text: "✓ ok.jpg uploaded" });
  assert.deepEqual(bodyOf("ok.jpg").categories, ["nature"]);
  // AND exactly one photos GET and one catalog GET followed the last S3 POST
  const lastS3 = indexOfLast((c) => c.method === "POST" && c.url === S3_URL);
  const after = env.calls.slice(lastS3 + 1);
  assert.equal(after.filter((c) => c.method === "GET" && c.url === "/api/admin/photos").length, 1);
  assert.equal(after.filter((c) => c.method === "GET" && c.url === CATALOG_URL).length, 1);
});

test("admin-upload-meta-panel #18: latitude without longitude alerts and blocks the batch", async () => {
  // GIVEN latitude filled, longitude blank and the modal hidden
  await bootSignedIn(makeServer(), uploadRoutes());
  el("upload-lat").value = "46.5197";

  // WHEN a file is picked
  await pickFiles([jpg("a", "a.jpg")]);

  // THEN nothing was sent, the user was alerted once and the input was reset
  assertGpsRejected();
  assert.equal(el("upload-file-input").value, "");
});

test("admin-upload-meta-panel #19: an out-of-range latitude blocks a dropped batch without committing the pending tag", async () => {
  // GIVEN chip nature, ridge typed, latitude 95 and a stale file input value
  await bootSignedIn(makeServer(), uploadRoutes());
  commitUpChip("nature");
  el("upload-tag-input").value = "ridge";
  el("upload-lat").value = "95";
  el("upload-lng").value = "7.9597";
  el("upload-file-input").value = "C:\\fakepath\\a.jpg";

  // WHEN a file is dropped
  await dropFiles([jpg("a", "a.jpg")]);

  // THEN the batch is rejected, the input reset and the typed tag left alone
  assertGpsRejected();
  assert.equal(el("upload-file-input").value, "");
  assert.equal(el("upload-tag-input").value, "ridge");
  assert.equal(el("upload-chips").innerHTML, upChip("nature"));
});

test("admin-upload-meta-panel #20: unparsable number input (badInput, empty value) blocks the batch", async () => {
  // GIVEN both coordinate fields empty but flagged badInput, as Firefox reports "46.5197N"
  await bootSignedIn(makeServer(), uploadRoutes());
  el("upload-lat").validity = { badInput: true };
  el("upload-lng").validity = { badInput: true };

  // WHEN a file is picked
  await pickFiles([jpg("a", "a.jpg")]);

  // THEN nothing was sent and the user was alerted once
  assertGpsRejected();
});

test("admin-upload-meta-panel #21: a longitude above 180 blocks the batch", async () => {
  // GIVEN latitude 46.5197 and longitude 181
  await bootSignedIn(makeServer(), uploadRoutes());
  el("upload-lat").value = "46.5197";
  el("upload-lng").value = "181";

  // WHEN a file is picked
  await pickFiles([jpg("a", "a.jpg")]);

  // THEN nothing was sent and the user was alerted once
  assert.equal(calls("POST", "/api/admin/uploads").length, 0);
  assert.deepEqual(env.alertCalls, [GPS_MSG]);
});

test("admin-upload-meta-panel #25: longitude without latitude alerts and blocks the batch", async () => {
  // GIVEN longitude filled, latitude blank
  await bootSignedIn(makeServer(), uploadRoutes());
  el("upload-lng").value = "7.9597";

  // WHEN a file is picked
  await pickFiles([jpg("a", "a.jpg")]);

  // THEN nothing was sent (a blank latitude is not read as 0), the user was alerted once and the input was reset
  assertGpsRejected();
  assert.equal(el("upload-file-input").value, "");
});

test("admin-upload-meta-panel #26: the inclusive GPS limits are accepted and sent as typed", async () => {
  for (const [lat, lng] of [["90", "180"], ["-90", "-180"]]) {
    // GIVEN a coordinate pair exactly on the limits
    await bootSignedIn(makeServer(), uploadRoutes());
    el("upload-lat").value = lat;
    el("upload-lng").value = lng;

    // WHEN a file is picked
    await pickFiles([jpg("a", "a.jpg")]);

    // THEN no alert was shown and the body carries the coordinates
    assert.deepEqual(env.alertCalls, [], `${lat},${lng}`);
    assert.deepEqual(presignBodies(), [
      { hash: sha256Hex("a"), filename: "a.jpg", contentType: "image/jpeg", latitude: Number(lat), longitude: Number(lng) },
    ], `${lat},${lng}`);
  }
});

test("admin-upload-meta-panel #27: negative out-of-range coordinates block the batch", async () => {
  for (const [lat, lng] of [["-91", "7.9597"], ["46.5197", "-181"], ["91", "7.9597"], ["46.5197", "181"]]) {
    // GIVEN one coordinate just beyond a limit
    await bootSignedIn(makeServer(), uploadRoutes());
    el("upload-lat").value = lat;
    el("upload-lng").value = lng;

    // WHEN a file is picked
    await pickFiles([jpg("a", "a.jpg")]);

    // THEN nothing was sent and the user was alerted once
    assertGpsRejected();
  }
});

test("admin-upload-meta-panel #28: after Clear a later upload carries only newly entered metadata", async () => {
  // GIVEN every field filled and then cleared
  await bootSignedIn(makeServer({ collections: [TRAVEL] }), uploadRoutes());
  fillUploadMeta();
  el("upload-meta-clear").dispatch("click");

  // WHEN a file is uploaded with nothing entered
  await pickFiles([jpg("a", "a.jpg")]);

  // THEN no stale tags were sent
  assert.deepEqual(presignBodies(), [{ hash: sha256Hex("a"), filename: "a.jpg", contentType: "image/jpeg" }]);

  // WHEN a new chip is added and another file is uploaded
  commitUpChip("fresh");
  await pickFiles([jpg("b", "b.jpg")]);

  // THEN only the new tag is sent and only its chip shows
  assert.deepEqual(bodyOf("b.jpg").categories, ["fresh"]);
  assert.equal(el("upload-chips").innerHTML, upChip("fresh"));
});

test("admin-upload-meta-panel #29: after signing out and back in no stale tags are sent or shown", async () => {
  // GIVEN a signed-in dev-mode dashboard with every field filled, then signed out
  const mod = await bootSignedIn(makeServer({ collections: [TRAVEL] }), {
    ...uploadRoutes(),
    "GET /api/config": jsonResponse({ devMode: true, cognito: { domain: "localhost:8000", clientId: "mock-local-client" } }),
  });
  fillUploadMeta();
  el("auth-nav").dispatch("click", { target: controlFromTag("button", { "data-action": "logout" }) });
  await settle();

  // WHEN the admin signs in again and uploads with nothing entered
  env.local.setItem("oc.tokens", JSON.stringify({ id_token: TOKEN }));
  await mod.loadAdminDashboard();
  await pickFiles([jpg("a", "a.jpg")]);

  // THEN no stale tags were sent
  assert.deepEqual(presignBodies(), [{ hash: sha256Hex("a"), filename: "a.jpg", contentType: "image/jpeg" }]);

  // WHEN a new chip is committed
  commitUpChip("fresh");

  // THEN only that chip shows
  assert.equal(el("upload-chips").innerHTML, upChip("fresh"));
});

const SECOND_SHOOT = () => {
  commitUpChip("nature");
  el("upload-collection").value = "c_travel";
  el("upload-desc").value = "Second shoot";
  el("upload-lat").value = "47.3769";
  el("upload-lng").value = "8.5417";
};

test("admin-upload-meta-panel #22: a file already in the gallery uploads without metadata and says so", async () => {
  // GIVEN a gallery already holding the photo "old" and every pre-upload field filled
  const server = makeServer({ photos: [photo(sha256Hex("old"))], collections: [TRAVEL] });
  await bootSignedIn(server, uploadRoutes());
  SECOND_SHOOT();

  // WHEN old.jpg is picked
  await pickFiles([jpg("old", "old.jpg")]);

  // THEN the body is the plain Slice 1 body and the list explains why
  assert.deepEqual(presignBodies(), [{ hash: sha256Hex("old"), filename: "old.jpg", contentType: "image/jpeg" }]);
  assert.ok(
    el("upload-list").innerHTML.includes(`<p class="upload-ok">✓ old.jpg already in gallery; pre-upload metadata not applied</p>`),
    el("upload-list").innerHTML,
  );
});

test("admin-upload-meta-panel #23: in a mixed batch only the new file carries the metadata", async () => {
  // GIVEN the photo "old" in the gallery and every pre-upload field filled
  const server = makeServer({ photos: [photo(sha256Hex("old"))], collections: [TRAVEL] });
  await bootSignedIn(server, uploadRoutes());
  SECOND_SHOOT();

  // WHEN old.jpg and new.jpg are dropped
  await dropFiles([jpg("old", "old.jpg"), jpg("new", "new.jpg")]);

  // THEN old.jpg has no metadata keys, new.jpg has them all
  const old = bodyOf("old.jpg");
  assert.ok(old, "old.jpg was presigned");
  for (const k of META_KEYS) assert.equal(k in old, false, `old.jpg body has no ${k}`);
  assert.deepEqual(metaOf(bodyOf("new.jpg")), {
    categories: ["nature"],
    collectionId: "c_travel",
    description: "Second shoot",
    latitude: 47.3769,
    longitude: 8.5417,
  });
  // AND the new file is reported as uploaded
  assert.ok(el("upload-list").innerHTML.includes(`<p class="upload-ok">✓ new.jpg uploaded</p>`), el("upload-list").innerHTML);
});

test("admin-upload-meta-panel #24: the already-in-gallery line escapes the filename", async () => {
  // GIVEN the photo "dup" in the gallery and chip nature
  await bootSignedIn(makeServer({ photos: [photo(sha256Hex("dup"))] }), uploadRoutes());
  commitUpChip("nature");

  // WHEN a file with markup characters in its name and that content is picked
  await pickFiles([jpg("dup", "<i>&'.jpg")]);

  // THEN the filename is escaped in the list
  const html = el("upload-list").innerHTML;
  assert.ok(
    html.includes(`<p class="upload-ok">✓ &lt;i&gt;&amp;&#39;.jpg already in gallery; pre-upload metadata not applied</p>`),
    html,
  );
  assert.equal(html.includes("<i>"), false);
});

// ---------------------------------------------------------------------------
// Location picker in #meta-modal (admin-location-modal #4-#13)
// ---------------------------------------------------------------------------
const NOMINATIM_HOST = "nominatim.openstreetmap.org";
const nominatim = (q) => `https://${NOMINATIM_HOST}/search?format=json&q=${q}&limit=5&addressdetails=0`;
const nominatimCalls = () => env.calls.filter((c) => c.url.startsWith(`https://${NOMINATIM_HOST}/`));
const RECENTS_KEY = "oc.recent-locations";
const ZURICH = { latitude: 47.3769, longitude: 8.5417 };
const GENEVA = { latitude: 46.2044, longitude: 6.1432 };

// Recording fake Leaflet, installed as globalThis.L (restored by afterEach through GLOBAL_NAMES).
function installFakeL() {
  const maps = [];
  const fake = {
    map(container) {
      if (maps.some((m) => m.container === container && !m.removed)) throw new Error("Map container is already initialized.");
      const map = {
        container,
        removed: false,
        removeCount: 0,
        calls: [],
        zoom: 2,
        handlers: {},
        markers: [],
        setView(c, z) {
          this.calls.push(["setView", c, z]);
          this.zoom = z;
          return this;
        },
        panTo(c) {
          this.calls.push(["panTo", c]);
          return this;
        },
        invalidateSize() {
          return this;
        },
        getZoom() {
          return this.zoom;
        },
        on(type, fn) {
          this.handlers[type] = fn;
          return this;
        },
        remove() {
          this.removeCount += 1;
          this.removed = true;
        },
      };
      maps.push(map);
      return map;
    },
    tileLayer() {
      return { addTo: () => ({}) };
    },
    marker(latlng) {
      return {
        latlng,
        map: null,
        addTo(map) {
          this.map = map;
          map.markers.push(this);
          return this;
        },
        setLatLng(ll) {
          this.latlng = ll;
          return this;
        },
        remove() {
          if (this.map) this.map.markers = this.map.markers.filter((m) => m !== this);
        },
      };
    },
  };
  setGlobal("L", fake);
  return maps;
}

function mapClick(map, lat, lng) {
  map.handlers.click({ latlng: { lat, lng, wrap: () => ({ lat, lng }) } });
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

// Lets already-resolved promise chains run without waiting for env.pending to reach 0.
async function flush(n = 20) {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

const enter = (target = "meta-location-search") => el(target).dispatch("keydown", { key: "Enter" });

function typeInto(id, value) {
  el(id).value = value;
  el(id).dispatch("input");
}

const recentChip = (name, lat, lng) =>
  controlFromTag("button", { "data-action": "pick-recent", "data-name": name, "data-lat": String(lat), "data-lng": String(lng) });

// Boots signed in with `photos`, seeds recents (raw string) and opens the edit modal for `id`.
async function openLocationModal({ photos, routes = {}, recents, id = ID_A }) {
  await bootSignedIn(makeServer({ photos, collections: [ALPS] }), routes);
  if (recents !== undefined) env.local.setItem(RECENTS_KEY, recents);
  await openEdit(id);
}

const submitMeta = async () => {
  el("meta-form").dispatch("submit");
  await settle();
};

const storedRecents = () => JSON.parse(env.local.getItem(RECENTS_KEY));

test("admin-location-modal #4: opening the edit modal renders escaped recent chips and keeps the map collapsed and idle", async () => {
  // GIVEN photo A with coordinates, a fake L and one stored recent location with markup in its name
  const maps = [];
  await bootSignedIn(makeServer({ photos: [photo(ID_A, { ...PINE, ...ZURICH })], collections: [ALPS] }));
  maps.push(...installFakeL());
  env.local.setItem(RECENTS_KEY, JSON.stringify([{ name: "Zürich <City>", lat: 47.3769, lng: 8.5417 }]));

  // WHEN the edit modal is opened for photo A
  await openEdit();

  // THEN the map is collapsed and uncreated, nothing was sent to Nominatim and the chip is rendered escaped
  assert.equal(el("meta-location-map").hidden, true);
  assert.equal(maps.length, 0);
  assert.equal(nominatimCalls().length, 0);
  assert.equal(el("meta-location-recent").hidden, true);
  assert.equal(
    el("meta-location-recent").innerHTML,
    '<span class="recent-label">Recent</span><button type="button" class="recent-loc-chip" data-action="pick-recent" data-name="Zürich &lt;City&gt;" data-lat="47.3769" data-lng="8.5417">Zürich &lt;City&gt;</button>',
  );
});

test("admin-location-modal #5: Enter in the search box searches Nominatim once and lists five results without saving", async () => {
  // GIVEN the edit modal open for photo A, "Zurich" typed and a Nominatim route with 7 results
  const items = Array.from({ length: 7 }, (_, i) => ({ display_name: `Zürich ${i}`, lat: `47.${i}`, lon: `8.${i}` }));
  await openLocationModal({
    photos: [photo(ID_A, { ...PINE, ...ZURICH })],
    routes: { [`GET ${nominatim("Zurich")}`]: () => jsonResponse(items) },
  });
  el("meta-location-search").value = "Zurich";

  // WHEN Enter is pressed in the search box and the request settles
  const ev = enter();
  await settle();

  // THEN the key press was consumed, one plain request went out, no save happened and five results show
  assert.equal(ev.defaultPrevented, true);
  const sent = nominatimCalls();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, nominatim("Zurich"));
  assert.equal(header(sent[0].init, "accept"), "application/json");
  assert.equal(header(sent[0].init, "authorization"), undefined);
  assert.equal(photoPuts().length, 0);
  assert.equal(el("meta-modal").hidden, false);
  assert.equal([...el("meta-location-results").innerHTML.matchAll(/<li data-action="pick-place"/g)].length, 5);
});

test("admin-location-modal #6: cancelling mid-search discards the late result and the next open starts clean", async () => {
  // GIVEN the modal open for photo A with the map expanded, "Zurich" searched and the request still in flight
  const pending = deferred();
  await openLocationModal({
    photos: [photo(ID_A, { ...PINE, ...ZURICH }), photo(ID_B, { ...PINE, ...GENEVA })],
    routes: { [`GET ${nominatim("Zurich")}`]: () => pending.promise },
  });
  const maps = installFakeL();
  el("meta-location-map-btn").dispatch("click");
  el("meta-location-search").value = "Zurich";
  enter();
  await flush();

  // WHEN #meta-cancel is clicked, the request then resolves with one result, and the modal reopens for photo B
  el("meta-cancel").dispatch("click");
  pending.resolve(jsonResponse([{ display_name: "Zürich, Switzerland", lat: "47.3744489", lon: "8.5410422" }]));
  await settle();

  // THEN one request was made, the closed modal shows no results
  assert.equal(nominatimCalls().length, 1);
  assert.equal(nominatimCalls()[0].url, nominatim("Zurich"));
  assert.equal(el("meta-modal").hidden, true);
  assert.equal(el("meta-location-results").innerHTML, "");

  // AND after the reopen the picker is reset and the first map was destroyed once
  await openEdit(ID_B);
  assert.equal(el("meta-location-map").hidden, true);
  assert.equal(el("meta-location-search").value, "");
  assert.equal(el("meta-location-results").innerHTML, "");
  assert.equal(maps.length, 1);
  assert.equal(maps[0].removeCount, 1);

  // AND expanding again builds a second map centred on photo B with a single marker
  el("meta-location-map-btn").dispatch("click");
  assert.equal(maps.length, 2);
  assert.deepEqual(maps[1].markers.map((m) => m.latlng), [[46.2044, 6.1432]]);
  assert.deepEqual(maps[1].calls.filter((c) => c[0] === "setView"), [["setView", [46.2044, 6.1432], 13]]);
});

test("admin-location-modal #7: saving edited coordinates records one deduplicated recent location at the front", async () => {
  // GIVEN ten stored recents (Old Zurich at index 4 shares the 5-decimal key) and the modal open for photo A
  const stored = Array.from({ length: 10 }, (_, i) => ({ name: `Place ${i}`, lat: 10 + i, lng: 20 + i }));
  stored[4] = { name: "Old Zurich", lat: 47.376901, lng: 8.541702 };
  await openLocationModal({ photos: [photo(ID_A, { ...PINE, ...ZURICH })], routes: PUT_OK, recents: JSON.stringify(stored) });

  // WHEN the coordinates are typed, a place name is in the search box and the form is submitted
  typeInto("meta-lat", "47.376904");
  typeInto("meta-lng", "8.541701");
  el("meta-location-search").value = "Zürich Center";
  await submitMeta();

  // THEN the PUT carries the typed numbers and the recents list has the new entry first, still ten long, without duplicates
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.equal(body.latitude, 47.376904);
  assert.equal(body.longitude, 8.541701);
  const recents = storedRecents();
  assert.equal(recents.length, 10);
  assert.deepEqual(recents[0], { name: "Zürich Center", lat: 47.376904, lng: 8.541701 });
  assert.equal(recents.filter((e) => e.lat.toFixed(5) === "47.37690" && e.lng.toFixed(5) === "8.54170").length, 1);
});

test("admin-location-modal #8: a map click fills the coordinates and saving records a coordinate-named recent", async () => {
  // GIVEN a photo without coordinates, empty recents, a fake L and the map expanded
  await openLocationModal({ photos: [photo(ID_A, PINE)], routes: PUT_OK, recents: "[]" });
  const maps = installFakeL();
  el("meta-location-map-btn").dispatch("click");
  el("meta-location-search").value = "";

  // WHEN the map is clicked and the form is submitted
  assert.equal(maps.length, 1);
  mapClick(maps[0], 46.519653, 6.632273);
  await submitMeta();

  // THEN the PUT has the clicked coordinates and the recent location is named after them
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.equal(body.latitude, 46.519653);
  assert.equal(body.longitude, 6.632273);
  assert.deepEqual(storedRecents(), [{ name: "46.5197, 6.6323", lat: 46.519653, lng: 6.632273 }]);
});

test("admin-location-modal #9: saving without touching the location keeps the coordinates and the recents untouched", async () => {
  // GIVEN stored recents and the modal open for photo A with coordinates
  const recents = '[{"name":"Geneva","lat":46.2044,"lng":6.1432}]';
  await openLocationModal({ photos: [photo(ID_A, { ...PINE, ...ZURICH })], routes: PUT_OK, recents });

  // WHEN only the description changes and the form is submitted
  el("meta-desc").value = "Only the caption";
  await submitMeta();

  // THEN the PUT keeps the coordinates and the recents string is byte-identical
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.equal(body.latitude, 47.3769);
  assert.equal(body.longitude, 8.5417);
  assert.equal(env.local.getItem(RECENTS_KEY), recents);
});

test("admin-location-modal #10: a rejected save shows an inline banner, keeps the modal open and records no recent location", async () => {
  // GIVEN empty recents, the modal open for a photo without coordinates and the PUT answering 500
  await openLocationModal({
    photos: [photo(ID_A, PINE)],
    routes: { [`PUT /api/admin/photos/${ID_A}`]: () => jsonResponse({ error: "boom" }, 500, "Internal Server Error") },
    recents: "[]",
  });

  // WHEN coordinates are typed and the form is submitted
  typeInto("meta-lat", "47.3769");
  typeInto("meta-lng", "8.5417");
  await submitMeta();

  // THEN a banner (not an alert) reports it, the modal stays open and the recents are still empty
  assert.equal(env.alertCalls.length, 0);
  assert.equal(el("meta-error").hidden, false);
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(env.local.getItem(RECENTS_KEY), "[]");
});

test("admin-location-modal #11: a lone latitude is refused with a banner, sends no PUT and records nothing", async () => {
  // GIVEN photo A with coordinates in the modal, ai_tags present and no stored recents
  await openLocationModal({
    photos: [photo(ID_A, { ...PINE, ...ZURICH, categories: ["nature"], ai_tags: ["forest"] })],
    routes: PUT_OK,
  });

  // WHEN the longitude is cleared, the latitude is typed and the form is submitted
  typeInto("meta-lng", "");
  typeInto("meta-lat", "47.37");
  await submitMeta();

  // THEN no PUT is sent (the stored location is not erased), the pair banner shows and the recents key was never written
  assert.equal(photoPuts().length, 0);
  assert.equal(el("meta-error").hidden, false);
  assert.equal(el("meta-error").innerHTML, "Enter both latitude and longitude, or clear both");
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(env.local.getItem(RECENTS_KEY), null);
});

test("admin-location-modal #11b: a lone longitude is refused the same way", async () => {
  // GIVEN photo A with coordinates in the modal
  await openLocationModal({ photos: [photo(ID_A, { ...PINE, ...ZURICH })], routes: PUT_OK });

  // WHEN only the longitude is kept and the form is submitted
  typeInto("meta-lat", "");
  typeInto("meta-lng", "8.5417");
  await submitMeta();

  // THEN no PUT is sent and the pair banner shows
  assert.equal(photoPuts().length, 0);
  assert.equal(el("meta-error").innerHTML, "Enter both latitude and longitude, or clear both");
  assert.equal(el("meta-modal").hidden, false);
});

test("admin-location-modal #11c: an out-of-range latitude is refused before the PUT even when longitude is valid", async () => {
  // GIVEN photo A in the modal
  await openLocationModal({ photos: [photo(ID_A, { ...PINE, ...ZURICH })], routes: PUT_OK });

  // WHEN latitude 95 and longitude 0 are typed and the form is submitted
  typeInto("meta-lat", "95");
  typeInto("meta-lng", "0");
  await submitMeta();

  // THEN no PUT is sent and the pair banner shows
  assert.equal(photoPuts().length, 0);
  assert.equal(el("meta-error").innerHTML, "Enter both latitude and longitude, or clear both");
});

test("admin-location-modal #11c2: an unparsable latitude (badInput, empty value) is refused even though the pair reads as blank", async () => {
  // GIVEN photo A in the modal
  await openLocationModal({ photos: [photo(ID_A, { ...PINE, ...ZURICH })], routes: PUT_OK });

  // WHEN latitude is typed as text the browser rejects (value reads "") with longitude cleared, and the form is submitted
  typeInto("meta-lng", "");
  el("meta-lat").value = "";
  el("meta-lat").validity = { badInput: true };
  await submitMeta();

  // THEN no PUT is sent and the pair banner shows
  assert.equal(photoPuts().length, 0);
  assert.equal(el("meta-error").hidden, false);
  assert.equal(el("meta-error").innerHTML, "Enter both latitude and longitude, or clear both");
});

test("admin-location-modal #11d: clearing both coordinates still sends a PUT with null latitude and longitude", async () => {
  // GIVEN photo A with coordinates in the modal
  await openLocationModal({ photos: [photo(ID_A, { ...PINE, ...ZURICH })], routes: PUT_OK });

  // WHEN both fields are cleared and the form is submitted
  typeInto("meta-lat", "");
  typeInto("meta-lng", "");
  await submitMeta();

  // THEN the PUT clears the location and no banner shows
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.equal(body.latitude, null);
  assert.equal(body.longitude, null);
  assert.equal(el("meta-error").hidden, true);
});

test("admin-location-modal #12: without Leaflet the map button says so while a recent chip still fills and saves", async () => {
  // GIVEN no global L, one stored recent and the modal open for photo A
  await openLocationModal({
    photos: [photo(ID_A, { ...PINE, ...ZURICH })],
    routes: PUT_OK,
    recents: '[{"name":"Geneva","lat":46.2044,"lng":6.1432}]',
  });
  assert.equal(typeof globalThis.L, "undefined");

  // WHEN the map button and the Geneva chip are clicked and the form is submitted
  el("meta-location-map-btn").dispatch("click");
  el("meta-location-recent").dispatch("click", { target: recentChip("Geneva", "46.2044", "6.1432") });
  assert.equal(el("meta-location-map").hidden, false);
  assert.equal(el("meta-location-map").textContent, "Map unavailable.");
  await submitMeta();

  // THEN the PUT carries Geneva's coordinates and Geneva is the recorded recent location
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  const body = JSON.parse(puts[0].init.body);
  assert.equal(body.latitude, 46.2044);
  assert.equal(body.longitude, 6.1432);
  assert.deepEqual(storedRecents(), [{ name: "Geneva", lat: 46.2044, lng: 6.1432 }]);
});

test("admin-location-modal #13: a search still in flight when the save closes the modal never shows its results", async () => {
  // GIVEN the modal open for photo A, "Zurich" searched and the Nominatim request still pending
  const pending = deferred();
  await openLocationModal({
    photos: [photo(ID_A, { ...PINE, ...ZURICH })],
    routes: { ...PUT_OK, [`GET ${nominatim("Zurich")}`]: () => pending.promise },
  });
  el("meta-location-search").value = "Zurich";
  enter();
  await flush();

  // WHEN the form is submitted and its PUT resolves, then the search resolves with one result
  el("meta-form").dispatch("submit");
  await flush(40);
  pending.resolve(jsonResponse([{ display_name: "Zürich, Switzerland", lat: "47.3744489", lon: "8.5410422" }]));
  await settle();

  // THEN one search and one PUT were made, the modal is closed and no results are shown
  assert.equal(nominatimCalls().length, 1);
  assert.equal(calls("PUT", `/api/admin/photos/${ID_A}`).length, 1);
  assert.equal(el("meta-modal").hidden, true);
  assert.equal(el("meta-location-results").innerHTML, "");
});

// ---------------------------------------------------------------------------
// Batch tag bar wiring (admin-batch-tagging #1-#10, #13)
// ---------------------------------------------------------------------------
// A click/keydown target: a plain object whose closest(sel) answers from `map` ("self" = the target itself).
function target(map, props = {}) {
  const t = { ...props };
  t.closest = (sel) => (sel in map ? (map[sel] === "self" ? t : map[sel]) : null);
  return t;
}

const selectBox = (id) => target({ ".photo-select": "self", ".photo-card": { dataset: { id } } });
const cardBody = (id) => target({ ".photo-card": { dataset: { id } } });
const tileTagDel = (id, name) =>
  target({ ".tile-tag-del": "self", ".tile-tag": { dataset: { name } }, ".photo-card": { dataset: { id } } });
const paletteChip = (name) => target({ ".tag-chip": { dataset: { name } } });
const actionBtn = (action) => target({ "[data-action]": { dataset: { action } } });
const newTagInput = (value) => target({ ".tag-new": "self" }, { value });
const deletePhotoClick = (id) => controlFromTag("button", { "data-action": "delete-photo", "data-id": id });

const clickSelect = (id, shiftKey = false) => el("photos-grid").dispatch("click", { target: selectBox(id), shiftKey });
const clickCard = (id) => el("photos-grid").dispatch("click", { target: cardBody(id) });
const armChip = (name) => el("tag-bar").dispatch("click", { target: paletteChip(name) });

// Types `name` into .tag-new and presses Enter on #tag-bar; returns the input target.
function addTagChip(name) {
  const input = newTagInput(name);
  el("tag-bar").dispatch("keydown", { target: input, key: "Enter" });
  return input;
}

// .tag-chip buttons rendered in #tag-bar: { cls, name } in order.
const barChips = () =>
  [...el("tag-bar").innerHTML.matchAll(/<button type="button" class="(tag-chip[^"]*)" data-name="([^"]*)" aria-pressed="(?:true|false)">/g)].map((m) => ({
    cls: m[1],
    name: unescapeHtml(m[2]),
  }));

const chipClass = (name) => barChips().find((c) => c.name === name)?.cls;

// The rendered card for `id` ({ id, html }), asserting the grid holds it.
function cardOf(id) {
  const card = photoCards(el("photos-grid").innerHTML).find((c) => c.id === id);
  assert.ok(card, `a card for ${id.slice(0, 1)} is rendered`);
  return card;
}

const cardOpening = (id) => /^<div class="[^"]*" data-id="[^"]*"(?: data-status="[^"]*")?>/.exec(cardOf(id).html)?.[0];

// Tile tag names rendered in a card, in order.
const tileTagNames = (id) => [...cardOf(id).html.matchAll(/<span class="tile-tag" data-name="([^"]*)"/g)].map((m) => unescapeHtml(m[1]));

const SELECT_BOX_HTML = '<button type="button" class="photo-select" title="Select (shift-click for a range)" aria-pressed="false">✓</button>';
const IDLE_TEXT = "Select tags, then click photos to stamp";

// Catalog route answering `first` on the first GET and `later` on every later one.
function catalogSequence(first, later) {
  let n = 0;
  return { [`GET ${CATALOG_URL}`]: () => jsonResponse({ tags: n++ === 0 ? first : later, collections: [] }) };
}

test("admin-batch-tagging #1: signed out, #tag-bar is hidden and the grid renders no photo-select", async () => {
  // GIVEN signed out with #tag-bar starting hidden = false
  installFakes({ signedIn: false, routes: makeServer().routes });
  assert.equal(el("tag-bar").hidden, false);

  // WHEN admin.js is imported and ready is awaited
  const mod = await boot();
  await mod.ready;

  // THEN #tag-bar is hidden and the grid holds no photo-select
  assert.equal(el("tag-bar").hidden, true);
  assert.ok(!el("photos-grid").innerHTML.includes("photo-select"));
});

test("admin-batch-tagging #2: a ready:false photo alone keeps #tag-bar hidden and its card unchanged", async () => {
  // GIVEN signed in with one failed photo and #tag-bar starting hidden = false
  const server = makeServer({ photos: [photo(ID_1, { ready: false, processingError: "cannot identify image file" })] });
  installFakes({ signedIn: true, routes: server.routes });
  assert.equal(el("tag-bar").hidden, false);

  // WHEN the dashboard finishes loading
  const mod = await boot();
  await mod.ready;

  // THEN #tag-bar is hidden
  assert.equal(el("tag-bar").hidden, true);
  // AND the failed card keeps its status line and delete control, with no selection, tile tag delete or image
  const cards = photoCards(el("photos-grid").innerHTML);
  assert.equal(cards.length, 1);
  assert.ok(cards[0].html.includes('<p class="photo-status">cannot identify image file</p>'));
  assert.equal(mustFind(cards[0].html, "delete-photo", ID_1).tagName, "BUTTON");
  assert.ok(!cards[0].html.includes("photo-select"));
  assert.ok(!cards[0].html.includes("tile-tag-del"));
  assert.ok(!cards[0].html.includes("<img"));
});

test("admin-batch-tagging #3: ready cards render a select toggle and escaped tile tags, failed cards neither", async () => {
  // GIVEN two ready photos with hashtag/stored tags, one failed photo and one with a markup-like tag
  const server = makeServer({
    photos: [
      photo(ID_1, { categories: ["Nature"], tags: ["Nature", "sunlight"], description: "Pine #sunlight" }),
      photo(ID_2, { categories: [], tags: ["fog"], description: "Morning #fog" }),
      photo(ID_3, { ready: false, processingError: "cannot identify image file" }),
      photo(ID_A, { categories: ['<i>"x"</i>'] }),
    ],
  });

  // WHEN the dashboard finishes loading
  await bootSignedIn(server);

  // THEN four cards render in order
  const cards = photoCards(el("photos-grid").innerHTML);
  assert.deepEqual(cards.map((c) => c.id), [ID_1, ID_2, ID_3, ID_A]);
  // AND ID_1 has an unselected toggle and its stored tag with a remove button, but no hashtag-only tile tag
  assert.ok(cards[0].html.includes(SELECT_BOX_HTML));
  assert.ok(
    cards[0].html.includes(
      '<span class="tile-tag" data-name="Nature" title="Select every photo tagged “Nature”">Nature<button type="button" class="tile-tag-del" aria-label="Remove Nature">×</button></span>',
    ),
  );
  assert.ok(!cards[0].html.includes('data-name="sunlight"'));
  // AND ID_2 shows the untagged placeholder
  assert.ok(cards[1].html.includes('<div class="tile-tags"><span class="tile-tags-empty">untagged</span></div>'));
  // AND the failed card has no toggle and no tile tag remove button
  assert.ok(!cards[2].html.includes("photo-select"));
  assert.ok(!cards[2].html.includes("tile-tag-del"));
  // AND the markup-like tag is escaped
  assert.ok(cards[3].html.includes('data-name="&lt;i&gt;&quot;x&quot;&lt;/i&gt;"'));
  assert.ok(!cards[3].html.includes("<i>"));
});

test("admin-batch-tagging #4: the palette is built from the ready photos' stored tags in catalog spelling and sorted", async () => {
  // GIVEN a catalog with Nature, café and a hashtag-only sunlight, and two photos storing nature/Alpine and cafe
  const server = makeServer({
    photos: [
      photo(ID_1, { categories: ["nature", "Alpine"], description: "Pine #sunlight" }),
      photo(ID_2, { categories: ["cafe"] }),
    ],
    tags: [
      { name: "Nature", count: 2 },
      { name: "café", count: 1 },
      { name: "sunlight", count: 1 },
    ],
  });

  // WHEN the dashboard finishes loading
  await bootSignedIn(server);

  // THEN #tag-bar is visible with the idle count line and live palette
  assert.equal(el("tag-bar").hidden, false);
  const html = el("tag-bar").innerHTML;
  assert.ok(html.includes('<span class="tag-bar-count">Select tags, then click photos to stamp</span>'));
  assert.ok(html.includes('<div class="tag-palette">'));
  assert.ok(!html.includes("tag-palette idle"));
  // AND the chips are sorted, use catalog spelling, are all off and exclude the hashtag-only name
  const chips = barChips();
  assert.deepEqual(chips.map((c) => c.name), ["Alpine", "café", "Nature"]);
  assert.deepEqual(chips.map((c) => c.cls), ["tag-chip off", "tag-chip off", "tag-chip off"]);
});

test("admin-batch-tagging #5: a shift-click on #photos-grid selects the ready photos between the anchor and the target", async () => {
  // GIVEN four photos where B is not ready and A's toggle was clicked
  const server = makeServer({ photos: [photo(ID_A), photo(ID_B, { ready: false }), photo(ID_C), photo(ID_D)] });
  await bootSignedIn(server);
  clickSelect(ID_A);

  // WHEN D's toggle receives a shift-click
  clickSelect(ID_D, true);

  // THEN A, C and D are selected and pressed
  for (const id of [ID_A, ID_C, ID_D]) {
    assert.ok(cardOf(id).html.startsWith('<div class="photo-card selected"'), `${id.slice(0, 1)} selected`);
    assert.ok(cardOf(id).html.includes('aria-pressed="true"'), `${id.slice(0, 1)} pressed`);
  }
  // AND B keeps a plain card without a toggle
  assert.ok(cardOf(ID_B).html.startsWith('<div class="photo-card"'));
  assert.ok(!cardOf(ID_B).html.includes("photo-select"));
  // AND #tag-bar counts three photos
  assert.ok(el("tag-bar").innerHTML.includes("3 photos selected"));
});

test("admin-batch-tagging #6: arming multiple tags then clicking Stamp selected PUTs only changed photos in one request each and marks cards stamped", async () => {
  // GIVEN two selected photos, only ID_1 already tagged Nature and Alpine, and PUT for ID_2 still pending
  const server = makeServer({
    photos: [
      photo(ID_1, { categories: ["Nature", "Alpine"], ai_tags: ["forest"], description: "Pine #sunlight" }),
      photo(ID_2, { categories: ["Alpine"] }),
    ],
  });
  const pending = deferred();
  await bootSignedIn(server, {
    ...catalogSequence(
      [{ name: "Alpine", count: 2 }, { name: "Nature", count: 1 }],
      [{ name: "Alpine", count: 2 }, { name: "Nature", count: 2 }],
    ),
    [`PUT /api/admin/photos/${ID_2}`]: () => pending.promise,
  });
  armChip("Nature");
  armChip("Alpine");
  clickSelect(ID_1);
  clickSelect(ID_2);
  assert.equal(chipClass("Nature"), "tag-chip on");
  assert.equal(chipClass("Alpine"), "tag-chip on");
  assert.ok(cardOf(ID_1).html.includes("photo-card selected stamped"));
  assert.ok(!cardOf(ID_2).html.includes("stamped"));

  // WHEN Stamp selected is clicked and async work is flushed
  el("tag-bar").dispatch("click", { target: actionBtn("stamp-selected") });
  await flush();

  // THEN while the PUT is pending the bar is busy
  assert.equal(el("tag-bar").className, "tag-bar busy");

  // WHEN the PUT resolves and the dashboard settles
  pending.resolve(jsonResponse({ id: ID_2, categories: ["Alpine", "Nature"] }));
  await settle();

  // THEN exactly one PUT went to ID_2 with the auth header and a categories-only body
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, `/api/admin/photos/${ID_2}`);
  assert.equal(header(puts[0].init, "authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(puts[0].init.body), { categories: ["Alpine", "Nature"] });
  assert.equal(calls("PUT", `/api/admin/photos/${ID_1}`).length, 0);
  // AND the bar is idle again with both chips still armed and ID_2's tile stamped
  assert.equal(el("tag-bar").className, "tag-bar");
  assert.ok(cardOf(ID_2).html.includes('<span class="tile-tag" data-name="Nature"'));
  assert.ok(cardOf(ID_2).html.includes("photo-card selected stamped"));
  assert.ok(cardOf(ID_2).html.includes("✓ Stamped"));
  assert.equal(chipClass("Nature"), "tag-chip on");
  assert.equal(chipClass("Alpine"), "tag-chip on");
  // AND photos were not re-fetched while the catalog was fetched twice and #tag-bar shows the new count
  assert.equal(calls("GET", "/api/admin/photos").length, 1);
  assert.equal(calls("GET", CATALOG_URL).length, 2);
  assert.ok(el("tag-bar").innerHTML.includes('data-name="Nature" aria-pressed="true">Nature<span class="tag-chip-count">(2)</span>'));
});

test("admin-batch-tagging #7: a batch stamp stops at the first failed PUT, banners, keeps the selection and still refreshes the catalog", async () => {
  // GIVEN three untagged photos, Nature created and armed, then all three selected
  const server = makeServer({ photos: [photo(ID_1), photo(ID_2), photo(ID_3)], tags: [] });
  await bootSignedIn(server, {
    [`PUT /api/admin/photos/${ID_1}`]: () => jsonResponse({ id: ID_1, categories: ["Nature"], tags: ["Nature"] }),
    [`PUT /api/admin/photos/${ID_2}`]: () => jsonResponse({ error: "boom" }, 500, "Internal Server Error"),
  });
  addTagChip("Nature");
  clickSelect(ID_3);
  clickSelect(ID_1);
  clickSelect(ID_2);

  // WHEN Stamp selected is clicked and the dashboard settles
  el("tag-bar").dispatch("click", { target: actionBtn("stamp-selected") });
  await settle();

  // THEN the PUT for ID_1 precedes the PUT for ID_2 and none goes to ID_3
  const first = indexOfLast((c) => c.method === "PUT" && c.url === `/api/admin/photos/${ID_1}`);
  const second = indexOfLast((c) => c.method === "PUT" && c.url === `/api/admin/photos/${ID_2}`);
  assert.ok(first >= 0 && second > first, "PUT ID_1 precedes PUT ID_2");
  assert.equal(calls("PUT", `/api/admin/photos/${ID_3}`).length, 0);
  // AND #dashboard-error names the failure and no alert fires
  assert.deepEqual(env.alertCalls, []);
  assert.equal(el("dashboard-error").innerHTML, "Failed to update tags: 500 Internal Server Error");
  // AND the catalog was refreshed once more because one PUT succeeded
  assert.equal(calls("GET", CATALOG_URL).length, 2);
  // AND the bar is idle, all three cards stay selected, ID_1 is stamped with Nature and the chip stays armed
  assert.equal(el("tag-bar").className, "tag-bar");
  for (const id of [ID_1, ID_2, ID_3]) assert.ok(cardOf(id).html.startsWith('<div class="photo-card selected'), id.slice(0, 1));
  assert.ok(tileTagNames(ID_1).includes("Nature"));
  assert.ok(cardOf(ID_1).html.includes("stamped"));
  assert.ok(!cardOf(ID_2).html.includes("stamped"));
  assert.equal(chipClass("Nature"), "tag-chip on");
});

test("admin-batch-tagging #8: Enter in .tag-new strips the #, arms the new tag without PUT, and clicking a card stamps it", async () => {
  // GIVEN ID_1 (Nature) and a PUT that echoes the sent categories
  const server = makeServer({ photos: [photo(ID_1, { categories: ["Nature"] })] });
  await bootSignedIn(server, {
    ...catalogSequence([{ name: "Nature", count: 1 }], [{ name: "Nature", count: 1 }, { name: "sunset", count: 1 }]),
    [`PUT /api/admin/photos/${ID_1}`]: (init) => jsonResponse({ categories: JSON.parse(init.body).categories }),
  });

  // WHEN "#sunset" is entered in .tag-new
  const input = newTagInput("#sunset");
  el("tag-bar").dispatch("keydown", { target: input, key: "Enter" });
  await flush();

  // THEN the input is cleared, the new chip is last and armed, and no PUT fired yet
  assert.equal(input.value, "");
  assert.equal(photoPuts().length, 0);
  const chips = barChips();
  assert.equal(chips.at(-1)?.name, "sunset");
  assert.equal(chips.at(-1)?.cls, "tag-chip on");

  // WHEN ID_1 is clicked directly and the dashboard settles
  clickCard(ID_1);
  await settle();

  // THEN one PUT carries both categories, ID_1 shows the tile tag and #tag-bar updates
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  assert.deepEqual(JSON.parse(puts[0].init.body), { categories: ["Nature", "sunset"] });
  assert.ok(tileTagNames(ID_1).includes("sunset"));
  assert.ok(cardOf(ID_1).html.includes("stamped"));
  assert.equal(calls("GET", CATALOG_URL).length, 2);
  assert.ok(hasTagBadge(el("tag-bar").innerHTML, "sunset"));
});

test("admin-batch-tagging #9: removing a tile tag PUTs that photo alone while the bar is busy and keeps the selection", async () => {
  // GIVEN ID_1 (Nature, Alpine) and ID_2 (Nature) with ID_2 selected and ID_1's PUT pending
  const server = makeServer({
    photos: [photo(ID_1, { categories: ["Nature", "Alpine"] }), photo(ID_2, { categories: ["Nature"] })],
  });
  const pending = deferred();
  await bootSignedIn(server, { [`PUT /api/admin/photos/${ID_1}`]: () => pending.promise });
  clickSelect(ID_2);

  // WHEN the remove button of ID_1's Nature tile tag is clicked and async work is flushed
  el("photos-grid").dispatch("click", { target: tileTagDel(ID_1, "Nature") });
  await flush();

  // THEN the bar is busy while the PUT is pending
  assert.equal(el("tag-bar").className, "tag-bar busy");

  // WHEN the PUT resolves and the dashboard settles
  pending.resolve(jsonResponse({ categories: ["Alpine"] }));
  await settle();

  // THEN exactly one PUT went to ID_1 with the remaining category
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, `/api/admin/photos/${ID_1}`);
  assert.deepEqual(JSON.parse(puts[0].init.body), { categories: ["Alpine"] });
  // AND ID_1 shows only Alpine and stays unselected while ID_2 stays selected
  assert.deepEqual(tileTagNames(ID_1), ["Alpine"]);
  assert.equal(cardOpening(ID_1), `<div class="photo-card" data-id="${ID_1}">`);
  assert.equal(cardOpening(ID_2), `<div class="photo-card selected" data-id="${ID_2}">`);
  // AND the catalog was refreshed
  assert.equal(calls("GET", CATALOG_URL).length, 2);
});

test("admin-batch-tagging #10: a full reload after a photo delete keeps the surviving selection and the armed tag", async () => {
  // GIVEN two photos, an "autumn" chip added with nothing selected, then ID_1 selected
  const server = makeServer({ photos: [photo(ID_1), photo(ID_2)] });
  await bootSignedIn(server, {
    [`DELETE /api/admin/photos/${ID_2}`]: () => {
      server.photos = server.photos.filter((p) => p.id !== ID_2);
      return noContent();
    },
  });
  addTagChip("autumn");
  clickSelect(ID_1);

  // WHEN ID_2's delete control is clicked and its undo window closes
  el("photos-grid").dispatch("click", { target: deletePhotoClick(ID_2) });
  await settle();
  await closeUndoWindows();

  // THEN the armed autumn chip stays (no photo carries it yet) and ID_1 stays selected
  assert.equal(chipClass("autumn"), "tag-chip on");
  assert.ok(el("tag-bar").innerHTML.includes('<span class="tag-bar-count">1 tag armed · 1 photo selected</span>'));
  // AND only the surviving card is rendered, and it is the selected one
  const html = el("photos-grid").innerHTML;
  assert.equal(photoCards(html).length, 1);
  assert.equal(cardOpening(ID_1), `<div class="photo-card selected" data-id="${ID_1}">`);
});

test("admin-batch-tagging #13: without #tag-bar in the DOM the cards still render their toggle and tile tags", async () => {
  // GIVEN a DOM without #tag-bar and one ready photo tagged Nature
  const server = makeServer({ photos: [photo(ID_1, { categories: ["Nature"] })] });
  installFakes({ signedIn: true, routes: server.routes, tagBar: false });
  assert.equal(document.getElementById("tag-bar"), null);

  // WHEN admin.js is imported and the dashboard finishes loading
  const mod = await boot();
  await mod.ready;

  // THEN the card is the unselected markup with the toggle and the tile tag
  assert.equal(cardOpening(ID_1), `<div class="photo-card" data-id="${ID_1}">`);
  assert.ok(cardOf(ID_1).html.includes(SELECT_BOX_HTML));
  assert.ok(cardOf(ID_1).html.includes('<span class="tile-tag" data-name="Nature"'));
});

// ---------------------------------------------------------------------------
// admin-ux-wiring: dialogs, banners, session expiry, busy controls, batch uploads
// ---------------------------------------------------------------------------
const SESSION_MSG = "Session expired. Please sign in again.";
const ISE = () => jsonResponse({ error: "boom" }, 500, "Internal Server Error");
const UNAUTH = () => jsonResponse({ error: "unauthorized" }, 401, "");
const EXPIRED_TOKEN = makeJwt({ email: "owner@example.com", exp: NOW_S - 3600 });
const expireStoredToken = () => env.local.setItem("oc.tokens", JSON.stringify({ id_token: EXPIRED_TOKEN }));
const adminRequests = () => env.calls.filter((c) => c.url.startsWith("/api/admin/"));
const NATURE_STORED = photo(ID_A, { categories: ["nature"], tags: ["nature"] });
const WIRING_TAGS = [{ name: "nature", count: 1 }];
const escapeKey = (id) => el(id).dispatch("keydown", { key: "Escape" });

// A delegated-click control that records focus and busy state like a real <button>.
function control(action, attrs, text) {
  const c = controlFromTag("button", { "data-action": action, ...attrs });
  c.textContent = text;
  return c;
}

const clickGrid = (c) => el("photos-grid").dispatch("click", { target: c });
const signInFocused = () => document.activeElement?.dataset?.action === "login";
const assertSessionExpired = () => {
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.match(el("auth-nav").innerHTML, /data-action="login"[^>]*>Sign in</);
  assert.equal(el("dashboard-error").hidden, false);
  assert.equal(el("dashboard-error").innerHTML, SESSION_MSG);
};

async function bootWiring(extra = {}, opts = {}) {
  const server = makeServer({ photos: [NATURE_STORED], tags: WIRING_TAGS, collections: [{ id: "c_alps", title: "Alps", count: 1 }] });
  await bootSignedIn(server, extra, opts);
  return server;
}

// S3 uploads held until the test resolves them, one deferred per file name.
function heldUploads(names, state = {}) {
  const held = Object.fromEntries(names.map((n) => [n, deferred()]));
  const routes = {
    ...uploadRoutes(),
    [`POST ${S3_URL}`]: (init) => {
      const name = init.body.get("file").name;
      return state.release?.includes(name) ? noContent() : held[name].promise;
    },
  };
  return { held, routes };
}

async function selectFiles(files) {
  const input = el("upload-file-input");
  input.files = files;
  input.value = "C:\\fakepath\\x.jpg";
  input.dispatch("change");
  await flush(60);
}

test("admin-ux-wiring #3: the Edit control opens #meta-modal with focus in #meta-desc", async () => {
  await bootSignedIn(makeServer({ photos: [photo(ID_A, PINE)], collections: [ALPS] }));
  clickGrid(control("edit-photo", { "data-id": ID_A }, "Edit"));
  await settle();
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(document.activeElement, el("meta-desc"));
});

test("admin-ux-wiring #4: Escape closes #meta-modal, resets the picker and returns focus to the Edit control", async () => {
  await bootSignedIn(makeServer({ photos: [photo(ID_A, PINE)], collections: [ALPS] }));
  const edit = control("edit-photo", { "data-id": ID_A }, "Edit");
  clickGrid(edit);
  await settle();
  escapeKey("meta-modal");
  assert.equal(el("meta-modal").hidden, true);
  assert.equal(el("meta-location-map").hidden, true);
  assert.equal(el("meta-location-results").innerHTML, "");
  assert.equal(document.activeElement, edit);
});

test("admin-ux-wiring #5: the collection modal focuses its title and Escape returns focus to #btn-new-collection", async () => {
  await bootWiring();
  el("btn-new-collection").dispatch("click");
  assert.equal(el("collection-modal").hidden, false);
  assert.equal(document.activeElement, el("collection-title"));
  escapeKey("collection-modal");
  assert.equal(el("collection-modal").hidden, true);
  assert.equal(document.activeElement, el("btn-new-collection"));
});

test("admin-ux-wiring #6: the rename modal focuses its input and Escape returns focus to the double-clicked tag", async () => {
  await bootWiring();
  const badge = tagBadge("nature");
  dblClickTag("nature", badge);
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.equal(document.activeElement, el("tag-rename-input"));
  escapeKey("tag-rename-modal");
  assert.equal(el("tag-rename-modal").hidden, true);
  assert.equal(document.activeElement, badge);
});

test("admin-ux-wiring #7: #upload-modal ignores Escape and Close during a batch, then closes to the dropzone", async () => {
  const { held, routes } = heldUploads(["sunset.jpg"]);
  await bootWiring(routes);
  await selectFiles([jpg("s", "sunset.jpg")]);
  assert.equal(document.activeElement, el("upload-modal-title"));
  assert.equal(el("upload-close").disabled, true);
  escapeKey("upload-modal");
  assert.equal(el("upload-modal").hidden, false);
  held["sunset.jpg"].resolve(noContent());
  await settle();
  assert.equal(el("upload-close").disabled, false);
  escapeKey("upload-modal");
  assert.equal(el("upload-modal").hidden, true);
  assert.equal(document.activeElement, el("admin-dropzone"));
});

test("admin-ux-wiring #8: Space and Enter on the dropzone open the file picker", async () => {
  await bootWiring();
  const space = el("admin-dropzone").dispatch("keydown", { key: " " });
  assert.equal(el("upload-file-input").clickCalls, 1);
  const enterKey = el("admin-dropzone").dispatch("keydown", { key: "Enter" });
  assert.equal(el("upload-file-input").clickCalls, 2);
  assert.equal(space.defaultPrevented, true);
  assert.equal(enterKey.defaultPrevented, true);
  const other = el("admin-dropzone").dispatch("keydown", { key: "a" });
  assert.equal(other.defaultPrevented, false);
  assert.equal(el("upload-file-input").clickCalls, 2);
});

test("admin-ux-wiring #9: a signed-out Enter on the dropzone does nothing and shows no banner", async () => {
  installFakes({ signedIn: false });
  await (await boot()).ready;
  el("admin-dropzone").dispatch("keydown", { key: "Enter" });
  assert.equal(el("upload-file-input").clickCalls, 0);
  assert.equal(el("dashboard-error").hidden, true);
});

test("admin-ux-wiring #10: a failed first load shows a retry banner and empties the views", async () => {
  await bootWiring({ "GET /api/admin/photos": ISE });
  const banner = el("dashboard-error");
  assert.equal(banner.hidden, false);
  assert.ok(banner.innerHTML.includes("Failed to load dashboard: 500 Internal Server Error"));
  assert.ok(banner.innerHTML.includes('<button type="button" class="ghost sm" data-action="retry-dashboard">Retry</button>'));
  for (const id of ["collections-list", "photos-grid"]) assert.equal(el(id).innerHTML, "", id);
});

test("admin-ux-wiring #11: Retry reloads the dashboard and clears the banner", async () => {
  let fail = true;
  const server = makeServer({ photos: [photo(ID_A)], tags: WIRING_TAGS, collections: [{ id: "c_alps", title: "Summer Alps", count: 1 }] });
  await bootSignedIn(server, { "GET /api/admin/photos": () => (fail ? ISE() : jsonResponse({ photos: server.photos })) });
  assert.equal(el("dashboard-error").hidden, false);
  fail = false;
  el("dashboard-error").dispatch("click", { target: control("retry-dashboard", {}, "Retry") });
  await settle();
  assert.equal(el("dashboard-error").hidden, true);
  assert.equal(el("dashboard-error").innerHTML, "");
  assert.ok(photoCards(el("photos-grid").innerHTML).some((c) => c.id === ID_A));
  assert.ok(el("collections-list").innerHTML.includes("Summer Alps"));
  assert.ok(el("tag-bar").innerHTML.includes('data-name="nature"'));
});

test("admin-ux-wiring #12: a failed reload after a delete keeps the loaded photos", async () => {
  let gets = 0;
  const server = makeServer({ photos: [photo(ID_A), photo(ID_B)] });
  await bootSignedIn(server, {
    "GET /api/admin/photos": () => (++gets === 1 ? jsonResponse({ photos: server.photos }) : ISE()),
    [`DELETE /api/admin/photos/${ID_B}`]: noContent(),
  });
  clickGrid(control("delete-photo", { "data-id": ID_B }, "Delete"));
  await settle();
  await closeUndoWindows();
  assert.equal(el("dashboard-error").hidden, false);
  assert.ok(el("dashboard-error").innerHTML.includes("Failed to load dashboard: 500 Internal Server Error"));
  assert.ok(photoCards(el("photos-grid").innerHTML).some((c) => c.id === ID_A));
});

test("admin-ux-wiring #13: a 401 on load signs out and shows the session-expired banner without a retry", async () => {
  await bootWiring({ "GET /api/admin/photos": UNAUTH });
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.match(el("auth-nav").innerHTML, /data-action="login"[^>]*>Sign in</);
  for (const id of ["upload-section", "admin-dropzone", "upload-file-input", "btn-new-collection", "drag-drop-overlay"]) {
    assert.equal(el(id).hidden, true, id);
  }
  assert.ok(el("photos-grid").innerHTML.includes(NO_PHOTOS_MSG));
  assert.equal(el("dashboard-error").hidden, false);
  assert.equal(el("dashboard-error").innerHTML, SESSION_MSG);
  assert.ok(!el("dashboard-error").innerHTML.includes("retry-dashboard"));
});

async function openMetaWith(routes, desc = "Alps sunset") {
  await bootSignedIn(makeServer({ photos: [photo(ID_A, PINE)], collections: [ALPS] }), routes);
  const edit = control("edit-photo", { "data-id": ID_A }, "Edit");
  clickGrid(edit);
  await settle();
  el("meta-desc").value = desc;
  return edit;
}

test("admin-ux-wiring #14: a 401 on the meta save keeps the modal and the typed text, shows the expiry everywhere", async () => {
  await openMetaWith({ [`PUT /api/admin/photos/${ID_A}`]: UNAUTH }, "Alps sunset at dusk");
  await submitMeta();
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(el("meta-desc").value, "Alps sunset at dusk");
  assert.equal(el("meta-error").hidden, false);
  assert.equal(el("meta-error").innerHTML, SESSION_MSG);
  assertSessionExpired();
  assert.deepEqual(env.alertCalls, []);
});

test("admin-ux-wiring #15: closing #meta-modal after a 401 clears its banner and focuses Sign in", async () => {
  await openMetaWith({ [`PUT /api/admin/photos/${ID_A}`]: UNAUTH });
  await submitMeta();
  escapeKey("meta-modal");
  assert.equal(el("meta-modal").hidden, true);
  assert.equal(el("meta-error").hidden, true);
  assert.equal(el("meta-error").innerHTML, "");
  assert.equal(el("meta-error").textContent, "");
  assert.ok(signInFocused());
});

test("admin-ux-wiring #16: a 401 on the first presign stops the batch and lands on Sign in", async () => {
  await bootWiring({ ...uploadRoutes(), "POST /api/admin/uploads": UNAUTH });
  await pickFiles([jpg("1", "first.jpg"), jpg("2", "second.jpg")]);
  assert.equal(calls("POST", "/api/admin/uploads").length, 1);
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.equal(el("upload-modal").hidden, true);
  assert.ok(signInFocused());
  assert.equal(el("dashboard-error").innerHTML, SESSION_MSG);
});

test("admin-ux-wiring #17: a client-side expired token on a dropzone click expires the session without a request", async () => {
  await bootWiring();
  expireStoredToken();
  const before = env.calls.length;
  el("admin-dropzone").dispatch("click");
  await settle();
  assert.equal(el("upload-file-input").clickCalls, 0);
  assert.equal(env.calls.slice(before).filter((c) => c.url.startsWith("/api/admin/")).length, 0);
  assertSessionExpired();
  assert.equal(el("admin-dropzone").hidden, true);
});

test("admin-ux-wiring #18: every gated action expires the session before sending anything", async () => {
  const actions = {
    "dropzone Enter": () => el("admin-dropzone").dispatch("keydown", { key: "Enter" }),
    "file change": () => {
      el("upload-file-input").files = [jpg("s", "sunset.jpg")];
      el("upload-file-input").dispatch("change");
    },
    "window drop": () => env.window.dispatch("drop", { dataTransfer: { types: ["Files"], files: [jpg("s", "sunset.jpg")] } }),
    "new collection": () => el("btn-new-collection").dispatch("click"),
    "collection Edit": () => el("collections-list").dispatch("click", { target: control("edit-collection", { "data-id": "c_alps" }, "Edit") }),
    "tag Rename": () => dblClickTag("nature"),
    "tag Delete": () => {
      selectTag("nature");
      clickTagsMenu("delete-selected-tags");
    },
  };
  for (const [name, act] of Object.entries(actions)) {
    await bootWiring();
    expireStoredToken();
    const before = env.calls.length;
    act();
    await settle();
    assert.equal(env.calls.slice(before).filter((c) => c.url.startsWith("/api/admin/")).length, 0, name);
    assert.deepEqual(env.confirmCalls, [], name);
    assert.equal(el("upload-file-input").clickCalls, 0, name);
    for (const id of ["upload-modal", "collection-modal", "tag-rename-modal"]) assert.equal(el(id).hidden, true, `${name} ${id}`);
    assertSessionExpired();
  }
});

test("admin-ux-wiring #19: a stored expired token is left alone on boot and a dragenter", async () => {
  installFakes({ signedIn: false });
  env.local.setItem("oc.tokens", JSON.stringify({ id_token: EXPIRED_TOKEN }));
  await (await boot()).ready;
  env.window.dispatch("dragenter", { dataTransfer: { types: ["Files"], files: [] } });
  assert.equal(el("dashboard-error").hidden, true);
  assert.equal(el("drag-drop-overlay").hidden, true);
  assert.ok(env.local.getItem("oc.tokens").includes(EXPIRED_TOKEN));
  assert.equal(adminRequests().length, 0);
});

const S3_FORBIDDEN = { ok: false, status: 403, statusText: "Forbidden", json: async () => null };

test("admin-ux-wiring #20: the batch renders in place, locks Close while running and offers Retry afterwards", async () => {
  const { held, routes } = heldUploads(["bad.jpg", "sunset.jpg"]);
  await bootWiring(routes);
  await selectFiles([jpg("b", "bad.jpg"), jpg("s", "sunset.jpg")]);
  assert.equal(el("upload-close").disabled, true);
  assert.equal(el("upload-retry").hidden, true);
  assert.equal(el("upload-list").innerHTML, '<p class="upload-pending">Uploading bad.jpg\u2026</p>');
  held["bad.jpg"].resolve(S3_FORBIDDEN);
  await flush(60);
  held["sunset.jpg"].resolve(noContent());
  await settle();
  assert.equal(el("upload-close").disabled, false);
  assert.equal(
    el("upload-list").innerHTML,
    '<p class="upload-fail">\u2717 bad.jpg: Upload failed: 403 Forbidden</p><p class="upload-ok">\u2713 sunset.jpg uploaded</p>',
  );
  assert.equal(el("upload-retry").hidden, false);
});

async function failedBatch() {
  const state = {};
  const { held, routes } = heldUploads(["bad.jpg", "sunset.jpg"], state);
  await bootWiring(routes);
  el("upload-desc").value = "first";
  await selectFiles([jpg("b", "bad.jpg"), jpg("s", "sunset.jpg")]);
  held["bad.jpg"].resolve(S3_FORBIDDEN);
  await flush(60);
  held["sunset.jpg"].resolve(noContent());
  await settle();
  return state;
}

test("admin-ux-wiring #21: Retry re-sends only the failed file with its original metadata and refreshes", async () => {
  const state = await failedBatch();
  el("upload-desc").value = "second";
  state.release = ["bad.jpg"];
  const presigns = calls("POST", "/api/admin/uploads").length;
  el("upload-retry").dispatch("click");
  await settle();
  const sent = calls("POST", "/api/admin/uploads");
  assert.equal(sent.length, presigns + 1);
  const body = JSON.parse(sent.at(-1).init.body);
  assert.equal(body.filename, "bad.jpg");
  assert.equal(body.description, "first");
  assert.equal(
    el("upload-list").innerHTML,
    '<p class="upload-ok">\u2713 bad.jpg uploaded</p><p class="upload-ok">\u2713 sunset.jpg uploaded</p>',
  );
  assert.equal(el("upload-retry").hidden, true);
  const lastPost = env.calls.indexOf(sent.at(-1));
  assert.ok(env.calls.findIndex((c, i) => i > lastPost && c.method === "GET" && c.url === "/api/admin/photos") > lastPost);
});

test("admin-ux-wiring #22: closing a settled batch resets the list and Retry and focuses the dropzone", async () => {
  await failedBatch();
  el("upload-close").dispatch("click");
  assert.equal(el("upload-modal").hidden, true);
  assert.equal(el("upload-retry").hidden, true);
  assert.equal(el("upload-list").innerHTML, "");
  assert.equal(document.activeElement, el("admin-dropzone"));
});

test("admin-ux-wiring #23: a meta save in flight sends once and locks Save, Cancel and Escape", async () => {
  const pending = deferred();
  await openMetaWith({ [`PUT /api/admin/photos/${ID_A}`]: () => pending.promise });
  el("meta-form").dispatch("submit");
  el("meta-form").dispatch("submit");
  await flush();
  escapeKey("meta-modal");
  el("meta-cancel").dispatch("click");
  assert.equal(photoPuts().length, 1);
  assert.equal(el("meta-save").disabled, true);
  assert.equal(el("meta-save").textContent, "Saving\u2026");
  assert.equal(el("meta-cancel").disabled, true);
  assert.equal(el("meta-modal").hidden, false);
  pending.resolve(jsonResponse({ ok: true }));
  await settle();
  assert.equal(el("meta-save").disabled, false);
  assert.equal(el("meta-save").textContent, "Save Changes");
});

test("admin-ux-wiring #24: a collection save in flight sends once and locks Save and Cancel", async () => {
  const pending = deferred();
  await bootWiring({ "POST /api/admin/collections": () => pending.promise });
  el("btn-new-collection").dispatch("click");
  el("collection-title").value = "Alps";
  el("collection-form").dispatch("submit");
  el("collection-form").dispatch("submit");
  await flush();
  assert.equal(calls("POST", "/api/admin/collections").length, 1);
  assert.equal(el("collection-save").disabled, true);
  assert.equal(el("collection-save").textContent, "Saving\u2026");
  assert.equal(el("collection-cancel").disabled, true);
  pending.resolve(jsonResponse({ ok: true }));
  await settle();
});

test("admin-ux-wiring #25: a failed rename restores Merge and shows the inline error", async () => {
  const pending = deferred();
  await bootSignedIn(
    makeServer({ photos: [photo(ID_1, { categories: ["water"] })], tags: [{ name: "water", count: 1 }, { name: "lake", count: 1 }] }),
    { "PUT /api/admin/tags/water": () => pending.promise },
  );
  dblClickTag("water");
  el("tag-rename-input").value = "Lake";
  el("tag-rename-input").dispatch("input");
  assert.equal(el("tag-rename-save").textContent, "Merge");
  el("tag-rename-form").dispatch("submit");
  el("tag-rename-form").dispatch("submit");
  await flush();
  assert.equal(tagCalls("PUT").length, 1);
  assert.equal(el("tag-rename-save").disabled, true);
  assert.equal(el("tag-rename-save").textContent, "Saving\u2026");
  pending.resolve(ISE());
  await settle();
  assert.equal(el("tag-rename-save").disabled, false);
  assert.equal(el("tag-rename-save").textContent, "Merge");
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.equal(el("tag-rename-input").value, "Lake");
  assert.equal(el("tag-rename-error").hidden, false);
  assert.equal(el("tag-rename-error").innerHTML, "Failed to rename tag: 500 Internal Server Error");
  assert.deepEqual(env.alertCalls, []);
});

test("admin-ux-wiring #26: a repeated Delete while its undo window is open schedules once and sends once", async () => {
  const held = { photo: deferred(), collection: deferred(), tag: deferred() };
  await bootWiring({
    [`DELETE /api/admin/photos/${ID_A}`]: () => held.photo.promise,
    "DELETE /api/admin/collections/c_alps": () => held.collection.promise,
    "DELETE /api/admin/tags/nature": () => held.tag.promise,
  });
  const photoDel = control("delete-photo", { "data-id": ID_A }, "Delete");
  const collDel = control("delete-collection", { "data-id": "c_alps" }, "Delete");
  for (let i = 0; i < 2; i++) {
    selectTag("nature");
    clickTagsMenu("delete-selected-tags");
    clickGrid(photoDel);
    el("collections-list").dispatch("click", { target: collDel });
  }
  await flush();
  // THEN each delete opened one undo window and nothing has been sent yet
  assert.equal(env.undoWindows.length, 3);
  assert.equal(calls("DELETE", `/api/admin/photos/${ID_A}`).length, 0);

  // WHEN the windows close
  for (const w of env.undoWindows.splice(0)) w.fn();
  await flush();

  // THEN each DELETE went out exactly once
  assert.equal(calls("DELETE", `/api/admin/photos/${ID_A}`).length, 1);
  assert.equal(calls("DELETE", "/api/admin/collections/c_alps").length, 1);
  assert.equal(calls("DELETE", "/api/admin/tags/nature").length, 1);
  for (const d of Object.values(held)) d.resolve(noContent());
  await settle();
});

test("admin-ux-wiring #27: a failed meta save shows #meta-error, keeps the modal and the typed text", async () => {
  await openMetaWith({ [`PUT /api/admin/photos/${ID_A}`]: ISE });
  await submitMeta();
  assert.deepEqual(env.alertCalls, []);
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(el("meta-desc").value, "Alps sunset");
  assert.equal(el("meta-error").hidden, false);
  assert.equal(el("meta-error").innerHTML, "Failed to save metadata: 500 Internal Server Error");
});

test("admin-ux-wiring #28: a failed photo delete shows a dashboard banner and restores the control", async () => {
  await bootSignedIn(makeServer({ photos: [photo(ID_A)] }), { [`DELETE /api/admin/photos/${ID_A}`]: ISE });
  const del = control("delete-photo", { "data-id": ID_A }, "Delete");
  clickGrid(del);
  await settle();
  await closeUndoWindows();
  assert.deepEqual(env.alertCalls, []);
  assert.equal(el("dashboard-error").hidden, false);
  assert.equal(el("dashboard-error").innerHTML, "Failed to delete photo: 500 Internal Server Error");
  assert.equal(del.disabled, false);
  assert.equal(del.textContent, "Delete");
});

test("admin-ux-wiring #29: collection, tag and trimmed-status failures all land inline", async () => {
  await bootWiring({ "POST /api/admin/collections": ISE });
  el("btn-new-collection").dispatch("click");
  el("collection-title").value = "Alps";
  el("collection-form").dispatch("submit");
  await settle();
  assert.equal(el("collection-modal").hidden, false);
  assert.equal(el("collection-title").value, "Alps");
  assert.equal(el("collection-error").innerHTML, "Failed to save collection: 500 Internal Server Error");

  await bootWiring({ "DELETE /api/admin/collections/c_alps": ISE });
  el("collections-list").dispatch("click", { target: control("delete-collection", { "data-id": "c_alps" }, "Delete") });
  await settle();
  await closeUndoWindows();
  assert.equal(el("dashboard-error").innerHTML, "Failed to delete collection: 500 Internal Server Error");

  await bootWiring({ "DELETE /api/admin/tags/nature": ISE });
  selectTag("nature");
  clickTagsMenu("delete-selected-tags");
  await settle();
  await closeUndoWindows();
  assert.equal(el("dashboard-error").innerHTML, "Failed to delete tag: 500 Internal Server Error");

  await openMetaWith({ [`PUT /api/admin/photos/${ID_A}`]: () => jsonResponse({}, 500, "") });
  await submitMeta();
  assert.equal(el("meta-error").innerHTML, "Failed to save metadata: 500");
  assert.deepEqual(env.alertCalls, []);
});

test("admin-ux-wiring #30: Cancel and a new submit clear the meta banner", async () => {
  const seed = () => {
    el("meta-error").hidden = false;
    el("meta-error").innerHTML = "Failed to save metadata: 500 Internal Server Error";
  };
  await openMetaWith({});
  seed();
  el("meta-cancel").dispatch("click");
  assert.equal(el("meta-modal").hidden, true);
  assert.equal(el("meta-error").hidden, true);
  assert.equal(el("meta-error").innerHTML, "");
  assert.equal(el("meta-error").textContent, "");

  const pending = deferred();
  await openMetaWith({ [`PUT /api/admin/photos/${ID_A}`]: () => pending.promise });
  seed();
  el("meta-form").dispatch("submit");
  await flush();
  assert.equal(el("meta-error").hidden, true);
  assert.equal(el("meta-error").innerHTML, "");
  pending.resolve(jsonResponse({ ok: true }));
  await settle();
});

test("admin-ux-wiring #31: unprocessed cards carry data-status pending or error", async () => {
  const server = makeServer({
    photos: [photo(ID_2, { ready: false }), photo(ID_3, { ready: false, processingError: "cannot identify image file" })],
  });
  await bootSignedIn(server);
  const [pending, failed] = photoCards(el("photos-grid").innerHTML);
  assert.ok(pending.html.startsWith(`<div class="photo-card" data-id="${ID_2}" data-status="pending">`));
  assert.ok(pending.html.includes('<p class="photo-status">Pending processing</p>'));
  assert.ok(failed.html.startsWith(`<div class="photo-card" data-id="${ID_3}" data-status="error">`));
  assert.ok(failed.html.includes('<p class="photo-status">cannot identify image file</p>'));
});

test("admin-ux-wiring #33: a failed stamp shows a dashboard banner and keeps the session", async () => {
  await bootSignedIn(makeServer({ photos: [photo(ID_A)], tags: WIRING_TAGS }), { [`PUT /api/admin/photos/${ID_A}`]: ISE });
  addTagChip("nature");
  clickCard(ID_A);
  await settle();
  assert.deepEqual(env.alertCalls, []);
  assert.equal(el("dashboard-error").hidden, false);
  assert.equal(el("dashboard-error").innerHTML, "Failed to update tags: 500 Internal Server Error");
  assert.ok(env.local.getItem("oc.tokens"));
});

test("admin-ux-wiring #34: a 401 mid-stamp renders the signed-out view and repaints nothing over it", async () => {
  await bootSignedIn(makeServer({ photos: [photo(ID_A), photo(ID_B)], tags: WIRING_TAGS }), {
    [`PUT /api/admin/photos/${ID_A}`]: () => jsonResponse({ categories: ["nature"] }),
    [`PUT /api/admin/photos/${ID_B}`]: UNAUTH,
  });
  addTagChip("nature");
  clickCard(ID_A);
  clickCard(ID_B);
  await settle();
  assert.equal(photoPuts().length, 2);
  assert.deepEqual(env.alertCalls, []);
  assert.equal(el("tag-bar").hidden, true);
  assert.equal(el("tag-bar").innerHTML, "");
  assert.ok(el("photos-grid").innerHTML.includes(NO_PHOTOS_MSG));
  assertSessionExpired();
});

test("admin-ux-wiring #35: opening a modal empties a stale banner", async () => {
  const stale = (id, text) => {
    el(id).hidden = false;
    el(id).innerHTML = text;
  };
  await bootWiring();
  stale("meta-error", "Failed to save metadata: 500 Internal Server Error");
  clickGrid(control("edit-photo", { "data-id": ID_A }, "Edit"));
  stale("collection-error", "Failed to save collection: 500 Internal Server Error");
  el("btn-new-collection").dispatch("click");
  stale("tag-rename-error", "Failed to rename tag: 500 Internal Server Error");
  dblClickTag("nature");
  for (const [modal, banner] of [["meta-modal", "meta-error"], ["collection-modal", "collection-error"], ["tag-rename-modal", "tag-rename-error"]]) {
    assert.equal(el(modal).hidden, false, modal);
    assert.equal(el(banner).hidden, true, banner);
    assert.equal(el(banner).innerHTML, "", banner);
    assert.equal(el(banner).textContent, "", banner);
  }
});

// ---------------------------------------------------------------------------
// admin-ux-wiring review fixes: 401 on every mutation, banners in every modal, retry wiring
// ---------------------------------------------------------------------------
const FAILED_DELETE = /Failed to delete/;

test("admin-ux-wiring #36: a 401 on a photo, collection or tag delete expires the session instead of showing a delete failure", async () => {
  const cases = [
    ["photo", { [`DELETE /api/admin/photos/${ID_A}`]: UNAUTH }, () => clickGrid(control("delete-photo", { "data-id": ID_A }, "Delete"))],
    [
      "collection",
      { "DELETE /api/admin/collections/c_alps": UNAUTH },
      () => el("collections-list").dispatch("click", { target: control("delete-collection", { "data-id": "c_alps" }, "Delete") }),
    ],
    [
      "tag",
      { "DELETE /api/admin/tags/nature": UNAUTH },
      () => {
        selectTag("nature");
        clickTagsMenu("delete-selected-tags");
      },
    ],
  ];
  for (const [name, routes, act] of cases) {
    await bootWiring(routes);
    act();
    await settle();
    await closeUndoWindows();
    assert.equal(env.calls.filter((c) => c.method === "DELETE").length, 1, name);
    assertSessionExpired();
    assert.doesNotMatch(el("dashboard-error").innerHTML, FAILED_DELETE, name);
    assert.deepEqual(env.alertCalls, [], name);
  }
});

async function openCollectionWith(routes, title = "Alps") {
  await bootWiring(routes);
  el("btn-new-collection").dispatch("click");
  el("collection-title").value = title;
}

async function openRenameWith(routes, name = "Lake") {
  await bootWiring(routes);
  dblClickTag("nature");
  el("tag-rename-input").value = name;
}

test("admin-ux-wiring #37: a 401 on the collection save keeps the modal and typed title and shows the expiry in its banner", async () => {
  await openCollectionWith({ "POST /api/admin/collections": UNAUTH }, "Alps tour");
  el("collection-form").dispatch("submit");
  await settle();
  assert.equal(calls("POST", "/api/admin/collections").length, 1);
  assert.equal(el("collection-modal").hidden, false);
  assert.equal(el("collection-title").value, "Alps tour");
  assert.equal(el("collection-error").hidden, false);
  assert.equal(el("collection-error").innerHTML, SESSION_MSG);
  assert.equal(el("collection-save").disabled, false);
  assertSessionExpired();
  assert.deepEqual(env.alertCalls, []);
  escapeKey("collection-modal");
  assert.equal(el("collection-modal").hidden, true);
  assert.equal(el("collection-error").hidden, true);
  assert.equal(el("collection-error").innerHTML, "");
  assert.ok(signInFocused());
});

test("admin-ux-wiring #38: a 401 on the tag rename keeps the modal and typed name and shows the expiry in its banner", async () => {
  await openRenameWith({ "PUT /api/admin/tags/nature": UNAUTH }, "Forest");
  el("tag-rename-form").dispatch("submit");
  await settle();
  assert.equal(tagCalls("PUT").length, 1);
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.equal(el("tag-rename-input").value, "Forest");
  assert.equal(el("tag-rename-error").hidden, false);
  assert.equal(el("tag-rename-error").innerHTML, SESSION_MSG);
  assert.equal(el("tag-rename-save").disabled, false);
  assertSessionExpired();
  assert.deepEqual(env.alertCalls, []);
  escapeKey("tag-rename-modal");
  assert.equal(el("tag-rename-modal").hidden, true);
  assert.equal(el("tag-rename-error").hidden, true);
  assert.equal(el("tag-rename-error").innerHTML, "");
  assert.ok(signInFocused());
});

test("admin-ux-wiring #39: a client-side expiry with a modal open shows the session text only in that modal's banner", async () => {
  await openCollectionWith({});
  expireStoredToken();
  env.window.dispatch("drop", { dataTransfer: { types: ["Files"], files: [jpg("s", "sunset.jpg")] } });
  await settle();
  // The collection modal is the only open one: its banner shows, the other modal banners stay empty.
  assert.equal(el("collection-modal").hidden, false);
  assert.equal(el("collection-error").innerHTML, SESSION_MSG);
  assert.equal(el("meta-error").hidden, true);
  assert.equal(el("tag-rename-error").hidden, true);
  assertSessionExpired();
});

test("admin-ux-wiring #40: Cancel and a new submit clear the collection and rename banners", async () => {
  const seed = (id) => {
    el(id).hidden = false;
    el(id).innerHTML = "Failed: 500 Internal Server Error";
  };
  const cleared = (id) => {
    assert.equal(el(id).hidden, true, id);
    assert.equal(el(id).innerHTML, "", id);
    assert.equal(el(id).textContent, "", id);
  };

  await openCollectionWith({});
  seed("collection-error");
  el("collection-cancel").dispatch("click");
  assert.equal(el("collection-modal").hidden, true);
  cleared("collection-error");

  let pending = deferred();
  await openCollectionWith({ "POST /api/admin/collections": () => pending.promise });
  seed("collection-error");
  el("collection-form").dispatch("submit");
  await flush();
  cleared("collection-error");
  pending.resolve(jsonResponse({ ok: true }));
  await settle();

  await openRenameWith({});
  seed("tag-rename-error");
  el("tag-rename-cancel").dispatch("click");
  assert.equal(el("tag-rename-modal").hidden, true);
  cleared("tag-rename-error");

  pending = deferred();
  await openRenameWith({ "PUT /api/admin/tags/nature": () => pending.promise });
  seed("tag-rename-error");
  el("tag-rename-form").dispatch("submit");
  await flush();
  cleared("tag-rename-error");
  pending.resolve(jsonResponse({ ok: true }));
  await settle();
});

test("admin-ux-wiring #41: a rename in flight ignores Escape and disables Cancel", async () => {
  const pending = deferred();
  await openRenameWith({ "PUT /api/admin/tags/nature": () => pending.promise }, "Forest");
  el("tag-rename-form").dispatch("submit");
  await flush();
  escapeKey("tag-rename-modal");
  el("tag-rename-cancel").dispatch("click");
  assert.equal(tagCalls("PUT").length, 1);
  assert.equal(el("tag-rename-cancel").disabled, true);
  assert.equal(el("tag-rename-modal").hidden, false);
  pending.resolve(jsonResponse({ ok: true }));
  await settle();
  assert.equal(el("tag-rename-cancel").disabled, false);
  assert.equal(el("tag-rename-modal").hidden, true);
});

test("admin-ux-wiring #42: a collection save in flight ignores Escape", async () => {
  const pending = deferred();
  await openCollectionWith({ "POST /api/admin/collections": () => pending.promise });
  el("collection-form").dispatch("submit");
  await flush();
  escapeKey("collection-modal");
  assert.equal(el("collection-modal").hidden, false);
  pending.resolve(jsonResponse({ ok: true }));
  await settle();
  assert.equal(el("collection-modal").hidden, true);
});

test("admin-ux-wiring #43: a fully successful batch leaves Retry hidden", async () => {
  await bootWiring(uploadRoutes());
  await selectFiles([jpg("s", "sunset.jpg"), jpg("t", "tree.jpg")]);
  await settle();
  assert.equal(el("upload-modal").hidden, false);
  assert.equal(el("upload-retry").hidden, true);
  assert.equal(el("upload-close").disabled, false);
});

test("admin-ux-wiring #44: Retry stays visible after a retry that still fails", async () => {
  await failedBatch();
  const presigns = calls("POST", "/api/admin/uploads").length;
  el("upload-retry").dispatch("click");
  await settle();
  assert.equal(calls("POST", "/api/admin/uploads").length, presigns + 1);
  assert.equal(el("upload-retry").hidden, false);
  assert.equal(el("upload-close").disabled, false);
  assert.equal(el("upload-modal").hidden, false);
  assert.ok(el("upload-list").innerHTML.includes("✗ bad.jpg: Upload failed: 403 Forbidden"));
});

test("admin-ux-wiring #45: a 401 during Retry expires the session, closes the modal and lands on Sign in", async () => {
  await failedBatch();
  env.routes["POST /api/admin/uploads"] = UNAUTH;
  el("upload-retry").dispatch("click");
  await settle();
  assert.equal(el("upload-modal").hidden, true);
  assert.equal(el("upload-retry").hidden, true);
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.ok(signInFocused());
  assert.equal(el("dashboard-error").innerHTML, SESSION_MSG);
});

test("admin-a11y-shortcuts #1: Backspace on empty tag inputs removes the last chip and chips carry accessible remove labels", async () => {
  await bootSignedIn(makeServer({ photos: [photo(ID_A, { categories: ["nature", "alps"] })], tags: [], collections: [] }));
  // Meta modal tag input
  await openEdit(ID_A);
  assert.ok(el("meta-chips").innerHTML.includes('aria-label="Remove tag nature"'));
  assert.ok(el("meta-chips").innerHTML.includes('aria-label="Remove tag alps"'));
  el("meta-tag-input").value = "";
  el("meta-tag-input").dispatch("keydown", { key: "Backspace" });
  assert.ok(el("meta-chips").innerHTML.includes("#nature"));
  assert.ok(!el("meta-chips").innerHTML.includes("#alps"));

  // Non-empty input does not remove chips on Backspace
  el("meta-tag-input").value = "x";
  el("meta-tag-input").dispatch("keydown", { key: "Backspace" });
  assert.ok(el("meta-chips").innerHTML.includes("#nature"));

  // Upload tag input
  el("upload-tag-input").value = "dawn";
  el("upload-tag-input").dispatch("keydown", { key: "Enter" });
  el("upload-tag-input").value = "mist";
  el("upload-tag-input").dispatch("keydown", { key: "Enter" });
  el("upload-tag-input").value = "";
  el("upload-tag-input").dispatch("keydown", { key: "Backspace" });
  assert.ok(el("upload-chips").innerHTML.includes("#dawn"));
  assert.ok(!el("upload-chips").innerHTML.includes("#mist"));
});

test("admin-a11y-shortcuts #2: u, n, r, and ? shortcuts work when signed in and outside inputs", async () => {
  await bootSignedIn(makeServer({ photos: [photo(ID_A)], tags: [], collections: [] }));
  const docTarget = { tagName: "BODY" };

  // ? toggles help modal
  document.dispatch("keydown", { key: "?", target: docTarget });
  assert.equal(el("admin-help-modal").hidden, false);
  // u ignored while modal is open
  const beforeClicks = el("upload-file-input").clickCalls;
  document.dispatch("keydown", { key: "u", target: docTarget });
  assert.equal(el("upload-file-input").clickCalls, beforeClicks);
  document.dispatch("keydown", { key: "?", target: docTarget });
  assert.equal(el("admin-help-modal").hidden, true);

  // u triggers file input click
  document.dispatch("keydown", { key: "u", target: docTarget });
  assert.equal(el("upload-file-input").clickCalls, beforeClicks + 1);

  // Ignored when target is an INPUT
  document.dispatch("keydown", { key: "n", target: { tagName: "INPUT" } });
  assert.equal(el("collection-modal").hidden, true);

  // n opens new collection modal
  document.dispatch("keydown", { key: "n", target: docTarget });
  assert.equal(el("collection-modal").hidden, false);
  el("collection-cancel").dispatch("click");
  assert.equal(el("collection-modal").hidden, true);

  // r refreshes dashboard
  const beforeFetches = calls("GET", "/api/admin/photos").length;
  document.dispatch("keydown", { key: "r", target: docTarget });
  await settle();
  assert.equal(calls("GET", "/api/admin/photos").length, beforeFetches + 1);
});

test("admin-tag-autocomplete: the shared datalist lists every catalog tag, escaped", async () => {
  // GIVEN a catalog whose tag names include markup characters
  await bootTags([photo(ID_1, { categories: ["nature"] })], [{ name: "nature", count: 1 }, { name: 'a"<b>', count: 1 }]);

  // THEN the datalist offers each catalog tag as an escaped option value
  const options = el("admin-tag-options").innerHTML;
  assert.match(options, /<option value="nature"><\/option>/);
  assert.match(options, /<option value="a&quot;&lt;b&gt;"><\/option>/);
  assert.equal(options.match(/<option /g).length, 2);
});

test("admin-collection-batch: choosing a collection in #tag-bar PUTs collectionId for the selection, refreshes counts and labels the tiles", async () => {
  // GIVEN two photos, one collection with no members, then a catalog that reports both
  const server = makeServer({ photos: [photo(ID_1), photo(ID_2)] });
  let n = 0;
  await bootSignedIn(server, {
    [`GET ${CATALOG_URL}`]: () =>
      jsonResponse({ tags: [], collections: [{ id: "trip", title: "Trip <1>", count: n++ === 0 ? 0 : 2 }] }),
    [`PUT /api/admin/photos/${ID_1}`]: () => jsonResponse({ id: ID_1, collectionId: "trip" }),
    [`PUT /api/admin/photos/${ID_2}`]: () => jsonResponse({ id: ID_2, collectionId: "trip" }),
  });
  clickSelect(ID_1);
  clickSelect(ID_2);

  // WHEN "Trip" is chosen in the bar's collection picker and Add is clicked
  const pick = target({ ".coll-pick": "self" }, { value: "trip" });
  el("tag-bar").dispatch("change", { target: pick });
  await settle();
  assert.equal(photoPuts().length, 0, "choosing alone writes nothing");
  el("tag-bar").dispatch("click", { target: actionBtn("move-to-collection") });
  await settle();

  // THEN each photo got one PUT carrying only collectionId
  for (const id of [ID_1, ID_2]) {
    const puts = calls("PUT", `/api/admin/photos/${id}`);
    assert.equal(puts.length, 1);
    assert.deepEqual(JSON.parse(puts[0].init.body), { collectionId: "trip" });
  }
  // AND photos were not re-fetched, the catalog was, and the list shows the new count
  assert.equal(calls("GET", "/api/admin/photos").length, 1);
  assert.equal(calls("GET", CATALOG_URL).length, 2);
  assert.ok(el("collections-list").innerHTML.includes("(2 photos)"));
  // AND both tiles stay selected and name their collection, escaped
  for (const id of [ID_1, ID_2]) {
    assert.ok(cardOf(id).html.startsWith('<div class="photo-card selected'));
    assert.ok(cardOf(id).html.includes('<p class="tile-collection">in Trip &lt;1&gt;</p>'));
  }
});

// ---------------------------------------------------------------------------
// Tag editor: Enhance with Rekognition
// ---------------------------------------------------------------------------
const LABELS_URL = `/api/admin/photos/${ID_A}/labels`;
const labelsRoute = (labels) => ({ [`POST ${LABELS_URL}`]: () => jsonResponse({ labels }) });
async function clickEnhance() {
  el("meta-enhance").dispatch("click");
  await settle();
}

test("admin-enhance #1: Enhance POSTs for labels, merges new ones into the chips once, drops matching suggestions, and saves nothing", async () => {
  // GIVEN stored "Nature", pending suggestions pine and conifer, and Rekognition answering nature, pine, sky
  await openAiModal(["conifer", "pine"], ["Nature"], labelsRoute(["nature", "pine", "sky"]));

  // WHEN Enhance is clicked
  await clickEnhance();

  // THEN one POST went out, pine and sky are new chips, Nature is not doubled, only conifer stays suggested
  assert.equal(calls("POST", LABELS_URL).length, 1);
  assert.deepEqual(chipLabels(), ["Nature", "pine", "sky"]);
  assert.deepEqual(aiChipTags(), ["conifer"]);
  assert.equal(el("meta-enhance-note").textContent, "Added 2 AI tags. Save to keep them.");
  assert.equal(photoPuts().length, 0);
  assert.equal(el("meta-enhance").disabled, false);

  // AND Save sends the merged tags and the trimmed suggestions
  el("meta-form").dispatch("submit");
  await settle();
  const put = JSON.parse(calls("PUT", `/api/admin/photos/${ID_A}`)[0].init.body);
  assert.deepEqual(put.categories, ["Nature", "pine", "sky"]);
  assert.deepEqual(put.ai_tags, ["conifer"]);
});

test("admin-enhance #2: nothing new or no labels says so and changes no chips", async () => {
  await openAiModal([], ["nature"], labelsRoute(["Nature"]));
  await clickEnhance();
  assert.deepEqual(chipLabels(), ["nature"]);
  assert.equal(el("meta-enhance-note").textContent, "AI found nothing new.");

  env.routes = { ...env.routes, ...labelsRoute([]) };
  await clickEnhance();
  assert.equal(el("meta-enhance-note").textContent, "AI found no labels.");
});

test("admin-enhance #3: failures show beside the button (404 = API not deployed); a 401 expires the session", async () => {
  await openAiModal([], ["nature"], { [`POST ${LABELS_URL}`]: () => jsonResponse({ error: "label detection failed" }, 502, "Bad Gateway") });
  await clickEnhance();
  assert.match(el("meta-enhance-note").textContent, /^AI tagging failed: /);
  assert.equal(el("meta-error").hidden, true);
  assert.deepEqual(chipLabels(), ["nature"]);

  await openAiModal([], ["nature"], { [`POST ${LABELS_URL}`]: () => jsonResponse({ error: "not found" }, 404, "Not Found") });
  await clickEnhance();
  assert.equal(el("meta-enhance-note").textContent, "AI tagging isn't available on the server yet (the API needs a deploy).");

  await openAiModal([], ["nature"], { [`POST ${LABELS_URL}`]: UNAUTH });
  await clickEnhance();
  assert.equal(el("meta-error").innerHTML, SESSION_MSG);
  assertSessionExpired();
});

test("admin-enhance #4: labels arriving after the modal was closed and reopened on the same photo are ignored", async () => {
  const pending = deferred();
  await openAiModal([], ["nature"], { [`POST ${LABELS_URL}`]: () => pending.promise });
  el("meta-enhance").dispatch("click");
  await flush();
  el("meta-cancel").dispatch("click");
  // Reopen without settle(): it waits for every in-flight request, including the held POST.
  el("photos-grid").dispatch("click", { target: controlFromTag("button", { "data-action": "edit-photo", "data-id": ID_A }) });
  await flush();
  assert.equal(el("meta-modal").hidden, false);
  pending.resolve(jsonResponse({ labels: ["sky"] }));
  await settle();
  assert.deepEqual(chipLabels(), ["nature"]);
  assert.equal(el("meta-enhance-note").textContent, "");
});

// ---------------------------------------------------------------------------
// Tags panel: single menu, multi-select, multi-merge, multi-delete, double-tap
// ---------------------------------------------------------------------------
test("admin-tags-menu #1: unified tag bar adapts to 0, 1, and multiple selected tags, with Select all, Clear and Filter", async () => {
  await bootTags(
    [photo(ID_1, { categories: ["nature", "woods"] }), photo(ID_2, { categories: ["water"] })],
    [{ name: "nature", count: 1 }, { name: "woods", count: 1 }, { name: "water", count: 1 }],
  );
  // 0 selected: Select all tags, no delete
  assert.equal(el("tag-bar").hidden, false);
  assert.match(el("tag-bar").innerHTML, /data-action="select-all-tags"/);
  assert.doesNotMatch(el("tag-bar").innerHTML, /data-action="delete-tags"/);

  // 1 selected: Filter, Rename, Delete tag, Clear tags
  selectTag("nature");
  assert.match(el("tag-bar").innerHTML, /1 tag armed/);
  assert.match(el("tag-bar").innerHTML, /data-action="filter-tag"/);
  assert.match(el("tag-bar").innerHTML, /data-action="rename-tag"/);
  assert.match(el("tag-bar").innerHTML, /data-action="delete-tags"/);
  assert.match(el("tag-bar").innerHTML, /data-action="clear-armed"/);

  // Filter action filters #photos-grid and disarms so clicking filtered photos won't unstamp them
  clickTagsMenu("filter-tag");
  assert.equal(el("photos-filter-bar").hidden, false);
  assert.match(el("photos-filter-bar").innerHTML, /#nature/);

  // 2 selected: Merge… and Delete tags (2) replace Filter/Rename
  selectTag("nature");
  selectTag("woods");
  assert.match(el("tag-bar").innerHTML, /2 tags armed/);
  assert.match(el("tag-bar").innerHTML, /data-action="merge-tags"/);
  assert.match(el("tag-bar").innerHTML, />Delete tags \(2\)</);
  assert.doesNotMatch(el("tag-bar").innerHTML, /data-action="rename-tag"/);

  // Select all tags selects all 3 and hides Select all tags
  clickTagsMenu("select-all-tags");
  assert.match(el("tag-bar").innerHTML, /3 tags armed/);
  assert.doesNotMatch(el("tag-bar").innerHTML, /data-action="select-all-tags"/);

  // Clear resets to 0 armed
  clickTagsMenu("clear-armed");
  assert.doesNotMatch(el("tag-bar").innerHTML, /tags armed/);
});

// Bulk tag routes: one POST /api/admin/tags/bulk replaces the per-tag PUT/DELETE loops.
const BULK_URL = "/api/admin/tags/bulk";
const bulkCalls = () => calls("POST", BULK_URL);
const BULK_DONE = (body) => () => jsonResponse(body);
const MERGE_BODY = (done) => ({ op: "merge", changed: 1, names: ["alps", "peaks"], into: "mountain", done });
const DELETE_BODY = (done) => ({ op: "delete", changed: 1, names: ["alps", "peaks"], done });
const MERGE_PHOTOS = [photo(ID_1, { categories: ["alps", "peaks"] }), photo(ID_2, { categories: ["mountain"] })];
const MERGE_TAGS = [{ name: "alps", count: 1 }, { name: "peaks", count: 1 }, { name: "mountain", count: 1 }];
const DELETE_PHOTOS = [photo(ID_1, { categories: ["alps", "peaks"] }), photo(ID_2, { categories: ["water"] })];
const DELETE_TAGS = [{ name: "alps", count: 1 }, { name: "peaks", count: 1 }, { name: "water", count: 1 }];

// Reads of the dashboard requested after `call`, by URL.
const readsAfter = (call, url) => {
  const idx = env.calls.indexOf(call);
  return env.calls.filter((c, i) => i > idx && c.method === "GET" && c.url === url).length;
};
const assertReloadedOnceAfter = (call) => {
  assert.equal(readsAfter(call, "/api/admin/photos"), 1, "photos re-fetched once");
  assert.equal(readsAfter(call, CATALOG_URL), 1, "catalog re-fetched once");
};

// Boots with alps, peaks selected and the merge modal open on "Mountain".
async function openMerge(routes, { order = ["alps", "peaks"], photos = MERGE_PHOTOS, tags = MERGE_TAGS } = {}) {
  await bootTags(photos, tags, routes);
  for (const name of order) selectTag(name);
  clickTagsMenu("merge-selected-tags");
  el("tag-rename-input").value = "Mountain";
  el("tag-rename-input").dispatch("input");
}

async function deleteSelectedAndExpire(routes, names = ["alps", "peaks"]) {
  await bootTags(DELETE_PHOTOS, DELETE_TAGS, routes);
  for (const name of names) selectTag(name);
  clickTagsMenu("delete-selected-tags");
  await closeUndoWindows();
}

test("admin-tags-menu #2: merging multiple selected tags sends one bulk POST while Save and Cancel are busy, then reloads", async () => {
  // GIVEN alps and peaks selected, the merge modal open on "Mountain" and the bulk POST held pending
  const held = deferred();
  await openMerge({ [`POST ${BULK_URL}`]: () => held.promise });
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.equal(el("tag-rename-title").textContent, "Merge 2 tags");
  assert.equal(el("tag-rename-save").textContent, "Merge");
  assert.match(el("tag-rename-merge-warning").textContent, /merged into "mountain"/);

  // WHEN the form is submitted
  el("tag-rename-form").dispatch("submit");
  await flush();

  // THEN Save and Cancel are disabled while the one request is in flight
  assert.equal(el("tag-rename-save").disabled, true);
  assert.equal(el("tag-rename-save").textContent, "Saving\u2026");
  assert.equal(el("tag-rename-cancel").disabled, true);
  assert.equal(tagCalls().length, 1);

  // WHEN the POST answers 200 done:true
  held.resolve(jsonResponse(MERGE_BODY(true)));
  await settle();

  // THEN exactly one authorized bulk POST was sent, the modal closed and both lists reloaded after it
  assert.equal(tagCalls().length, 1);
  const posts = bulkCalls();
  assert.equal(posts.length, 1);
  assert.equal(header(posts[0].init, "authorization"), `Bearer ${TOKEN}`);
  assert.equal(header(posts[0].init, "content-type"), "application/json");
  assert.deepEqual(JSON.parse(posts[0].init.body), { op: "merge", names: ["alps", "peaks"], into: "mountain" });
  assert.equal(el("tag-rename-modal").hidden, true);
  assertRefreshedAfter(posts[0]);
});

test("admin-bulk-client #2: a failed bulk merge shows the error, keeps the modal open and still reloads", async () => {
  // GIVEN the merge modal open and the bulk POST answering 500
  await openMerge({ [`POST ${BULK_URL}`]: ISE });

  // WHEN the form is submitted
  await submitRename();

  // THEN the inline error names the failure, the modal stays open and both lists reloaded after the POST
  assert.equal(el("tag-rename-error").hidden, false);
  assert.equal(el("tag-rename-error").innerHTML, "Failed to merge tags: 500 Internal Server Error");
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.equal(bulkCalls().length, 1);
  assertRefreshedAfter(bulkCalls()[0]);
});

test("admin-bulk-client #3: a bulk merge answering done:false is a failure, keeps the modal open and reloads once", async () => {
  // GIVEN the merge modal open and the bulk POST answering 200 done:false
  await openMerge({ [`POST ${BULK_URL}`]: BULK_DONE(MERGE_BODY(false)) });

  // WHEN the form is submitted
  await submitRename();

  // THEN one POST was sent, the error asks to run the merge again, the modal stays open with Save enabled
  assert.equal(bulkCalls().length, 1);
  assert.equal(el("tag-rename-error").hidden, false);
  assert.equal(el("tag-rename-error").innerHTML, "Failed to merge tags: not finished, run the merge again");
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.equal(el("tag-rename-save").disabled, false);
  assertReloadedOnceAfter(bulkCalls()[0]);
});

test("admin-bulk-client #4: merge sources follow #tags-list order, not selection order, and exclude the destination", async () => {
  // GIVEN the catalog listing alps, peaks, mountain and the admin selecting peaks, mountain, then alps
  await openMerge({ [`POST ${BULK_URL}`]: BULK_DONE(MERGE_BODY(true)) }, { order: ["peaks", "mountain", "alps"] });

  // WHEN "Mountain" is submitted
  await submitRename();

  // THEN the only tag request is one bulk merge of alps, peaks into mountain
  assert.equal(tagCalls().length, 1);
  assert.equal(bulkCalls().length, 1);
  assert.deepEqual(JSON.parse(bulkCalls()[0].init.body), { op: "merge", names: ["alps", "peaks"], into: "mountain" });
});

test("admin-tags-menu #3: deleting multiple selected tags uses one undo toast; Undo sends nothing and expiry sends one bulk POST", async () => {
  await bootTags(DELETE_PHOTOS, DELETE_TAGS, { [`POST ${BULK_URL}`]: BULK_DONE(DELETE_BODY(true)) });
  selectTag("alps");
  selectTag("peaks");
  clickTagsMenu("delete-selected-tags");

  // Hidden at once under a single undo toast
  assert.ok(!hasTagBadge(el("tag-bar").innerHTML, "alps"));
  assert.ok(!hasTagBadge(el("tag-bar").innerHTML, "peaks"));
  assert.ok(hasTagBadge(el("tag-bar").innerHTML, "water"));
  assert.equal(env.undoWindows.length, 1);
  assert.match(el("undo-toasts").innerHTML, /Deleted 2 tags\./);
  assert.deepEqual(tagCalls(), []);

  // Undo restores both tags and sends nothing
  clickUndo();
  await closeUndoWindows();
  assert.ok(hasTagBadge(el("tag-bar").innerHTML, "alps"));
  assert.ok(hasTagBadge(el("tag-bar").innerHTML, "peaks"));
  assert.deepEqual(tagCalls(), []);

  // Re-select and let the undo window expire
  selectTag("alps");
  selectTag("peaks");
  clickTagsMenu("delete-selected-tags");
  await closeUndoWindows();
  assert.equal(tagCalls().length, 1);
  assert.deepEqual(tagCalls("DELETE"), []);
  const posts = bulkCalls();
  assert.equal(posts.length, 1);
  assert.equal(header(posts[0].init, "authorization"), `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(posts[0].init.body), { op: "delete", names: ["alps", "peaks"] });
  assertRefreshedAfter(posts[0]);
});

test("admin-bulk-client #6: a failed bulk delete shows the banner after the reload and lists the reloaded tags", async () => {
  // GIVEN the bulk POST answering 500 and the reload returning peaks and water only
  let photoGets = 0;
  await deleteSelectedAndExpire({
    [`POST ${BULK_URL}`]: ISE,
    "GET /api/admin/photos": () =>
      jsonResponse({
        photos: ++photoGets === 1 ? DELETE_PHOTOS : [photo(ID_1, { categories: ["peaks"] }), photo(ID_2, { categories: ["water"] })],
      }),
    ...catalogSequence(DELETE_TAGS, [{ name: "peaks", count: 1 }, { name: "water", count: 1 }]),
  });

  // THEN the banner survives the reload, both lists were re-fetched after the POST and #tag-bar shows the reloaded tags
  assert.equal(el("dashboard-error").hidden, false);
  assert.equal(el("dashboard-error").innerHTML, "Failed to delete tags: 500 Internal Server Error");
  assert.equal(bulkCalls().length, 1);
  assertRefreshedAfter(bulkCalls()[0]);
  const html = el("tag-bar").innerHTML;
  assert.ok(hasTagBadge(html, "peaks"), html);
  assert.ok(hasTagBadge(html, "water"), html);
  assert.ok(!hasTagBadge(html, "alps"), html);
});

test("admin-bulk-client #7: a bulk delete answering done:false is a failure and reloads once", async () => {
  // GIVEN the bulk POST answering 200 done:false
  await deleteSelectedAndExpire({ [`POST ${BULK_URL}`]: BULK_DONE(DELETE_BODY(false)) });

  // THEN one POST with both names went out, both lists reloaded once after it and the banner asks to delete again
  assert.equal(bulkCalls().length, 1);
  assert.deepEqual(JSON.parse(bulkCalls()[0].init.body), { op: "delete", names: ["alps", "peaks"] });
  assertReloadedOnceAfter(bulkCalls()[0]);
  assert.equal(el("dashboard-error").hidden, false);
  assert.equal(el("dashboard-error").innerHTML, "Failed to delete tags: not finished, delete them again");
});

test("admin-bulk-client #8: Undo on a multi-tag delete sends no bulk POST and no DELETE and restores the tags", async () => {
  // GIVEN alps and peaks selected and deleted
  await bootTags(DELETE_PHOTOS, DELETE_TAGS);
  selectTag("alps");
  selectTag("peaks");
  clickTagsMenu("delete-selected-tags");

  // WHEN Undo is clicked before the window closes
  clickUndo();
  await settle();
  await closeUndoWindows();

  // THEN no request went out and both tags are listed again
  assert.deepEqual(bulkCalls(), []);
  assert.deepEqual(tagCalls("DELETE"), []);
  assert.ok(hasTagBadge(el("tag-bar").innerHTML, "alps"));
  assert.ok(hasTagBadge(el("tag-bar").innerHTML, "peaks"));
});

test("admin-bulk-client #9: deleting one selected tag still sends one DELETE and no bulk POST", async () => {
  // GIVEN only alps selected out of alps and water
  await bootTags(
    [photo(ID_1, { categories: ["alps"] }), photo(ID_2, { categories: ["water"] })],
    [{ name: "alps", count: 1 }, { name: "water", count: 1 }],
    TAG_OK("/api/admin/tags/alps", "DELETE"),
  );
  selectTag("alps");

  // WHEN Delete is clicked and the undo window closes
  clickTagsMenu("delete-selected-tags");
  await closeUndoWindows();

  // THEN exactly one DELETE /api/admin/tags/alps and no bulk POST were sent
  assert.equal(calls("DELETE", "/api/admin/tags/alps").length, 1);
  assert.equal(tagCalls().length, 1);
  assert.deepEqual(bulkCalls(), []);
});

test("admin-bulk-client #10: renaming one tag still sends one PUT and no bulk POST", async () => {
  // GIVEN the rename modal open for the single tag alps with "hills" typed
  await openRename(
    [photo(ID_1, { categories: ["alps"] })],
    [{ name: "alps", count: 1 }],
    "alps",
    TAG_OK("/api/admin/tags/alps", "PUT"),
  );
  el("tag-rename-input").value = "hills";

  // WHEN the form is submitted
  await submitRename();

  // THEN exactly one PUT /api/admin/tags/alps carries the new name and no bulk POST was sent
  assertOnePut("/api/admin/tags/alps", "hills");
  assert.equal(tagCalls().length, 1);
  assert.deepEqual(bulkCalls(), []);
});

test("admin-tags-menu #4: mobile double-tap on a tag opens the rename modal and reverts tap-1 selection", async () => {
  await bootTags(NATURE_ONE, NATURE_ONE_TAGS);
  const badge = tagBadge("nature");
  const touch = { clientX: 40, clientY: 20 };

  // Tap 1: touchstart -> touchend -> click (selects tag)
  el("tag-bar").dispatch("touchstart", { touches: [touch] });
  el("tag-bar").dispatch("touchend", { target: badge, changedTouches: [touch] });
  el("tag-bar").dispatch("click", { target: badge });
  assert.match(el("tag-bar").innerHTML, /1 tag armed/);
  assert.equal(el("tag-rename-modal").hidden, true);

  // Tap 2 within 350ms: opens rename modal and reverts selection back to 0
  let prevented = false;
  el("tag-bar").dispatch("touchstart", { touches: [touch] });
  el("tag-bar").dispatch("touchend", {
    target: badge,
    changedTouches: [touch],
    preventDefault: () => { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.equal(el("tag-rename-old").value, "nature");
  assert.doesNotMatch(el("tag-bar").innerHTML, /1 tag armed/);
});

test("admin-tags-menu #5: F2 on a focused stored tag opens the rename modal", async () => {
  await bootTags(NATURE_ONE, NATURE_ONE_TAGS);
  const badge = tagBadge("nature");
  el("tag-bar").dispatch("keydown", { key: "F2", target: badge });
  assert.equal(el("tag-rename-modal").hidden, false);
  assert.equal(el("tag-rename-old").value, "nature");
});

test("admin-batch-tagging #15: a reload keeps the selection and busy state, and a read that predates a batch write cannot overwrite the adopted tag", async () => {
  // GIVEN two photos, ID_2 selected with "Alpine" armed; the owner's reload read (#2) and the stamp PUT are both held
  const server = makeServer({ photos: [photo(ID_1), photo(ID_2)] });
  const gate = () => {
    let open;
    const promise = new Promise((r) => (open = r));
    return { promise, open };
  };
  const readHeld = gate();
  const putHeld = gate();
  const reloadHeld = gate();
  let gets = 0;
  const tick = () => new Promise((r) => REAL_SET_TIMEOUT(r, 8));
  const mod = await bootSignedIn(server, {
    "GET /api/admin/photos": () => {
      gets += 1;
      const body = { photos: JSON.parse(JSON.stringify(server.photos)) };
      if (gets === 2) return readHeld.promise.then(() => jsonResponse(body));
      if (gets === 3) return reloadHeld.promise.then(() => jsonResponse(body));
      return jsonResponse(body);
    },
    [`PUT /api/admin/photos/${ID_2}`]: async (init) => {
      const { categories } = JSON.parse(init.body);
      await putHeld.promise;
      server.photos = server.photos.map((p) => (p.id === ID_2 ? { ...p, categories } : p));
      return jsonResponse({ categories });
    },
  });
  addTagChip("Alpine");
  clickSelect(ID_2);
  const staleReload = mod.loadAdminDashboard(); // read #2 is sent before the write
  el("tag-bar").dispatch("click", { target: actionBtn("stamp-selected") }); // PUT is sent, held
  await tick();

  // WHEN a second reload completes while the batch is still writing
  reloadHeld.open();
  await mod.loadAdminDashboard();
  await tick();

  // THEN the selection and the busy state survive the reload
  assert.equal(cardOpening(ID_2), `<div class="photo-card selected" data-id="${ID_2}">`);
  assert.ok(el("tag-bar").className.includes("busy"));

  // WHEN the held PUT lands and then the stale read answers
  putHeld.open();
  await tick();
  readHeld.open();
  await staleReload;
  await tick();

  // THEN the card shows the adopted Alpine tag and the batch is no longer busy
  assert.deepEqual(tileTagNames(ID_2), ["Alpine"]);
  assert.equal(cardOpening(ID_2), `<div class="photo-card selected stamped" data-id="${ID_2}">`);
  assert.ok(!el("tag-bar").className.includes("busy"));
});

test("admin-batch-tagging #16: a reload while a delete's undo window is open keeps the selection and hides the pending photo", async () => {
  // GIVEN ID_1 selected and ID_2's delete started, its undo window still open
  const server = makeServer({ photos: [photo(ID_1), photo(ID_2)] });
  const mod = await bootSignedIn(server, {
    [`DELETE /api/admin/photos/${ID_2}`]: () => {
      server.photos = server.photos.filter((p) => p.id !== ID_2);
      return noContent();
    },
  });
  clickSelect(ID_1);
  el("photos-grid").dispatch("click", { target: deletePhotoClick(ID_2) });
  await settle();

  // WHEN a full reload runs while the undo window is open
  await mod.loadAdminDashboard();
  await settle();

  // THEN ID_1 stays selected, ID_2 is not rendered, and no DELETE has been sent yet
  assert.equal(cardOpening(ID_1), `<div class="photo-card selected" data-id="${ID_1}">`);
  assert.equal(photoCards(el("photos-grid").innerHTML).length, 1);
  assert.equal(calls("DELETE", `/api/admin/photos/${ID_2}`).length, 0);
});

// ---------------------------------------------------------------------------
// Admin selection scope wiring (admin-scope-wiring #1-#8): the bar acts only on photos in view
// ---------------------------------------------------------------------------
// photo() with stored categories mirrored into tags, as the API returns them (the filter reads tags).
const tagged = (id, categories) => photo(id, { categories, tags: categories });
const NATURE_WATER = (nature) => [{ name: "nature", count: nature }, { name: "water", count: 1 }];
const filterByTag = (name) => {
  selectTag(name);
  clickTagsMenu("filter-selected-tag");
};
const clearFilter = () =>
  el("photos-filter-bar").dispatch("click", { target: controlFromTag("button", { "data-action": "clear-tag-filter" }) });
const hasCard = (id) => photoCards(el("photos-grid").innerHTML).some((c) => c.id === id);
const isCardSelected = (id) => cardOf(id).html.startsWith('<div class="photo-card selected');
const barHtml = () => el("tag-bar").innerHTML;
const SELECT_UNTAGGED = 'data-action="select-untagged"';

test("admin-scope-wiring #1: Select all under a tag filter selects only the photos shown", async () => {
  // GIVEN A and C tagged nature, B tagged water, filter #nature set and nothing selected
  const server = makeServer({
    photos: [tagged(ID_A, ["nature"]), tagged(ID_B, ["water"]), tagged(ID_C, ["nature"])],
    tags: NATURE_WATER(2),
  });
  await bootSignedIn(server);
  filterByTag("nature");

  // WHEN Select all is clicked
  el("tag-bar").dispatch("click", { target: actionBtn("select-all") });

  // THEN A and C are selected, B has no card and the bar counts two
  assert.ok(isCardSelected(ID_A));
  assert.ok(isCardSelected(ID_C));
  assert.equal(hasCard(ID_B), false);
  assert.ok(barHtml().includes("2 photos selected"));
});

test("admin-scope-wiring #2: a shift-click under a tag filter selects the visible run and skips hidden photos", async () => {
  // GIVEN A, C, D tagged nature, B tagged water, filter #nature set and A selected
  const server = makeServer({
    photos: [
      tagged(ID_A, ["nature"]),
      tagged(ID_B, ["water"]),
      tagged(ID_C, ["nature"]),
      tagged(ID_D, ["nature"]),
    ],
    tags: NATURE_WATER(3),
  });
  await bootSignedIn(server);
  filterByTag("nature");
  clickSelect(ID_A);

  // WHEN D's toggle is shift-clicked
  clickSelect(ID_D, true);

  // THEN A, C and D are selected and the bar counts three
  for (const id of [ID_A, ID_C, ID_D]) assert.ok(isCardSelected(id), id.slice(0, 1));
  assert.equal(hasCard(ID_B), false);
  assert.ok(barHtml().includes("3 photos selected"));
});

test("admin-scope-wiring #3: setting a filter prunes the selection and clearing it re-adds nothing", async () => {
  // GIVEN A (nature) and B (water), no filter, both selected through Select all
  const server = makeServer({
    photos: [tagged(ID_A, ["nature"]), tagged(ID_B, ["water"])],
    tags: NATURE_WATER(1),
  });
  await bootSignedIn(server);
  el("tag-bar").dispatch("click", { target: actionBtn("select-all") });
  assert.ok(barHtml().includes("2 photos selected"));

  // WHEN filter #nature is set
  filterByTag("nature");

  // THEN only A stays selected
  assert.ok(barHtml().includes("1 photo selected"));

  // WHEN the filter is cleared
  clearFilter();

  // THEN B shows unselected and the count is still one
  assert.ok(isCardSelected(ID_A));
  assert.equal(isCardSelected(ID_B), false);
  assert.ok(barHtml().includes("1 photo selected"));
});

test("admin-scope-wiring #4: Stamp selected writes only the selected photos shown under the filter", async () => {
  // GIVEN A (nature) and B (water) both selected, filter #nature set and tag sunset armed
  const server = makeServer({
    photos: [tagged(ID_A, ["nature"]), tagged(ID_B, ["water"])],
    tags: NATURE_WATER(1),
  });
  await bootSignedIn(server, {
    [`PUT /api/admin/photos/${ID_A}`]: (init) => jsonResponse({ categories: JSON.parse(init.body).categories }),
  });
  el("tag-bar").dispatch("click", { target: actionBtn("select-all") });
  filterByTag("nature");
  addTagChip("sunset");

  // THEN the bar offers to stamp one photo
  assert.ok(barHtml().includes("Stamp selected (1)"));

  // WHEN Stamp selected is clicked
  el("tag-bar").dispatch("click", { target: actionBtn("stamp-selected") });
  await settle();

  // THEN exactly one PUT goes to A with the merged tags and none to B
  const puts = photoPuts();
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, `/api/admin/photos/${ID_A}`);
  assert.deepEqual(JSON.parse(puts[0].init.body), { categories: ["nature", "sunset"] });
  assert.equal(calls("PUT", `/api/admin/photos/${ID_B}`).length, 0);
});

test("admin-scope-wiring #5: a reload that drops the selected photo from the filter prunes it and keeps the filter", async () => {
  // GIVEN A and B tagged nature, filter #nature set and A selected
  const server = makeServer({
    photos: [tagged(ID_A, ["nature"]), tagged(ID_B, ["nature"])],
    tags: NATURE_WATER(2),
  });
  const mod = await bootSignedIn(server);
  filterByTag("nature");
  clickSelect(ID_A);
  assert.ok(barHtml().includes("1 photo selected"));

  // WHEN a reload returns A untagged
  server.photos = [tagged(ID_A, []), tagged(ID_B, ["nature"])];
  await mod.loadAdminDashboard();
  await settle();

  // THEN A has no card, the filter stays and the bar is idle
  assert.equal(hasCard(ID_A), false);
  assert.ok(hasCard(ID_B));
  assert.equal(el("photos-filter-bar").hidden, false);
  assert.match(el("photos-filter-bar").innerHTML, /#nature/);
  assert.ok(barHtml().includes(`<span class="tag-bar-count">${IDLE_TEXT}</span>`));
});

test("admin-scope-wiring #6: re-filtering while a batch runs does not shrink the batch", async () => {
  // GIVEN A and C (nature) selected under filter #nature, sunset armed and Stamp selected running with A's PUT held
  const server = makeServer({
    photos: [
      tagged(ID_A, ["nature"]),
      tagged(ID_B, ["water"]),
      tagged(ID_C, ["nature"]),
    ],
    tags: NATURE_WATER(2),
  });
  const held = deferred();
  await bootSignedIn(server, {
    [`PUT /api/admin/photos/${ID_A}`]: async (init) => {
      await held.promise;
      return jsonResponse({ categories: JSON.parse(init.body).categories });
    },
    [`PUT /api/admin/photos/${ID_C}`]: (init) => jsonResponse({ categories: JSON.parse(init.body).categories }),
  });
  filterByTag("nature");
  el("tag-bar").dispatch("click", { target: actionBtn("select-all") });
  addTagChip("sunset");
  el("tag-bar").dispatch("click", { target: actionBtn("stamp-selected") });
  await flush();
  assert.equal(calls("PUT", `/api/admin/photos/${ID_A}`).length, 1);

  // WHEN the filter is cleared, #water is set and the held PUT resolves
  clearFilter();
  filterByTag("water");
  held.resolve();
  await settle();

  // THEN both A and C were written
  assert.equal(calls("PUT", `/api/admin/photos/${ID_A}`).length, 1);
  assert.equal(calls("PUT", `/api/admin/photos/${ID_C}`).length, 1);
});

test("admin-scope-wiring #7: Select untagged selects untagged photos and goes away with a filter that hides them", async () => {
  // GIVEN A untagged and B tagged nature, no filter
  const server = makeServer({ photos: [photo(ID_A), tagged(ID_B, ["nature"])], tags: NATURE_WATER(1) });
  await bootSignedIn(server);
  assert.ok(barHtml().includes(SELECT_UNTAGGED));

  // WHEN Select untagged is clicked
  el("tag-bar").dispatch("click", { target: actionBtn("select-untagged") });

  // THEN A is selected and the bar counts one
  assert.ok(isCardSelected(ID_A));
  assert.ok(barHtml().includes("1 photo selected"));

  // WHEN filter #nature is set
  filterByTag("nature");

  // THEN the button is gone, A is no longer shown or selected and the bar is idle
  assert.ok(!barHtml().includes(SELECT_UNTAGGED));
  assert.equal(hasCard(ID_A), false);
  assert.ok(barHtml().includes(`<span class="tag-bar-count">${IDLE_TEXT}</span>`));
});

test("admin-scope-wiring #8: a finished stamp removes Select untagged while the next queued stamp is still pending", async () => {
  // GIVEN A untagged and B tagged water, sunset armed, A's click-stamp PUT held and B's click-stamp queued
  const server = makeServer({ photos: [photo(ID_A), tagged(ID_B, ["water"])], tags: NATURE_WATER(0) });
  const heldA = deferred();
  const heldB = deferred();
  await bootSignedIn(server, {
    [`PUT /api/admin/photos/${ID_A}`]: async (init) => {
      await heldA.promise;
      return jsonResponse({ categories: JSON.parse(init.body).categories });
    },
    [`PUT /api/admin/photos/${ID_B}`]: async (init) => {
      await heldB.promise;
      return jsonResponse({ categories: JSON.parse(init.body).categories });
    },
  });
  addTagChip("sunset");
  clickCard(ID_A);
  await flush();
  clickCard(ID_B);
  await flush();
  assert.equal(calls("PUT", `/api/admin/photos/${ID_A}`).length, 1);
  assert.ok(barHtml().includes(SELECT_UNTAGGED));

  // WHEN A's PUT resolves
  heldA.resolve();
  await flush();

  // THEN the button is gone while B's PUT is sent but unresolved
  assert.ok(!barHtml().includes(SELECT_UNTAGGED));
  assert.equal(calls("PUT", `/api/admin/photos/${ID_B}`).length, 1);

  // cleanup: let B finish
  heldB.resolve();
  await settle();
});

test("admin-stamp-stale-tags #1: filter on #X, unstamp the only photo, its card leaves the grid and the empty note shows", async () => {
  // GIVEN ID_1 stored under Nature (the API's effective tags carry it too) and the grid filtered on #Nature
  const server = makeServer({
    photos: [photo(ID_1, { categories: ["Nature"], tags: ["Nature"] })],
    tags: [{ name: "Nature", count: 1 }],
  });
  await bootSignedIn(server, {
    [`PUT /api/admin/photos/${ID_1}`]: () => jsonResponse({ categories: [], tags: [] }),
  });
  selectTag("Nature");
  clickTagsMenu("filter-tag");
  clickTagsMenu("clear-armed");
  assert.equal(photoCards(el("photos-grid").innerHTML).length, 1);

  // WHEN the Nature tile tag is removed from ID_1 and the dashboard settles
  el("photos-grid").dispatch("click", { target: tileTagDel(ID_1, "Nature") });
  await settle();

  // THEN the card is gone from the filtered grid and the empty note names the tag
  assert.equal(photoCards(el("photos-grid").innerHTML).length, 0);
  assert.match(el("photos-grid").innerHTML, /No photos tagged #Nature\./);
});

test("admin-stamp-stale-tags #2: filter on #X, remove the tile tag while a hashtag keeps it, the card stays in the filtered grid", async () => {
  // GIVEN ID_1 stored under Nature and its description also says #Nature, so the API's effective tags keep Nature
  const server = makeServer({
    photos: [photo(ID_1, { categories: ["Nature"], tags: ["Nature"], description: "Pine #Nature" })],
    tags: [{ name: "Nature", count: 1 }],
  });
  await bootSignedIn(server, {
    [`PUT /api/admin/photos/${ID_1}`]: () => jsonResponse({ categories: [], tags: ["Nature"] }),
  });
  selectTag("Nature");
  clickTagsMenu("filter-tag");
  clickTagsMenu("clear-armed");
  assert.equal(photoCards(el("photos-grid").innerHTML).length, 1);

  // WHEN the Nature tile tag is removed from ID_1 and the dashboard settles
  el("photos-grid").dispatch("click", { target: tileTagDel(ID_1, "Nature") });
  await settle();

  // THEN the card stays in the filtered grid and no empty note shows
  assert.equal(photoCards(el("photos-grid").innerHTML).length, 1);
  assert.doesNotMatch(el("photos-grid").innerHTML, /No photos tagged #Nature\./);
});

// ---------------------------------------------------------------------------
// admin-ig-select-keep: the selection model wired into the Instagram archive modal
// ---------------------------------------------------------------------------
const IG_ID = "0123456789abcdef0123456789abcdef";
const IG_ID_Y = "fedcba9876543210fedcba9876543210";
// Spec labels as media ids (cleanPost needs 6 to 25 digits).
const M = { A: "1000001", B: "1000002", C: "1000003", H: "1000004", I: "1000005", S: "1000006", R: "1000007", E: "1000008",
  H1: "1000009", H2: "1000010", P1: "1000011", P2: "1000012", P4: "1000013", P5: "1000014" };
const igMediaId = (n) => String(2000000 + n);
const igArchiveRow = (id = IG_ID, name = "Instagram 2025") => ({ id, name, zipCount: 1, postCount: 3, indexedAt: 1700000000 });
const igPost = (mediaId, state = "new", available = true) => ({
  mediaId, state, available, caption: "", takenAt: null, latitude: null, longitude: null,
});
const igPostsOf = (ids) => ids.map((id) => igPost(id));
const igPageUrl = (status = "all", q = "", offset = 0, id = IG_ID) =>
  `GET /api/admin/archives/${id}?status=${status}&q=${q}&offset=${offset}&limit=200`;
const igPage = (posts, { offset = 0, total = posts.length } = {}) =>
  jsonResponse({ archive: { ...igArchiveRow(), counts: { new: 0, imported: 0, skipped: 0, removed: 0, unavailable: 0 } }, posts, offset, total });
const igBody = (c) => JSON.parse(c.init.body);
const igImportCalls = () => calls("POST", `/api/admin/archives/${IG_ID}/import`);
const igStateCalls = () => calls("POST", `/api/admin/archives/${IG_ID}/state`);
const igBanner = () => unescapeHtml(el("ig-banner").innerHTML);
const igCount = () => el("ig-selected-count").textContent;
const igCards = () => el("ig-grid").querySelectorAll(".photo-card");
const igSelectedCards = () => igCards().filter((c) => c.selected).map((c) => c.dataset.id);
const igSorted = (ids) => [...ids].sort();

// Boots signed in with archive X (and Y when asked) listed, then opens X through its [data-action=ig-open] control.
async function openIg(pageRoutes, extra = {}, { withY = false } = {}) {
  const archives = withY ? [igArchiveRow(), igArchiveRow(IG_ID_Y, "Instagram 2024")] : [igArchiveRow()];
  await bootSignedIn(makeServer(), { "GET /api/admin/archives": () => jsonResponse({ archives }), ...pageRoutes, ...extra });
  await openIgArchive(IG_ID);
}

async function openIgArchive(id) {
  el("ig-section").dispatch("click", { target: mustFind(el("ig-archives-list").innerHTML, "ig-open", id) });
  await settle();
}

// A click target inside the card's .photo-select, as the grid delegate resolves it.
function igCardTarget(mediaId) {
  const card = igCards().find((c) => c.dataset.id === mediaId);
  assert.ok(card, `a card for media ${mediaId} is rendered`);
  const cardEl = { dataset: { id: card.dataset.id, index: card.dataset.index } };
  return { closest: (sel) => (sel === ".photo-select" ? { closest: (s) => (s === ".photo-card" ? cardEl : null) } : null) };
}

function igClickCard(mediaId, { shiftKey = false } = {}) {
  el("ig-grid").dispatch("click", { target: igCardTarget(mediaId), shiftKey });
}

async function igSetFilter(status) {
  el("ig-status-filter").value = status;
  el("ig-status-filter").dispatch("change");
  await settle();
}

const igClickImport = async () => {
  el("ig-archive-modal").dispatch("click", { target: controlFromTag("button", { "data-action": "ig-import" }) });
  await settle();
};

async function igClick(id) {
  el(id).dispatch("click");
  await settle();
}

// An import route that answers every requested id with status(id) -> {status, reason?}.
const igImportRoute = (status = () => ({ status: "imported" })) => ({
  [`POST /api/admin/archives/${IG_ID}/import`]: (init) =>
    jsonResponse({ results: JSON.parse(init.body).mediaIds.map((mediaId) => ({ mediaId, ...status(mediaId) })) }),
});

const igStateRoute = (answer) => ({
  [`POST /api/admin/archives/${IG_ID}/state`]: (init) => answer(JSON.parse(init.body)),
});

test("admin-ig-select-keep #2: Select new loaded selects only the new, available post, sends nothing and shows no banner", async () => {
  // GIVEN archive X open with A (new, available), B (new, unavailable), C (skipped, available) and nothing selected
  await openIg({ [igPageUrl()]: () => igPage([igPost(M.A), igPost(M.B, "new", false), igPost(M.C, "skipped")]) });
  const before = env.calls.length;
  // WHEN the owner clicks #ig-select-new
  el("ig-select-new").dispatch("click");
  await settle();
  // THEN one post is selected: A
  assert.equal(igCount(), "1 selected");
  assert.deepEqual(igSelectedCards(), [M.A]);
  // AND no request was sent and the banner stays hidden
  assert.equal(env.calls.length, before);
  assert.equal(el("ig-banner").hidden, true);
});

test("admin-ig-select-keep #3: Select new loaded keeps a selected skipped post and adds the new one", async () => {
  // GIVEN the same loaded posts with C selected by a click on its .photo-select
  await openIg({ [igPageUrl()]: () => igPage([igPost(M.A), igPost(M.B, "new", false), igPost(M.C, "skipped")]) });
  igClickCard(M.C);
  assert.equal(igCount(), "1 selected");
  // WHEN the owner clicks #ig-select-new
  el("ig-select-new").dispatch("click");
  // THEN C and A are selected
  assert.equal(igCount(), "2 selected");
  assert.deepEqual(igSorted(igSelectedCards()), igSorted([M.A, M.C]));
});

test("admin-ig-select-keep #4: Clear empties the selection including hidden posts, then shift-click is a plain toggle", async () => {
  // GIVEN A, B, C, H loaded under All with A and H selected, then filter New reloading A, B and C
  await openIg({
    [igPageUrl()]: () => igPage(igPostsOf([M.A, M.B, M.C, M.H])),
    [igPageUrl("new")]: () => igPage(igPostsOf([M.A, M.B, M.C])),
  });
  igClickCard(M.A);
  igClickCard(M.H);
  await igSetFilter("new");
  assert.equal(igCount(), "2 selected (1 shown)");
  // WHEN the owner clicks #ig-clear-selection
  el("ig-clear-selection").dispatch("click");
  // THEN nothing is selected
  assert.equal(igCount(), "0 selected");
  assert.deepEqual(igSelectedCards(), []);
  // AND a shift-click on C selects only C (the anchor was forgotten)
  igClickCard(M.C, { shiftKey: true });
  assert.equal(igCount(), "1 selected");
  assert.deepEqual(igSelectedCards(), [M.C]);
});

test("admin-ig-select-keep #5: the selection survives a filter change; hidden ids count as not shown", async () => {
  // GIVEN A and B selected under All
  await openIg({
    [igPageUrl()]: () => igPage(igPostsOf([M.A, M.B, M.C])),
    [igPageUrl("skipped")]: () => igPage([igPost(M.C, "skipped")]),
  });
  igClickCard(M.A);
  igClickCard(M.B);
  // WHEN the filter becomes skipped and the reload has neither
  await igSetFilter("skipped");
  // THEN both stay selected, none shown
  assert.equal(igCount(), "2 selected (0 shown)");
  // AND back under All the rendered cards of A and B carry the selection
  await igSetFilter("all");
  assert.deepEqual(igSorted(igSelectedCards()), igSorted([M.A, M.B]));
  assert.equal(igCount(), "2 selected");
});

test("admin-ig-select-keep #6: the selection survives a debounced search reload", async () => {
  // GIVEN A selected
  await openIg({
    [igPageUrl()]: () => igPage(igPostsOf([M.A, M.B])),
    [igPageUrl("all", "alps")]: () => igPage(igPostsOf([M.B])),
  });
  igClickCard(M.A);
  // WHEN "alps" is typed and the debounced reload returns a page without A
  el("ig-search").value = "alps";
  el("ig-search").dispatch("input");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 400));
  await settle();
  assert.equal(calls("GET", igPageUrl("all", "alps").slice(4)).length, 1);
  // THEN A stays selected, hidden
  assert.equal(igCount(), "1 selected (0 shown)");
});

test("admin-ig-select-keep #7: the selection survives Load more and the re-index reload", async () => {
  // GIVEN A selected on the first page of a 201-post archive
  const first = Array.from({ length: 200 }, (_, i) => igPost(i === 0 ? M.A : igMediaId(i)));
  await openIg({
    [igPageUrl()]: () => igPage(first, { total: 201 }),
    [igPageUrl("all", "", 200)]: () => igPage([igPost(igMediaId(500))], { offset: 200, total: 201 }),
    [`POST /api/admin/archives/${IG_ID}/index`]: () => jsonResponse({ postCount: 201 }),
  });
  igClickCard(M.A);
  // WHEN Load more appends the second page
  await igClick("ig-more");
  assert.equal(igCards().length, 201);
  // THEN A is still selected
  assert.deepEqual(igSelectedCards(), [M.A]);
  assert.equal(igCount(), "1 selected");
  // WHEN the owner re-indexes and the reload returns A
  el("ig-archive-modal").dispatch("click", { target: controlFromTag("button", { "data-action": "ig-reindex" }) });
  await settle();
  assert.equal(calls("POST", `/api/admin/archives/${IG_ID}/index`).length, 1);
  // THEN A is still selected
  assert.deepEqual(igSelectedCards(), [M.A]);
  assert.equal(igCount(), "1 selected");
});

test("admin-ig-select-keep #8: import sends the hidden id too, in selection order, and names it in the banner", async () => {
  // GIVEN A then H selected under All, then filter New reloading A only
  await openIg(
    { [igPageUrl()]: () => igPage(igPostsOf([M.A, M.H])), [igPageUrl("new")]: () => igPage(igPostsOf([M.A])) },
    igImportRoute(),
  );
  igClickCard(M.A);
  igClickCard(M.H);
  await igSetFilter("new");
  // WHEN the owner clicks Import
  await igClickImport();
  // THEN exactly one request carries both ids in the unchanged body shape
  assert.equal(igImportCalls().length, 1);
  assert.deepEqual(igBody(igImportCalls()[0]), { tags: [], force: false, mediaIds: [M.A, M.H] });
  // AND the banner names the hidden id
  assert.equal(igBanner(), "Included 1 not shown. 2 imported.");
});

test("admin-ig-select-keep #9: import with everything loaded has no 'not shown' prefix", async () => {
  // GIVEN A and B selected, both loaded
  await openIg({ [igPageUrl()]: () => igPage(igPostsOf([M.A, M.B])) }, igImportRoute());
  igClickCard(M.A);
  igClickCard(M.B);
  // WHEN the owner clicks Import
  await igClickImport();
  // THEN the banner is the plain summary
  assert.equal(igBanner(), "2 imported.");
  assert.doesNotMatch(igBanner(), /not shown/);
});

test("admin-ig-select-keep #10: Import, Skip and Unskip with an empty selection send nothing", async () => {
  // GIVEN an open archive with posts and an empty selection
  await openIg({ [igPageUrl()]: () => igPage(igPostsOf([M.A, M.B])) }, { ...igImportRoute(), ...igStateRoute(() => jsonResponse({ updated: [], refused: [] })) });
  // WHEN Import, Skip and Unskip are clicked in turn
  await igClickImport();
  assert.equal(igBanner(), "Select posts to import first.");
  await igClick("ig-skip");
  assert.equal(igBanner(), "Select posts first.");
  await igClick("ig-unskip");
  assert.equal(igBanner(), "Select posts first.");
  // THEN no import or state request was sent
  assert.equal(igImportCalls().length, 0);
  assert.equal(igStateCalls().length, 0);
});

test("admin-ig-select-keep #11: 23 selected posts import in chunks of 10, 10 and 3 in loaded order", async () => {
  // GIVEN 23 loaded new, available posts all selected with Select new loaded
  const ids = Array.from({ length: 23 }, (_, i) => igMediaId(i));
  await openIg({ [igPageUrl()]: () => igPage(igPostsOf(ids)) }, igImportRoute());
  el("ig-select-new").dispatch("click");
  assert.equal(igCount(), "23 selected");
  // WHEN the owner clicks Import
  await igClickImport();
  // THEN three requests carry 10, 10 and 3 ids in the loaded order
  const bodies = igImportCalls().map(igBody);
  assert.deepEqual(bodies.map((b) => b.mediaIds.length), [10, 10, 3]);
  assert.deepEqual(bodies.flatMap((b) => b.mediaIds), ids);
  for (const b of bodies) assert.deepEqual(Object.keys(b), ["tags", "force", "mediaIds"]);
  assert.deepEqual(bodies.map((b) => ({ tags: b.tags, force: b.force })), Array(3).fill({ tags: [], force: false }));
});

test("admin-ig-select-keep #12: Skip sends the hidden id, drops only the updated one, and keeps the refused hidden id", async () => {
  // GIVEN A then I selected under All, then filter skipped returning A only
  await openIg(
    { [igPageUrl()]: () => igPage(igPostsOf([M.A, M.I])), [igPageUrl("skipped")]: () => igPage(igPostsOf([M.A])) },
    igStateRoute(() => jsonResponse({ updated: [M.A], refused: [{ mediaId: M.I, reason: "already imported" }] })),
  );
  igClickCard(M.A);
  igClickCard(M.I);
  await igSetFilter("skipped");
  // WHEN the owner clicks Skip
  await igClick("ig-skip");
  // THEN one state request carries both ids
  assert.equal(igStateCalls().length, 1);
  assert.deepEqual(igBody(igStateCalls()[0]), { mediaIds: [M.A, M.I], state: "skipped" });
  // AND the banner names the hidden id
  assert.equal(igBanner(), "Included 1 not shown. 1 updated · 1 refused (already imported).");
  // AND after the reload only the refused, hidden id is still selected
  assert.equal(igCount(), "1 selected (0 shown)");
  assert.ok(!igSelectedCards().includes(M.A));
});

test("admin-ig-select-keep #13: after an import only imported and already leave the selection", async () => {
  // GIVEN A, B, S, R and E selected and loaded; E answers 'deadline' twice
  const status = {
    [M.A]: { status: "imported" },
    [M.B]: { status: "already" },
    [M.S]: { status: "skipped" },
    [M.R]: { status: "removed" },
    [M.E]: { status: "error", reason: "deadline" },
  };
  const ids = [M.A, M.B, M.S, M.R, M.E];
  await openIg({ [igPageUrl()]: () => igPage(igPostsOf(ids)) }, igImportRoute((id) => status[id]));
  for (const id of ids) igClickCard(id);
  // WHEN the owner clicks Import
  await igClickImport();
  // THEN S, R and E stay selected after the reload
  assert.equal(igCount(), "3 selected");
  assert.deepEqual(igSorted(igSelectedCards()), igSorted([M.S, M.R, M.E]));
});

test("admin-ig-select-keep #14: Unskip names the hidden ids and sends them with the loaded one", async () => {
  // GIVEN A, H1 and H2 selected under All, H1 and H2 not loaded after filter New
  await openIg(
    { [igPageUrl()]: () => igPage(igPostsOf([M.A, M.H1, M.H2])), [igPageUrl("new")]: () => igPage(igPostsOf([M.A])) },
    igStateRoute((b) => jsonResponse({ updated: b.mediaIds, refused: [] })),
  );
  for (const id of [M.A, M.H1, M.H2]) igClickCard(id);
  await igSetFilter("new");
  // WHEN the owner clicks Unskip
  await igClick("ig-unskip");
  // THEN the body and the banner carry all three ids
  assert.deepEqual(igBody(igStateCalls()[0]), { mediaIds: [M.A, M.H1, M.H2], state: "new" });
  assert.ok(igBanner().startsWith("Included 2 not shown. "), igBanner());
  assert.ok(igBanner().endsWith("3 updated."), igBanner());
});

test("admin-ig-select-keep #15: a stopped import keeps the ids of the failed chunk selected", async () => {
  // GIVEN 15 loaded posts selected; the first import request imports its 10, the second answers HTTP 400
  const ids = Array.from({ length: 15 }, (_, i) => igMediaId(i));
  await openIg({ [igPageUrl()]: () => igPage(igPostsOf(ids)) }, {
    [`POST /api/admin/archives/${IG_ID}/import`]: (init) =>
      igImportCalls().length === 1
        ? jsonResponse({ results: JSON.parse(init.body).mediaIds.map((mediaId) => ({ mediaId, status: "imported" })) })
        : jsonResponse({ error: "bad request" }, 400, "Bad Request"),
  });
  el("ig-select-new").dispatch("click");
  // WHEN the owner clicks Import
  await igClickImport();
  // THEN the banner reports the stop and the 10 imported
  assert.ok(igBanner().startsWith("Import stopped: "), igBanner());
  assert.match(igBanner(), /10 imported/);
  // AND exactly the 5 ids of the second request remain selected
  const second = igBody(igImportCalls()[1]).mediaIds;
  assert.equal(second.length, 5);
  assert.equal(igCount(), "5 selected");
  assert.deepEqual(igSorted(igSelectedCards()), igSorted(second));
});

test("admin-ig-select-keep #16: a stopped Skip keeps the ids of the failed chunk selected", async () => {
  // GIVEN 12 loaded posts selected; the first state request updates its 10, the second answers HTTP 500
  const ids = Array.from({ length: 12 }, (_, i) => igMediaId(i));
  await openIg({ [igPageUrl()]: () => igPage(igPostsOf(ids)) }, igStateRoute((b) =>
    igStateCalls().length === 1 ? jsonResponse({ updated: b.mediaIds, refused: [] }) : jsonResponse({ error: "boom" }, 500, "Server Error")));
  el("ig-select-new").dispatch("click");
  // WHEN the owner clicks Skip
  await igClick("ig-skip");
  // THEN two requests of 10 and 2 ids were sent and the banner reports the stop
  assert.deepEqual(igStateCalls().map((c) => igBody(c).mediaIds.length), [10, 2]);
  assert.ok(igBanner().startsWith("Update stopped: "), igBanner());
  // AND the 2 ids of the failed request remain selected
  const second = igBody(igStateCalls()[1]).mediaIds;
  assert.equal(igCount(), "2 selected");
  assert.deepEqual(igSorted(igSelectedCards()), igSorted(second));
});

test("admin-ig-select-keep #17: shift-click ranges by the anchor's new position; a vanished anchor makes it a plain toggle", async () => {
  // GIVEN five posts under All, A clicked (the anchor), then filter new listing [P1, P2, A, P4, P5]
  const all = [M.P1, M.P2, M.A, M.P4, M.P5];
  const routes = (listed) => ({
    [igPageUrl()]: () => igPage(igPostsOf([M.A, M.B, M.C, M.P1, M.P2])),
    [igPageUrl("new")]: () => igPage(igPostsOf(listed)),
  });
  await openIg(routes(all));
  igClickCard(M.A);
  await igSetFilter("new");
  // WHEN the owner shift-clicks the post at position 5
  igClickCard(M.P5, { shiftKey: true });
  // THEN positions 3 to 5 are selected
  assert.deepEqual(igSorted(igSelectedCards()), igSorted([M.A, M.P4, M.P5]));
  assert.equal(igCount(), "3 selected");

  // GIVEN, in a fresh run, A clicked and the reload no longer listing A
  await openIg(routes([M.P1, M.P2, M.B, M.P4, M.P5]));
  igClickCard(M.A);
  await igSetFilter("new");
  // WHEN the owner shift-clicks B
  igClickCard(M.B, { shiftKey: true });
  // THEN only B is added
  assert.equal(igCount(), "2 selected (1 shown)");
  assert.deepEqual(igSelectedCards(), [M.B]);
});

test("admin-ig-select-keep #18: closing the modal empties the selection", async () => {
  // GIVEN 5 posts selected in X
  const ids = Array.from({ length: 5 }, (_, i) => igMediaId(i));
  await openIg({ [igPageUrl()]: () => igPage(igPostsOf(ids)) });
  el("ig-select-new").dispatch("click");
  assert.equal(igCount(), "5 selected");
  // WHEN the owner closes the modal and opens X again
  await igClick("ig-close");
  await openIgArchive(IG_ID);
  // THEN nothing is selected
  assert.equal(igCount(), "0 selected");
  assert.deepEqual(igSelectedCards(), []);
});

test("admin-ig-select-keep #18: opening another archive empties the selection", async () => {
  // GIVEN 5 posts selected in X and a second archive Y listed
  const ids = Array.from({ length: 5 }, (_, i) => igMediaId(i));
  await openIg(
    { [igPageUrl()]: () => igPage(igPostsOf(ids)), [igPageUrl("all", "", 0, IG_ID_Y)]: () => igPage(igPostsOf(ids)) },
    {},
    { withY: true },
  );
  el("ig-select-new").dispatch("click");
  assert.equal(igCount(), "5 selected");
  // WHEN the owner opens Y
  await openIgArchive(IG_ID_Y);
  // THEN nothing is selected
  assert.equal(igCount(), "0 selected");
  assert.deepEqual(igSelectedCards(), []);
});

test("admin-ig-select-keep #8: a stopped import with a hidden id still names it in the banner", async () => {
  // GIVEN A then H selected under All, then filter New reloading A only; the import answers HTTP 400
  await openIg(
    { [igPageUrl()]: () => igPage(igPostsOf([M.A, M.H])), [igPageUrl("new")]: () => igPage(igPostsOf([M.A])) },
    { [`POST /api/admin/archives/${IG_ID}/import`]: () => jsonResponse({ error: "bad request" }, 400, "Bad Request") },
  );
  igClickCard(M.A);
  igClickCard(M.H);
  await igSetFilter("new");
  // WHEN the owner clicks Import
  await igClickImport();
  // THEN the stop banner carries the hidden-id prefix, and both ids stay selected
  assert.ok(igBanner().startsWith("Included 1 not shown. Import stopped: "), igBanner());
  assert.equal(igCount(), "2 selected (1 shown)");
});

test("admin-ig-select-keep #8: an import that stops after the first chunk still names the hidden id", async () => {
  // GIVEN 11 selected ids, the last one hidden; the first request imports its 10, the second answers HTTP 400
  const ids = Array.from({ length: 10 }, (_, i) => igMediaId(i));
  await openIg(
    { [igPageUrl()]: () => igPage(igPostsOf([...ids, M.H])), [igPageUrl("new")]: () => igPage(igPostsOf(ids)) },
    {
      [`POST /api/admin/archives/${IG_ID}/import`]: (init) =>
        igImportCalls().length === 1
          ? jsonResponse({ results: JSON.parse(init.body).mediaIds.map((mediaId) => ({ mediaId, status: "imported" })) })
          : jsonResponse({ error: "bad request" }, 400, "Bad Request"),
    },
  );
  for (const id of [...ids, M.H]) igClickCard(id);
  await igSetFilter("new");
  // WHEN the owner clicks Import
  await igClickImport();
  // THEN the partial banner carries the prefix before the stop text and the 10 imported
  assert.ok(igBanner().startsWith("Included 1 not shown. Import stopped: "), igBanner());
  assert.match(igBanner(), /10 imported/);
});

test("admin-ig-select-keep #12: a stopped Skip with a hidden id still names it in the banner", async () => {
  // GIVEN A then H selected under All, then filter skipped reloading A only; the state route answers HTTP 500
  await openIg(
    { [igPageUrl()]: () => igPage(igPostsOf([M.A, M.H])), [igPageUrl("skipped")]: () => igPage(igPostsOf([M.A])) },
    igStateRoute(() => jsonResponse({ error: "boom" }, 500, "Server Error")),
  );
  igClickCard(M.A);
  igClickCard(M.H);
  await igSetFilter("skipped");
  // WHEN the owner clicks Skip
  await igClick("ig-skip");
  // THEN the stop banner carries the hidden-id prefix
  assert.ok(igBanner().startsWith("Included 1 not shown. Update stopped: "), igBanner());
  assert.equal(igCount(), "2 selected (1 shown)");
});

test("admin-ig-select-keep #5: the selection survives a failed reload and a 409 reload", async () => {
  // GIVEN A and B selected under All
  await openIg({
    [igPageUrl()]: () => igPage(igPostsOf([M.A, M.B, M.C])),
    [igPageUrl("skipped")]: () => jsonResponse({ error: "boom" }, 500, "Server Error"),
    [igPageUrl("removed")]: () => jsonResponse({ error: "not indexed" }, 409, "Conflict"),
    [igPageUrl("new")]: () => igPage(igPostsOf([M.A, M.B])),
  });
  igClickCard(M.A);
  igClickCard(M.B);
  // WHEN a reload fails with HTTP 500
  await igSetFilter("skipped");
  // THEN the banner reports it and the selection and the cards stay as they were
  assert.ok(igBanner().startsWith("Failed to load posts: "), igBanner());
  assert.equal(igCount(), "2 selected");
  assert.deepEqual(igSorted(igSelectedCards()), igSorted([M.A, M.B]));
  // WHEN a reload answers 409 (not indexed)
  await igSetFilter("removed");
  // THEN the browse section is hidden (the count sits inside it) and the empty note shows
  assert.equal(el("ig-browse").hidden, true);
  assert.equal(el("ig-empty").hidden, false);
  // AND the selection was kept: a later successful reload shows both ids selected again
  await igSetFilter("new");
  assert.equal(igCount(), "2 selected");
  assert.deepEqual(igSorted(igSelectedCards()), igSorted([M.A, M.B]));
});

// Routes for one zip upload: presign, the S3 post and the complete call.
const IG_ZIP_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const igZipRoutes = ({ duplicate = false } = {}) => ({
  [`POST /api/admin/archives/${IG_ID}/zips`]: () =>
    jsonResponse(duplicate ? { duplicate: true } : { zipId: IG_ZIP_ID, url: S3_URL, fields: { key: "k" } }),
  [`POST ${S3_URL}`]: () => noContent(),
  [`POST /api/admin/archives/${IG_ID}/zips/${IG_ZIP_ID}/complete`]: () => jsonResponse({}),
  [`POST /api/admin/archives/${IG_ID}/index`]: () => jsonResponse({ postCount: 2 }),
});

async function igPickZip() {
  const input = el("ig-zip-input");
  input.files = [new File(["z"], "export.zip", { type: "application/zip" })];
  input.dispatch("change");
  await settle();
}

test("admin-ig-select-keep #7: the selection survives the re-index reload after a zip upload", async () => {
  // GIVEN A and H selected; the reload after the upload no longer lists H
  let listed = [M.A, M.H];
  await openIg({ [igPageUrl()]: () => igPage(igPostsOf(listed)) }, igZipRoutes());
  igClickCard(M.A);
  igClickCard(M.H);
  listed = [M.A, M.B];
  // WHEN the owner picks a zip and the upload, the re-index and the reload finish
  await igPickZip();
  assert.equal(calls("POST", `/api/admin/archives/${IG_ID}/zips/${IG_ZIP_ID}/complete`).length, 1);
  assert.equal(calls("POST", `/api/admin/archives/${IG_ID}/index`).length, 1);
  assert.equal(calls("GET", igPageUrl().slice(4)).length, 2);
  // THEN both stay selected: A on its card, H hidden
  assert.deepEqual(igSelectedCards(), [M.A]);
  assert.equal(igCount(), "2 selected (1 shown)");
});

test("admin-ig-select-keep #7: the selection survives the plain reload after a duplicate zip", async () => {
  // GIVEN A selected; the server reports the zip as a duplicate, so no re-index follows
  await openIg(
    { [igPageUrl()]: () => igPage(igPostsOf([M.A, M.B])), "GET /api/admin/archives": () => jsonResponse({ archives: [igArchiveRow()] }) },
    igZipRoutes({ duplicate: true }),
  );
  igClickCard(M.A);
  // WHEN the owner picks the zip and the reload finishes
  await igPickZip();
  assert.equal(calls("POST", `/api/admin/archives/${IG_ID}/index`).length, 0);
  assert.equal(calls("GET", igPageUrl().slice(4)).length, 2);
  // THEN A is still selected
  assert.deepEqual(igSelectedCards(), [M.A]);
  assert.equal(igCount(), "1 selected");
});

// ---------------------------------------------------------------------------
// Cmd/Ctrl+Enter saves the photo editor (admin-editor-save-shortcut)
// ---------------------------------------------------------------------------
// One keydown on `field` in DOM order: #meta-form capture listeners, then the field's own listeners
// (target phase), then #meta-form bubble listeners; propagation stops after any phase that called
// stopPropagation. `ev.phases` lists the phases that ran, so "the field's own listener never ran" is
// readable as !phases.includes("target").
function pressKey(field, init) {
  const form = el("meta-form");
  const ev = makeEvent("keydown", field, { ...init, phases: [] });
  const run = (phase, listeners) => {
    if (ev.propagationStopped) return;
    ev.phases.push(phase);
    for (const fn of listeners) fn.call(field, ev);
  };
  const formListeners = (capture) =>
    form.registrations.filter((r) => r.type === "keydown" && r.capture === capture).map((r) => r.fn);
  run("capture", formListeners(true));
  run("target", (field.listeners.keydown || []).slice());
  run("bubble", formListeners(false));
  return ev;
}

const META_PUT_URL = `/api/admin/photos/${ID_A}`;
const shortcutPuts = () => calls("PUT", META_PUT_URL);

// Opens the editor for photo A (extra routes on top of PUT answering ok), with the fields a GIVEN may set.
async function openShortcutEditor({ photoExtra = {}, routes = PUT_OK, desc } = {}) {
  await bootSignedIn(makeServer({ photos: [photo(ID_A, photoExtra)], collections: [ALPS] }), routes);
  await openEdit();
  if (desc !== undefined) el("meta-desc").value = desc;
}

const LISBON_SEARCH = { [`GET ${nominatim("Lisbon")}`]: () => jsonResponse([]) };

test("admin-editor-save-shortcut #1: Cmd+Enter in the description saves once, keeps the text and swallows the event", async () => {
  // GIVEN the editor open for photo p1 with description "Sunset at the pier"
  await openShortcutEditor({ desc: "Sunset at the pier" });

  // WHEN Cmd+Enter is pressed in #meta-desc
  const ev = pressKey(el("meta-desc"), { key: "Enter", metaKey: true });
  await settle();

  // THEN exactly one PUT carries the description, the modal closed through the save path and the event was swallowed
  const puts = shortcutPuts();
  assert.equal(puts.length, 1);
  assert.equal(JSON.parse(puts[0].init.body).description, "Sunset at the pier");
  assert.equal(el("meta-modal").hidden, true);
  assert.equal(el("meta-desc").value, "Sunset at the pier");
  assert.equal(ev.defaultPrevented, true);
  assert.equal(ev.stopPropagationCalls, 1);
  assert.deepEqual(el("meta-form").requestSubmitCalls, [[]]);
});

test("admin-editor-save-shortcut #2: Ctrl+Enter in the collection select saves once", async () => {
  // GIVEN the editor open for photo p1
  await openShortcutEditor();

  // WHEN Ctrl+Enter is pressed in #meta-collection
  pressKey(el("meta-collection"), { key: "Enter", ctrlKey: true });
  await settle();

  // THEN exactly one PUT is sent
  assert.equal(shortcutPuts().length, 1);
});

test("admin-editor-save-shortcut #3: Cmd+Enter on the focused Cancel saves instead of cancelling", async () => {
  // GIVEN the editor open for photo p1
  await openShortcutEditor();

  // WHEN Cmd+Enter is pressed on #meta-cancel
  const ev = pressKey(el("meta-cancel"), { key: "Enter", metaKey: true });
  await settle();

  // THEN one PUT is sent, the default (Cancel's activation) was prevented, and the save path closed the modal and reloaded
  assert.equal(shortcutPuts().length, 1);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(el("meta-modal").hidden, true);
  assertRefreshedAfterPut();
});

test("admin-editor-save-shortcut #4: Ctrl+Enter in the latitude field saves once and prevents the default", async () => {
  // GIVEN the editor open for photo p1
  await openShortcutEditor();

  // WHEN Ctrl+Enter is pressed in #meta-lat
  const ev = pressKey(el("meta-lat"), { key: "Enter", ctrlKey: true });
  await settle();

  // THEN exactly one PUT is sent and the event's default was prevented
  assert.equal(shortcutPuts().length, 1);
  assert.equal(ev.defaultPrevented, true);
});

test("admin-editor-save-shortcut #5: Cmd+Enter in the location search saves and runs no place search", async () => {
  // GIVEN the editor open for photo p1 with "Lisbon" typed into the location search
  await openShortcutEditor({ routes: { ...PUT_OK, ...LISBON_SEARCH } });
  el("meta-location-search").value = "Lisbon";

  // WHEN Cmd+Enter is pressed in #meta-location-search
  const ev = pressKey(el("meta-location-search"), { key: "Enter", metaKey: true });
  await settle();

  // THEN one PUT is sent, propagation stopped once and no Nominatim request went out
  assert.equal(shortcutPuts().length, 1);
  assert.equal(ev.stopPropagationCalls, 1);
  assert.equal(nominatimCalls().length, 0);
});

test("admin-editor-save-shortcut #6: Shift and Alt held with Cmd+Enter still save once", async () => {
  // GIVEN the editor open for photo p1
  await openShortcutEditor();

  // WHEN Cmd+Shift+Alt+Enter is pressed in #meta-desc
  pressKey(el("meta-desc"), { key: "Enter", metaKey: true, shiftKey: true, altKey: true });
  await settle();

  // THEN exactly one PUT is sent
  assert.equal(shortcutPuts().length, 1);
});

test("admin-editor-save-shortcut #7: Cmd+Enter in the tag input saves the pending tag and skips the input's own Enter handler", async () => {
  // GIVEN the editor open for photo p1 with chip beach and "sunset" typed into the tag input
  await openShortcutEditor({ photoExtra: { categories: ["beach"], tags: ["beach"] } });
  el("meta-tag-input").value = "sunset";

  // WHEN Cmd+Enter is pressed in #meta-tag-input
  const ev = pressKey(el("meta-tag-input"), { key: "Enter", metaKey: true });
  await settle();

  // THEN one PUT carries both tags, the input is empty, and the event never reached the input's own listener
  const puts = shortcutPuts();
  assert.equal(puts.length, 1);
  assert.deepEqual(JSON.parse(puts[0].init.body).categories, ["beach", "sunset"]);
  assert.equal(el("meta-tag-input").value, "");
  assert.equal(ev.stopPropagationCalls, 1);
  assert.equal(ev.phases.includes("target"), false);
});

test("admin-editor-save-shortcut #8: Ctrl+Enter with a pending #dusk tag and no chips saves categories [dusk]", async () => {
  // GIVEN the editor open for photo p1 with no chips and "#dusk" typed into the tag input
  await openShortcutEditor();
  el("meta-tag-input").value = "#dusk";

  // WHEN Ctrl+Enter is pressed in #meta-tag-input
  pressKey(el("meta-tag-input"), { key: "Enter", ctrlKey: true });
  await settle();

  // THEN one PUT carries categories ["dusk"]
  const puts = shortcutPuts();
  assert.equal(puts.length, 1);
  assert.deepEqual(JSON.parse(puts[0].init.body).categories, ["dusk"]);
});

test("admin-editor-save-shortcut #9: Cmd+Enter while a save is in flight sends nothing more", async () => {
  // GIVEN a save in flight: submit dispatched, the PUT pending, Save disabled and reading "Saving…"
  const pending = deferred();
  await openShortcutEditor({ routes: { [`PUT ${META_PUT_URL}`]: () => pending.promise } });
  el("meta-form").dispatch("submit");
  await flush();
  assert.equal(el("meta-save").disabled, true);
  assert.equal(el("meta-save").textContent, "Saving\u2026");

  // WHEN Cmd+Enter is pressed in #meta-desc
  pressKey(el("meta-desc"), { key: "Enter", metaKey: true });
  await flush();

  // THEN still exactly one PUT in total
  assert.equal(shortcutPuts().length, 1);
  pending.resolve(jsonResponse({ ok: true }));
  await settle();
});

test("admin-editor-save-shortcut #10: a failed shortcut save keeps the editor open with the button path's banner", async () => {
  // GIVEN the editor open for photo p1 and the API answering the PUT with 500
  await openShortcutEditor({ routes: { [`PUT ${META_PUT_URL}`]: () => jsonResponse({ error: "boom" }, 500, "Internal Server Error") } });

  // WHEN Cmd+Enter is pressed in #meta-desc
  pressKey(el("meta-desc"), { key: "Enter", metaKey: true });
  await settle();

  // THEN one PUT was sent, the modal stays visible and the banner starts with the save-failure prefix
  assert.equal(shortcutPuts().length, 1);
  assert.equal(el("meta-modal").hidden, false);
  assert.match(el("meta-error").innerHTML, /^Failed to save metadata: /);
});

test("admin-editor-save-shortcut #11: Cmd+Enter on the document with the editor closed sends no PUT", async () => {
  // GIVEN the dashboard loaded and #meta-modal hidden
  await bootSignedIn(makeServer({ photos: [photo(ID_A)], collections: [ALPS] }), PUT_OK);
  assert.equal(el("meta-modal").hidden, true);

  // WHEN Cmd+Enter is dispatched on the document
  document.dispatch("keydown", { key: "Enter", metaKey: true });
  await settle();

  // THEN no PUT /api/admin/photos/* was sent
  assert.equal(photoPuts().length, 0);
});

test("admin-editor-save-shortcut #12: plain and Shift+Enter in the description save nothing and are left untouched", async () => {
  // GIVEN the editor open for photo p1 with description "line one"
  await openShortcutEditor({ desc: "line one" });

  // WHEN Enter and, separately, Shift+Enter are pressed in #meta-desc
  const plain = pressKey(el("meta-desc"), { key: "Enter" });
  const shifted = pressKey(el("meta-desc"), { key: "Enter", shiftKey: true });
  await settle();

  // THEN no PUT is sent, neither event was prevented or stopped, and the modal stays visible
  assert.equal(photoPuts().length, 0);
  for (const ev of [plain, shifted]) {
    assert.equal(ev.defaultPrevented, false);
    assert.equal(ev.stopPropagationCalls, 0);
  }
  assert.equal(el("meta-modal").hidden, false);
});

test("admin-editor-save-shortcut #13: plain Enter in the tag input still adds the chip and saves nothing", async () => {
  // GIVEN the editor open for photo p1 with "sunset" typed into the tag input
  await openShortcutEditor();
  el("meta-tag-input").value = "sunset";

  // WHEN Enter is pressed in #meta-tag-input
  const ev = pressKey(el("meta-tag-input"), { key: "Enter" });
  await settle();

  // THEN a sunset chip was added, the input is empty, nothing was stopped and no PUT was sent
  assert.deepEqual(chipLabels(), ["sunset"]);
  assert.equal(el("meta-tag-input").value, "");
  assert.equal(ev.stopPropagationCalls, 0);
  assert.equal(photoPuts().length, 0);
});

test("admin-editor-save-shortcut #14: plain Enter in the location search still searches once and saves nothing", async () => {
  // GIVEN the editor open for photo p1 with "Lisbon" typed and the Lisbon search answering []
  await openShortcutEditor({ routes: { ...PUT_OK, ...LISBON_SEARCH } });
  el("meta-location-search").value = "Lisbon";

  // WHEN Enter is pressed in #meta-location-search
  const ev = pressKey(el("meta-location-search"), { key: "Enter" });
  await settle();

  // THEN exactly one Lisbon place search went out, nothing was stopped and no PUT was sent
  assert.equal(nominatimCalls().length, 1);
  assert.equal(nominatimCalls()[0].url, nominatim("Lisbon"));
  assert.equal(ev.stopPropagationCalls, 0);
  assert.equal(photoPuts().length, 0);
});

test("admin-editor-save-shortcut #15: Cmd+S passes through untouched and saves nothing", async () => {
  // GIVEN the editor open for photo p1
  await openShortcutEditor();

  // WHEN Cmd+S is pressed in #meta-desc
  const ev = pressKey(el("meta-desc"), { key: "s", metaKey: true });
  await settle();

  // THEN no PUT is sent and the event was neither prevented nor stopped
  assert.equal(photoPuts().length, 0);
  assert.equal(ev.defaultPrevented, false);
  assert.equal(ev.stopPropagationCalls, 0);
});

test("admin-editor-save-shortcut #16: the form's one keydown listener is capture-phase, so Ctrl+Enter in the location search saves without a search", async () => {
  // GIVEN admin.js loaded and the editor open for photo p1 with "Lisbon" typed into the location search
  await openShortcutEditor({ routes: { ...PUT_OK, ...LISBON_SEARCH } });
  el("meta-location-search").value = "Lisbon";

  // WHEN the form's keydown registrations are inspected and Ctrl+Enter is pressed in #meta-location-search
  const keydowns = el("meta-form").registrations.filter((r) => r.type === "keydown");
  pressKey(el("meta-location-search"), { key: "Enter", ctrlKey: true });
  await settle();

  // THEN exactly one keydown listener is on #meta-form and it is capture-phase; one PUT went out and no place search
  assert.equal(keydowns.filter((r) => r.capture).length, 1);
  assert.equal(keydowns.filter((r) => !r.capture).length, 0);
  assert.equal(shortcutPuts().length, 1);
  assert.equal(nominatimCalls().length, 0);
});

// ---------------------------------------------------------------------------
// Bulk location from the tag bar (admin-bulk-location #1-#11): real tag bar, bulk form, picker and modal
// ---------------------------------------------------------------------------
const PUT_URL = (id) => `/api/admin/photos/${id}`;
const LOCATION_BODY = '{"latitude":46.6242,"longitude":8.0414}';
const LOCATION_PAIR = { latitude: 46.6242, longitude: 8.0414 };
const GRINDELWALD = { name: "Grindelwald", lat: 46.6242, lng: 8.0414 };
const barText = () => /<span class="tag-bar-count">(.*?)<\/span>/.exec(el("tag-bar").innerHTML)?.[1];
const barBusy = () => el("tag-bar").className.includes("busy");
const noAlerts = () => assert.deepEqual(env.alertCalls, []);

// Boots signed in with every `setTimeout(fn, 4000)` (the pending poll) captured in env.pollTicks instead of armed.
async function bootCapturingPoll(server, extra = {}) {
  installFakes({ signedIn: true, routes: { ...server.routes, ...extra } });
  const wrapped = globalThis.setTimeout;
  env.pollTicks = [];
  setGlobal("setTimeout", (fn, ms, ...args) => {
    if (ms !== 4000) return wrapped(fn, ms, ...args);
    const handle = { poll: true, unref() {} };
    env.pollTicks.push({ handle, fn: () => fn(...args) });
    return handle;
  });
  const mod = await boot();
  await mod.ready;
  return mod;
}

// A PUT route per id that records its call and answers only when the test resolves the returned deferred.
function heldPuts(ids, answer = () => jsonResponse({ ok: true })) {
  const held = Object.fromEntries(ids.map((id) => [id, deferred()]));
  const routes = Object.fromEntries(ids.map((id) => [`PUT ${PUT_URL(id)}`, () => held[id].promise]));
  return { held, routes, answer };
}

const setLocationButton = () => mustFind(el("tag-bar").innerHTML, "set-location");
const clickSetLocation = () => el("tag-bar").dispatch("click", { target: setLocationButton() });
const clickSetLocationWhileBusy = () => el("tag-bar").dispatch("click", { target: actionBtn("set-location") });

async function openBulkForm(ids, { recents } = {}) {
  for (const id of ids) clickSelect(id);
  if (recents !== undefined) env.local.setItem(RECENTS_KEY, recents);
  clickSetLocation();
  await flush();
}

function fillBulk(lat, lng, search = "") {
  el("bulk-lat").value = lat;
  el("bulk-lng").value = lng;
  el("bulk-location-search").value = search;
}

const submitBulk = async () => {
  el("bulk-location-form").dispatch("submit");
  await flush();
};

const readyPhotos = (...ids) => ids.map((id) => photo(id));
const putsTo = (id) => calls("PUT", PUT_URL(id));

test("admin-bulk-location #1: the bar's Set location (3) opens #bulk-location titled for 3 photos with focus in the search box", async () => {
  // GIVEN the signed-in dashboard with ready p1-p3 loaded and all three selected
  await bootSignedIn(makeServer({ photos: readyPhotos(ID_1, ID_2, ID_3) }));
  for (const id of [ID_1, ID_2, ID_3]) clickSelect(id);
  assert.match(el("tag-bar").innerHTML, />Set location \(3\)</);
  assert.equal(el("bulk-location").hidden, true);

  // WHEN the bar's Set location (3) button is clicked
  clickSetLocation();
  await flush();

  // THEN the dialog is shown, titled for 3 photos, with focus in its search box
  assert.equal(el("bulk-location").hidden, false);
  assert.equal(el("bulk-location-title").textContent, "Set location for 3 photos");
  assert.equal(document.activeElement, el("bulk-location-search"));
  assert.equal(el("bulk-location-error").hidden, true);
});

test("admin-bulk-location #2: a valid submit PUTs each selected photo in order, one at a time, with the bearer token and exactly {latitude, longitude}", async () => {
  // GIVEN selected p1, p2, p3 with the form holding '46.624200' / '8.041400' and each PUT held
  const server = makeServer({ photos: readyPhotos(ID_1, ID_2, ID_3) });
  const { held, routes } = heldPuts([ID_1, ID_2, ID_3]);
  await bootSignedIn(server, routes);
  await openBulkForm([ID_1, ID_2, ID_3]);
  fillBulk("46.624200", "8.041400");

  // WHEN the form is submitted and the PUTs are answered one at a time
  await submitBulk();
  assert.equal(putsTo(ID_1).length, 1);
  assert.equal(photoPuts().length, 1, "p2 waits for p1");
  held[ID_1].resolve(jsonResponse({ ok: true }));
  await flush();

  // THEN p2 was sent only after p1 answered, and while p2 is unanswered the bar is busy and the form is closed
  assert.deepEqual(photoPuts().map((c) => c.url), [PUT_URL(ID_1), PUT_URL(ID_2)]);
  assert.equal(barBusy(), true);
  assert.equal(el("bulk-location").hidden, true);
  held[ID_2].resolve(jsonResponse({ ok: true }));
  await flush();
  assert.deepEqual(photoPuts().map((c) => c.url), [PUT_URL(ID_1), PUT_URL(ID_2), PUT_URL(ID_3)]);
  held[ID_3].resolve(jsonResponse({ ok: true }));
  await settle();

  // AND every PUT carried the bearer token and exactly the pair
  assert.equal(photoPuts().length, 3);
  for (const c of photoPuts()) {
    assert.equal(header(c.init, "authorization"), `Bearer ${TOKEN}`);
    assert.equal(c.init.body, LOCATION_BODY);
  }
});

test("admin-bulk-location #3: a completed run keeps the selection, shows the pair in the editor, and records the search text in recents", async () => {
  // GIVEN selected p1-p3, empty recents, 'Grindelwald' in the search box, and every PUT answering 200
  const ok = () => jsonResponse({ ok: true });
  await bootSignedIn(makeServer({ photos: readyPhotos(ID_1, ID_2, ID_3) }), {
    [`PUT ${PUT_URL(ID_1)}`]: ok,
    [`PUT ${PUT_URL(ID_2)}`]: ok,
    [`PUT ${PUT_URL(ID_3)}`]: ok,
  });
  await openBulkForm([ID_1, ID_2, ID_3], { recents: "[]" });
  fillBulk("46.624200", "8.041400", "Grindelwald");

  // WHEN the form is submitted, the run settles and the editor is opened for p3
  await submitBulk();
  await settle();
  await openEdit(ID_3);

  // THEN the bar still counts 3 selected photos, the cards stay selected, and the bar is idle
  assert.equal(barText(), "3 photos selected");
  for (const id of [ID_1, ID_2, ID_3]) assert.ok(cardOpening(id).includes("photo-card selected"));
  assert.equal(barBusy(), false);
  // AND the editor shows the pair, and the recents hold the place
  assert.equal(el("meta-lat").value, "46.6242");
  assert.equal(el("meta-lng").value, "8.0414");
  assert.deepEqual(storedRecents(), [GRINDELWALD]);
  assert.match(el("meta-location-recent").innerHTML, /<button type="button" class="recent-loc-chip"[^>]*>Grindelwald<\/button>/);
  noAlerts();
});

test("admin-bulk-location #4: a recent chip in the bulk form fills only the bulk fields", async () => {
  // GIVEN known values in the editor's and upload form's fields and a stored 'Grindelwald' recent
  await bootSignedIn(makeServer({ photos: readyPhotos(ID_1, ID_2, ID_3) }));
  el("meta-lat").value = "1.5";
  el("meta-lng").value = "2.5";
  el("upload-lat").value = "3.5";
  el("upload-lng").value = "4.5";
  await openBulkForm([ID_1], { recents: JSON.stringify([GRINDELWALD]) });
  assert.match(el("bulk-location-recent").innerHTML, /Grindelwald/);

  // WHEN the bulk form's 'Grindelwald' chip is clicked
  el("bulk-location-recent").dispatch("click", { target: recentChip("Grindelwald", 46.6242, 8.0414) });

  // THEN the bulk fields hold the six-decimal pair and the other pickers' fields are untouched
  assert.equal(el("bulk-lat").value, "46.624200");
  assert.equal(el("bulk-lng").value, "8.041400");
  assert.equal(el("meta-lat").value, "1.5");
  assert.equal(el("meta-lng").value, "2.5");
  assert.equal(el("upload-lat").value, "3.5");
  assert.equal(el("upload-lng").value, "4.5");
});

test("admin-bulk-location #5: a 500 on the third of five PUTs stops the run and reports 2 of 5 in the banner, with no alert", async () => {
  // GIVEN five selected photos without a location and PUTs answering 200, 200, then 500
  const ids = [ID_1, ID_2, ID_3, ID_A, ID_B];
  const ok = () => jsonResponse({ ok: true });
  await bootSignedIn(makeServer({ photos: readyPhotos(...ids) }), {
    [`PUT ${PUT_URL(ID_1)}`]: ok,
    [`PUT ${PUT_URL(ID_2)}`]: ok,
    [`PUT ${PUT_URL(ID_3)}`]: () => jsonResponse({ error: "Internal error" }, 500, "Internal Server Error"),
    [`PUT ${PUT_URL(ID_A)}`]: ok,
    [`PUT ${PUT_URL(ID_B)}`]: ok,
  });
  await openBulkForm(ids);
  fillBulk("46.6242", "8.0414");

  // WHEN the form is submitted and the run settles
  await submitBulk();
  await settle();

  // THEN the run stopped after the third PUT, the bar is idle and the banner counts the written photos
  assert.deepEqual(photoPuts().map((c) => c.url), [ID_1, ID_2, ID_3].map(PUT_URL));
  assert.equal(barBusy(), false);
  assert.equal(el("dashboard-error").hidden, false);
  assert.equal(el("dashboard-error").innerHTML, "Failed to update location: Internal error (2 of 5 photos updated)");
  noAlerts();
});

test("admin-bulk-location #5b: a network failure on the second PUT reaches the banner with its own message and the counts", async () => {
  // GIVEN three selected photos and PUTs answering 200, then a rejected fetch (no response at all)
  const ids = [ID_1, ID_2, ID_3];
  await bootSignedIn(makeServer({ photos: readyPhotos(...ids) }), {
    [`PUT ${PUT_URL(ID_1)}`]: () => jsonResponse({ ok: true }),
    [`PUT ${PUT_URL(ID_2)}`]: () => Promise.reject(new TypeError("Network down")),
    [`PUT ${PUT_URL(ID_3)}`]: () => jsonResponse({ ok: true }),
  });
  await openBulkForm(ids);
  fillBulk("46.6242", "8.0414");

  // WHEN the form is submitted and the run settles
  await submitBulk();
  await settle();

  // THEN the run stopped and the banner carries the original error message, not an empty one
  assert.deepEqual(photoPuts().map((c) => c.url), [ID_1, ID_2].map(PUT_URL));
  assert.equal(barBusy(), false);
  assert.equal(el("dashboard-error").innerHTML, "Failed to update location: Network down (1 of 3 photos updated)");
  noAlerts();
});

test("admin-bulk-location #5c: a 500 whose body has no error string reports the status text with the counts", async () => {
  // GIVEN two selected photos and a first PUT answering 500 with an empty JSON body
  const ids = [ID_1, ID_2];
  await bootSignedIn(makeServer({ photos: readyPhotos(...ids) }), {
    [`PUT ${PUT_URL(ID_1)}`]: () => jsonResponse({}, 500, "Internal Server Error"),
    [`PUT ${PUT_URL(ID_2)}`]: () => jsonResponse({ ok: true }),
  });
  await openBulkForm(ids);
  fillBulk("46.6242", "8.0414");

  // WHEN the form is submitted and the run settles
  await submitBulk();
  await settle();

  // THEN the banner falls back to the fetch error's own "<status> <statusText>" message
  assert.deepEqual(photoPuts().map((c) => c.url), [ID_1].map(PUT_URL));
  assert.equal(el("dashboard-error").innerHTML, "Failed to update location: 500 Internal Server Error (0 of 2 photos updated)");
  noAlerts();
});

test("admin-bulk-location #6: a 401 on the second PUT expires the session and sends no third PUT", async () => {
  // GIVEN three selected photos and PUTs answering 200, then 401
  const ids = [ID_1, ID_2, ID_3];
  await bootSignedIn(makeServer({ photos: readyPhotos(...ids) }), {
    [`PUT ${PUT_URL(ID_1)}`]: () => jsonResponse({ ok: true }),
    [`PUT ${PUT_URL(ID_2)}`]: UNAUTH,
    [`PUT ${PUT_URL(ID_3)}`]: () => jsonResponse({ ok: true }),
  });
  await openBulkForm(ids);
  fillBulk("46.6242", "8.0414");

  // WHEN the form is submitted and the run settles
  await submitBulk();
  await settle();

  // THEN no third PUT went out, the tokens are cleared and the banner asks to sign in again
  assert.deepEqual(photoPuts().map((c) => c.url), [ID_1, ID_2].map(PUT_URL));
  assertSessionExpired();
  noAlerts();
});

test("admin-bulk-location #7: Set location clicked during a run sends no further PUT and opens no form", async () => {
  // GIVEN a run in flight on three selected photos: the bar is busy and p1's PUT is unanswered
  const ids = [ID_1, ID_2, ID_3];
  const { held, routes } = heldPuts(ids);
  await bootSignedIn(makeServer({ photos: readyPhotos(...ids) }), routes);
  await openBulkForm(ids);
  fillBulk("46.6242", "8.0414");
  await submitBulk();
  assert.equal(barBusy(), true);
  assert.equal(photoPuts().length, 1);

  // WHEN Set location is clicked
  clickSetLocationWhileBusy();
  await flush();

  // THEN no PUT was added and the form stays hidden
  assert.equal(photoPuts().length, 1);
  assert.equal(el("bulk-location").hidden, true);
  for (const id of ids) held[id].resolve(jsonResponse({ ok: true }));
  await settle();
});

test("admin-bulk-location #8: a pending-poll reload mid-run keeps the bar busy and the later write lands on the reloaded photo", async () => {
  // GIVEN p2 selected with its PUT held, and a not-ready p9 so the 4 s pending poll runs
  const server = makeServer({ photos: [photo(ID_1), photo(ID_2), photo(ID_3, { ready: false })] });
  const { held, routes } = heldPuts([ID_2]);
  await bootCapturingPoll(server, routes);
  assert.equal(env.pollTicks.length, 1, "the pending poll is armed");
  await openBulkForm([ID_2]);
  fillBulk("46.6242", "8.0414");
  await submitBulk();
  assert.equal(putsTo(ID_2).length, 1);
  const readsBefore = calls("GET", "/api/admin/photos").length;

  // WHEN the poll's reload completes before the PUT answers
  env.pollTicks.shift().fn();
  await flush();
  assert.equal(calls("GET", "/api/admin/photos").length, readsBefore + 1, "the poll reloaded the photos");

  // THEN the bar is still busy after the reload
  assert.equal(barBusy(), true);
  // AND once the PUT answers 200, the editor for p2 shows the pair
  held[ID_2].resolve(jsonResponse({ ok: true }));
  await settle();
  assert.equal(barBusy(), false);
  await openEdit(ID_2);
  assert.equal(el("meta-lat").value, "46.6242");
  assert.equal(el("meta-lng").value, "8.0414");
});

test("admin-bulk-location #9: a dashboard read that predates a bulk write is read again and shows the pair", async () => {
  // GIVEN p1 selected and a dashboard reload whose GET was sent before the write and is held
  const server = makeServer({ photos: [photo(ID_1)] });
  const gate = deferred();
  let gets = 0;
  const bodies = [];
  const mod = await bootSignedIn(server, {
    "GET /api/admin/photos": () => {
      gets += 1;
      const body = { photos: JSON.parse(JSON.stringify(server.photos)) };
      bodies.push(body);
      return gets === 2 ? gate.promise.then(() => jsonResponse(body)) : jsonResponse(body);
    },
    [`PUT ${PUT_URL(ID_1)}`]: () => {
      server.photos = server.photos.map((p) => ({ ...p, ...LOCATION_PAIR }));
      return jsonResponse({ ok: true });
    },
  });
  await openBulkForm([ID_1]);
  fillBulk("46.6242", "8.0414");
  const reload = mod.loadAdminDashboard();
  await flush();
  assert.equal(gets, 2, "the reload's GET is held");

  // WHEN the write answers 200 before the held GET returns, then the GET returns
  await submitBulk();
  assert.equal(putsTo(ID_1).length, 1);
  gate.resolve();
  await reload;
  await settle();

  // THEN the dashboard read again: the held answer lacked the pair, the second carries it
  assert.equal(gets, 3);
  assert.equal(bodies[1].photos[0].latitude, undefined);
  assert.equal(bodies[2].photos[0].latitude, 46.6242);
  assert.equal(bodies[2].photos[0].longitude, 8.0414);
  await openEdit(ID_1);
  assert.equal(el("meta-lat").value, "46.6242");
  assert.equal(el("meta-lng").value, "8.0414");
});

test("admin-bulk-location #10: while the form is open the poll reload and the r, u, n and ? shortcuts are suppressed", async () => {
  // GIVEN the form open with focus on #bulk-location-save and a not-ready photo keeping the poll armed
  const server = makeServer({ photos: [photo(ID_1), photo(ID_2, { ready: false })] });
  await bootCapturingPoll(server);
  await openBulkForm([ID_1]);
  el("bulk-location-save").focus();
  const reads = calls("GET", "/api/admin/photos").length;
  const uploadClicks = el("upload-file-input").clickCalls;

  // WHEN the poll tick fires and the keys r, u, n and ? are pressed on the page
  env.pollTicks.shift().fn();
  await flush();
  for (const key of ["r", "u", "n", "?"]) document.dispatch("keydown", { key, target: el("bulk-location-save") });
  await flush();

  // THEN nothing was reloaded or opened and the form stays shown
  assert.equal(calls("GET", "/api/admin/photos").length, reads);
  assert.equal(el("upload-file-input").clickCalls, uploadClicks);
  assert.equal(el("collection-modal").hidden, true);
  assert.equal(el("admin-help-modal").hidden, true);
  assert.equal(el("bulk-location").hidden, false);
});

test("admin-bulk-location #11: Cancel and Escape close the form without any PUT, keeping the selection and recents", async () => {
  // GIVEN the form open for three selected photos with a valid pair and one stored recent
  const ids = [ID_1, ID_2, ID_3];
  await bootSignedIn(makeServer({ photos: readyPhotos(...ids) }));
  const recents = JSON.stringify([GRINDELWALD]);
  await openBulkForm(ids, { recents });

  for (const close of [() => el("bulk-location-cancel").dispatch("click"), () => escapeKey("bulk-location")]) {
    fillBulk("46.6242", "8.0414", "Zurich");

    // WHEN the form is cancelled, then (second opening) closed with Escape
    close();
    await flush();

    // THEN it is hidden, cleared, nothing was written and the selection and recents are unchanged
    assert.equal(el("bulk-location").hidden, true);
    assert.equal(el("bulk-lat").value, "");
    assert.equal(el("bulk-lng").value, "");
    assert.equal(el("bulk-location-search").value, "");
    assert.equal(photoPuts().length, 0);
    assert.equal(barText(), "3 photos selected");
    assert.equal(env.local.getItem(RECENTS_KEY), recents);
    clickSetLocation();
    await flush();
    assert.equal(el("bulk-location").hidden, false);
  }
});

test("admin-bulk-location #12: signing out while the form is open closes it", async () => {
  // GIVEN the form open for one selected photo
  await bootSignedIn(makeServer({ photos: readyPhotos(ID_1) }));
  await openBulkForm([ID_1]);
  assert.equal(el("bulk-location").hidden, false);

  // WHEN the owner signs out
  el("auth-nav").dispatch("click", { target: controlFromTag("button", { "data-action": "logout" }) });
  await settle();

  // THEN the form is closed and no write was sent
  assert.equal(el("bulk-location").hidden, true);
  assert.equal(photoPuts().length, 0);
});

test("admin-photo-preview #1: ready cards omit the .photo-actions footer and show a top-right Edit shortcut, unready cards keep Edit/Delete, and clicking a ready image opens full-size preview", async () => {
  await bootSignedIn(
    makeServer({
      photos: [
        photo(ID_1, {
          url: "/images/full-1.jpg",
          thumb: "/thumbs/thumb-1.jpg",
          width: 1200,
          height: 2400,
          description: "Tall vertical shot",
        }),
        photo(ID_2, { ready: false, description: "Still processing" }),
      ],
    }),
  );

  const [readyCard, pendingCard] = photoCards(el("photos-grid").innerHTML);
  assert.equal(findControl(readyCard.html, "preview-photo", ID_1), null);
  assert.equal(findControl(readyCard.html, "delete-photo", ID_1), null);
  assert.ok(!readyCard.html.includes("photo-actions"));
  const editIcon = mustFind(readyCard.html, "edit-photo", ID_1);
  assert.ok(readyCard.html.includes('class="photo-edit"'));

  assert.equal(findControl(pendingCard.html, "preview-photo", ID_2), null);
  assert.ok(findControl(pendingCard.html, "edit-photo", ID_2));
  assert.ok(findControl(pendingCard.html, "delete-photo", ID_2));

  // Clicking the top-right Edit icon opens the editor in one click
  el("photos-grid").dispatch("click", { target: editIcon });
  await flush();
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(el("meta-desc").value, "Tall vertical shot");
  el("meta-cancel").dispatch("click");
  await flush();

  const imgTarget = {
    closest: (sel) => {
      if (sel === ".photo-card img") return imgTarget;
      if (sel === ".photo-card") return { dataset: { id: ID_1 } };
      return null;
    },
    focus: () => (document.activeElement = imgTarget),
  };

  el("photos-grid").dispatch("click", { target: imgTarget });
  await flush();

  assert.equal(el("photo-preview-modal").hidden, false);
  assert.equal(el("photo-preview-img").src, "/images/full-1.jpg");
  assert.equal(el("photo-preview-img").alt, "Tall vertical shot");
  assert.equal(el("photo-preview-caption").textContent, "1200×2400 · Tall vertical shot");
  assert.equal(el("photo-preview-caption").hidden, false);
  assert.equal(document.activeElement, el("photo-preview-close"));

  el("photo-preview-close").dispatch("click");
  await flush();

  assert.equal(el("photo-preview-modal").hidden, true);
  assert.equal(el("photo-preview-img").src, "");
  assert.equal(el("photo-preview-caption").hidden, true);
  assert.equal(document.activeElement, imgTarget);
});

test("admin-photo-preview #2: clicking a ready card thumbnail opens preview unless stamp mode is armed", async () => {
  await bootSignedIn(
    makeServer({
      photos: [photo(ID_1, { url: "/images/full-1.jpg", thumb: "/thumbs/thumb-1.jpg", categories: ["street"] })],
      tags: [{ name: "street", count: 1 }],
    }),
  );

  const imgTarget = {
    closest: (sel) => {
      if (sel === ".photo-card img") return imgTarget;
      if (sel === ".photo-card") return { dataset: { id: ID_1 } };
      return null;
    },
    focus: () => (document.activeElement = imgTarget),
  };

  el("photos-grid").dispatch("click", { target: imgTarget });
  await flush();
  assert.equal(el("photo-preview-modal").hidden, false);
  assert.equal(el("photo-preview-img").src, "/images/full-1.jpg");

  // Backdrop click closes the preview
  el("photo-preview-modal").dispatch("click", { target: el("photo-preview-modal") });
  await flush();
  assert.equal(el("photo-preview-modal").hidden, true);

  // Arming a tag in #tag-bar suppresses thumbnail-click preview so clicking stamps instead
  el("tag-bar").dispatch("click", {
    target: { closest: (sel) => (sel === ".tag-chip" ? { dataset: { name: "street" } } : null) },
  });
  await flush();
  el("photos-grid").dispatch("click", { target: imgTarget });
  await flush();
  assert.equal(el("photo-preview-modal").hidden, true);
});

test("admin-photo-preview #3: #meta-modal shows Preview for ready photos, opens preview on top, and Escape closes only the preview", async () => {
  await bootSignedIn(
    makeServer({
      photos: [
        photo(ID_1, { url: "/images/full-1.jpg", thumb: "/thumbs/thumb-1.jpg", description: "Wide pano", width: 2048, height: 600 }),
        photo(ID_2, { ready: false, description: "Pending" }),
      ],
    }),
  );

  // Unready photo hides #meta-preview
  el("photos-grid").dispatch("click", { target: controlFromTag("button", { "data-action": "edit-photo", "data-id": ID_2 }) });
  await flush();
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(el("meta-preview").hidden, true);
  el("meta-cancel").dispatch("click");
  await flush();

  // Ready photo shows #meta-preview and opens full-size preview above #meta-modal
  el("photos-grid").dispatch("click", { target: controlFromTag("button", { "data-action": "edit-photo", "data-id": ID_1 }) });
  await flush();
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(el("meta-preview").hidden, false);

  el("meta-preview").dispatch("click");
  await flush();
  assert.equal(el("photo-preview-modal").hidden, false);
  assert.equal(el("photo-preview-img").src, "/images/full-1.jpg");
  assert.equal(el("meta-modal").hidden, false);

  // Escape on document.body closes ONLY the preview, leaving #meta-modal open and returning focus to #meta-preview
  document.dispatch("keydown", { key: "Escape", target: document.body });
  await flush();
  assert.equal(el("photo-preview-modal").hidden, true);
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(document.activeElement, el("meta-preview"));
});

test("admin-photo-preview #4: signing out while the preview is open closes it", async () => {
  await bootSignedIn(makeServer({ photos: [photo(ID_1, { url: "/images/full-1.jpg" })] }));
  const imgTarget = {
    closest: (sel) => {
      if (sel === ".photo-card img") return imgTarget;
      if (sel === ".photo-card") return { dataset: { id: ID_1 } };
      return null;
    },
    focus: () => (document.activeElement = imgTarget),
  };
  el("photos-grid").dispatch("click", { target: imgTarget });
  await flush();
  assert.equal(el("photo-preview-modal").hidden, false);

  el("auth-nav").dispatch("click", { target: controlFromTag("button", { "data-action": "logout" }) });
  await settle();
  assert.equal(el("photo-preview-modal").hidden, true);
});

test("admin-tweaks #1: selecting photos in #tag-bar exposes Edit (single) and Delete (single/bulk), and double-clicking card info opens Edit", async () => {
  await bootSignedIn(
    makeServer({
      photos: [
        photo(ID_1, { thumb: "/thumbs/1.jpg", url: "/images/1.jpg", description: "First" }),
        photo(ID_2, { thumb: "/thumbs/2.jpg", url: "/images/2.jpg", description: "Second" }),
      ],
    }),
  );

  // Initially neither Edit nor Delete is in #tag-bar
  assert.ok(!el("tag-bar").innerHTML.includes('data-action="edit-selected"'));
  assert.ok(!el("tag-bar").innerHTML.includes('data-action="delete-selected"'));

  // Select 1 photo -> Edit and Delete appear
  const selectTarget = (id) => ({
    closest: (sel) => {
      if (sel === ".photo-select") return {};
      if (sel === ".photo-card") return { dataset: { id } };
      return null;
    },
  });
  el("photos-grid").dispatch("click", { target: selectTarget(ID_1) });
  await flush();
  assert.ok(el("tag-bar").innerHTML.includes('data-action="edit-selected">Edit</button>'));
  assert.ok(el("tag-bar").innerHTML.includes('data-action="delete-selected">Delete</button>'));

  // Clicking Edit in #tag-bar opens #meta-modal for the selected photo
  const editBtn = controlFromTag("button", { "data-action": "edit-selected" });
  el("tag-bar").dispatch("click", { target: editBtn });
  await flush();
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(el("meta-desc").value, "First");
  el("meta-cancel").dispatch("click");
  await flush();

  // Select a second photo -> Edit disappears, Delete becomes Delete (2)
  el("photos-grid").dispatch("click", { target: selectTarget(ID_2) });
  await flush();
  assert.ok(!el("tag-bar").innerHTML.includes('data-action="edit-selected"'));
  assert.ok(el("tag-bar").innerHTML.includes('data-action="delete-selected">Delete (2)</button>'));

  // Double-clicking .photo-info on a ready card opens #meta-modal
  const infoTarget = {
    closest: (sel) => {
      if (sel === ".photo-info") return infoTarget;
      if (sel === ".photo-card") return { dataset: { id: ID_2 } };
      return null;
    },
    focus: () => (document.activeElement = infoTarget),
  };
  el("photos-grid").dispatch("dblclick", { target: infoTarget });
  await flush();
  assert.equal(el("meta-modal").hidden, false);
  assert.equal(el("meta-desc").value, "Second");
  el("meta-cancel").dispatch("click");
  await flush();
});

test("admin-tweaks #2: #meta-modal shows photo thumbnail (clicking opens preview) and resolved city name without calling Nominatim", async () => {
  await bootSignedIn(
    makeServer({
      photos: [
        photo(ID_1, {
          thumb: "/thumbs/zurich.jpg",
          url: "/images/zurich.jpg",
          description: "Lake view",
          latitude: 47.3769,
          longitude: 8.5417,
        }),
        photo(ID_2, { ready: false, description: "Pending" }),
      ],
    }),
  );

  // Ready photo shows thumbnail and Near Zürich, with 0 Nominatim calls
  el("photos-grid").dispatch("click", { target: controlFromTag("button", { "data-action": "edit-photo", "data-id": ID_1 }) });
  await flush();
  assert.equal(el("meta-thumb-wrap").hidden, false);
  assert.equal(el("meta-thumb").src, "/thumbs/zurich.jpg");
  assert.equal(el("meta-location-place").hidden, false);
  assert.equal(el("meta-location-place").textContent, "Near Zürich");
  assert.equal(nominatimCalls().length, 0);

  // Clicking the editor thumbnail opens full-size preview
  el("meta-thumb").dispatch("click");
  await flush();
  assert.equal(el("photo-preview-modal").hidden, false);
  assert.equal(el("photo-preview-img").src, "/images/zurich.jpg");
  el("photo-preview-close").dispatch("click");
  await flush();

  // Closing the editor clears thumbnail and location place
  el("meta-cancel").dispatch("click");
  await flush();
  assert.equal(el("meta-thumb-wrap").hidden, true);
  assert.equal(el("meta-thumb").src, "");
  assert.equal(el("meta-location-place").hidden, true);

  // Unready photo hides thumbnail
  el("photos-grid").dispatch("click", { target: controlFromTag("button", { "data-action": "edit-photo", "data-id": ID_2 }) });
  await flush();
  assert.equal(el("meta-thumb-wrap").hidden, true);
  assert.equal(el("meta-location-place").hidden, true);
  el("meta-cancel").dispatch("click");
  await flush();
});

// ---------------------------------------------------------------------------
// Replace photo: card button and dialog
// ---------------------------------------------------------------------------
const NEW_ID = "c".repeat(64);
const replaceRoutes = (replace) => ({ ...uploadRoutes(), [`POST /api/admin/photos/${ID_A}/replace`]: replace });
const clickReplace = (id = ID_A) =>
  clickGrid(controlFromTag("button", { "data-action": "replace-photo", "data-id": id }));
// Picks `file` in the dialog's input and lets the upload and replace calls settle.
async function pickReplacement(file) {
  const input = el("replace-file-input");
  input.files = [file];
  input.value = `C:\\fakepath\\${file.name}`;
  input.dispatch("change");
  await settle();
}

test("admin-replace #1: every card carries a replace-photo button with its photo id", async () => {
  // GIVEN a ready photo and a failed one
  await bootSignedIn(makeServer({ photos: [photo(ID_A), photo(ID_B, { ready: false, processingError: "cannot identify image file" })] }));
  // WHEN the grid is rendered
  const [ready, failed] = photoCards(el("photos-grid").innerHTML);
  // THEN both cards have a Replace button carrying the id
  assert.equal(mustFind(ready.html, "replace-photo", ID_A).tagName, "BUTTON");
  assert.equal(mustFind(failed.html, "replace-photo", ID_B).tagName, "BUTTON");
  // AND on the failed card it sits between Edit and Delete with the text "Replace"
  assert.match(failed.html, /data-action="edit-photo"[\s\S]*>Edit<[\s\S]*data-action="replace-photo"[^>]*>Replace<[\s\S]*data-action="delete-photo"/);
});

test("admin-replace #2: the button opens the dialog with the card's thumbnail and a clean status", async () => {
  // GIVEN a signed-in grid
  await bootSignedIn(makeServer({ photos: [photo(ID_A)] }));
  // WHEN Replace is clicked
  clickReplace();
  // THEN the dialog is open, shows the thumbnail through the DOM property and has an empty status
  assert.equal(el("replace-modal").hidden, false);
  assert.equal(el("replace-thumb").src, "/thumbs/a.jpg");
  assert.equal(el("replace-status").textContent, "");
  assert.equal(el("replace-file-input").disabled, false);
});

test("admin-replace #3: choosing a file replaces the photo, closes the dialog, reloads and confirms", async () => {
  // GIVEN the dialog open on photo A, and a route that answers with the new photo
  const server = makeServer({ photos: [photo(ID_A)] });
  await bootSignedIn(server, replaceRoutes(() => jsonResponse(photo(NEW_ID))));
  clickReplace();
  const getsBefore = calls("GET", "/api/admin/photos").length;
  // WHEN a file is chosen
  await pickReplacement(new File(["n"], "new.jpg", { type: "image/jpeg" }));
  // THEN the new file was uploaded and the route called with its hash
  assert.equal(calls("POST", "/api/admin/uploads").length, 1);
  const post = calls("POST", `/api/admin/photos/${ID_A}/replace`);
  assert.equal(post.length, 1);
  assert.deepEqual(JSON.parse(post[0].init.body), { newId: sha256Hex("n") });
  // AND the dialog closed, the dashboard reloaded and "Photo replaced" is shown
  assert.equal(el("replace-modal").hidden, true);
  assert.ok(calls("GET", "/api/admin/photos").length > getsBefore);
  assert.equal(el("dashboard-notice").hidden, false);
  assert.equal(el("dashboard-notice").innerHTML, "Photo replaced");
  assert.equal(el("replace-file-input").value, "");
});

test("admin-replace #4: choosing the same file shows the message and re-enables the input", async () => {
  // GIVEN the dialog open on the photo whose id is the hash of "same"
  const sameId = sha256Hex("same");
  const server = makeServer({ photos: [photo(sameId)] });
  await bootSignedIn(server, uploadRoutes());
  clickGrid(controlFromTag("button", { "data-action": "replace-photo", "data-id": sameId }));
  // WHEN the same bytes are chosen
  await pickReplacement(new File(["same"], "same.jpg", { type: "image/jpeg" }));
  // THEN the status says so, the dialog stays open, the route was not called and the input is usable again
  assert.equal(el("replace-status").textContent, "That is the same file.");
  assert.equal(el("replace-modal").hidden, false);
  assert.equal(calls("POST", `/api/admin/photos/${sameId}/replace`).length, 0);
  assert.equal(el("replace-file-input").disabled, false);
  assert.equal(el("replace-file-input").value, "");
  assert.equal(el("replace-cancel").disabled, false);
});

test("admin-replace #5: a server refusal shows its reason in the dialog as a sentence", async () => {
  // GIVEN a route that refuses with a real server reason
  const refuse = () => jsonResponse({ error: "instagram link conflict" }, 409, "Conflict");
  await bootSignedIn(makeServer({ photos: [photo(ID_A)] }), replaceRoutes(refuse));
  clickReplace();
  // WHEN a file is chosen
  await pickReplacement(new File(["n"], "new.jpg", { type: "image/jpeg" }));
  // THEN the mapped sentence is the status and the dialog stays open
  assert.equal(el("replace-status").textContent, "Both photos are linked to different Instagram posts. Nothing was changed.");
  assert.equal(el("replace-modal").hidden, false);
  assert.equal(el("dashboard-notice").hidden, true);
});

test("admin-replace #2b: a photo that is not ready opens the dialog without a thumbnail", async () => {
  // GIVEN a failed photo
  await bootSignedIn(makeServer({ photos: [photo(ID_A, { ready: false, processingError: "cannot identify image file" })] }));
  // WHEN Replace is clicked
  clickReplace();
  // THEN the thumbnail and its wrapper are hidden
  assert.equal(el("replace-modal").hidden, false);
  assert.equal(el("replace-thumb").src, "");
  assert.equal(el("replace-thumb-wrap").hidden, true);
  // AND a ready photo shows them again
  el("replace-cancel").dispatch("click");
  await bootSignedIn(makeServer({ photos: [photo(ID_A)] }));
  clickReplace();
  assert.equal(el("replace-thumb-wrap").hidden, false);
  assert.equal(el("replace-thumb").src, "/thumbs/a.jpg");
});

test("admin-replace #6: a 401 expires the session and closes the dialog without showing the message", async () => {
  // GIVEN a route that answers 401
  await bootSignedIn(makeServer({ photos: [photo(ID_A)] }), replaceRoutes(UNAUTH));
  clickReplace();
  // WHEN a file is chosen
  await pickReplacement(new File(["n"], "new.jpg", { type: "image/jpeg" }));
  // THEN the session is expired, the dialog is closed and no error text is left in it
  assertSessionExpired();
  assert.equal(el("replace-modal").hidden, true);
  assert.equal(el("replace-status").textContent, "");
});

test("admin-replace #7: the dialog cannot be closed while the replace runs", async () => {
  // GIVEN a replace route held open
  let release;
  const gate = new Promise((r) => (release = r));
  await bootSignedIn(makeServer({ photos: [photo(ID_A)] }), replaceRoutes(async () => (await gate, jsonResponse(photo(NEW_ID)))));
  clickReplace();
  // WHEN a file is chosen and the route has not answered
  const input = el("replace-file-input");
  input.files = [new File(["n"], "new.jpg", { type: "image/jpeg" })];
  input.dispatch("change");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN Cancel is disabled, the input is disabled and the status says Processing
  assert.equal(el("replace-cancel").disabled, true);
  assert.equal(el("replace-file-input").disabled, true);
  assert.equal(el("replace-status").textContent, "Processing\u2026");
  // AND once the route answers the dialog closes
  release();
  await settle();
  assert.equal(el("replace-modal").hidden, true);
  assert.equal(el("replace-cancel").disabled, false);
});

// ---------------------------------------------------------------------------
// From Google Photos: buttons in the upload box and the Replace dialog
// ---------------------------------------------------------------------------
const GIS_SRC = "https://accounts.google.com/gsi/client";
const GP_API = "https://photospicker.googleapis.com/v1";
const PICKER_URI = "https://photos.google.com/picker/s1?a=1&b=2";
const CONNECT = "Connect Google Photos";
const CHOOSE = "Choose from Google Photos";
const STOP = "Stop waiting for Google Photos";
const GP_IDS = ["gphotos-upload", "gphotos-replace"];
// The waiting status: the stage text and a link to the picker, escaped.
const WAITING_HTML =
  'Waiting for Google Photos\u2026 <a href="https://photos.google.com/picker/s1?a=1&amp;b=2/autoclose" target="_blank" rel="noopener">Open Google Photos</a>';
// A session poll that never reports a choice; the 60 s poll timer is cleared after each test.
const NOT_CHOSEN_YET = {
  [`GET ${GP_API}/sessions/s1`]: () => jsonResponse({ id: "s1", mediaItemsSet: false, pollingConfig: { pollInterval: "60s" } }),
};

const gisScripts = () => env.appended.filter((n) => n.tagName === "SCRIPT" && n.src === GIS_SRC);

// A GIS stand-in: requestAccessToken answers the token callback at once (or the error when given).
function installGoogle({ error = null } = {}) {
  const g = { configs: [], requests: 0 };
  g.accounts = {
    oauth2: {
      initTokenClient(cfg) {
        g.configs.push(cfg);
        return {
          requestAccessToken() {
            g.requests += 1;
            cfg.callback(error ? { error } : { access_token: "gp-token", expires_in: 3600 });
          },
        };
      },
    },
  };
  setGlobal("google", g);
  return g;
}

// window.open stand-in: records each call, returns a fake window or null (blocked).
function installOpen({ blocked = false } = {}) {
  const opened = [];
  setGlobal("open", (url) => {
    const w = { location: url, closed: false, close() { this.closed = true; } };
    opened.push(w);
    return blocked ? null : w;
  });
  return opened;
}

function imageResponse(text, type = "image/jpeg") {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers: { get: (n) => (n.toLowerCase() === "content-type" ? type : null) },
    blob: async () => new Blob([text], { type }),
  };
}

// Picker API routes: session s1, chosen at the first poll, listing `items` ({name, bytes, type, kind}).
function pickerRoutes(items) {
  const routes = {
    [`POST ${GP_API}/sessions`]: () => jsonResponse({ id: "s1", pickerUri: PICKER_URI }),
    [`GET ${GP_API}/sessions/s1`]: () => jsonResponse({ id: "s1", mediaItemsSet: true }),
    [`GET ${GP_API}/mediaItems?sessionId=s1&pageSize=100`]: () =>
      jsonResponse({
        mediaItems: items.map((it, i) => ({
          id: `m${i}`,
          type: it.kind ?? "PHOTO",
          mediaFile: { baseUrl: `https://lh3.googleusercontent.com/m${i}`, filename: it.name },
        })),
      }),
    [`DELETE ${GP_API}/sessions/s1`]: () => noContent(),
  };
  items.forEach((it, i) => {
    routes[`GET https://lh3.googleusercontent.com/m${i}=d`] = () => imageResponse(it.bytes, it.type ?? "image/jpeg");
  });
  return routes;
}

// Signed-in boot whose /api/config carries `config`; fires the GIS script's load unless `load` is false.
async function bootGoogle({ config = { googleClientId: "gp-client" }, routes = {}, photos = [photo(ID_A)], load = true } = {}) {
  await bootSignedIn(makeServer({ photos }), { "GET /api/config": jsonResponse(config), ...routes });
  await settle();
  if (load && gisScripts().length) {
    gisScripts()[0].dispatch("load");
    await settle();
  }
}

async function tap(id) {
  el(id).dispatch("click");
  await settle();
}

test("admin-gphotos #1: no client id: no GIS script and buttons stay hidden", async () => {
  // GIVEN /api/config without googleClientId
  installGoogle();
  await bootGoogle({ config: { devMode: true } });
  // THEN no GIS script was added and both buttons are still hidden
  assert.equal(gisScripts().length, 0);
  assert.equal(env.appended.length, 0);
  for (const id of GP_IDS) assert.equal(el(id).hidden, true, `#${id}.hidden`);
});

test("admin-gphotos #1b: an unreachable /api/config leaves the buttons hidden", async () => {
  // GIVEN /api/config answering 404 (unrouted)
  await bootSignedIn(makeServer({ photos: [photo(ID_A)] }));
  await settle();
  // THEN nothing was appended and the buttons stay hidden
  assert.equal(env.appended.length, 0);
  for (const id of GP_IDS) assert.equal(el(id).hidden, true, `#${id}.hidden`);
});

test('admin-gphotos #2: client id: buttons shown with "Connect Google Photos"', async () => {
  // GIVEN a client id, before the GIS script loaded
  installGoogle();
  await bootGoogle({ load: false });
  // THEN exactly one async GIS script was appended
  assert.equal(gisScripts().length, 1);
  assert.equal(gisScripts()[0].async, true);
  // AND the buttons are visible but disabled while it loads
  for (const id of GP_IDS) {
    assert.equal(el(id).hidden, false, `#${id}.hidden`);
    assert.equal(el(id).disabled, true, `#${id}.disabled`);
  }
  // WHEN the script loads
  gisScripts()[0].dispatch("load");
  await settle();
  // THEN both are enabled and say "Connect Google Photos"
  for (const id of GP_IDS) {
    assert.equal(el(id).disabled, false, `#${id}.disabled`);
    assert.equal(el(id).textContent, CONNECT);
  }
});

test("admin-gphotos #2b: a GIS script that fails to load keeps the buttons hidden", async () => {
  // GIVEN a client id
  await bootGoogle({ load: false });
  // WHEN the script fails to load
  gisScripts()[0].dispatch("error");
  await settle();
  // THEN both buttons are hidden
  for (const id of GP_IDS) assert.equal(el(id).hidden, true, `#${id}.hidden`);
});

test('admin-gphotos #3: after connect the label is "Choose from Google Photos"', async () => {
  // GIVEN loaded GIS
  const g = installGoogle();
  await bootGoogle();
  // WHEN the upload button is tapped
  await tap("gphotos-upload");
  // THEN GIS was asked for a token with our client id, nothing was picked
  assert.equal(g.requests, 1);
  assert.equal(g.configs[0].client_id, "gp-client");
  assert.equal(calls("POST", `${GP_API}/sessions`).length, 0);
  // AND both buttons now say "Choose from Google Photos"
  for (const id of GP_IDS) assert.equal(el(id).textContent, CHOOSE);
});

test("admin-gphotos #3b: a cancelled sign-in shows its message and keeps Connect", async () => {
  // GIVEN GIS answering with an error
  installGoogle({ error: "access_denied" });
  await bootGoogle();
  // WHEN Connect is tapped
  await tap("gphotos-upload");
  // THEN the status says so and the label is unchanged
  assert.equal(el("gphotos-upload-status").hidden, false);
  assert.equal(el("gphotos-upload-status").textContent, "Google sign-in was cancelled.");
  assert.equal(el("gphotos-upload").textContent, CONNECT);
});

test("admin-gphotos #4: upload tap uploads picked files and reports skipped", async () => {
  // GIVEN a connected client and a pick of two photos and one video
  installGoogle();
  const opened = installOpen();
  const items = [
    { name: "IMG_1.HEIC", bytes: "p1" },
    { name: "IMG_2.png", bytes: "p2", type: "image/png" },
    { name: "clip.mp4", bytes: "v", kind: "VIDEO" },
  ];
  await bootGoogle({ routes: { ...uploadRoutes(), ...pickerRoutes(items) } });
  await tap("gphotos-upload");
  // WHEN the upload button is tapped again
  await tap("gphotos-upload");
  // THEN a window was opened and pointed at the picker, for at most 50 items
  assert.equal(opened.length, 1);
  assert.equal(opened[0].location, `${PICKER_URI}/autoclose`);
  const session = calls("POST", `${GP_API}/sessions`);
  assert.equal(session.length, 1);
  assert.deepEqual(JSON.parse(session[0].init.body), { pickingConfig: { maxItemCount: "50" } });
  // AND both photos were uploaded with their converted names
  const presigns = calls("POST", "/api/admin/uploads").map((c) => JSON.parse(c.init.body));
  assert.equal(presigns.length, 2);
  assert.deepEqual(presigns.map((b) => [b.hash, b.filename]), [[sha256Hex("p1"), "IMG_1.jpg"], [sha256Hex("p2"), "IMG_2.png"]]);
  // AND the Google token never reached our API
  for (const c of env.calls.filter((c) => c.url.startsWith("/"))) {
    assert.notEqual(header(c.init, "authorization"), "Bearer gp-token");
  }
  // AND the status reports the skipped item
  assert.equal(el("gphotos-upload-status").hidden, false);
  assert.match(el("gphotos-upload-status").textContent, /^Skipped 1 item\(s\): videos or unsupported files\.$/);
  assert.equal(el("gphotos-upload").disabled, false);
});

test("admin-gphotos #4b: upload status shows opening, waiting, then downloading", async () => {
  // GIVEN a connected client whose session creation, poll and item list are held
  installGoogle();
  const opened = installOpen();
  let releaseSession;
  let releasePoll;
  let releaseList;
  const sess = new Promise((r) => (releaseSession = r));
  const poll = new Promise((r) => (releasePoll = r));
  const list = new Promise((r) => (releaseList = r));
  const routes = pickerRoutes([{ name: "a.jpg", bytes: "p1" }]);
  const sessionRoute = routes[`POST ${GP_API}/sessions`];
  const pollRoute = routes[`GET ${GP_API}/sessions/s1`];
  const listRoute = routes[`GET ${GP_API}/mediaItems?sessionId=s1&pageSize=100`];
  routes[`POST ${GP_API}/sessions`] = async () => (await sess, sessionRoute());
  routes[`GET ${GP_API}/sessions/s1`] = async () => (await poll, pollRoute());
  routes[`GET ${GP_API}/mediaItems?sessionId=s1&pageSize=100`] = async () => (await list, listRoute());
  await bootGoogle({ routes: { ...uploadRoutes(), ...routes } });
  await tap("gphotos-upload");
  // WHEN the upload button is tapped
  el("gphotos-upload").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN the status shows opening and no window has opened yet
  assert.equal(el("gphotos-upload-status").textContent, "Opening Google Photos\u2026");
  assert.equal(el("gphotos-upload-status").hidden, false);
  assert.equal(opened.length, 0);
  // WHEN the session is ready
  releaseSession();
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN the picker opened directly, the status waits with a link, and the button stays enabled as "Stop waiting for Google Photos"
  assert.equal(opened.length, 1);
  assert.equal(opened[0].location, `${PICKER_URI}/autoclose`);
  assert.equal(el("gphotos-upload-status").innerHTML, WAITING_HTML);
  assert.equal(el("gphotos-upload-status").hidden, false);
  assert.equal(el("gphotos-upload").disabled, false);
  assert.equal(el("gphotos-upload").textContent, STOP);
  // AND after the pick it downloads, with the button disabled
  releasePoll();
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  assert.equal(el("gphotos-upload-status").textContent, "Downloading from Google Photos\u2026");
  assert.equal(el("gphotos-upload").disabled, true);
  releaseList();
  await settle();
  assert.equal(calls("POST", "/api/admin/uploads").length, 1);
  assert.equal(el("gphotos-upload").disabled, false);
  assert.equal(el("gphotos-upload").textContent, CHOOSE);
});

test("admin-gphotos #4c: tapping Stop waiting aborts the pick and uploads nothing", async () => {
  // GIVEN a connected client waiting on a session that is never chosen
  installGoogle();
  const opened = installOpen();
  const routes = { ...uploadRoutes(), ...pickerRoutes([{ name: "a.jpg", bytes: "p1" }]), ...NOT_CHOSEN_YET };
  await bootGoogle({ routes });
  await tap("gphotos-upload");
  el("gphotos-upload").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  assert.equal(el("gphotos-upload").textContent, STOP);
  // WHEN Stop waiting is tapped
  await tap("gphotos-upload");
  // THEN the session was deleted, the window closed, nothing uploaded and no message shown
  assert.equal(calls("DELETE", `${GP_API}/sessions/s1`).length, 1);
  assert.equal(opened[0].closed, true);
  assert.equal(calls("POST", "/api/admin/uploads").length, 0);
  assert.equal(calls("GET", `${GP_API}/mediaItems?sessionId=s1&pageSize=100`).length, 0);
  assert.equal(el("gphotos-upload-status").textContent, "");
  assert.equal(el("gphotos-upload-status").hidden, true);
  // AND the button is back to "Choose from Google Photos"
  assert.equal(el("gphotos-upload").textContent, CHOOSE);
  assert.equal(el("gphotos-upload").disabled, false);
});

test("admin-gphotos #5: replace tap replaces with the picked file", async () => {
  // GIVEN the Replace dialog open on photo A and a connected client picking one photo
  installGoogle();
  installOpen();
  const routes = {
    ...replaceRoutes(() => jsonResponse(photo(NEW_ID))),
    ...pickerRoutes([{ name: "IMG_9.HEIC", bytes: "gp-new" }]),
  };
  await bootGoogle({ routes });
  clickReplace();
  await tap("gphotos-replace");
  assert.equal(el("gphotos-replace").textContent, CHOOSE);
  // WHEN the replace button is tapped
  await tap("gphotos-replace");
  // THEN the picker allowed one item and the replace route got the picked file's hash
  assert.deepEqual(JSON.parse(calls("POST", `${GP_API}/sessions`)[0].init.body), { pickingConfig: { maxItemCount: "1" } });
  const post = calls("POST", `/api/admin/photos/${ID_A}/replace`);
  assert.equal(post.length, 1);
  assert.deepEqual(JSON.parse(post[0].init.body), { newId: sha256Hex("gp-new") });
  // AND the dialog closed with the confirmation
  assert.equal(el("replace-modal").hidden, true);
  assert.equal(el("dashboard-notice").innerHTML, "Photo replaced");
});

test("admin-gphotos #5b: while waiting, Cancel stays enabled and closing the dialog aborts the pick", async () => {
  // GIVEN the dialog open, connected, waiting on a session that is never chosen
  installGoogle();
  const opened = installOpen();
  const routes = {
    ...replaceRoutes(() => jsonResponse(photo(NEW_ID))),
    ...pickerRoutes([{ name: "n.jpg", bytes: "gp-new" }]),
    ...NOT_CHOSEN_YET,
  };
  await bootGoogle({ routes });
  clickReplace();
  await tap("gphotos-replace");
  // WHEN the replace button is tapped and the owner has not chosen yet
  el("gphotos-replace").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN the dialog can still be closed, while neither source can start another replace
  assert.equal(el("replace-status").innerHTML, WAITING_HTML);
  assert.equal(el("replace-cancel").disabled, false);
  assert.equal(el("gphotos-replace").disabled, true);
  assert.equal(el("replace-file-input").disabled, true);
  // WHEN Cancel is clicked
  el("replace-cancel").dispatch("click");
  await settle();
  // THEN the dialog closed, the pick was aborted (session deleted, window closed) and nothing was replaced
  assert.equal(el("replace-modal").hidden, true);
  assert.equal(calls("DELETE", `${GP_API}/sessions/s1`).length, 1);
  assert.equal(opened[0].closed, true);
  assert.equal(calls("POST", `/api/admin/photos/${ID_A}/replace`).length, 0);
  assert.equal(calls("POST", "/api/admin/uploads").length, 0);
  assert.equal(el("replace-status").textContent, "");
  // AND the dialog opens usable again
  clickReplace();
  assert.equal(el("gphotos-replace").disabled, false);
  assert.equal(el("replace-file-input").disabled, false);
  assert.equal(el("gphotos-replace").textContent, CHOOSE);
});

test("admin-gphotos #5c: from downloading until the replace ends the dialog cannot be closed", async () => {
  // GIVEN the dialog open, connected, with the chosen items' list held
  installGoogle();
  installOpen();
  let release;
  const gate = new Promise((r) => (release = r));
  const routes = { ...replaceRoutes(() => jsonResponse(photo(NEW_ID))), ...pickerRoutes([{ name: "n.jpg", bytes: "gp-new" }]) };
  const listKey = `GET ${GP_API}/mediaItems?sessionId=s1&pageSize=100`;
  const list = routes[listKey];
  routes[listKey] = async () => (await gate, list());
  await bootGoogle({ routes });
  clickReplace();
  await tap("gphotos-replace");
  // WHEN the replace button is tapped and the photo was chosen
  el("gphotos-replace").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN it downloads and the dialog cannot be closed
  assert.equal(el("replace-status").textContent, "Downloading from Google Photos\u2026");
  assert.equal(el("replace-cancel").disabled, true);
  el("replace-cancel").dispatch("click");
  assert.equal(el("replace-modal").hidden, false);
  // AND once everything finishes the dialog is closed and usable again
  release();
  await settle();
  assert.equal(calls("POST", `/api/admin/photos/${ID_A}/replace`).length, 1);
  assert.equal(el("replace-modal").hidden, true);
  assert.equal(el("replace-cancel").disabled, false);
  assert.equal(el("gphotos-replace").disabled, false);
});

test("admin-gphotos #6: blocked popup shows an Open Google Photos link", async () => {
  // GIVEN a blocked popup and a session poll that is held
  installGoogle();
  installOpen({ blocked: true });
  let release;
  const gate = new Promise((r) => (release = r));
  const routes = pickerRoutes([{ name: "a.jpg", bytes: "p1" }]);
  const pollRoute = routes[`GET ${GP_API}/sessions/s1`];
  routes[`GET ${GP_API}/sessions/s1`] = async () => (await gate, pollRoute());
  await bootGoogle({ routes: { ...uploadRoutes(), ...routes } });
  await tap("gphotos-upload");
  // WHEN the upload button is tapped
  el("gphotos-upload").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN the status holds a link to the picker with the URL escaped
  assert.equal(el("gphotos-upload-status").hidden, false);
  assert.equal(el("gphotos-upload-status").innerHTML, WAITING_HTML);
  release();
  await settle();
  assert.equal(calls("POST", "/api/admin/uploads").length, 1);
});

test("admin-gphotos #6b: blocked popup in the Replace dialog shows the link in its status", async () => {
  // GIVEN the dialog open with a blocked popup and a held poll
  installGoogle();
  installOpen({ blocked: true });
  let release;
  const gate = new Promise((r) => (release = r));
  const routes = { ...replaceRoutes(() => jsonResponse(photo(NEW_ID))), ...pickerRoutes([{ name: "n.jpg", bytes: "gp-new" }]) };
  const pollRoute = routes[`GET ${GP_API}/sessions/s1`];
  routes[`GET ${GP_API}/sessions/s1`] = async () => (await gate, pollRoute());
  await bootGoogle({ routes });
  clickReplace();
  await tap("gphotos-replace");
  // WHEN the replace button is tapped
  el("gphotos-replace").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN #replace-status holds the link
  assert.match(el("replace-status").innerHTML, /<a href="https:\/\/photos\.google\.com\/picker\/s1\?a=1&amp;b=2\/autoclose" target="_blank" rel="noopener">Open Google Photos<\/a>/);
  release();
  await settle();
  assert.equal(el("replace-modal").hidden, true);
});

test("admin-gphotos #6c: mobile browsers skip window.open and show the direct Open Google Photos link", async () => {
  const origMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = (q) => ({ matches: q === "(pointer: coarse)" });
  try {
    installGoogle();
    const opened = installOpen();
    let release;
    const gate = new Promise((r) => (release = r));
    const routes = pickerRoutes([{ name: "a.jpg", bytes: "p1" }]);
    const pollRoute = routes[`GET ${GP_API}/sessions/s1`];
    routes[`GET ${GP_API}/sessions/s1`] = async () => (await gate, pollRoute());
    await bootGoogle({ routes: { ...uploadRoutes(), ...routes } });
    await tap("gphotos-upload");
    el("gphotos-upload").dispatch("click");
    await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
    assert.equal(opened.length, 0);
    assert.equal(el("gphotos-upload-status").hidden, false);
    assert.equal(el("gphotos-upload-status").innerHTML, WAITING_HTML);
    release();
    await settle();
    assert.equal(calls("POST", "/api/admin/uploads").length, 1);
  } finally {
    globalThis.matchMedia = origMatchMedia;
  }
});

test("admin-gphotos #7: an expired Google token shows its message and returns to Connect", async () => {
  // GIVEN a connected client whose session creation answers 401
  installGoogle();
  const opened = installOpen();
  const routes = { [`POST ${GP_API}/sessions`]: () => jsonResponse({}, 401, "Unauthorized") };
  await bootGoogle({ routes });
  await tap("gphotos-upload");
  // WHEN the upload button is tapped
  await tap("gphotos-upload");
  // THEN the message shows, no window was opened and both buttons say Connect again
  assert.equal(el("gphotos-upload-status").textContent, "Google Photos sign-in expired. Connect again.");
  assert.equal(opened.length, 0);
  for (const id of GP_IDS) assert.equal(el(id).textContent, CONNECT);
  // AND our own session is untouched
  assert.equal(el("dashboard-error").hidden, true);
  assert.equal(calls("POST", "/api/admin/uploads").length, 0);
});

test("admin-gphotos #8: an unknown failure says Google Photos could not be reached", async () => {
  // GIVEN a connected client whose session creation fails at the network
  installGoogle();
  installOpen();
  const routes = {
    [`POST ${GP_API}/sessions`]: () => {
      throw new TypeError("Failed to fetch");
    },
  };
  await bootGoogle({ routes });
  clickReplace();
  await tap("gphotos-replace");
  // WHEN the replace button is tapped
  await tap("gphotos-replace");
  // THEN the dialog stays open, usable, with the generic message
  assert.equal(el("replace-status").textContent, "Google Photos could not be reached. Try again.");
  assert.equal(el("replace-modal").hidden, false);
  assert.equal(el("replace-cancel").disabled, false);
  assert.equal(el("replace-file-input").disabled, false);
  assert.equal(el("gphotos-replace").disabled, false);
});

test("admin-gphotos #8b: a Google error with a known message shows that message", async () => {
  // GIVEN a connected client whose session creation answers 500
  installGoogle();
  installOpen();
  await bootGoogle({ routes: { [`POST ${GP_API}/sessions`]: () => jsonResponse({}, 500, "Server Error") } });
  await tap("gphotos-upload");
  // WHEN the upload button is tapped
  await tap("gphotos-upload");
  // THEN the message names the status
  assert.equal(el("gphotos-upload-status").textContent, "Google Photos failed: 500");
});

test("admin-gphotos #9: a replace pick with only skipped items reports it and keeps the dialog open", async () => {
  // GIVEN the dialog open and a pick of one video
  installGoogle();
  installOpen();
  const routes = { ...replaceRoutes(() => jsonResponse(photo(NEW_ID))), ...pickerRoutes([{ name: "c.mp4", bytes: "v", kind: "VIDEO" }]) };
  await bootGoogle({ routes });
  clickReplace();
  await tap("gphotos-replace");
  // WHEN the replace button is tapped
  await tap("gphotos-replace");
  // THEN nothing was replaced and the status says why
  assert.equal(calls("POST", `/api/admin/photos/${ID_A}/replace`).length, 0);
  assert.equal(el("replace-status").textContent, "Skipped 1 item(s): videos or unsupported files.");
  assert.equal(el("replace-modal").hidden, false);
  assert.equal(el("replace-cancel").disabled, false);
});

test("admin-gphotos #10: downloading shows which item of how many", async () => {
  // GIVEN a pick of two photos whose second download is held
  installGoogle();
  installOpen();
  let release;
  const gate = new Promise((r) => (release = r));
  const routes = pickerRoutes([{ name: "a.jpg", bytes: "p1" }, { name: "b.jpg", bytes: "p2" }]);
  const second = routes["GET https://lh3.googleusercontent.com/m1=d"];
  routes["GET https://lh3.googleusercontent.com/m1=d"] = async () => (await gate, second());
  await bootGoogle({ routes: { ...uploadRoutes(), ...routes } });
  await tap("gphotos-upload");
  // WHEN the upload button is tapped
  el("gphotos-upload").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN the status counts the downloads
  assert.equal(el("gphotos-upload-status").textContent, "Downloading 2 of 2 from Google Photos\u2026");
  release();
  await settle();
  assert.equal(calls("POST", "/api/admin/uploads").length, 2);
});

test("admin-gphotos #11: a picker address off Google shows the bad-address message", async () => {
  // GIVEN a session whose picker address is not Google's
  installGoogle();
  const opened = installOpen();
  const routes = {
    ...pickerRoutes([{ name: "a.jpg", bytes: "p1" }]),
    [`POST ${GP_API}/sessions`]: () => jsonResponse({ id: "s1", pickerUri: "https://evil.example/picker" }),
  };
  await bootGoogle({ routes });
  await tap("gphotos-upload");
  // WHEN the upload button is tapped
  await tap("gphotos-upload");
  // THEN the message says so, no window opened and the session was deleted
  assert.equal(el("gphotos-upload-status").textContent, "Google Photos failed: bad picker address");
  assert.equal(opened.length, 0);
  assert.equal(calls("DELETE", `${GP_API}/sessions/s1`).length, 1);
  assert.equal(calls("GET", `${GP_API}/sessions/s1`).length, 0);
});

test("admin-gphotos #12: a stale aborted Replace pick leaves a reopened, busy dialog alone", async () => {
  // GIVEN the dialog open and waiting on Google Photos, with the session DELETE and the replace call held
  installGoogle();
  installOpen();
  let releaseDelete;
  let releaseReplace;
  const delGate = new Promise((r) => (releaseDelete = r));
  const replaceGate = new Promise((r) => (releaseReplace = r));
  const routes = {
    ...replaceRoutes(async () => (await replaceGate, jsonResponse(photo(NEW_ID)))),
    ...pickerRoutes([{ name: "n.jpg", bytes: "gp-new" }]),
    ...NOT_CHOSEN_YET,
    [`DELETE ${GP_API}/sessions/s1`]: async () => (await delGate, noContent()),
  };
  await bootGoogle({ routes });
  clickReplace();
  await tap("gphotos-replace");
  el("gphotos-replace").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // WHEN the dialog is closed (aborting the pick) and reopened
  el("replace-cancel").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  clickReplace();
  // THEN the Google button is usable again at once
  assert.equal(el("gphotos-replace").disabled, false);
  assert.equal(el("gphotos-replace").textContent, CHOOSE);
  // WHEN a file replace starts and then the stale pick settles
  const input = el("replace-file-input");
  input.files = [jpg("f", "f.jpg")];
  input.value = "C:\\fakepath\\f.jpg";
  input.dispatch("change");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  assert.equal(el("replace-cancel").disabled, true);
  const status = el("replace-status").textContent;
  assert.ok(status, "the file replace shows its stage");
  releaseDelete();
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN the dialog is still busy with the file replace
  assert.equal(el("replace-cancel").disabled, true);
  assert.equal(el("replace-file-input").disabled, true);
  assert.equal(el("replace-status").textContent, status);
  releaseReplace();
  await settle();
  assert.equal(calls("POST", `/api/admin/photos/${ID_A}/replace`).length, 1);
  assert.equal(el("replace-modal").hidden, true);
});

test("admin-gphotos #13: picked files arriving while an upload runs are not dropped silently", async () => {
  // GIVEN a pick whose poll is held, and an upload whose presign is held
  installGoogle();
  installOpen();
  let releasePoll;
  let releaseUpload;
  const pollGate = new Promise((r) => (releasePoll = r));
  const uploadGate = new Promise((r) => (releaseUpload = r));
  const routes = { ...uploadRoutes(), ...pickerRoutes([{ name: "a.jpg", bytes: "p1" }]) };
  const pollRoute = routes[`GET ${GP_API}/sessions/s1`];
  routes[`GET ${GP_API}/sessions/s1`] = async () => (await pollGate, pollRoute());
  const presign = routes["POST /api/admin/uploads"];
  routes["POST /api/admin/uploads"] = async (init) => (await uploadGate, presign(init));
  await bootGoogle({ routes });
  await tap("gphotos-upload");
  el("gphotos-upload").dispatch("click");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  const input = el("upload-file-input");
  input.files = [jpg("f", "f.jpg")];
  input.value = "C:\\fakepath\\f.jpg";
  input.dispatch("change");
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // WHEN the Google files are ready while that upload runs
  releasePoll();
  await new Promise((r) => REAL_SET_TIMEOUT(r, 50));
  // THEN the status says to choose again, and only the running upload was sent
  assert.equal(el("gphotos-upload-status").hidden, false);
  assert.equal(
    el("gphotos-upload-status").textContent,
    "An upload is already running; choose from Google Photos again when it finishes.",
  );
  releaseUpload();
  await settle();
  assert.deepEqual(presignBodies().map((b) => b.filename), ["f.jpg"]);
});

// ---------------------------------------------------------------------------
// Tabbed Admin Tools Shell
// ---------------------------------------------------------------------------
test("admin-tabs #1: switching tabs, keyboard navigation, collapse/expand, counts, and signed-out hiding", async () => {
  const server = makeServer({
    photos: [photo(ID_1, { categories: ["nature"] })],
    collections: [{ id: "c1", title: "Alps", count: 1 }, { id: "c2", title: "City", count: 0 }],
    tags: [{ name: "nature", count: 1 }],
  });
  installFakes({
    signedIn: true,
    routes: {
      ...server.routes,
      "GET /api/admin/archives": jsonResponse({
        archives: [{ id: "a".repeat(32), name: "IG 2025", zipCount: 1, postCount: 10, indexedAt: 1700000000 }],
      }),
    },
  });
  // Add tabbed workspace elements to the fake DOM
  const mkTabEl = (id, opts = {}) => {
    const e = {
      id,
      hidden: Boolean(opts.hidden),
      innerHTML: "",
      textContent: "",
      title: "",
      attrs: {},
      classList: {
        _set: new Set(),
        toggle(c, on) {
          if (on === undefined) {
            if (this._set.has(c)) this._set.delete(c);
            else this._set.add(c);
          } else if (on) this._set.add(c);
          else this._set.delete(c);
        },
        contains(c) {
          return this._set.has(c);
        },
      },
      listeners: {},
      addEventListener(type, fn) {
        (this.listeners[type] ||= []).push(fn);
      },
      dispatch(type, ev = {}) {
        const event = { type, target: e, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...ev };
        for (const fn of this.listeners[type] || []) fn(event);
        return event;
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      focus() {
        document.activeElement = e;
      },
    };
    env.els[id] = e;
    return e;
  };
  mkTabEl("admin-tabs-shell");
  mkTabEl("admin-tablist");
  mkTabEl("tab-upload");
  mkTabEl("tab-collections");
  mkTabEl("tab-ig");
  mkTabEl("tab-count-collections");
  mkTabEl("tab-count-ig");
  mkTabEl("admin-tabs-toggle");
  mkTabEl("collections-section", { hidden: true });

  const mod = await boot();
  await mod.ready;

  // Default state: Upload tab active, Collections and IG hidden, counts populated
  assert.equal(el("admin-tabs-shell").hidden, false);
  assert.equal(el("upload-section").hidden, false);
  assert.equal(el("collections-section").hidden, true);
  assert.equal(el("ig-section").hidden, true);
  assert.equal(el("tab-upload").attrs["aria-selected"], "true");
  assert.equal(el("tab-collections").attrs["aria-selected"], "false");
  assert.equal(el("tab-count-collections").textContent, "2");
  assert.equal(el("tab-count-ig").textContent, "1");

  // Click Collections tab
  const tabTarget = (name) => {
    const t = { dataset: { tab: name }, closest: (s) => (s === "[data-tab]" ? t : null) };
    return t;
  };
  el("admin-tablist").dispatch("click", { target: tabTarget("collections") });
  assert.equal(el("upload-section").hidden, true);
  assert.equal(el("collections-section").hidden, false);
  assert.equal(el("ig-section").hidden, true);
  assert.equal(el("tab-collections").attrs["aria-selected"], "true");

  // ArrowRight moves to IG tab and focuses it
  el("admin-tablist").dispatch("keydown", { key: "ArrowRight", target: tabTarget("collections") });
  assert.equal(el("ig-section").hidden, false);
  assert.equal(el("collections-section").hidden, true);
  assert.equal(el("tab-ig").attrs["aria-selected"], "true");
  assert.equal(document.activeElement, el("tab-ig"));

  // Home moves back to Upload tab
  el("admin-tablist").dispatch("keydown", { key: "Home", target: tabTarget("ig") });
  assert.equal(el("upload-section").hidden, false);
  assert.equal(el("tab-upload").attrs["aria-selected"], "true");

  // Hide button collapses the active panel; clicking a tab re-expands it
  el("admin-tabs-toggle").dispatch("click");
  assert.equal(el("upload-section").hidden, true);
  assert.equal(el("admin-tabs-toggle").attrs["aria-expanded"], "false");
  assert.equal(el("admin-tabs-toggle").textContent, "Show");
  assert.equal(el("admin-tabs-shell").classList.contains("collapsed"), true);

  el("admin-tablist").dispatch("click", { target: tabTarget("collections") });
  assert.equal(el("collections-section").hidden, false);
  assert.equal(el("admin-tabs-toggle").attrs["aria-expanded"], "true");
  assert.equal(el("admin-tabs-toggle").textContent, "Hide");
  assert.equal(el("admin-tabs-shell").classList.contains("collapsed"), false);
});
