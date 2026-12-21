// Integration test: the admin portal wired end to end. The real scripts/dev-server.py handler runs
// as a subprocess on a free localhost port; the real auth.js, upload.js and admin.js run under a
// minimal fake DOM, with relative fetch URLs routed to the server through real Node fetch.
// Run: node --test tests/test_admin_e2e.js

import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADMIN_JS = path.join(ROOT, "site", "admin", "admin.js");
const INDEX_HTML = path.join(ROOT, "site", "admin", "index.html");

// Loads scripts/dev-server.py unchanged and serves its handler, bound to 127.0.0.1 only
// (the script's own run() binds every interface).
const LAUNCHER = `
import importlib.util, socketserver, sys
spec = importlib.util.spec_from_file_location("dev_server", "scripts/dev-server.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
socketserver.TCPServer.allow_reuse_address = True
with socketserver.TCPServer(("127.0.0.1", int(sys.argv[1])), mod.GalleryDevHandler) as httpd:
    httpd.serve_forever()
`;

const GLOBAL_NAMES = [
  "fetch",
  "localStorage",
  "sessionStorage",
  "location",
  "history",
  "alert",
  "setTimeout",
  "document",
  "window",
];

const IDS = [
  "auth-nav", "admin-tabs-shell", "admin-tablist", "tab-upload", "tab-collections", "tab-ig",
  "tab-count-collections", "tab-count-ig", "admin-tabs-toggle", "collections-section", "catalog-section",
  "upload-section", "ig-section", "ig-archives-list", "admin-dropzone", "upload-file-input", "btn-new-collection",
  "upload-status", "collections-list", "photos-grid", "upload-modal", "upload-list",
  "upload-close", "meta-modal", "meta-form", "meta-id", "meta-desc", "meta-categories", "meta-chips",
  "meta-tag-input", "meta-enhance", "meta-enhance-note", "meta-ai-tags-section", "meta-ai-tags-list", "meta-ai-add-all", "meta-ai-dismiss",
  "meta-collection", "meta-lat", "meta-lng", "meta-cancel", "meta-preview",
  "photo-preview-modal", "photo-preview-close", "photo-preview-img", "photo-preview-caption",
  "meta-location-picker", "meta-location-search", "meta-location-search-btn", "meta-location-attribution",
  "meta-location-results", "meta-location-map", "meta-location-map-btn", "meta-location-recent",
  "collection-modal", "collection-modal-title", "collection-form", "collection-id", "collection-title",
  "collection-desc", "collection-cancel", "drag-drop-overlay", "collection-cover-field", "collection-cover-picker",
  "tag-rename-modal", "tag-rename-title", "tag-rename-form", "tag-rename-old", "tag-rename-input",
  "tag-rename-merge-warning", "tag-rename-cancel", "tag-rename-save",
  "upload-categories", "upload-chips", "upload-tag-input", "upload-collection", "upload-desc",
  "upload-lat", "upload-lng", "upload-meta-clear", "tag-bar", "photos-filter-bar",
  "upload-location-picker", "upload-location-search", "upload-location-search-btn",
  "upload-location-attribution", "upload-location-results", "upload-location-map",
  "upload-location-map-btn", "upload-location-recent",
  "dashboard-error", "meta-error", "collection-error", "tag-rename-error", "upload-retry",
  "upload-modal-title", "meta-modal-title", "meta-save", "collection-save",
  "admin-help-modal", "admin-help-modal-title", "admin-help-close",
  "undo-toasts", "admin-tag-options",
  "bulk-location", "bulk-location-title", "bulk-location-form", "bulk-location-error", "bulk-location-picker",
  "bulk-location-search", "bulk-location-search-btn", "bulk-location-attribution", "bulk-location-results",
  "bulk-lat", "bulk-lng", "bulk-location-map-btn", "bulk-location-map", "bulk-location-recent",
  "bulk-location-cancel", "bulk-location-save",
  "replace-modal", "replace-modal-title", "replace-thumb", "replace-file-input", "replace-status", "replace-cancel", "dashboard-notice",
];

let saved;
let server;
let origin;
let els;
let caseNo = 0;
let alerts;
let nominatim; // requests the in-test Nominatim stub answered, as {url, init}
let nominatimBody;
let requests; // every '/'-relative request admin.js sent, as {method, path}
const inflight = new Set(); // dev-server requests admin.js has not finished

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startServer() {
  const port = await freePort();
  const proc = spawn("python3", ["-B", "-c", LAUNCHER, String(port)], {
    cwd: ROOT,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d));
  let exited = false;
  proc.once("exit", () => (exited = true));
  const url = `http://localhost:${port}`;
  for (let i = 0; i < 100; i++) {
    if (exited) throw new Error(`dev server exited early: ${stderr}`);
    try {
      if ((await fetch(`${url}/api/config`)).ok) return { proc, url };
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  proc.kill();
  throw new Error(`dev server did not start: ${stderr}`);
}

async function stopServer() {
  if (!server) return;
  const { proc } = server;
  server = null;
  if (proc.exitCode === null && proc.signalCode === null) {
    const done = new Promise((r) => proc.once("exit", r));
    proc.kill("SIGKILL");
    await done;
  }
}

function storage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
}

class FakeEl {
  constructor(id) {
    this.id = id;
    this.hidden = false;
    this.value = "";
    this.innerHTML = "";
    this.textContent = "";
    this.files = [];
    this.listeners = {};
  }

  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }

  removeEventListener() {}

  dispatch(type, extra = {}) {
    const ev = { type, target: this, preventDefault() {}, stopPropagation() {}, ...extra };
    for (const fn of (this.listeners[type] || []).slice()) fn.call(this, ev);
    return ev;
  }

  click() {}
}

function loginControl() {
  const control = {
    dataset: { action: "login" },
    closest: (sel) => (sel === "[data-action]" ? control : null),
  };
  return control;
}

// Real fetch, with '/'-relative URLs resolved against the dev server origin.
function installEnvironment() {
  els = Object.fromEntries(IDS.map((id) => [id, new FakeEl(id)]));
  const winListeners = {};
  nominatim = [];
  nominatimBody = [];
  requests = [];
  setGlobal("fetch", (url, init) => {
    if (typeof url === "string" && url.startsWith("https://nominatim.openstreetmap.org/")) {
      nominatim.push({ url, init });
      return Promise.resolve({ ok: true, status: 200, json: async () => nominatimBody });
    }
    if (typeof url === "string" && url.startsWith("/")) requests.push({ method: init?.method ?? "GET", path: url });
    const target = typeof url === "string" && url.startsWith("/") ? origin + url : url;
    const req = saved.fetch.value(target, init);
    inflight.add(req);
    req.finally(() => inflight.delete(req)).catch(() => {});
    return req;
  });
  setGlobal("localStorage", storage());
  setGlobal("sessionStorage", storage());
  setGlobal("location", { href: `${origin}/admin/`, pathname: "/admin/", assign() {} });
  setGlobal("history", { replaceState() {} });
  alerts = [];
  setGlobal("alert", (msg) => void alerts.push(msg));
  setGlobal("document", { readyState: "complete", getElementById: (id) => els[id] ?? null });
  setGlobal("window", {
    addEventListener: (type, fn) => (winListeners[type] ||= []).push(fn),
    removeEventListener() {},
  });
}

