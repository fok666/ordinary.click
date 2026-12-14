// Unit tests for site/admin/auth.js (Cognito PKCE / dev-mode sign-in and authed fetch helpers).
// Browser globals are replaced per test by recording fakes; crypto.subtle, atob/btoa,
// TextEncoder and URLSearchParams stay real.
// Run: node --test tests/test_admin_auth.js

import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import * as auth from "../site/admin/auth.js";

const NOW_MS = 1700000000000;
const NOW_S = NOW_MS / 1000;

const GLOBAL_NAMES = [
  "fetch",
  "localStorage",
  "sessionStorage",
  "location",
  "history",
  "alert",
  "crypto",
];

let saved;
let env;

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

function b64urlJson(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function makeJwt(payload) {
  return `${b64urlJson({ alg: "none" })}.${b64urlJson(payload)}.sig`;
}

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
}

function jsonResponse(body, status = 200, statusText = "OK") {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: async () => body,
  };
}

// routes: { "<url>": response | (init) => response }
function installFakes({ href = "https://ordinary.click/admin/", routes = {} } = {}) {
  env = {
    fetchCalls: [],
    assignCalls: [],
    replaceStateCalls: [],
    alertCalls: [],
    routes,
    local: fakeStorage(),
    session: fakeStorage(),
  };
  setGlobal("fetch", async (url, init = {}) => {
    env.fetchCalls.push({ url: String(url), init });
    const route = env.routes[String(url)];
    if (route === undefined) return jsonResponse({ error: "unrouted" }, 404, "Not Found");
    return typeof route === "function" ? route(init) : route;
  });
  setGlobal("localStorage", env.local);
  setGlobal("sessionStorage", env.session);
  setGlobal("location", {
    href,
    assign: (url) => env.assignCalls.push(url),
  });
  setGlobal("history", {
    replaceState: (state, title, url) => env.replaceStateCalls.push({ state, title, url }),
  });
  setGlobal("alert", (msg) => env.alertCalls.push(msg));
  setGlobal("crypto", {
    getRandomValues: (arr) => {
      arr.fill(0);
      return arr;
    },
    subtle: webcrypto.subtle,
  });
}

beforeEach(() => {
  saved = {};
  for (const name of GLOBAL_NAMES) {
    saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  }
  saved.dateNow = Date.now;
  Date.now = () => NOW_MS;
  installFakes();
});

afterEach(() => {
  Date.now = saved.dateNow;
  for (const name of GLOBAL_NAMES) {
    if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
    else delete globalThis[name];
  }
});

const tokensCalls = () => env.fetchCalls.filter((c) => c.url.includes("/oauth2/token"));

test("handleAuthRedirect exchanges the code for tokens and signs in", async () => {
  // GIVEN a pending PKCE login returned by Cognito with a matching state
  const tokens = {
    id_token: makeJwt({ email: "owner@example.com", exp: NOW_S + 3600 }),
    access_token: "access",
    token_type: "Bearer",
    expires_in: 3600,
  };
  installFakes({
    href: "https://ordinary.click/admin/?code=code456&state=state123",
    routes: {
      "/api/config": jsonResponse({
        cognito: {
          domain: "auth.ordinary.click",
          clientId: "cid",
          redirectUri: "https://ordinary.click/admin/",
        },
      }),
      "https://auth.ordinary.click/oauth2/token": jsonResponse(tokens),
    },
  });
  env.session.setItem("oc.pkce", "verifier1");
  env.session.setItem("oc.state", "state123");

  // WHEN the redirect is handled
  const handled = await auth.handleAuthRedirect();

  // THEN one token request carries the code and verifier, tokens are stored and the URL is cleaned
  const calls = tokensCalls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://auth.ordinary.click/oauth2/token");
  assert.equal(calls[0].init.method, "POST");
  const form = Object.fromEntries(new URLSearchParams(String(calls[0].init.body)));
  assert.deepEqual(form, {
    grant_type: "authorization_code",
    client_id: "cid",
    code: "code456",
    redirect_uri: "https://ordinary.click/admin/",
    code_verifier: "verifier1",
  });
  assert.deepEqual(JSON.parse(env.local.getItem("oc.tokens")), tokens);
  assert.equal(env.replaceStateCalls.length, 1);
  assert.equal(env.replaceStateCalls[0].url, "/admin/");
  assert.equal(handled, true);
  assert.equal(auth.isLoggedIn(), true);
});

