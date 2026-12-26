// Unit tests for site/admin/google-photos.js (Google Photos Picker client).
// gis, fetch, openWindow, sleep, now and doc are injected fakes; no network.
// Run: node --test tests/test_admin_google_photos.js

import test from "node:test";
import assert from "node:assert/strict";
import { createGooglePhotos, fileNameFor, isMobileBrowser } from "../site/admin/google-photos.js";

const API = "https://photospicker.googleapis.com/v1";
const PICKER = "https://photos.google.com/picker/abc";
const SID = "sess-1";
const BASE = "https://lh3.googleusercontent.com/item";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function resp(status, { json, type = "application/json", bytes } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (k.toLowerCase() === "content-type" ? type : null) },
    json: async () => json,
    arrayBuffer: async () => {
      throw new Error("downloads read blob(), not arrayBuffer()");
    },
    blob: async () => new Blob([bytes || new Uint8Array()], { type }),
  };
}

function photo(n, { type = "PHOTO", filename = `IMG_${n}.HEIC` } = {}) {
  return { id: `m${n}`, type, mediaFile: { baseUrl: `${BASE}${n}`, mimeType: "image/heif", filename } };
}

// Routes: { session: [responses for GET /sessions/<id>], pages: [list pages], downloads: {n: resp} }
function env({ win = {}, session, pages, downloads = {}, polls, pickerUri = PICKER } = {}) {
  const e = { calls: [], order: [], stages: [], progress: [], blocked: [], sessions: [], sleeps: [], t: 1_000_000, listeners: new Set() };
  const sessionResps = session || [resp(200, { json: { id: SID, mediaItemsSet: true } })];
  const pageResps = pages || [resp(200, { json: { mediaItems: [photo(1)] } })];
  let si = 0;
  let pi = 0;
  e.window = win;
  e.fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    const headers = init.headers || {};
    e.calls.push({ url, method, headers, body: init.body });
    e.order.push(`fetch ${method} ${url}`);
    if (headers.Authorization) {
      const host = new URL(url).host;
      assert.ok(
        host === "photospicker.googleapis.com" || host === "lh3.googleusercontent.com",
        `token sent to ${host}`,
      );
      assert.equal(headers.Authorization, "Bearer T");
    }
    if (method === "POST" && url === `${API}/sessions`) {
      return resp(200, {
        json: { id: SID, pickerUri, mediaItemsSet: false, pollingConfig: { pollInterval: "2s", timeoutIn: "600s" } },
      });
    }
    if (method === "GET" && url === `${API}/sessions/${SID}`) {
      if (polls) return polls(e);
      return sessionResps[Math.min(si++, sessionResps.length - 1)];
    }
    if (method === "DELETE" && url === `${API}/sessions/${SID}`) return resp(200, { json: {} });
    if (method === "GET" && url.startsWith(`${API}/mediaItems?`)) return pageResps[pi++];
    if (url.startsWith(BASE) && url.endsWith("=d")) {
      const n = url.slice(BASE.length, -2);
      return downloads[n] || resp(200, { type: "image/jpeg", bytes: JPEG });
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  e.doc = {
    hidden: false,
    addEventListener: (t, f) => t === "visibilitychange" && e.listeners.add(f),
    removeEventListener: (t, f) => t === "visibilitychange" && e.listeners.delete(f),
  };
  e.token = { access_token: "T", expires_in: 3600 };
  e.gis = () => ({
    accounts: {
      oauth2: {
        initTokenClient: (cfg) => {
          e.inits = (e.inits || 0) + 1;
          e.cfg = cfg;
          return { requestAccessToken: () => queueMicrotask(() => cfg.callback(e.token)) };
        },
      },
    },
  });
  e.gp = createGooglePhotos({
    clientId: "cid",
    gis: e.gis,
    fetch: e.fetch,
    openWindow: (u) => {
      e.order.push(`open ${u}`);
      return e.window;
    },
    sleep: async (ms) => {
      e.sleeps.push(ms);
      e.t += ms;
    },
    now: () => e.t,
    doc: e.doc,
  });
  e.opts = (max = 1) => ({
    max,
    onStage: (s, p) => (p ? e.progress.push([s, p]) : e.stages.push(s)),
    onBlocked: (u) => e.blocked.push(u),
    onSession: (u) => e.sessions.push(u),
  });
  return e;
}

test("fileNameFor replaces the extension with the content type's", () => {
  assert.equal(fileNameFor("IMG_4227.HEIC", "image/jpeg"), "IMG_4227.jpg");
  assert.equal(fileNameFor("a.png", "image/png"), "a.png");
  assert.equal(fileNameFor("noext", "image/webp"), "noext.webp");
  assert.equal(fileNameFor("x.jpeg", "image/jpeg"), "x.jpg");
});

test("connect stores the token and connected() turns false after expiry", async () => {
  const e = env();
  assert.equal(e.gp.connected(), false);
  await e.gp.connect();
  assert.equal(e.cfg.client_id, "cid");
  assert.equal(e.cfg.scope, "https://www.googleapis.com/auth/photospicker.mediaitems.readonly");
  assert.equal(e.gp.connected(), true);
  e.t += 3600 * 1000;
  assert.equal(e.gp.connected(), false);
  // A second connect reuses the token client
  await e.gp.connect();
  assert.equal(e.inits, 1);
  assert.equal(e.gp.connected(), true);
  e.gp.disconnect();
  assert.equal(e.gp.connected(), false);
});

test("connect rejects when sign-in is cancelled or fails", async () => {
  const e = env();
  e.token = { error: "access_denied" };
  await assert.rejects(e.gp.connect(), { message: "Google sign-in was cancelled." });
  assert.equal(e.gp.connected(), false);
  const e2 = env();
  const gp = createGooglePhotos({
    clientId: "cid",
    gis: () => ({ accounts: { oauth2: { initTokenClient: (cfg) => ({ requestAccessToken: () => cfg.error_callback({ type: "popup_closed" }) }) } } }),
    fetch: e2.fetch,
    sleep: async () => {},
    now: () => 0,
    doc: e2.doc,
  });
  await assert.rejects(gp.connect(), { message: "Google sign-in was cancelled." });
});

test("pick creates the session before opening the picker URL directly", async () => {
  const e = env();
  await e.gp.connect();
  const res = await e.gp.pick(e.opts(1));
  assert.equal(e.order[0], `fetch POST ${API}/sessions`);
  assert.equal(e.order[1], `open ${PICKER}/autoclose`);
  const post = e.calls[0];
  assert.deepEqual(JSON.parse(post.body), { pickingConfig: { maxItemCount: "1" } });
  assert.equal(post.headers.Authorization, "Bearer T");
  assert.deepEqual(e.blocked, []);
  assert.equal(res.files.length, 1);
});

test("blocked popup reports the link and still finishes", async () => {
  const e = env({ win: null });
  await e.gp.connect();
  const res = await e.gp.pick(e.opts(50));
  assert.deepEqual(e.blocked, [`${PICKER}/autoclose`]);
  assert.equal(JSON.parse(e.calls[0].body).pickingConfig.maxItemCount, "50");
  assert.equal(res.files.length, 1);
  assert.equal(res.skipped, 0);
});

test("polls until mediaItemsSet, pages through items, downloads =d, deletes the session", async () => {
  const e = env({
    session: [
      resp(200, { json: { id: SID, mediaItemsSet: false, pollingConfig: { pollInterval: "2s", timeoutIn: "500s" } } }),
      resp(200, { json: { id: SID, mediaItemsSet: true } }),
    ],
    pages: [
      resp(200, { json: { mediaItems: [photo(1)], nextPageToken: "p2" } }),
      resp(200, { json: { mediaItems: [photo(2, { filename: "b.png" })] } }),
    ],
    downloads: { 2: resp(200, { type: "image/png; charset=binary", bytes: new Uint8Array([9, 8]) }) },
  });
  await e.gp.connect();
  const res = await e.gp.pick(e.opts(50));
  const polls = e.calls.filter((c) => c.method === "GET" && c.url === `${API}/sessions/${SID}`);
  assert.equal(polls.length, 2);
  assert.deepEqual(e.sleeps, [2000]);
  const lists = e.calls.filter((c) => c.url.startsWith(`${API}/mediaItems?`)).map((c) => new URL(c.url).searchParams);
  assert.equal(lists.length, 2);
  assert.equal(lists[0].get("sessionId"), SID);
  assert.equal(lists[0].get("pageSize"), "100");
  assert.equal(lists[0].get("pageToken"), null);
  assert.equal(lists[1].get("pageToken"), "p2");
  const dls = e.calls.filter((c) => c.url.startsWith(BASE));
  assert.deepEqual(dls.map((c) => c.url), [`${BASE}1=d`, `${BASE}2=d`]);
  assert.ok(dls.every((c) => c.headers.Authorization === "Bearer T"));
  assert.ok(e.calls.some((c) => c.method === "DELETE" && c.url === `${API}/sessions/${SID}`));
  assert.deepEqual(e.stages, ["opening", "waiting", "downloading"]);
  assert.equal(res.skipped, 0);
  assert.deepEqual(res.files.map((f) => [f.name, f.type]), [["IMG_1.jpg", "image/jpeg"], ["b.png", "image/png"]]);
  assert.ok(res.files[0] instanceof File);
  assert.deepEqual(new Uint8Array(await res.files[0].arrayBuffer()), JPEG);
  assert.deepEqual(new Uint8Array(await res.files[1].arrayBuffer()), new Uint8Array([9, 8]));
  assert.equal(e.listeners.size, 0);
});

test("skips videos, unsupported types and failed downloads", async () => {
  const e = env({
    pages: [resp(200, { json: { mediaItems: [photo(1, { type: "VIDEO" }), photo(2), photo(3), photo(4)] } })],
    downloads: {
      2: resp(200, { type: "image/heif", bytes: new Uint8Array([1]) }),
      3: resp(500),
    },
  });
  await e.gp.connect();
  const res = await e.gp.pick(e.opts(50));
  assert.equal(res.files.length, 1);
  assert.equal(res.files[0].name, "IMG_4.jpg");
  assert.equal(res.skipped, 3);
  assert.ok(!e.calls.some((c) => c.url === `${BASE}1=d`));
});

test("gives up after 10 minutes with the not-chosen message", async () => {
  const e = env({
    session: [resp(200, { json: { id: SID, mediaItemsSet: false, pollingConfig: { pollInterval: "60s", timeoutIn: "9999s" } } })],
  });
  await e.gp.connect();
  await assert.rejects(e.gp.pick(e.opts(1)), { message: "No photos were chosen in Google Photos." });
  assert.ok(e.sleeps.length >= 9 && e.sleeps.length <= 11);
  assert.ok(e.calls.some((c) => c.method === "DELETE" && c.url === `${API}/sessions/${SID}`));
  assert.equal(e.listeners.size, 0);
});

test("timeoutIn 0 stops with the not-chosen message", async () => {
  const e = env({
    session: [resp(200, { json: { id: SID, mediaItemsSet: false, pollingConfig: { pollInterval: "3s", timeoutIn: "0s" } } })],
  });
  await e.gp.connect();
  await assert.rejects(e.gp.pick(e.opts(1)), { message: "No photos were chosen in Google Photos." });
  assert.deepEqual(e.sleeps, []);
});

test("401 disconnects", async () => {
  const e = env({ session: [resp(401)] });
  await e.gp.connect();
  await assert.rejects(e.gp.pick(e.opts(1)), { message: "Google Photos sign-in expired. Connect again." });
  assert.equal(e.gp.connected(), false);
  assert.ok(e.calls.some((c) => c.method === "DELETE"));
});

test("401 on a download disconnects", async () => {
  const e = env({ downloads: { 1: resp(401) } });
  await e.gp.connect();
  await assert.rejects(e.gp.pick(e.opts(1)), { message: "Google Photos sign-in expired. Connect again." });
  assert.equal(e.gp.connected(), false);
});

test("other API failures report the status; a failing DELETE is ignored", async () => {
  const e = env({ pages: [resp(503)] });
  const del = e.fetch;
  e.fetch = async (url, init = {}) => {
    if (init.method === "DELETE") throw new Error("network");
    return del(url, init);
  };
  // rebuild with the throwing DELETE
  const gp = createGooglePhotos({
    clientId: "cid", gis: e.gis, fetch: e.fetch, openWindow: () => ({}),
    sleep: async () => {}, now: () => e.t, doc: e.doc,
  });
  await gp.connect();
  await assert.rejects(gp.pick({ max: 1 }), { message: "Google Photos failed: 503" });
});

test("wakes early when the page becomes visible again", async () => {
  let release;
  const e = env({
    session: [
      resp(200, { json: { id: SID, mediaItemsSet: false, pollingConfig: { pollInterval: "3s" } } }),
      resp(200, { json: { id: SID, mediaItemsSet: true } }),
    ],
  });
  const gp = createGooglePhotos({
    clientId: "cid", gis: e.gis, fetch: e.fetch, openWindow: () => ({}),
    sleep: () => new Promise((r) => { release = r; }), // never resolves on its own
    now: () => e.t, doc: e.doc,
  });
  await gp.connect();
  const p = gp.pick({ max: 1 });
  while (e.listeners.size === 0 || !release) await new Promise((r) => setTimeout(r, 0));
  e.doc.hidden = false;
  for (const f of [...e.listeners]) f();
  const res = await p;
  assert.equal(res.files.length, 1);
  assert.equal(e.listeners.size, 0);
});

test("abort during waiting rejects AbortError, closes the window, deletes the session and stops polling", async () => {
  const e = env({
    session: [resp(200, { json: { id: SID, mediaItemsSet: false, pollingConfig: { pollInterval: "3s" } } })],
  });
  const win = { closed: false, close() { this.closed = true; } };
  let sleeping = false;
  const gp = createGooglePhotos({
    clientId: "cid", gis: e.gis, fetch: e.fetch, openWindow: () => win,
    sleep: () => ((sleeping = true), new Promise(() => {})), // never resolves on its own
    now: () => e.t, doc: e.doc,
  });
  await gp.connect();
  const ctrl = new AbortController();
  const p = gp.pick({ max: 1, signal: ctrl.signal });
  while (!sleeping) await new Promise((r) => setTimeout(r, 0));
  ctrl.abort();
  await assert.rejects(p, { name: "AbortError" });
  const polls = e.calls.filter((c) => c.method === "GET" && c.url === `${API}/sessions/${SID}`);
  assert.equal(polls.length, 1);
  assert.equal(e.calls.filter((c) => c.method === "DELETE" && c.url === `${API}/sessions/${SID}`).length, 1);
  assert.equal(win.closed, true);
  assert.equal(e.calls.filter((c) => c.url.includes("/mediaItems")).length, 0);
  assert.equal(e.listeners.size, 0);
});

test("abort before the session request answers rejects AbortError, deletes the session and opens no window", async () => {
  const e = env();
  let release;
  const gate = new Promise((r) => (release = r));
  const fetch = async (url, init = {}) => {
    if ((init.method || "GET") === "POST") await gate;
    return e.fetch(url, init);
  };
  let opened = 0;
  const gp = createGooglePhotos({
    clientId: "cid", gis: e.gis, fetch, openWindow: () => ((opened += 1), {}),
    sleep: async () => {}, now: () => e.t, doc: e.doc,
  });
  await gp.connect();
  const ctrl = new AbortController();
  const p = gp.pick({ max: 1, signal: ctrl.signal });
  ctrl.abort();
  release();
  await assert.rejects(p, { name: "AbortError" });
  assert.equal(e.calls.filter((c) => c.method === "GET" && c.url === `${API}/sessions/${SID}`).length, 0);
  assert.equal(e.calls.filter((c) => c.method === "DELETE" && c.url === `${API}/sessions/${SID}`).length, 1);
  assert.equal(e.calls.filter((c) => c.url.startsWith(BASE)).length, 0);
  assert.equal(opened, 0);
});

test("abort during downloading stops before the next download", async () => {
  const ctrl = new AbortController();
  const e = env({ pages: [resp(200, { json: { mediaItems: [photo(1), photo(2)] } })] });
  const fetch = async (url, init = {}) => {
    const r = await e.fetch(url, init);
    if (url === `${BASE}1=d`) ctrl.abort();
    return r;
  };
  const gp = createGooglePhotos({
    clientId: "cid", gis: e.gis, fetch, openWindow: () => ({}), sleep: async () => {}, now: () => e.t, doc: e.doc,
  });
  await gp.connect();
  await assert.rejects(gp.pick({ max: 2, signal: ctrl.signal }), { name: "AbortError" });
  assert.equal(e.calls.filter((c) => c.url === `${BASE}2=d`).length, 0);
  assert.equal(e.calls.filter((c) => c.method === "DELETE").length, 1);
});

test("onSession reports the picker link once, whether the window opened or was blocked", async () => {
  for (const win of [{}, null]) {
    const e = env({ win });
    await e.gp.connect();
    await e.gp.pick(e.opts(1));
    assert.deepEqual(e.sessions, [`${PICKER}/autoclose`]);
  }
});

test("a network failure on a poll keeps polling and still returns the files", async () => {
  let n = 0;
  const e = env({
    polls: () => {
      n += 1;
      if (n === 1) throw new TypeError("Failed to fetch");
      return resp(200, { json: { id: SID, mediaItemsSet: true } });
    },
  });
  await e.gp.connect();
  const res = await e.gp.pick(e.opts(1));
  assert.equal(n, 2);
  assert.deepEqual(e.sleeps, [2000]);
  assert.equal(res.files.length, 1);
});

test("network failures on every poll still give up after 10 minutes", async () => {
  const e = env({
    polls: () => {
      throw new TypeError("Failed to fetch");
    },
  });
  await e.gp.connect();
  await assert.rejects(e.gp.pick(e.opts(1)), { message: "No photos were chosen in Google Photos." });
  assert.ok(e.calls.some((c) => c.method === "DELETE" && c.url === `${API}/sessions/${SID}`));
});

test("a poll interval under a second sleeps 1000 ms", async () => {
  const e = env({
    session: [
      resp(200, { json: { id: SID, mediaItemsSet: false, pollingConfig: { pollInterval: "0s", timeoutIn: "500s" } } }),
      resp(200, { json: { id: SID, mediaItemsSet: true } }),
    ],
  });
  await e.gp.connect();
  await e.gp.pick(e.opts(1));
  assert.deepEqual(e.sleeps, [1000]);
});

test("a picker address off Google rejects, opens no window and deletes the session", async () => {
  for (const uri of ["https://evil.example/picker", "http://photos.google.com/picker/abc", "https://photos.google.com.evil.example/p", "not a url"]) {
    const e = env({ pickerUri: uri });
    await e.gp.connect();
    await assert.rejects(e.gp.pick(e.opts(1)), { message: "Google Photos failed: bad picker address" }, uri);
    assert.equal(e.order.filter((o) => o.startsWith("open ")).length, 0, uri);
    assert.deepEqual(e.sessions, [], uri);
    assert.equal(e.calls.filter((c) => c.method === "GET").length, 0, uri);
    assert.equal(e.calls.filter((c) => c.method === "DELETE" && c.url === `${API}/sessions/${SID}`).length, 1, uri);
  }
});

test("a download address off googleusercontent.com is skipped without a request", async () => {
  const off = ["https://evil.example/x", "http://lh3.googleusercontent.com/y", "https://googleusercontent.com.evil.example/z", "::"];
  const items = off.map((baseUrl, i) => ({ id: `x${i}`, type: "PHOTO", mediaFile: { baseUrl, filename: `x${i}.jpg` } }));
  const e = env({ pages: [resp(200, { json: { mediaItems: [...items, photo(1)] } })] });
  await e.gp.connect();
  const res = await e.gp.pick(e.opts(50));
  assert.equal(res.files.length, 1);
  assert.equal(res.skipped, off.length);
  assert.equal(e.calls.filter((c) => !c.url.startsWith(API) && !c.url.startsWith(BASE)).length, 0);
  assert.equal(e.calls.filter((c) => c.url.startsWith("http://")).length, 0);
});

test("downloading reports progress per item", async () => {
  const e = env({ pages: [resp(200, { json: { mediaItems: [photo(1), photo(2)] } })] });
  await e.gp.connect();
  await e.gp.pick(e.opts(50));
  assert.deepEqual(e.stages, ["opening", "waiting", "downloading"]);
  assert.deepEqual(e.progress, [
    ["downloading", { current: 1, total: 2 }],
    ["downloading", { current: 2, total: 2 }],
  ]);
});

test("isMobileBrowser detects coarse pointer, userAgentData.mobile and mobile UAs", () => {
  assert.equal(isMobileBrowser({ matchMedia: () => ({ matches: true }) }), true);
  assert.equal(isMobileBrowser({ navigator: { userAgentData: { mobile: true } } }), true);
  assert.equal(
    isMobileBrowser({
      matchMedia: () => ({ matches: false }),
      navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36 EdgA/130.0" },
    }),
    true,
  );
  assert.equal(
    isMobileBrowser({
      matchMedia: () => ({ matches: false }),
      navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 EdgiOS/130.0 Mobile/15E148 Safari/605.1.15" },
    }),
    true,
  );
  assert.equal(
    isMobileBrowser({
      matchMedia: () => ({ matches: false }),
      navigator: { userAgentData: { mobile: false }, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Edg/130.0" },
    }),
    false,
  );
});

test("default openWindow skips globalThis.open on mobile browsers and reports the link via onSession/onBlocked", async () => {
  const e = env();
  const origMatchMedia = globalThis.matchMedia;
  const origOpen = globalThis.open;
  let openCalls = 0;
  globalThis.matchMedia = (q) => ({ matches: q === "(pointer: coarse)" });
  globalThis.open = () => {
    openCalls += 1;
    return {};
  };
  try {
    const gp = createGooglePhotos({
      clientId: "cid",
      gis: e.gis,
      fetch: e.fetch,
      sleep: async () => {},
      now: () => e.t,
      doc: e.doc,
    });
    await gp.connect();
    const res = await gp.pick(e.opts(1));
    assert.equal(openCalls, 0);
    assert.deepEqual(e.sessions, [`${PICKER}/autoclose`]);
    assert.deepEqual(e.blocked, [`${PICKER}/autoclose`]);
    assert.equal(res.files.length, 1);
  } finally {
    globalThis.matchMedia = origMatchMedia;
    globalThis.open = origOpen;
  }
});
