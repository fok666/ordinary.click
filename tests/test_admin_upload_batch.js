// Unit tests for site/admin/upload-batch.js (one-file-at-a-time batch, in-place rows, retry).
// upload is a recording fake; the list is a plain {innerHTML} object; esc/isUnauthorized are real.
// Run: node --test tests/test_admin_upload_batch.js

import test from "node:test";
import assert from "node:assert/strict";
import { createUploadBatch } from "../site/admin/upload-batch.js";

const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const file = (name) => new File([new Uint8Array([1, 2, 3])], name, { type: "image/jpeg" });

// Upload fake: each call is recorded and awaits a per-call deferred the test settles.
function pendingUpload() {
  const calls = [];
  const upload = (f, metaFor) => {
    const d = deferred();
    calls.push({ file: f, metaFor, d });
    return d.promise;
  };
  return { calls, upload };
}

const fail403 = '<p class="upload-fail">✗ bad.jpg: Upload failed: 403 Forbidden</p>';

test("rows appear only for started files and each changes in place to its result", async () => {
  const { calls, upload } = pendingUpload();
  const list = { innerHTML: "" };
  const batch = createUploadBatch({ list, upload });

  const running = batch.run([file("bad.jpg"), file("sunset.jpg")], {}, new Set());
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(list.innerHTML, '<p class="upload-pending">Uploading bad.jpg…</p>');

  calls[0].d.reject(new Error("Upload failed: 403 Forbidden"));
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(list.innerHTML, `${fail403}<p class="upload-pending">Uploading sunset.jpg…</p>`);

  calls[1].d.resolve();
  const result = await running;
  assert.deepEqual(result, { expired: false });
  assert.equal(list.innerHTML, `${fail403}<p class="upload-ok">✓ sunset.jpg uploaded</p>`);
  assert.equal(batch.failedCount(), 1);
});

test("known hashes upload without the pre-upload metadata and say so", async () => {
  const metaResults = {};
  const upload = async (f, metaFor) => {
    metaResults[f.name] = metaFor(`h-${f.name}`);
  };
  const list = { innerHTML: "" };
  const batch = createUploadBatch({ list, upload });

  await batch.run(
    [file("new.jpg"), file("dup.jpg")],
    { categories: ["alps"] },
    new Set(["h-dup.jpg"]),
  );

  assert.deepEqual(metaResults["new.jpg"], { categories: ["alps"] });
  assert.deepEqual(metaResults["dup.jpg"], {});
  assert.equal(
    list.innerHTML,
    '<p class="upload-ok">✓ new.jpg uploaded</p>' +
      '<p class="upload-ok">✓ dup.jpg already in gallery; pre-upload metadata not applied</p>',
  );
});

test("retry re-uploads only failed files with the metadata captured by their run", async () => {
  const list = { innerHTML: "" };
  let phase = "run";
  const retryCalls = [];
  const upload = (f, metaFor) => {
    if (phase === "run") {
      return f.name === "bad.jpg"
        ? Promise.reject(new Error("Upload failed: 403 Forbidden"))
        : Promise.resolve();
    }
    const d = deferred();
    retryCalls.push({ file: f, meta: metaFor("h-bad.jpg"), d });
    return d.promise;
  };
  const batch = createUploadBatch({ list, upload });
  await batch.run([file("bad.jpg"), file("sunset.jpg")], { description: "first" }, new Set());

  phase = "retry";
  const retrying = batch.retry();
  await flush();
  assert.equal(retryCalls.length, 1);
  assert.equal(retryCalls[0].file.name, "bad.jpg");
  assert.deepEqual(retryCalls[0].meta, { description: "first" });
  assert.equal(
    list.innerHTML,
    '<p class="upload-pending">Uploading bad.jpg…</p><p class="upload-ok">✓ sunset.jpg uploaded</p>',
  );

  retryCalls[0].d.resolve();
  const result = await retrying;
  assert.deepEqual(result, { expired: false });
  assert.equal(
    list.innerHTML,
    '<p class="upload-ok">✓ bad.jpg uploaded</p><p class="upload-ok">✓ sunset.jpg uploaded</p>',
  );
  assert.equal(batch.failedCount(), 0);
});