test("handleAuthRedirect rejects a state mismatch without calling the token endpoint", async () => {
  // GIVEN a redirect whose state differs from the stored one
  installFakes({
    href: "https://ordinary.click/admin/?code=code456&state=wrong",
    routes: {},
  });
  env.session.setItem("oc.state", "state123");

  // WHEN the redirect is handled
  await auth.handleAuthRedirect();

  // THEN the user is alerted, no token request is made and nobody is signed in
  assert.deepEqual(env.alertCalls, ["Login failed: state mismatch."]);
  assert.equal(tokensCalls().length, 0);
  assert.equal(env.replaceStateCalls.length, 1);
  assert.equal(env.replaceStateCalls[0].url, "/admin/");
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.equal(auth.isLoggedIn(), false);
});

test("startLogin in devMode signs in through /api/dev/auth without redirecting", async () => {
  // GIVEN a dev-mode config and a dev auth endpoint returning tokens
  const devTokens = {
    id_token: makeJwt({ email: "dev@example.com", exp: NOW_S + 3600 }),
    access_token: "dev-access",
    token_type: "Bearer",
    expires_in: 86400,
  };
  installFakes({
    routes: {
      "/api/config": jsonResponse({
        devMode: true,
        cognito: { domain: "localhost:8000", clientId: "mock-local-client" },
      }),
      "/api/dev/auth": jsonResponse(devTokens),
    },
  });

  // WHEN login starts
  const result = await auth.startLogin();

  // THEN the dev endpoint was requested, tokens are stored and nothing was navigated
  assert.equal(env.fetchCalls.filter((c) => c.url === "/api/dev/auth").length, 1);
  assert.deepEqual(JSON.parse(env.local.getItem("oc.tokens")), devTokens);
  assert.equal(env.assignCalls.length, 0);
  assert.equal(result, true);
});

test("startLogin outside devMode stores PKCE state and redirects to Cognito authorize", async () => {
  // GIVEN a production config and a random source that returns zero bytes
  installFakes({
    routes: {
      "/api/config": jsonResponse({
        cognito: {
          domain: "auth.ordinary.click",
          clientId: "cid",
          redirectUri: "https://ordinary.click/admin/",
        },
      }),
    },
  });

  // WHEN login starts
  const result = await auth.startLogin();

  // THEN verifier, state and return path are stored and the browser is sent to authorize
  assert.equal(env.session.getItem("oc.pkce"), "A".repeat(43));
  assert.equal(env.session.getItem("oc.state"), "A".repeat(22));
  assert.equal(env.session.getItem("oc.return"), "/admin/");
  assert.equal(env.assignCalls.length, 1);
  const target = env.assignCalls[0];
  assert.ok(
    target.startsWith("https://auth.ordinary.click/oauth2/authorize?"),
    `unexpected authorize URL: ${target}`,
  );
  const params = new URL(target).searchParams;
  assert.equal(params.get("response_type"), "code");
  assert.equal(params.get("client_id"), "cid");
  assert.equal(params.get("redirect_uri"), "https://ordinary.click/admin/");
  assert.equal(params.get("state"), "A".repeat(22));
  assert.equal(params.get("code_challenge_method"), "S256");
  assert.equal(params.get("code_challenge"), "DwBzhbb51LfusnSGBa_hqYSgo7-j8BTQnip4TOnlzRo");
  assert.equal(result, false);
});

test("logout with Cognito config clears tokens and navigates to Cognito /logout", async () => {
  // GIVEN a signed-in user and a production config
  installFakes({
    routes: {
      "/api/config": jsonResponse({
        cognito: {
          domain: "auth.ordinary.click",
          clientId: "cid",
          logoutUri: "https://ordinary.click/admin/",
        },
      }),
    },
  });
  env.local.setItem("oc.tokens", JSON.stringify({ id_token: "tok" }));

  // WHEN the user logs out
  const result = await auth.logout();

  // THEN tokens are gone and the browser is sent to the Cognito logout endpoint
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.deepEqual(env.assignCalls, [
    "https://auth.ordinary.click/logout?client_id=cid&logout_uri=https%3A%2F%2Fordinary.click%2Fadmin%2F",
  ]);
  assert.equal(result, true);
});