// Undo windows (5 s) are held instead of waited out: the test fires them on demand. Other timers stay real.
let undoWindows = [];
function holdUndoWindows() {
  const realSetTimeout = globalThis.setTimeout;
  undoWindows = [];
  setGlobal("setTimeout", (fn, ms, ...rest) => {
    if (ms !== 5000) return realSetTimeout(fn, ms, ...rest);
    const handle = { undoWindow: true };
    undoWindows.push({ handle, fire: fn });
    return handle;
  });
}

// Fires the oldest held undo window and resolves once its DELETE (if any) has settled.
async function fireUndoWindow() {
  const window = undoWindows.shift();
  assert.ok(window, "an undo window is held");
  await window.fire();
}

const undoToastId = () => /data-undo-id="(\d+)"/.exec(els["undo-toasts"].innerHTML)?.[1];
function clickUndo(id) {
  els["undo-toasts"].dispatch("click", {
    target: { closest: (sel) => (sel === "[data-undo-id]" ? { dataset: { undoId: id } } : null) },
  });
}

async function boot() {
  caseNo += 1;
  return import(`../site/admin/admin.js?e2e=${caseNo}`);
}

// Polls until `check` passes, so assertions wait for real network round trips.
async function eventually(check, what) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return check();
    } catch (err) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

beforeEach(async () => {
  saved = {};
  for (const name of GLOBAL_NAMES) saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  server = await startServer();
  origin = server.url;
  installEnvironment();
});

// admin.js keeps loading (e.g. the archive list after the photo grid) after a test's last assertion;
// let those requests and their renders finish before the server and fake DOM are torn down.
async function settle() {
  for (let i = 0; i < 50 && inflight.size; i++) {
    await Promise.allSettled([...inflight]);
    await new Promise((r) => setTimeout(r, 10));
  }
}

afterEach(async () => {
  await settle();
  await stopServer();
  for (const name of GLOBAL_NAMES) {
    if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
    else delete globalThis[name];
  }
});