test("a 401 stops the batch: later files never start and no row exists for them", async () => {
  const calls = [];
  const upload = (f) => {
    calls.push(f.name);
    return Promise.reject(Object.assign(new Error("401 "), { status: 401 }));
  };
  const list = { innerHTML: "" };
  const batch = createUploadBatch({ list, upload });

  const result = await batch.run([file("first.jpg"), file("second.jpg")], {}, new Set());

  assert.deepEqual(result, { expired: true });
  assert.equal(calls.length, 1);
  assert.equal(list.innerHTML.includes("second.jpg"), false);
});

test("filenames and error messages are escaped in failure rows", async () => {
  const upload = () => Promise.reject(new Error("<b>no</b>"));
  const list = { innerHTML: "" };
  const batch = createUploadBatch({ list, upload });

  await batch.run([file("<img src=x>.jpg")], {}, new Set());

  assert.equal(
    list.innerHTML,
    '<p class="upload-fail">✗ &lt;img src=x&gt;.jpg: &lt;b&gt;no&lt;/b&gt;</p>',
  );
});

test("reset clears the rows and a later retry uploads nothing", async () => {
  const calls = [];
  const upload = (f) => {
    calls.push(f.name);
    return Promise.reject(new Error("boom"));
  };
  const list = { innerHTML: "" };
  const batch = createUploadBatch({ list, upload });
  await batch.run([file("bad.jpg")], {}, new Set());
  const before = calls.length;

  batch.reset();
  await batch.retry();

  assert.equal(list.innerHTML, "");
  assert.equal(batch.failedCount(), 0);
  assert.equal(calls.length, before);
});

test("a 401 during retry stops it: later failed files are not retried and the failure stays", async () => {
  const list = { innerHTML: "" };
  let phase = "run";
  const calls = [];
  const upload = (f) => {
    calls.push(`${phase}:${f.name}`);
    if (phase === "run") return Promise.reject(new Error("Upload failed: 403 Forbidden"));
    return Promise.reject(Object.assign(new Error("401 "), { status: 401 }));
  };
  const batch = createUploadBatch({ list, upload });
  await batch.run([file("a.jpg"), file("b.jpg")], {}, new Set());

  phase = "retry";
  const result = await batch.retry();

  assert.deepEqual(result, { expired: true });
  assert.deepEqual(calls, ["run:a.jpg", "run:b.jpg", "retry:a.jpg"]);
  assert.equal(batch.failedCount(), 2);
  assert.equal(
    list.innerHTML,
    '<p class="upload-fail">✗ a.jpg: 401 </p><p class="upload-fail">✗ b.jpg: Upload failed: 403 Forbidden</p>',
  );
});

test("per-file metadata array sends each file its own tags, description, and edits", async () => {
  const sent = {};
  const upload = async (f, metaFor) => {
    sent[f.name] = metaFor(`h-${f.name}`);
  };
  const list = { innerHTML: "" };
  const batch = createUploadBatch({ list, upload });

  await batch.run(
    [file("a.jpg"), file("b.jpg")],
    [
      { categories: ["sunset"], description: "First" },
      { categories: ["alps"], description: "Second" },
    ],
    new Set(),
    [{ preset: "ifok", adjustments: { shadows: 25 } }, { preset: "ifok" }],
  );

  assert.deepEqual(sent["a.jpg"], {
    categories: ["sunset"],
    description: "First",
    edits: { preset: "ifok", adjustments: { shadows: 25 } },
  });
  assert.deepEqual(sent["b.jpg"], {
    categories: ["alps"],
    description: "Second",
    edits: { preset: "ifok" },
  });
});
