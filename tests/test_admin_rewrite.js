// Unit tests for the CloudFront Function terraform/functions/admin-rewrite.js.
// The file is a plain top-level function (cloudfront-js-2.0, no exports), so it is
// evaluated in a node:vm context, mirroring the CloudFront Functions runtime.
// Run: node --test tests/test_admin_rewrite.js

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const SOURCE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "terraform",
  "functions",
  "admin-rewrite.js",
);

function loadHandler() {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(SOURCE, "utf8"), context, { filename: SOURCE });
  return vm.runInContext("handler", context);
}

function makeEvent(uri, querystring = {}) {
  return {
    version: "1.0",
    context: { eventType: "viewer-request" },
    request: { method: "GET", uri, querystring, headers: {}, cookies: {} },
  };
}

// Results come from another vm realm; normalise prototypes for deepStrictEqual.
const plain = (v) => JSON.parse(JSON.stringify(v));

test("admin-rewrite: /admin redirects with 301 to /admin/", () => {
  const handler = loadHandler();
  const result = handler(makeEvent("/admin", {}));
  assert.deepEqual(plain(result), {
    statusCode: 301,
    statusDescription: "Moved Permanently",
    headers: { location: { value: "/admin/" } },
  });
});

test("admin-rewrite: /admin/ rewrites to /admin/index.html and keeps the OAuth querystring", () => {
  const handler = loadHandler();
  const qs = { code: { value: "abc" }, state: { value: "xyz" } };
  const result = handler(makeEvent("/admin/", qs));
  assert.equal(result.statusCode, undefined);
  assert.equal(result.uri, "/admin/index.html");
  assert.deepEqual(plain(result.querystring), {
    code: { value: "abc" },
    state: { value: "xyz" },
  });
});

test("admin-rewrite: other URIs pass through unchanged", () => {
  const handler = loadHandler();
  for (const uri of ["/", "/index.html", "/admin/admin.js", "/admin/admin.css"]) {
    const result = handler(makeEvent(uri));
    assert.equal(result.statusCode, undefined, `${uri} must not be a redirect`);
    assert.equal(result.uri, uri, `${uri} must keep its uri`);
  }
});