test("logout in devMode signs out in place without navigating", async () => {
  // GIVEN a signed-in user and a dev-mode config that still carries cognito fields
  installFakes({
    routes: {
      "/api/config": jsonResponse({
        devMode: true,
        cognito: {
          domain: "localhost:8000",
          clientId: "mock-local-client",
          logoutUri: "http://localhost:8000/admin/",
        },
      }),
    },
  });
  env.local.setItem("oc.tokens", JSON.stringify({ id_token: "tok" }));

  // WHEN the user logs out
  const result = await auth.logout();

  // THEN tokens are gone and no navigation happened
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.equal(env.assignCalls.length, 0);
  assert.equal(result, false);
});

test("fetchAuthed sends the id token as a bearer header and returns the JSON body", async () => {
  // GIVEN a stored id token and an admin photos endpoint
  installFakes({
    routes: { "/api/admin/photos": jsonResponse({ photos: [] }) },
  });
  env.local.setItem("oc.tokens", JSON.stringify({ id_token: "tok" }));

  // WHEN an authed fetch is made
  const result = await auth.fetchAuthed("/api/admin/photos");

  // THEN the request carried the bearer token and the body is returned
  assert.equal(env.fetchCalls.length, 1);
  assert.equal(env.fetchCalls[0].url, "/api/admin/photos");
  assert.equal(env.fetchCalls[0].init.headers.authorization, "Bearer tok");
  assert.deepEqual(result, { photos: [] });
});

test("fetchJSON rejects with the status code when the response is not ok", async () => {
  // GIVEN an endpoint answering 500
  installFakes({
    routes: { "/api/catalog?t=1": jsonResponse({}, 500, "Internal Server Error") },
  });

  // WHEN fetchJSON is awaited
  // THEN it rejects with an Error starting with the status
  await assert.rejects(
    () => auth.fetchJSON("/api/catalog?t=1"),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.startsWith("500"), `message was: ${err.message}`);
      return true;
    },
  );
});

test("getConfig fetches /api/config on every call instead of caching", async () => {
  // GIVEN a config endpoint that returns a different body each time
  let n = 0;
  installFakes({
    routes: { "/api/config": () => jsonResponse({ devMode: true, n: ++n }) },
  });

  // WHEN getConfig is called twice
  const first = await auth.getConfig();
  const second = await auth.getConfig();

  // THEN both calls hit the network and see their own response
  assert.equal(env.fetchCalls.filter((c) => c.url === "/api/config").length, 2);
  assert.equal(first.n, 1);
  assert.equal(second.n, 2);
});

function storeToken(tokens) {
  env.local.setItem("oc.tokens", JSON.stringify(tokens));
}

test("isLoggedIn is true only for an id token that expires after now", () => {
  // GIVEN no tokens at all
  assert.equal(auth.isLoggedIn(), false);

  // WHEN the stored token expires in the future
  storeToken({ id_token: makeJwt({ exp: NOW_S + 1 }) });

  // THEN the user is signed in
  assert.equal(auth.isLoggedIn(), true);
});

test("isLoggedIn is false for an expired token", () => {
  // GIVEN an id token that expired one second ago
  storeToken({ id_token: makeJwt({ exp: NOW_S - 1 }) });

  // THEN the user is signed out
  assert.equal(auth.isLoggedIn(), false);
});

test("isLoggedIn is false for a token that expires exactly now", () => {
  // GIVEN an id token whose exp equals the current time
  storeToken({ id_token: makeJwt({ exp: NOW_S }) });

  // THEN it counts as expired
  assert.equal(auth.isLoggedIn(), false);
});

test("isLoggedIn is false when the id token has no exp or no id_token is stored", () => {
  // GIVEN an id token without exp
  storeToken({ id_token: makeJwt({ email: "owner@example.com" }) });
  assert.equal(auth.isLoggedIn(), false);

  // AND a token record without an id_token
  storeToken({ access_token: "access" });
  assert.equal(auth.isLoggedIn(), false);
});