test("admin-e2e #1: every id admin.js looks up exists in index.html", () => {
  // GIVEN the real admin.js and index.html
  const js = readFileSync(ADMIN_JS, "utf8");
  const html = readFileSync(INDEX_HTML, "utf8");

  // WHEN every string literal passed to document.getElementById is collected
  // (admin.js reaches it through the `$` alias, so both spellings are collected)
  const ids = new Set(
    [...js.matchAll(/(?:document\.getElementById|\$)\(\s*(["'`])([^"'`$]+)\1\s*\)/g)].map((m) => m[2]),
  );

  // THEN each one appears as id="<id>" in index.html
  for (const required of ["meta-chips", "meta-tag-input"]) {
    assert.ok(ids.has(required), `admin.js looks up #${required}`);
  }
  // ids that reach getElementById through a variable (the CONTROL_IDS array) are collected too
  const controlList = /const CONTROL_IDS = \[([^\]]*)\]/.exec(js);
  assert.ok(controlList, "admin.js declares CONTROL_IDS");
  for (const m of controlList[1].matchAll(/"([^"]+)"/g)) ids.add(m[1]);
  assert.ok(ids.has("upload-section"), "admin.js looks up #upload-section");
  assert.ok(ids.size >= 20, `collected ${ids.size} ids`);
  for (const id of ids) {
    assert.ok(html.includes(`id="${id}"`), `index.html has id="${id}"`);
  }
});

test("admin-e2e #2: login click against the dev server signs in and lists the mock photos", async () => {
  // GIVEN the dev server running and admin.js loaded signed out
  const mod = await boot();
  await mod.ready;
  assert.match(els["auth-nav"].innerHTML, /Sign in/);

  // WHEN the login control inside #auth-nav is clicked and the dashboard settles
  els["auth-nav"].dispatch("click", { target: loginControl() });

  // THEN #auth-nav offers Sign out and #photos-grid holds a photo-card per mock photo
  await eventually(() => {
    assert.match(els["auth-nav"].innerHTML, /Sign out/);
    for (let i = 1; i <= 6; i++) {
      assert.ok(
        els["photos-grid"].innerHTML.includes(`<div class="photo-card" data-id="mock_photo_${i}">`),
        `photo-card for mock_photo_${i}`,
      );
    }
  }, "signed-in dashboard");
});

test("admin-e2e #3: uploading a file hashes, presigns, posts and shows the new photo", async () => {
  // GIVEN the dev server running and the admin signed in via dev auth
  const mod = await boot();
  await mod.ready;
  els["auth-nav"].dispatch("click", { target: loginControl() });
  await eventually(() => assert.match(els["auth-nav"].innerHTML, /Sign out/), "dev sign-in");

  // WHEN #upload-file-input fires 'change' with a three-byte file and the upload and refresh settle
  const bytes = Buffer.from([0xff, 0xd8, 0xff]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  els["upload-file-input"].files = [new File([new Uint8Array(bytes)], "e2e.jpg", { type: "" })];
  els["upload-file-input"].dispatch("change");

  // THEN #upload-list reports success and #photos-grid shows a card with the SHA-256 id
  await eventually(() => {
    assert.match(els["upload-list"].innerHTML, /<p class="upload-ok">[^<]*e2e\.jpg/);
    assert.ok(els["photos-grid"].innerHTML.includes(`<div class="photo-card" data-id="${hash}">`), "uploaded photo-card");
  }, "upload and refresh");
  assert.doesNotMatch(els["upload-list"].innerHTML, /upload-fail/);
});

// --- AI tag curation (admin-ai-tags) -------------------------------------------------------------

// A fake control whose closest(sel) resolves to itself for the selectors admin.js delegates on.
function control(props) {
  const c = { dataset: {}, ...props, closest: (sel) => (sel === "button" || sel === "[data-action]" ? c : null) };
  return c;
}

async function signIn() {
  const mod = await boot();
  await mod.ready;
  els["auth-nav"].dispatch("click", { target: loginControl() });
  await eventually(() => {
    assert.ok(els["photos-grid"].innerHTML.includes('data-id="mock_photo_1"'), "photo-card for mock_photo_1");
  }, "signed-in dashboard");
}

function clickEdit(id) {
  els["photos-grid"].dispatch("click", { target: control({ dataset: { action: "edit-photo", id } }) });
}

function clickAi(c) {
  els["meta-ai-tags-section"].dispatch("click", { target: control(c) });
}

async function adminPhoto(id) {
  const res = await fetch(`${origin}/api/admin/photos`);
  assert.equal(res.status, 200);
  return (await res.json()).photos.find((p) => p.id === id);
}

// Submits #meta-form and waits for the save's dashboard refresh to settle (modal closed).
async function submitMeta() {
  els["meta-form"].dispatch("submit");
  await eventually(() => assert.equal(els["meta-modal"].hidden, true), "modal closed after save");
}

test("admin-ai-tags-e2e #1: approving one suggestion and saving persists categories and remaining ai_tags", async () => {
  // GIVEN the dev server and a signed-in admin.js with the edit modal open on mock_photo_1
  await signIn();
  clickEdit("mock_photo_1");
  assert.equal(els["meta-ai-tags-section"].hidden, false);

  // WHEN the "pine" chip is clicked and #meta-form is submitted
  clickAi({ dataset: { action: "approve-ai-tag", tag: "pine" }, className: "ai-tag-chip" });
  await submitMeta();

  // THEN the server (a reload) holds the new categories and the remaining ai_tags
  const photo = await adminPhoto("mock_photo_1");
  assert.deepEqual(photo.categories, ["nature", "forest", "pine"]);
  assert.deepEqual(photo.ai_tags, ["conifer", "wilderness"]);

  // AND reopening Edit shows conifer and wilderness chips but no pine chip
  clickEdit("mock_photo_1");
  const html = els["meta-ai-tags-list"].innerHTML;
  assert.match(html, /conifer/);
  assert.match(html, /wilderness/);
  assert.doesNotMatch(html, /pine/);
  assert.equal(els["meta-ai-tags-section"].hidden, false);
});

test("admin-ai-tags-e2e #2: dismissing suggestions and saving removes ai_tags on the server", async () => {
  // GIVEN the edit modal open on mock_photo_1
  await signIn();
  clickEdit("mock_photo_1");

  // WHEN #meta-ai-dismiss is clicked and #meta-form is submitted
  clickAi({ id: "meta-ai-dismiss" });
  await submitMeta();

  // THEN ai_tags is gone and categories are unchanged
  const photo = await adminPhoto("mock_photo_1");
  assert.ok(!("ai_tags" in photo), "no ai_tags key");
  assert.deepEqual(photo.categories, ["nature", "forest"]);

  // AND reopening Edit leaves the AI section hidden
  clickEdit("mock_photo_1");
  assert.equal(els["meta-ai-tags-section"].hidden, true);
});

test("admin-ai-tags-e2e #3: saving without AI interaction leaves ai_tags untouched", async () => {
  // GIVEN the edit modal open on mock_photo_1
  await signIn();
  clickEdit("mock_photo_1");

  // WHEN only the description is changed and #meta-form is submitted
  els["meta-desc"].value = "New";
  await submitMeta();

  // THEN the description is saved and ai_tags is unchanged
  const photo = await adminPhoto("mock_photo_1");
  assert.equal(photo.description, "New");
  assert.deepEqual(photo.ai_tags, ["conifer", "pine", "wilderness"]);
});

// --- Bulk tag management (admin-tags-e2e) --------------------------------------------------------

function tagBadge(name) {
  const b = {
    tagName: "BUTTON",
    dataset: { name },
    focus() {},
    closest: (sel) => (sel === ".tag-chip" ? b : null),
  };
  return b;
}

function selectTag(name, { shiftKey = false } = {}) {
  els["tag-bar"].dispatch("click", { target: tagBadge(name), shiftKey });
}

function dblClickTag(name) {
  els["tag-bar"].dispatch("dblclick", { target: tagBadge(name) });
}

function clickTagsMenu(action) {
  const mapped = {
    "filter-selected-tag": "filter-tag",
    "rename-selected-tag": "rename-tag",
    "merge-selected-tags": "merge-tags",
    "delete-selected-tags": "delete-tags",
    "clear-tag-selection": "clear-armed",
  }[action] ?? action;
  els["tag-bar"].dispatch("click", { target: control({ dataset: { action: mapped } }) });
}

function clickTag(action, name) {
  if (action === "rename-tag") {
    dblClickTag(name);
  } else if (action === "delete-tag") {
    selectTag(name);
    clickTagsMenu("delete-tags");
  }
}

function submitRename(value) {
  els["tag-rename-input"].value = value;
  els["tag-rename-form"].dispatch("submit");
}

async function tagsListEventually(check, what) {
  await eventually(() => check(els["tag-bar"].innerHTML), what);
}

const hasTagButton = (html, _action, name) =>
  html.includes(`class="tag-chip off" data-name="${name}"`) ||
  html.includes(`class="tag-chip on" data-name="${name}"`);

async function catalogTags() {
  const res = await fetch(`${origin}/api/catalog`);
  assert.equal(res.status, 200);
  return (await res.json()).tags;
}

test("admin-tags-e2e #1: unified tag bar renders selectable pills with counts and hashtag-only filter chips", async () => {
  // GIVEN the real dev server and a signed-in admin.js
  await signIn();

  // WHEN the dashboard settles
  await tagsListEventually((html) => assert.ok(html.includes("data-name="), "tags rendered"), "tag bar");

  // THEN stored tags are selectable pills with counts, and hashtag-only tags are dashed filter chips
  const html = els["tag-bar"].innerHTML;
  assert.ok(hasTagButton(html, "rename-tag", "nature"), "selectable nature pill");
  assert.ok(!html.includes('data-action="rename-tag"'), "rename button hidden until 1 tag selected");
  assert.ok(!html.includes('data-action="delete-tags"'), "delete button hidden until 1+ tags selected");
  assert.ok(
    html.includes('class="tag-chip tag-chip-hashtag" data-name="sunlight" data-hashtag-only="true"'),
    "hashtag-only filter chip",
  );
});

test("admin-tags-e2e #2: renaming water to lake updates the server and refreshes the list", async () => {
  // GIVEN a signed-in admin.js with the tag list rendered
  await signIn();
  await tagsListEventually((html) => assert.ok(hasTagButton(html, "rename-tag", "water")), "water tag");

  // WHEN Rename is clicked for water, the input set to lake and the form submitted
  clickTag("rename-tag", "water");
  submitRename("lake");

  // THEN the modal closes, the server holds the new tag, and the list refreshes
  await eventually(() => assert.equal(els["tag-rename-modal"].hidden, true), "modal closed");
  const photo = await adminPhoto("mock_photo_3");
  assert.deepEqual([...photo.categories].sort(), ["lake", "nature"]);
  await tagsListEventually((html) => {
    assert.ok(hasTagButton(html, "rename-tag", "lake"), "lake rename button");
    assert.ok(!html.includes('data-name="water"'), "no water");
  }, "refreshed tags list");
  assert.deepEqual(alerts, []);
});

test("admin-tags-e2e #3: renaming minimal to STREET merges into the canonical street tag", async () => {
  // GIVEN a signed-in admin.js with the tag list rendered
  await signIn();
  await tagsListEventually((html) => assert.ok(hasTagButton(html, "rename-tag", "minimal")), "minimal tag");

  // WHEN Rename is clicked for minimal and STREET is typed
  clickTag("rename-tag", "minimal");
  els["tag-rename-input"].value = "STREET";
  els["tag-rename-input"].dispatch("input");

  // THEN Save becomes Merge
  assert.equal(els["tag-rename-save"].textContent, "Merge");

  // WHEN the form is submitted
  els["tag-rename-form"].dispatch("submit");

  // THEN the modal closes and the server merged into street
  await eventually(() => assert.equal(els["tag-rename-modal"].hidden, true), "modal closed");
  const photo = await adminPhoto("mock_photo_4");
  assert.deepEqual(photo.categories, ["street"]);
  const tags = await catalogTags();
  assert.equal(tags.find((t) => t.name === "street")?.count, 2);
  assert.ok(!tags.some((t) => t.name === "minimal"), "no minimal in catalog");
});

test("admin-ux-wiring-e2e #32: a rename the dev server rejects with 400 lands in #tag-rename-error", async () => {
  // GIVEN the real dev server, a signed-in admin.js and the rename modal opened for minimal
  await signIn();
  await tagsListEventually((html) => assert.ok(hasTagButton(html, "rename-tag", "minimal")), "minimal tag");
  clickTag("rename-tag", "minimal");

  // WHEN "!!!" is submitted
  submitRename("!!!");

  // THEN the banner names the 400, the modal stays open with the typed text and the server is unchanged
  await eventually(() => {
    assert.equal(els["tag-rename-error"].hidden, false);
    assert.equal(els["tag-rename-error"].innerHTML, "Failed to rename tag: 400 Bad Request");
  }, "rename error banner");
  assert.equal(els["tag-rename-modal"].hidden, false);
  assert.equal(els["tag-rename-input"].value, "!!!");
  assert.deepEqual(alerts, []);
  assert.deepEqual((await adminPhoto("mock_photo_4")).categories, ["street", "minimal"]);
});

test("admin-tags-e2e #4: deleting nature hides it at once, strips it from photos after the undo window and keeps descriptions", async () => {
  // GIVEN a signed-in admin.js with the tag list rendered and the undo window held
  await signIn();
  holdUndoWindows();
  await tagsListEventually((html) => assert.ok(hasTagButton(html, "delete-tag", "nature")), "nature tag");
  const before = {
    p1: (await adminPhoto("mock_photo_1")).description,
    p3: (await adminPhoto("mock_photo_3")).description,
  };

  // WHEN Delete is clicked for nature
  clickTag("delete-tag", "nature");

  // THEN nature is gone from the list at once, the toast offers Undo and the server still holds the tag
  assert.ok(!els["tag-bar"].innerHTML.includes('data-name="nature"'), "nature hidden at once");
  assert.match(els["undo-toasts"].innerHTML, /Deleted tag &quot;nature&quot;\./);
  assert.ok((await adminPhoto("mock_photo_1")).categories.includes("nature"), "no DELETE before the window closes");

  // WHEN the undo window closes
  await fireUndoWindow();

  // THEN the server dropped the tag from both photos, descriptions unchanged, and the toast is gone
  await tagsListEventually((html) => assert.ok(!html.includes('data-name="nature"'), "no nature"), "refreshed tags list");
  const p1 = await adminPhoto("mock_photo_1");
  const p3 = await adminPhoto("mock_photo_3");
  assert.deepEqual(p1.categories, ["forest"]);
  assert.deepEqual(p3.categories, ["water"]);
  assert.equal(p1.description, before.p1);
  assert.equal(p3.description, before.p3);
  assert.equal(els["undo-toasts"].innerHTML, "");
  assert.deepEqual(alerts, []);
});

test("admin-tags-e2e #5: a tag with accents and a space renames and deletes through URL encoding", async () => {
  // GIVEN a signed-in admin.js with the tag list rendered
  await signIn();
  holdUndoWindows();
  await tagsListEventually((html) => assert.ok(hasTagButton(html, "rename-tag", "coffee")), "coffee tag");

  // WHEN coffee is renamed to "Café Crème"
  clickTag("rename-tag", "coffee");
  submitRename("Café Crème");
  await eventually(() => assert.equal(els["tag-rename-modal"].hidden, true), "modal closed");

  // THEN the server holds the new spelling
  assert.deepEqual([...(await adminPhoto("mock_photo_6")).categories].sort(), ["Café Crème", "still-life"]);

  // WHEN the renamed tag is deleted and the undo window closes
  await tagsListEventually((html) => assert.ok(hasTagButton(html, "delete-tag", "Café Crème")), "renamed tag listed");
  clickTag("delete-tag", "Café Crème");
  await fireUndoWindow();

  // THEN it is gone from the server and no alert fired
  await tagsListEventually((html) => assert.ok(!html.includes("Café Crème"), "tag gone"), "refreshed tags list");
  assert.deepEqual((await adminPhoto("mock_photo_6")).categories, ["still-life"]);
  assert.deepEqual(alerts, []);
});

test("admin-tags-e2e #6: Undo restores the tag and sends no DELETE, even if its window fires later", async () => {
  // GIVEN a signed-in admin.js with nature scheduled for deletion
  await signIn();
  holdUndoWindows();
  await tagsListEventually((html) => assert.ok(hasTagButton(html, "delete-tag", "nature")), "nature tag");
  clickTag("delete-tag", "nature");
  assert.ok(!els["tag-bar"].innerHTML.includes('data-name="nature"'));

  // WHEN Undo is clicked
  clickUndo(undoToastId());

  // THEN nature is back in the list, the toast is gone and the server keeps the tag
  assert.ok(hasTagButton(els["tag-bar"].innerHTML, "delete-tag", "nature"), "nature restored");
  assert.equal(els["undo-toasts"].innerHTML, "");
  assert.equal(undoWindows[0].handle.undoWindow, true);
  await undoWindows[0].fire();
  assert.ok((await adminPhoto("mock_photo_1")).categories.includes("nature"), "server kept nature");
  assert.deepEqual(alerts, []);
});

test("admin-photos-e2e #1: deleting a photo hides its card at once and removes it on the server only after the undo window", async () => {
  // GIVEN a signed-in admin.js with the undo window held
  await signIn();
  holdUndoWindows();

  // WHEN Delete is clicked on mock_photo_2
  els["photos-grid"].dispatch("click", { target: control({ dataset: { action: "delete-photo", id: "mock_photo_2" } }) });

  // THEN its card is gone at once and the server still has it
  assert.ok(!els["photos-grid"].innerHTML.includes('data-id="mock_photo_2"'), "card hidden at once");
  assert.ok(await adminPhoto("mock_photo_2"), "no DELETE before the window closes");

  // WHEN the window closes
  await fireUndoWindow();

  // THEN the server no longer has the photo and no alert fired
  assert.equal(await adminPhoto("mock_photo_2"), undefined);
  assert.deepEqual(alerts, []);
});

// --- Collection cover picker (admin-cover-e2e) ---------------------------------------------------

function clickEditCollection(id) {
  els["collections-list"].dispatch("click", { target: control({ dataset: { action: "edit-collection", id } }) });
}

// A control that answers closest() for the picker's [data-action="select-cover"] selector.
function clickCover(id) {
  const c = { dataset: { action: "select-cover", id }, closest: (sel) => (sel === '[data-action="select-cover"]' || sel === "[data-action]" || sel === "button" ? c : null) };
  els["collection-cover-picker"].dispatch("click", { target: c });
}

async function catalogCollection(id) {
  const res = await fetch(`${origin}/api/catalog`);
  assert.equal(res.status, 200);
  return (await res.json()).collections.find((c) => c.id === id);
}

async function openTravelModal() {
  await signIn();
  await eventually(() => assert.ok(els["collections-list"].innerHTML.includes('data-id="c_travel"'), "c_travel listed"), "collections list");
  clickEditCollection("c_travel");
}

async function submitCollection() {
  els["collection-form"].dispatch("submit");
  await eventually(() => assert.equal(els["collection-modal"].hidden, true), "collection modal closed after save");
}

test("admin-cover-e2e #1: editing c_travel shows the picker with Auto and the three ready members, mock_photo_2 selected", async () => {
  // GIVEN the dev server with seeded data and admin.js signed in via the dev login
  // WHEN the Edit button for c_travel is clicked in #collections-list
  await openTravelModal();

  // THEN the cover field is visible and the picker holds Auto, mock_photo_5, mock_photo_2 (selected), mock_photo_1
  assert.equal(els["collection-cover-field"].hidden, false);
  const html = els["collection-cover-picker"].innerHTML;
  const tiles = [...html.matchAll(/<button type="button" class="(cover-option(?: is-selected)?)" data-action="select-cover" data-id="([^"]*)" aria-pressed="(true|false)">(.*?)<\/button>/g)];
  assert.deepEqual(tiles.map((m) => m[2]), ["", "mock_photo_5", "mock_photo_2", "mock_photo_1"]);
  assert.deepEqual(tiles.map((m) => m[1]), ["cover-option", "cover-option", "cover-option is-selected", "cover-option"]);
  assert.deepEqual(tiles.map((m) => m[3]), ["false", "false", "true", "false"]);
  for (const m of tiles.slice(1)) assert.ok(m[4].includes(`src="/thumbs/${m[2]}.jpg"`), `thumb src for ${m[2]}`);
  for (const n of [3, 4, 6]) assert.ok(!html.includes(`mock_photo_${n}`), `no mock_photo_${n}`);
});

test("admin-cover-e2e #2: choosing mock_photo_5 and saving updates the catalog cover", async () => {
  // GIVEN the edit modal open on c_travel
  await openTravelModal();

  // WHEN the mock_photo_5 tile is clicked and #collection-form is submitted
  clickCover("mock_photo_5");
  assert.match(els["collection-cover-picker"].innerHTML, /class="cover-option is-selected" data-action="select-cover" data-id="mock_photo_5"/);
  await submitCollection();

  // THEN no alert was raised and the uncached catalog reflects the new cover
  assert.deepEqual(alerts, []);
  const c = await catalogCollection("c_travel");
  assert.equal(c.coverPhotoId, "mock_photo_5");
  assert.equal(c.cover, "/thumbs/mock_photo_5.jpg");
  assert.equal(c.coverFallback, "/images/mock_photo_5.jpg");
});

test("admin-cover-e2e #3: choosing Auto and saving clears the cover and falls back to the first member", async () => {
  // GIVEN the edit modal open on c_travel
  await openTravelModal();

  // WHEN the Auto tile is clicked and #collection-form is submitted
  clickCover("");
  await submitCollection();

  // THEN no alert was raised and the catalog shows no explicit cover, falling back to mock_photo_1
  assert.deepEqual(alerts, []);
  const c = await catalogCollection("c_travel");
  assert.equal(c.coverPhotoId, null);
  assert.equal(c.cover, "/thumbs/mock_photo_1.jpg");
  assert.equal(c.coverFallback, "/images/mock_photo_1.jpg");
});

// --- Pre-upload metadata (admin-upload-meta-e2e) -------------------------------------------------

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function pickFile(name, bytes) {
  els["upload-file-input"].files = [new File([new Uint8Array(bytes)], name, { type: "" })];
  els["upload-file-input"].dispatch("change");
}

function commitChip(tag) {
  els["upload-tag-input"].value = tag;
  els["upload-tag-input"].dispatch("keydown", { key: "Enter" });
}

test("admin-upload-meta-e2e #1: batch metadata lands on the new photo with no follow-up edits", async () => {
  // GIVEN the dev server, a signed-in admin.js and every pre-upload field filled
  await signIn();
  commitChip("nature");
  els["upload-collection"].value = "c_travel";
  els["upload-desc"].value = "Dawn #mist";
  els["upload-lat"].value = "46.5197";
  els["upload-lng"].value = "7.9597";

  // WHEN a new three-byte file is picked and its upload-ok line shows
  const bytes = Buffer.from([0x01, 0x02, 0x03]);
  const hash = sha256(bytes);
  pickFile("meta.jpg", bytes);
  await eventually(() => assert.match(els["upload-list"].innerHTML, /<p class="upload-ok">[^<]*meta\.jpg/), "upload-ok line");

  // THEN the server holds the metadata on that photo and the collection count grew to 4
  const photo = await adminPhoto(hash);
  assert.ok(photo, "photo listed on the server");
  assert.deepEqual(photo.categories, ["nature"]);
  assert.ok(photo.tags.includes("nature") && photo.tags.includes("mist"), `tags ${JSON.stringify(photo.tags)}`);
  assert.equal(photo.collectionId, "c_travel");
  assert.equal(photo.description, "Dawn #mist");
  assert.equal(photo.latitude, 46.5197);
  assert.equal(photo.longitude, 7.9597);
  assert.equal((await catalogCollection("c_travel")).count, 4);
  assert.deepEqual(alerts, []);
});

test("admin-upload-meta-e2e #2: an already-uploaded photo is left untouched and reported", async () => {
  // GIVEN again.jpg uploaded once with every field blank and the dashboard refreshed
  await signIn();
  const bytes = Buffer.from([0x0a, 0x0b, 0x0c]);
  const hash = sha256(bytes);
  pickFile("again.jpg", bytes);
  await eventually(() => {
    assert.match(els["upload-list"].innerHTML, /<p class="upload-ok">✓ again\.jpg uploaded<\/p>/);
    assert.ok(els["photos-grid"].innerHTML.includes(`data-id="${hash}"`), "photo-card after refresh");
  }, "first upload and refresh");

  // WHEN metadata is filled and the same bytes are picked again
  commitChip("winter");
  els["upload-desc"].value = "Second shoot";
  els["upload-lat"].value = "47.3769";
  els["upload-lng"].value = "8.5417";
  pickFile("again.jpg", bytes);

  // THEN the list reports metadata not applied and the server photo is unchanged
  await eventually(() => {
    assert.ok(
      els["upload-list"].innerHTML.includes(
        '<p class="upload-ok">✓ again.jpg already in gallery; pre-upload metadata not applied</p>',
      ),
      "already-in-gallery line",
    );
  }, "existing-photo report");
  const photo = await adminPhoto(hash);
  assert.deepEqual(photo.categories, []);
  assert.equal(photo.description, "");
  assert.ok(!("latitude" in photo) && !("longitude" in photo), "no coordinates");
});

test("admin-upload-meta-e2e #3: a partial GPS pair alerts and uploads nothing", async () => {
  // GIVEN only a latitude entered
  await signIn();
  els["upload-lat"].value = "46.5197";
  els["upload-lng"].value = "";

  // WHEN a new file is picked
  const bytes = Buffer.from([0x11, 0x22, 0x33]);
  pickFile("gps.jpg", bytes);

  // THEN the alert fires and, after a short settle, the server does not list the file
  await eventually(() => assert.equal(alerts.length, 1), "alert");
  assert.deepEqual(alerts, ["Enter both latitude and longitude as numbers (lat -90..90, lng -180..180), or leave both blank."]);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await adminPhoto(sha256(bytes)), undefined);
});

// --- Admin location picker (admin-location-e2e) --------------------------------------------------

const RECENT_KEY = "oc.recent-locations";

test("admin-location-e2e #1: a place picked by name is saved to the server and recorded in recents", async () => {
  // GIVEN the dev server, a signed-in admin.js, the edit modal open on mock_photo_1 and the Nominatim stub
  nominatimBody = [{ display_name: "Lausanne, Switzerland", lat: "46.5196534", lon: "6.6322731" }];
  await signIn();
  clickEdit("mock_photo_1");

  // WHEN "Lausanne" is searched with Enter, the rendered result is clicked and the form is submitted
  els["meta-location-search"].value = "Lausanne";
  els["meta-location-search"].dispatch("keydown", { key: "Enter" });
  await eventually(() => assert.match(els["meta-location-results"].innerHTML, /Lausanne, Switzerland/), "rendered result");
  els["meta-location-results"].dispatch("click", {
    target: control({ dataset: { action: "pick-place", name: "Lausanne, Switzerland", lat: "46.5196534", lng: "6.6322731" } }),
  });
  await submitMeta();

  // THEN one header-less Nominatim request was made, the server holds the coordinates and recents lead with the place
  assert.equal(nominatim.length, 1);
  assert.deepEqual(Object.keys(nominatim[0].init.headers).map((h) => h.toLowerCase()), ["accept"]);
  const photo = await adminPhoto("mock_photo_1");
  assert.equal(photo.latitude, 46.519653);
  assert.equal(photo.longitude, 6.632273);
  assert.deepEqual(JSON.parse(localStorage.getItem(RECENT_KEY))[0], {
    name: "Lausanne, Switzerland",
    lat: 46.519653,
    lng: 6.632273,
  });
  assert.deepEqual(alerts, []);
});

test("admin-location-e2e #2: a description-only edit leaves coordinates and recents untouched", async () => {
  // GIVEN a signed-in admin.js with seeded recents and the edit modal open on mock_photo_1
  const seeded = '[{"name":"Geneva","lat":46.2044,"lng":6.1432}]';
  await signIn();
  localStorage.setItem(RECENT_KEY, seeded);
  clickEdit("mock_photo_1");

  // WHEN only the description is set and the form is submitted
  els["meta-desc"].value = "New";
  await submitMeta();

  // THEN the server keeps the coordinates, recents are byte-identical and Nominatim was never called
  const photo = await adminPhoto("mock_photo_1");
  assert.equal(photo.description, "New");
  assert.equal(photo.latitude, 47.3769);
  assert.equal(photo.longitude, 8.5417);
  assert.equal(localStorage.getItem(RECENT_KEY), seeded);
  assert.equal(nominatim.length, 0);
});

// --- Batch tag bar (admin-batch-tagging-e2e) -----------------------------------------------------

// Grid click targets: closest(sel) answers from a map and is null otherwise.
function gridTarget(map) {
  return { closest: (sel) => map[sel] ?? null };
}

function selectPhoto(id) {
  const box = {};
  els["photos-grid"].dispatch("click", {
    target: gridTarget({ ".photo-select": box, ".photo-card": { dataset: { id } } }),
  });
}

function clickTileTagDel(id, name) {
  els["photos-grid"].dispatch("click", {
    target: gridTarget({
      ".tile-tag-del": {},
      ".tile-tag": { dataset: { name } },
      ".photo-card": { dataset: { id } },
    }),
  });
}

function clickChip(name) {
  els["tag-bar"].dispatch("click", { target: gridTarget({ ".tag-chip": { dataset: { name } } }) });
}

function clickCard(id) {
  els["photos-grid"].dispatch("click", { target: gridTarget({ ".photo-card": { dataset: { id } } }) });
}

function clickBarAction(action) {
  els["tag-bar"].dispatch("click", { target: gridTarget({ "[data-action]": { dataset: { action } } }) });
}

function cardHtml(id) {
  const html = els["photos-grid"].innerHTML;
  const start = html.indexOf(`data-id="${id}"`);
  assert.ok(start >= 0, `card for ${id}`);
  const next = html.indexOf('class="photo-card', start);
  return html.slice(start, next < 0 ? undefined : next);
}

test("admin-batch-tagging-e2e #1: arming two tags and clicking a photo stamps both in one PUT; Stamp selected handles the batch", async () => {
  // GIVEN the dev server and a signed-in admin.js with "nature" and "forest" armed
  await signIn();
  assert.equal(els["tag-bar"].hidden, false);
  clickChip("nature");
  clickChip("forest");
  assert.match(els["tag-bar"].innerHTML, /2 tags armed — click photos to stamp/);

  // WHEN mock_photo_2 is clicked directly
  clickCard("mock_photo_2");
  await eventually(() => assert.match(els["tag-bar"].innerHTML, /data-name="nature"[^>]*>nature<span class="tag-chip-count">\(3\)<\/span>/), "refreshed tags list");

  // THEN mock_photo_2 gained both tags in one PUT with every other field untouched, and mock_photo_1 was untouched
  const two = await adminPhoto("mock_photo_2");
  assert.deepEqual(two.categories, ["architecture", "street", "nature", "forest"]);
  assert.equal(two.description, "Geometric facade on a cloudy afternoon. #brutalist");
  assert.equal(two.collectionId, "c_travel");
  assert.equal(two.latitude, 47.3686);
  assert.equal(two.longitude, 8.5392);
  assert.deepEqual(two.ai_tags, ["facade", "monochrome", "urban"]);
  const one = await adminPhoto("mock_photo_1");
  assert.deepEqual(one.categories, ["nature", "forest"]);
  assert.equal(one.updatedAt, 1710000000);
  assert.deepEqual(alerts, []);

  // AND Stamp selected still batch-stamps selected photos
  selectPhoto("mock_photo_1");
  selectPhoto("mock_photo_3");
  assert.match(els["tag-bar"].innerHTML, /Stamp selected \(2\)/);
  clickBarAction("stamp-selected");
  await eventually(() => assert.match(els["tag-bar"].innerHTML, /data-name="forest"[^>]*>forest<span class="tag-chip-count">\(3\)<\/span>/), "batch refreshed tags list");
  const three = await adminPhoto("mock_photo_3");
  assert.ok(three.categories.includes("nature"));
  assert.ok(three.categories.includes("forest"));
  assert.deepEqual(alerts, []);
});

test("admin-batch-tagging-e2e #2: an inline tag removal PUTs that photo alone and leaves its other fields", async () => {
  // GIVEN the dev server and a signed-in admin.js
  await signIn();

  // WHEN the x of mock_photo_4's "minimal" tile tag is clicked and the refresh settles
  clickTileTagDel("mock_photo_4", "minimal");
  await eventually(() => {
    assert.doesNotMatch(els["tag-bar"].innerHTML, /data-name="minimal"/);
    assert.doesNotMatch(cardHtml("mock_photo_4"), /class="tile-tag" data-name="minimal"/);
  }, "refreshed tags list and card");

  // THEN the server keeps the other tag, description and coordinates
  const photo = await adminPhoto("mock_photo_4");
  assert.deepEqual(photo.categories, ["street"]);
  assert.equal(photo.description, "Lone cyclist crossing the empty plaza at dawn. #shadows");
  assert.equal(photo.latitude, 47.378);
  assert.equal(photo.longitude, 8.54);
  assert.deepEqual(alerts, []);
});

test("admin-upload-location-e2e #1: picking a searched place in #upload-location-picker attaches GPS on upload and records it in recent locations", async () => {
  // GIVEN a signed-in admin and a Nominatim stub returning Zurich
  await signIn();
  nominatimBody = [{ display_name: "Zürich, Switzerland", lat: "47.3744489", lon: "8.5410422" }];

  // WHEN the admin searches in #upload-location-search, picks the result, and uploads a photo
  els["upload-location-search"].value = "Zurich";
  els["upload-location-search-btn"].dispatch("click");
  await eventually(() => assert.match(els["upload-location-results"].innerHTML, /Zürich, Switzerland/), "upload search results");
  els["upload-location-results"].dispatch("click", {
    target: control({
      dataset: { action: "pick-place", name: "Zürich, Switzerland", lat: "47.3744489", lng: "8.5410422" },
    }),
  });
  assert.equal(els["upload-lat"].value, "47.374449");
  assert.equal(els["upload-lng"].value, "8.541042");

  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xaa]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  els["upload-file-input"].files = [new File([new Uint8Array(bytes)], "zurich.jpg", { type: "image/jpeg" })];
  els["upload-file-input"].dispatch("change");

  // THEN the uploaded photo persists the picked GPS coordinates and oc.recent-locations records Zürich
  await eventually(() => {
    assert.match(els["upload-list"].innerHTML, /<p class="upload-ok">[^<]*zurich\.jpg/);
    assert.ok(els["photos-grid"].innerHTML.includes(`<div class="photo-card" data-id="${hash}">`), "uploaded photo-card");
  }, "uploaded photo with picked GPS");
  const photo = await adminPhoto(hash);
  assert.ok(photo, "uploaded photo stored");
  assert.equal(photo.latitude, 47.374449);
  assert.equal(photo.longitude, 8.541042);
  const recents = JSON.parse(localStorage.getItem("oc.recent-locations") || "[]");
  assert.equal(recents[0]?.name, "Zürich, Switzerland");
  assert.match(els["upload-location-recent"].innerHTML, /Zürich, Switzerland/);

  // AND clicking Clear resets search/results/coords while keeping recent chips available
  els["upload-meta-clear"].dispatch("click");
  assert.equal(els["upload-lat"].value, "");
  assert.equal(els["upload-lng"].value, "");
  assert.equal(els["upload-location-search"].value, "");
  assert.equal(els["upload-location-map"].hidden, true);
  assert.match(els["upload-location-recent"].innerHTML, /Zürich, Switzerland/);
});

test("admin-grid-list-e2e #1: photo cards show pending AI badge, collections show cover thumbnails, and clicking a tag filters #photos-grid", async () => {
  // GIVEN a signed-in admin against the dev server (mock_photo_1 & mock_photo_2 carry 3 ai_tags; c_travel has cover)
  await signIn();

  // THEN photo cards with ai_tags show the pending AI badge while cards without ai_tags omit it
  assert.match(cardHtml("mock_photo_1"), /class="ai-pending-badge"[^>]*>✨ 3<\/span>/);
  assert.match(cardHtml("mock_photo_2"), /class="ai-pending-badge"[^>]*>✨ 3<\/span>/);
  assert.doesNotMatch(cardHtml("mock_photo_3"), /ai-pending-badge/);

  // AND collections render cover thumbnails (and empty collections render the muted placeholder)
  assert.match(els["collections-list"].innerHTML, /<img class="collection-cover-thumb" src="\/thumbs\/mock_photo_2\.jpg"/);
  els["btn-new-collection"].dispatch("click");
  els["collection-title"].value = "Empty Folder";
  els["collection-desc"].value = "";
  els["collection-form"].dispatch("submit");
  await eventually(() => assert.match(els["collections-list"].innerHTML, /Empty Folder/), "empty collection rendered");
  assert.match(els["collections-list"].innerHTML, /class="collection-cover-placeholder"/);

  // WHEN selecting the #water tag pill in #tags-list and clicking Filter in #tags-menu
  selectTag("water");
  clickTagsMenu("filter-selected-tag");

  // THEN #photos-filter-bar activates and #photos-grid shows only mock_photo_3
  assert.equal(els["photos-filter-bar"].hidden, false);
  assert.match(els["photos-filter-bar"].innerHTML, /#water/);
  assert.match(els["photos-filter-bar"].innerHTML, /\(1 of 6\)/);
  assert.ok(els["photos-grid"].innerHTML.includes('data-id="mock_photo_3"'));
  assert.ok(!els["photos-grid"].innerHTML.includes('data-id="mock_photo_1"'));

  // AND clicking Clear filter restores all 6 photos
  els["photos-filter-bar"].dispatch("click", { target: control({ dataset: { action: "clear-tag-filter" } }) });
  assert.equal(els["photos-filter-bar"].hidden, true);
  assert.ok(els["photos-grid"].innerHTML.includes('data-id="mock_photo_1"'));
  assert.ok(els["photos-grid"].innerHTML.includes('data-id="mock_photo_3"'));
});

const tagRequests = () => requests.filter((r) => r.path.startsWith("/api/admin/tags/"));

test("admin-tags-e2e #7: selecting multiple tags supports batch Merge and batch Delete with undo against dev server", async () => {
  // GIVEN the real dev server and a signed-in admin.js with the tag list rendered
  await signIn();
  holdUndoWindows();
  await tagsListEventually((html) => assert.ok(hasTagButton(html, "rename-tag", "water")), "tags loaded");
  assert.ok(hasTagButton(els["tag-bar"].innerHTML, "rename-tag", "forest"), "forest listed");
  requests.length = 0;

  // WHEN water and forest are selected, Merge is clicked and the merge is submitted with "outdoor"
  selectTag("water");
  selectTag("forest");
  clickTagsMenu("merge-selected-tags");
  assert.equal(els["tag-rename-modal"].hidden, false);
  assert.equal(els["tag-rename-title"].textContent, "Merge 2 tags");
  submitRename("outdoor");
  await eventually(() => assert.equal(els["tag-rename-modal"].hidden, true), "merge modal closed");
  await tagsListEventually(
    (html) => assert.ok(hasTagButton(html, "rename-tag", "outdoor") && !html.includes('data-name="water"') && !html.includes('data-name="forest"')),
    "merged to outdoor",
  );

  // THEN exactly one bulk POST was sent to /api/admin/tags/*, no PUT, and the server lists neither source
  assert.deepEqual(tagRequests(), [{ method: "POST", path: "/api/admin/tags/bulk" }]);
  assert.equal(tagRequests().filter((r) => r.method === "PUT").length, 0);
  let names = (await catalogTags()).map((t) => t.name);
  assert.ok(!names.includes("water") && !names.includes("forest"), "catalog dropped water and forest");
  assert.ok(names.includes("outdoor"), "catalog lists outdoor");
  assert.ok(hasTagButton(els["tag-bar"].innerHTML, "rename-tag", "minimal"), "minimal listed");

  // WHEN outdoor and minimal are selected, Delete is clicked and the held undo window fires
  selectTag("outdoor");
  selectTag("minimal");
  clickTagsMenu("delete-selected-tags");
  assert.ok(!els["tag-bar"].innerHTML.includes('data-name="outdoor"'));
  assert.ok(!els["tag-bar"].innerHTML.includes('data-name="minimal"'));
  assert.match(els["undo-toasts"].innerHTML, /Deleted 2 tags\./);
  assert.equal(tagRequests().length, 1, "no request before the undo window closes");
  await fireUndoWindow();
  await tagsListEventually(
    (html) => assert.ok(!html.includes('data-name="outdoor"') && !html.includes('data-name="minimal"')),
    "deleted both tags",
  );

  // THEN exactly one further bulk POST was sent, no DELETE, and neither the server nor the list has the tags
  assert.deepEqual(tagRequests(), [
    { method: "POST", path: "/api/admin/tags/bulk" },
    { method: "POST", path: "/api/admin/tags/bulk" },
  ]);
  assert.equal(tagRequests().filter((r) => r.method === "DELETE").length, 0);
  names = (await catalogTags()).map((t) => t.name);
  assert.ok(!names.includes("outdoor") && !names.includes("minimal"), "catalog dropped outdoor and minimal");
  assert.deepEqual(alerts, []);
});

// --- Bulk location from the tag bar (admin-bulk-location-e2e) ------------------------------------
test("admin-bulk-location-e2e #1: a bulk location run on two selected photos stores the pair on the dev server and keeps their other fields", async () => {
  // GIVEN the dev server and a signed-in admin.js with two ready mock photos selected
  await signIn();
  const before = [await adminPhoto("mock_photo_1"), await adminPhoto("mock_photo_2")];
  selectPhoto("mock_photo_1");
  selectPhoto("mock_photo_2");
  assert.match(els["tag-bar"].innerHTML, /Set location \(2\)/);

  // WHEN the bulk form is opened, filled with 46.5 / 7.25 and submitted, and the run settles
  clickBarAction("set-location");
  assert.equal(els["bulk-location"].hidden, false);
  assert.equal(els["bulk-location-title"].textContent, "Set location for 2 photos");
  els["bulk-lat"].value = "46.5";
  els["bulk-lng"].value = "7.25";
  els["bulk-location-form"].dispatch("submit");
  assert.equal(els["bulk-location"].hidden, true);
  await eventually(() => {
    assert.doesNotMatch(els["tag-bar"].className, /busy/);
    assert.match(els["tag-bar"].innerHTML, /2 photos selected/);
  }, "run settled with the selection kept");

  // THEN the dev server lists both photos at the pair with description and categories unchanged
  for (const prior of before) {
    let now = await adminPhoto(prior.id);
    for (let i = 0; i < 100 && now.latitude !== 46.5; i++) {
      await new Promise((r) => setTimeout(r, 25));
      now = await adminPhoto(prior.id);
    }
    assert.equal(now.latitude, 46.5);
    assert.equal(now.longitude, 7.25);
    assert.equal(now.description, prior.description);
    assert.deepEqual(now.categories, prior.categories);
  }
  assert.deepEqual(alerts, []);
});
