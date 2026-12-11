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
  "confirm",
  "document",
  "window",
];

const IDS = [
  "auth-nav", "upload-section", "admin-dropzone", "upload-file-input", "btn-new-collection",
  "upload-status", "collections-list", "tags-list", "photos-grid", "upload-modal", "upload-list",
  "upload-close", "meta-modal", "meta-form", "meta-id", "meta-desc", "meta-categories", "meta-chips",
  "meta-tag-input", "meta-ai-tags-section", "meta-ai-tags-list", "meta-ai-add-all", "meta-ai-dismiss",
  "meta-collection", "meta-lat", "meta-lng", "meta-cancel",
  "collection-modal", "collection-modal-title", "collection-form", "collection-id", "collection-title",
  "collection-desc", "collection-cancel", "drag-drop-overlay",
];

let saved;
let server;
let origin;
let els;
let caseNo = 0;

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
  setGlobal("fetch", (url, init) => {
    const target = typeof url === "string" && url.startsWith("/") ? origin + url : url;
    return saved.fetch.value(target, init);
  });
  setGlobal("localStorage", storage());
  setGlobal("sessionStorage", storage());
  setGlobal("location", { href: `${origin}/admin/`, pathname: "/admin/", assign() {} });
  setGlobal("history", { replaceState() {} });
  setGlobal("alert", () => {});
  setGlobal("confirm", () => true);
  setGlobal("document", { readyState: "complete", getElementById: (id) => els[id] ?? null });
  setGlobal("window", {
    addEventListener: (type, fn) => (winListeners[type] ||= []).push(fn),
    removeEventListener() {},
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

afterEach(async () => {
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