function redirectWithCode(routes) {
  installFakes({
    href: "https://ordinary.click/admin/?code=code456&state=state123",
    routes: {
      "/api/config": jsonResponse({
        cognito: {
          domain: "auth.ordinary.click",
          clientId: "cid",
          redirectUri: "https://ordinary.click/admin/",
        },
      }),
      ...routes,
    },
  });
  env.session.setItem("oc.state", "state123");
}

test("handleAuthRedirect alerts and stays signed out when the token endpoint fails", async (t) => {
  // GIVEN a matching state and a token endpoint answering 400
  t.mock.method(console, "error", () => {});
  redirectWithCode({
    "https://auth.ordinary.click/oauth2/token": jsonResponse({}, 400, "Bad Request"),
  });
  env.session.setItem("oc.pkce", "verifier1");

  // WHEN the redirect is handled
  const handled = await auth.handleAuthRedirect();

  // THEN the user is alerted with the status, no tokens are stored and the URL is cleaned
  assert.deepEqual(env.alertCalls, ["Login failed: token exchange 400"]);
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.equal(auth.isLoggedIn(), false);
  assert.equal(env.replaceStateCalls[0].url, "/admin/");
  assert.equal(handled, true);
});

test("handleAuthRedirect alerts without calling the token endpoint when the PKCE verifier is missing", async (t) => {
  // GIVEN a matching state but no stored verifier
  t.mock.method(console, "error", () => {});
  redirectWithCode({});

  // WHEN the redirect is handled
  const handled = await auth.handleAuthRedirect();

  // THEN the user is alerted, no token request is made and nobody is signed in
  assert.deepEqual(env.alertCalls, ["Login failed: missing pkce verifier"]);
  assert.equal(tokensCalls().length, 0);
  assert.equal(env.local.getItem("oc.tokens"), null);
  assert.equal(handled, true);
});

test("fetchJSON rejects with the exact message and the numeric status", async () => {
  // GIVEN an endpoint answering 500 Internal Server Error
  installFakes({
    routes: { "/api/catalog?t=1": jsonResponse({}, 500, "Internal Server Error") },
  });

  // WHEN fetchJSON is awaited
  // THEN it rejects with the unchanged message and the status as a number
  await assert.rejects(
    () => auth.fetchJSON("/api/catalog?t=1"),
    (err) => {
      assert.ok(err instanceof Error);
      assert.equal(err.message, "500 Internal Server Error");
      assert.equal(err.status, 500);
      return true;
    },
  );
});

test("fetchJSON keeps a JSON error body on err.body and tolerates a non-JSON one", async () => {
  // GIVEN a route answering 503 with a JSON reason and another answering 502 with an HTML page
  installFakes({
    routes: {
      "/api/a": jsonResponse({ written: false, reason: "deadline" }, 503, "Service Unavailable"),
      "/api/b": { ok: false, status: 502, statusText: "Bad Gateway", json: async () => { throw new SyntaxError("Unexpected token <"); } },
    },
  });

  // WHEN both are fetched
  // THEN the JSON body lands on err.body and the HTML one leaves err.body unset without a second error
  await assert.rejects(() => auth.fetchJSON("/api/a"), (err) => {
    assert.equal(err.status, 503);
    assert.deepEqual(err.body, { written: false, reason: "deadline" });
    return true;
  });
  await assert.rejects(() => auth.fetchJSON("/api/b"), (err) => {
    assert.equal(err.message, "502 Bad Gateway");
    assert.equal(err.body, undefined);
    return true;
  });
});

test("fetchAuthed rejects with the numeric status 401 when the API answers unauthorized", async () => {
  // GIVEN a stored id token and an admin endpoint answering 401 with an empty statusText (HTTP/2)
  installFakes({
    routes: { "/api/admin/photos": jsonResponse({}, 401, "") },
  });
  env.local.setItem("oc.tokens", JSON.stringify({ id_token: "tok" }));

  // WHEN fetchAuthed is awaited
  // THEN it rejects with an Error carrying status 401 as a number and a message starting with 401
  await assert.rejects(
    () => auth.fetchAuthed("/api/admin/photos"),
    (err) => {
      assert.ok(err instanceof Error);
      assert.equal(typeof err.status, "number");
      assert.equal(err.status, 401);
      assert.ok(err.message.startsWith("401"), `message was: ${err.message}`);
      return true;
    },
  );
});
