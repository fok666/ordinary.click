// Unit tests for site/admin/upload.js (content-type fallback, SHA-256 + presigned S3 multipart upload).
// fetch and localStorage are replaced per test by recording fakes; crypto.subtle, File and
// FormData stay real, and fetchAuthed from admin/auth.js is the real collaborator.
// Run: node --test tests/test_admin_upload.js

import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { uploadContentType, uploadFile } from "../site/admin/upload.js";

const GLOBAL_NAMES = ["fetch", "localStorage"];
const S3_URL = "https://bucket.s3.amazonaws.com/";
const HASH_OF_X = "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881";

let saved;
let env;

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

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

function installFakes(s3Status) {
  env = { fetchCalls: [], local: fakeStorage() };
  const presign = {
    url: S3_URL,
    fields: { key: `originals/${HASH_OF_X}.jpg`, policy: "p" },
    key: `originals/${HASH_OF_X}.jpg`,
    id: HASH_OF_X,
  };
  const routes = {
    "/api/admin/uploads": () => jsonResponse(presign),
    [S3_URL]: () =>
      s3Status === 204
        ? { ok: true, status: 204, statusText: "No Content", json: async () => null }
        : { ok: false, status: s3Status, statusText: "Forbidden", json: async () => null },
  };
  setGlobal("fetch", async (url, init = {}) => {
    env.fetchCalls.push({ url: String(url), init });
    const route = routes[String(url)];
    if (!route) return jsonResponse({ error: "unrouted" }, 404, "Not Found");
    return route();
  });
  setGlobal("localStorage", env.local);
  env.local.setItem("oc.tokens", JSON.stringify({ id_token: "tok" }));
}

function header(init, name) {
  const h = init.headers || {};
  const key = Object.keys(h).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : h[key];
}

beforeEach(() => {
  saved = {};
  for (const n of GLOBAL_NAMES) saved[n] = Object.getOwnPropertyDescriptor(globalThis, n);
});

afterEach(() => {
  for (const n of GLOBAL_NAMES) {
    if (saved[n]) Object.defineProperty(globalThis, n, saved[n]);
    else delete globalThis[n];
  }
});

test("uploadContentType: empty MIME falls back to image/jpeg, image/* is kept", () => {
  const unknown = new File(["x"], "a.jpg", { type: "" });
  const png = new File(["x"], "b.png", { type: "image/png" });
  assert.equal(uploadContentType(unknown), "image/jpeg");
  assert.equal(uploadContentType(png), "image/png");
});

test("uploadContentType: non-image MIME is rejected with null", () => {
  const text = new File(["x"], "a.txt", { type: "text/plain" });
  assert.equal(uploadContentType(text), null);
});

test("uploadFile: presigns with hash then POSTs the ordered FormData to the S3 url", async () => {
  installFakes(204);
  const file = new File(["x"], "sunset.jpg", { type: "image/jpeg" });

  assert.equal(await uploadFile(file), HASH_OF_X);

  assert.equal(env.fetchCalls.length, 2);
  const [api, s3] = env.fetchCalls;

  assert.equal(api.url, "/api/admin/uploads");
  assert.equal(api.init.method, "POST");
  assert.equal(header(api.init, "authorization"), "Bearer tok");
  assert.deepEqual(JSON.parse(api.init.body), {
    hash: HASH_OF_X,
    filename: "sunset.jpg",
    contentType: "image/jpeg",
  });

  assert.equal(s3.url, S3_URL);
  assert.equal(s3.init.method, "POST");
  assert.ok(s3.init.body instanceof FormData);
  assert.deepEqual([...s3.init.body.keys()], ["key", "policy", "file"]);
  assert.equal(s3.init.body.get("key"), `originals/${HASH_OF_X}.jpg`);
  assert.equal(s3.init.body.get("policy"), "p");
});

test("uploadFile: rejects with the status when the S3 POST is not ok", async () => {
  installFakes(403);
  const file = new File(["x"], "sunset.jpg", { type: "image/jpeg" });

  await assert.rejects(
    uploadFile(file),
    (err) => err instanceof Error && err.message.includes("403"),
  );
});

function presignBody() {
  return JSON.parse(env.fetchCalls.find((c) => c.url === "/api/admin/uploads").init.body);
}

test("uploadFile: calls metaFor once with the hash and merges its fields into the presign body", async () => {
  installFakes(204);
  const file = new File(["x"], "sunset.jpg", { type: "image/jpeg" });
  const metaArgs = [];
  const metaFor = (...args) => {
    metaArgs.push(args);
    return {
      categories: ["nature"],
      collectionId: "c_travel",
      description: "Dawn #mist",
      latitude: 46.5197,
      longitude: 7.9597,
    };
  };

  await uploadFile(file, metaFor);

  assert.deepEqual(metaArgs, [[HASH_OF_X]]);
  assert.deepEqual(presignBody(), {
    hash: HASH_OF_X,
    filename: "sunset.jpg",
    contentType: "image/jpeg",
    categories: ["nature"],
    collectionId: "c_travel",
    description: "Dawn #mist",
    latitude: 46.5197,
    longitude: 7.9597,
  });
  assert.equal(env.fetchCalls.length, 2);
  const s3 = env.fetchCalls[1];
  assert.equal(s3.url, S3_URL);
  assert.deepEqual([...s3.init.body.keys()], ["key", "policy", "file"]);
});

test("uploadFile: zero latitude and longitude from metaFor are kept in the body", async () => {
  installFakes(204);
  const file = new File(["x"], "equator.jpg", { type: "image/jpeg" });

  await uploadFile(file, () => ({ latitude: 0, longitude: 0 }));

  assert.deepEqual(presignBody(), {
    hash: HASH_OF_X,
    filename: "equator.jpg",
    contentType: "image/jpeg",
    latitude: 0,
    longitude: 0,
  });
});

test("uploadFile: metaFor returning {} sends exactly the Slice 1 body", async () => {
  installFakes(204);
  const file = new File(["x"], "old.jpg", { type: "image/jpeg" });

  await uploadFile(file, () => ({}));

  assert.deepEqual(presignBody(), {
    hash: HASH_OF_X,
    filename: "old.jpg",
    contentType: "image/jpeg",
  });
});

test("uploadFile: no metaFor sends exactly the Slice 1 body and still POSTs to S3", async () => {
  installFakes(204);
  const file = new File(["x"], "sunset.jpg", { type: "image/jpeg" });

  await uploadFile(file);

  assert.deepEqual(presignBody(), {
    hash: HASH_OF_X,
    filename: "sunset.jpg",
    contentType: "image/jpeg",
  });
  assert.equal(env.fetchCalls.length, 2);
  assert.equal(env.fetchCalls[1].url, S3_URL);
});
