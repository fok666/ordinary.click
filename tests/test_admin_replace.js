// Unit tests for site/admin/replace.js (upload the new file, then POST the replace route with retry).
// upload, post and sleep are injected fakes; no network.
// Run: node --test tests/test_admin_replace.js

import test from "node:test";
import assert from "node:assert/strict";
import { replacePhoto } from "../site/admin/replace.js";

const OLD = "a".repeat(64);
const NEW = "b".repeat(64);
const FILE = { name: "new.jpg" };
const NOT_READY = () => Object.assign(new Error("409"), { status: 409, body: { error: "not ready", retry: true } });

function fakes({ upload = async () => NEW, post = async () => ({ id: NEW }) } = {}) {
  const env = { posts: [], sleeps: [], stages: [] };
  env.opts = {
    upload,
    post: async (path, body) => {
      env.posts.push({ path, body });
      return post(path, body);
    },
    sleep: async (ms) => void env.sleeps.push(ms),
    onStage: (s) => env.stages.push(s),
  };
  return env;
}

test("replacePhoto: same file is refused before calling the route", async () => {
  // GIVEN an upload whose hash equals the old photo id
  const env = fakes({ upload: async () => OLD });
  // WHEN replacing
  // THEN it rejects with the same-file message and never posts
  await assert.rejects(replacePhoto(OLD, FILE, env.opts), { message: "That is the same file." });
  assert.equal(env.posts.length, 0);
});

test("replacePhoto: retries while not ready, then returns the photo", async () => {
  // GIVEN a route that is not ready twice, then succeeds
  let n = 0;
  const env = fakes({
    post: async () => {
      if (++n <= 2) throw NOT_READY();
      return { id: NEW };
    },
  });
  // WHEN replacing
  const photo = await replacePhoto(OLD, FILE, env.opts);
  // THEN it returns the new photo after sleeping 3000ms twice
  assert.equal(photo.id, NEW);
  assert.deepEqual(env.sleeps, [3000, 3000]);
  assert.deepEqual(env.stages, ["uploading", "processing"]);
  assert.equal(env.posts.length, 3);
  assert.equal(env.posts[0].path, `/api/admin/photos/${OLD}/replace`);
  assert.deepEqual(env.posts[0].body, { newId: NEW });
});

test("replacePhoto: gives up after the attempt budget", async () => {
  // GIVEN a route that is never ready
  const env = fakes({ post: async () => { throw NOT_READY(); } });
  // WHEN replacing with 3 attempts
  // THEN it rejects with the 2-minute message after 3 calls, sleeping only between attempts
  await assert.rejects(replacePhoto(OLD, FILE, { ...env.opts, attempts: 3 }), {
    message: "Still processing after 2 minutes. The old photo is unchanged; try again later.",
  });
  assert.equal(env.posts.length, 3);
  assert.deepEqual(env.sleeps, [3000, 3000]);
});

test("replacePhoto: upload failure never calls the route", async () => {
  // GIVEN an upload that fails
  const env = fakes({ upload: async () => { throw new Error("Upload failed: 400 Bad Request"); } });
  // WHEN replacing
  // THEN the message is kept without a double prefix and post is not called
  await assert.rejects(replacePhoto(OLD, FILE, env.opts), { message: "Upload failed: 400 Bad Request" });
  assert.equal(env.posts.length, 0);
});

test("replacePhoto: upload failure without the prefix gets it", async () => {
  const env = fakes({ upload: async () => { throw new Error("Failed to fetch"); } });
  await assert.rejects(replacePhoto(OLD, FILE, env.opts), { message: "Upload failed: Failed to fetch" });
});

const refusal = (status, error) => Object.assign(new Error(String(status)), { status, body: error ? { error } : undefined });

test("replacePhoto: non-retryable 409 surfaces the server reason as a sentence", async () => {
  // GIVEN a 409 without retry
  const env = fakes({ post: async () => { throw refusal(409, "instagram link conflict"); } });
  // WHEN replacing
  // THEN it rejects with the readable sentence after one call
  await assert.rejects(replacePhoto(OLD, FILE, env.opts), {
    message: "Both photos are linked to different Instagram posts. Nothing was changed.",
  });
  assert.equal(env.posts.length, 1);
  assert.deepEqual(env.sleeps, []);
});

test("replacePhoto: every known server reason maps to a sentence for the owner", async () => {
  const cases = [
    [409, "instagram ledger changed", "The Instagram archive entry for this photo changed. Nothing was changed; check the archive screen."],
    [404, "photo not found", "This photo no longer exists. It may already have been replaced; reload the page."],
    [409, "processing failed: cannot identify image file",
      "The new file could not be processed (cannot identify image file). The old photo is unchanged."],
  ];
  for (const [status, error, message] of cases) {
    const env = fakes({ post: async () => { throw refusal(status, error); } });
    await assert.rejects(replacePhoto(OLD, FILE, env.opts), { message }, error);
  }
});

test("replacePhoto: a processing failure stops after one call", async () => {
  // GIVEN the new file failed processing
  const env = fakes({ post: async () => { throw refusal(409, "processing failed: cannot identify image file"); } });
  // WHEN replacing
  // THEN it does not poll
  await assert.rejects(replacePhoto(OLD, FILE, env.opts), /could not be processed \(cannot identify image file\)/);
  assert.equal(env.posts.length, 1);
  assert.deepEqual(env.sleeps, []);
});

test("replacePhoto: a 5xx or network error asks to choose the same file again", async () => {
  const UNFINISHED = "Replace did not finish. Choose the same file again to complete it.";
  for (const err of [refusal(500, "internal"), refusal(502), refusal(503), new TypeError("Failed to fetch")]) {
    const env = fakes({ post: async () => { throw err; } });
    await assert.rejects(replacePhoto(OLD, FILE, env.opts), (got) => got.message === UNFINISHED && got.cause === err);
    assert.equal(env.posts.length, 1);
  }
});

test("replacePhoto: an unknown reason is shown as the server sent it", async () => {
  const env = fakes({ post: async () => { throw refusal(400, "invalid photo id"); } });
  await assert.rejects(replacePhoto(OLD, FILE, env.opts), { message: "invalid photo id" });
});

test("replacePhoto: a route error keeps the original as .cause so callers can see its status", async () => {
  // GIVEN a route that answers 401
  const original = Object.assign(new Error("401"), { status: 401, body: { error: "unauthorized" } });
  const env = fakes({ post: async () => { throw original; } });
  // WHEN replacing
  // THEN the rejection's cause is that very error
  await assert.rejects(replacePhoto(OLD, FILE, env.opts), (err) => err.cause === original);
});

test("replacePhoto: an upload error keeps the original as .cause", async () => {
  const original = Object.assign(new Error("401"), { status: 401 });
  const env = fakes({ upload: async () => { throw original; } });
  await assert.rejects(replacePhoto(OLD, FILE, env.opts), (err) => err.cause === original);
});
