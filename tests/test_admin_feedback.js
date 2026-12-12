// Unit tests for site/admin/feedback.js (inline banners, error text, busy-button guard).
// Elements are plain objects with the written properties; tasks are deferreds the test settles.
// Run: node --test tests/test_admin_feedback.js

import test from "node:test";
import assert from "node:assert/strict";
import {
  esc,
  errorText,
  isUnauthorized,
  showBanner,
  clearBanner,
  runBusy,
} from "../site/admin/feedback.js";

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

test("esc escapes the five HTML characters and maps nullish to an empty string", () => {
  assert.equal(
    esc('<a href="x">Tom & Jerry\'s</a>'),
    "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;",
  );
  assert.equal(esc(undefined), "");
});

test("errorText returns the trimmed error message", () => {
  assert.equal(errorText(new Error("500 Internal Server Error")), "500 Internal Server Error");
  assert.equal(errorText(Object.assign(new Error("500 "), { status: 500 })), "500");
});

test("isUnauthorized is true only for a numeric status 401", () => {
  assert.equal(isUnauthorized(Object.assign(new Error("401 "), { status: 401 })), true);
  assert.equal(isUnauthorized(Object.assign(new Error("500 "), { status: 500 })), false);
  assert.equal(isUnauthorized(new Error("401 Unauthorized")), false);
  assert.equal(isUnauthorized(null), false);
});

test("showBanner escapes the text, appends action HTML unescaped and unhides the element", () => {
  const el1 = { hidden: true, innerHTML: "" };
  const el2 = { hidden: true, innerHTML: "" };
  const action =
    '<button type="button" class="ghost sm" data-action="retry-dashboard">Retry</button>';

  showBanner(el1, "Failed to delete tag: <b>x</b>");
  showBanner(el2, "Failed to load dashboard: 500", action);

  assert.equal(el1.hidden, false);
  assert.equal(el1.innerHTML, "Failed to delete tag: &lt;b&gt;x&lt;/b&gt;");
  assert.equal(el2.hidden, false);
  assert.equal(el2.innerHTML, `Failed to load dashboard: 500 ${action}`);
});

test("clearBanner empties the element and hides it", () => {
  const el = { hidden: false, innerHTML: "Failed", textContent: "Failed" };

  clearBanner(el);

  assert.equal(el.hidden, true);
  assert.equal(el.innerHTML, "");
  assert.equal(el.textContent, "");
});

test("runBusy disables the button with a busy label, skips repeats and restores on success", async () => {
  const button = { disabled: false, textContent: "Save Changes" };
  const first = deferred();
  const busyCalls = [];
  let secondCalls = 0;

  const firstRun = runBusy(button, "Saving…", () => first.promise, (b) => busyCalls.push(b));
  await flush();

  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "Saving…");
  assert.deepEqual(busyCalls, [true]);

  const secondResult = await runBusy(button, "Saving…", async () => {
    secondCalls += 1;
  });
  assert.deepEqual(secondResult, { skipped: true });
  assert.equal(secondCalls, 0);

  first.resolve();
  const firstResult = await firstRun;

  assert.deepEqual(firstResult, { ok: true });
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Save Changes");
  assert.deepEqual(busyCalls, [true, false]);
});

test("runBusy resolves the rejection as {ok: false, error} and restores the button", async () => {
  const button = { disabled: false, textContent: "Merge" };
  const err = new Error("500 ");

  const result = await runBusy(button, "Saving…", () => Promise.reject(err));

  assert.equal(result.ok, false);
  assert.equal(result.error, err);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Merge");
});
