// ordinary.click — admin authentication (Cognito PKCE / dev mode) and API fetch helpers.
// No DOM access: the controller re-renders after these calls.

const TOKENS_KEY = "oc.tokens";
const PKCE_KEY = "oc.pkce";
const STATE_KEY = "oc.state";
const RETURN_KEY = "oc.return";

export function getTokens() {
  try {
    const raw = localStorage.getItem(TOKENS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setTokens(tokens) {
  if (!tokens) localStorage.removeItem(TOKENS_KEY);
  else localStorage.setItem(TOKENS_KEY, JSON.stringify(tokens));
}

export function decodeJwtPayload(jwt) {
  try {
    const [, payload] = jwt.split(".");
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 ? "=".repeat(4 - (normalized.length % 4)) : "";
    return JSON.parse(atob(normalized + pad));
  } catch {
    return null;
  }
}

export function isLoggedIn() {
  const t = getTokens();
  if (!t?.id_token) return false;
  const p = decodeJwtPayload(t.id_token);
  return Boolean(p && typeof p.exp === "number" && p.exp * 1000 > Date.now());
}

export function currentUserEmail() {
  const t = getTokens();
  if (!t?.id_token) return null;
  return decodeJwtPayload(t.id_token)?.email || null;
}

function b64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pkcePair() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(hash)) };
}

export async function fetchJSON(path, opts = {}) {
  const headers = { accept: "application/json", ...(opts.headers || {}) };
  const res = await fetch(path, { ...opts, headers });
  if (!res.ok) {
    const err = new Error(`${res.status} ${res.statusText}`);
    err.status = res.status;
    try {
      err.body = await res.json(); // route error details, e.g. the archive index 503 reason
    } catch {
      // non-JSON error body
    }
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export async function fetchAuthed(path, opts = {}) {
  const t = getTokens();
  if (!t?.id_token) throw new Error("not signed in");
  return fetchJSON(path, {
    ...opts,
    headers: { ...(opts.headers || {}), authorization: `Bearer ${t.id_token}` },
  });
}

// Not cached: every call reads the current server config.
export function getConfig() {
  return fetchJSON("/api/config");
}

// Resolves true after a dev sign-in (no redirect), false after starting the Cognito redirect.
export async function startLogin() {
  const config = await getConfig().catch(() => null);
  if (config?.devMode) {
    try {
      setTokens(await fetchJSON("/api/dev/auth"));
      return true;
    } catch (err) {
      console.warn("Dev auth failed", err);
    }
  }
  const cfg = config?.cognito;
  if (!cfg?.domain || !cfg?.clientId) {
    alert("Login is not configured on this server.");
    return false;
  }
  const { verifier, challenge } = await pkcePair();
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  sessionStorage.setItem(PKCE_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);
  sessionStorage.setItem(RETURN_KEY, "/admin/");
  const params = new URLSearchParams({
    response_type: "code",
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  location.assign(`https://${cfg.domain}/oauth2/authorize?${params}`);
  return false;
}

// Resolves true when navigating to Cognito /logout, false when signed out in place (devMode).
export async function logout() {
  const config = await getConfig().catch(() => null);
  setTokens(null);
  const cfg = config?.cognito;
  if (config?.devMode || !cfg?.domain || !cfg?.clientId) return false;
  const params = new URLSearchParams({ client_id: cfg.clientId, logout_uri: cfg.logoutUri });
  location.assign(`https://${cfg.domain}/logout?${params}`);
  return true;
}

async function exchangeCode(code) {
  const cfg = (await getConfig()).cognito;
  const verifier = sessionStorage.getItem(PKCE_KEY);
  if (!verifier) throw new Error("missing pkce verifier");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: cfg.clientId,
    code,
    redirect_uri: cfg.redirectUri,
    code_verifier: verifier,
  });
  const res = await fetch(`https://${cfg.domain}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`token exchange ${res.status}`);
  setTokens(await res.json());
  sessionStorage.removeItem(PKCE_KEY);
}

// Resolves false when there is no ?code= param.
export async function handleAuthRedirect() {
  const url = new URL(location.href);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code) return false;

  const expected = sessionStorage.getItem(STATE_KEY);
  sessionStorage.removeItem(STATE_KEY);
  sessionStorage.removeItem(RETURN_KEY);
  history.replaceState(null, "", url.pathname);

  if (!expected || state !== expected) {
    alert("Login failed: state mismatch.");
    return true;
  }
  try {
    await exchangeCode(code);
  } catch (err) {
    console.error(err);
    alert(`Login failed: ${err.message}`);
  }
  return true;
}
