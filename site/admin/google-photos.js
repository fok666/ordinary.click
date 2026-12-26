// Google Photos Picker client: GIS token model sign-in, a Picker session, polling,
// listing the chosen items and downloading them as File objects.
// The access token lives in this closure only: never stored, never logged, never sent to our API.

const SCOPE = "https://www.googleapis.com/auth/photospicker.mediaitems.readonly";
const API = "https://photospicker.googleapis.com/v1";
const LIMIT_MS = 10 * 60 * 1000;
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" };

const CANCELLED = "Google sign-in was cancelled.";
const EXPIRED = "Google Photos sign-in expired. Connect again.";
const NOT_CHOSEN = "No photos were chosen in Google Photos.";
const BAD_PICKER = "Google Photos failed: bad picker address";

/** True when `value` parses as an https URL whose host (no port) ends with `suffix`, e.g. ".google.com". */
function httpsUnder(value, suffix) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && u.host.endsWith(suffix);
  } catch {
    return false;
  }
}

/** Google's filename with its extension replaced by the one for the downloaded content type. */
export function fileNameFor(filename, contentType) {
  const ext = EXT[contentType] || "jpg";
  const dot = filename.lastIndexOf(".");
  return `${dot > 0 ? filename.slice(0, dot) : filename}.${ext}`;
}

/** Duration string like "3s" to milliseconds, or the fallback when absent or invalid. */
function seconds(value, fallback) {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n * 1000 : fallback;
}

/** True on mobile/touch browsers where async window.open() after fetch can stall on about:blank. */
export function isMobileBrowser(win = globalThis) {
  if (win?.matchMedia?.("(pointer: coarse)")?.matches) return true;
  if (win?.navigator?.userAgentData?.mobile) return true;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(win?.navigator?.userAgent || "");
}

export function createGooglePhotos({
  clientId,
  gis = () => globalThis.google,
  fetch = globalThis.fetch,
  openWindow = isMobileBrowser() ? () => null : (u) => globalThis.open(u, "_blank"),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
  doc = globalThis.document,
}) {
  let token = null;
  let expiresAt = 0;
  let client = null;
  let pending = null; // { resolve, reject } of the connect() in flight

  const connected = () => token !== null && now() < expiresAt;

  function disconnect() {
    token = null;
    expiresAt = 0;
  }

  function settle(ok) {
    const p = pending;
    pending = null;
    if (p) ok ? p.resolve() : p.reject(new Error(CANCELLED));
  }

  function connect() {
    if (!client) {
      client = gis().accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPE,
        callback: (resp) => {
          if (!resp || resp.error || !resp.access_token) return settle(false);
          token = resp.access_token;
          expiresAt = now() + (Number(resp.expires_in) - 60) * 1000;
          settle(true);
        },
        error_callback: () => settle(false),
      });
    }
    settle(false); // a connect() still waiting is superseded
    const done = new Promise((resolve, reject) => (pending = { resolve, reject }));
    client.requestAccessToken();
    return done;
  }

  function authed(url, init = {}, bearer = token) {
    return fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${bearer}` } });
  }

  async function api(method, path, body) {
    return result(await authed(API + path, body === undefined
      ? { method }
      : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  }

  /** One session poll; null when the request failed at the network (the caller polls again). */
  async function poll(id) {
    let res;
    try {
      res = await authed(`${API}/sessions/${encodeURIComponent(id)}`, { method: "GET" });
    } catch {
      return null;
    }
    return result(res);
  }

  async function result(res) {
    if (res.status === 401) {
      disconnect();
      throw new Error(EXPIRED);
    }
    if (!res.ok) throw new Error(`Google Photos failed: ${res.status}`);
    return res.json();
  }

  /** One item to a File, or null when it is skipped. Throws only on 401. */
  async function download(item) {
    const media = item.mediaFile || {};
    // The bearer goes to Google's content host only.
    if (item.type !== "PHOTO" || !httpsUnder(media.baseUrl, ".googleusercontent.com")) return null;
    let res;
    try {
      res = await authed(`${media.baseUrl}=d`);
    } catch {
      return null;
    }
    if (res.status === 401) {
      disconnect();
      throw new Error(EXPIRED);
    }
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!EXT[type]) return null;
    try {
      const blob = await res.blob();
      return new File([blob], fileNameFor(media.filename || "photo", type), { type });
    } catch {
      return null;
    }
  }

  // `signal` (optional AbortSignal) stops the pick at its next await: the window is closed, the session
  // still deleted, and the promise rejects with an error named "AbortError".
  // Creates the session before opening the picker URL directly: pre-opening about:blank backgrounds
  // this tab on mobile browsers, which can suspend the session request and leave about:blank stuck.
  // On mobile/touch browsers, async window.open() after fetch can also leave a stuck about:blank tab
  // (e.g. mobile Edge), so the default openWindow is a no-op and the user taps the direct picker link.
  // onSession(url) gets the picker link once the session exists; onBlocked(url) too when no window opened.
  // onStage("opening"), onStage("waiting"), onStage("downloading") and then onStage("downloading", { current, total }) per item.
  async function pick({ max, onStage = () => {}, onBlocked = () => {}, onSession = () => {}, signal }) {
    const bearer = token; // for the final DELETE, even after a 401 cleared the token
    let win = null;
    let session = null;
    let wake = null;
    const onVisible = () => {
      if (!doc.hidden && wake) wake();
    };
    const onAbort = () => wake?.();
    const checkAbort = () => {
      if (!signal?.aborted) return;
      const err = new Error("Google Photos pick stopped.");
      err.name = "AbortError";
      throw err;
    };
    doc?.addEventListener?.("visibilitychange", onVisible);
    signal?.addEventListener?.("abort", onAbort);
    try {
      onStage("opening");
      session = await api("POST", "/sessions", { pickingConfig: { maxItemCount: String(max) } });
      checkAbort();
      if (!httpsUnder(session.pickerUri, ".google.com")) {
        throw new Error(BAD_PICKER);
      }
      const url = `${session.pickerUri}/autoclose`;
      onSession(url);
      onStage("waiting");
      win = openWindow(url);
      if (!win) onBlocked(url);
      const started = now();
      let cfg = session.pollingConfig || {};
      for (;;) {
        const s = await poll(session.id); // null: a network failure, poll again
        checkAbort();
        if (s?.mediaItemsSet) break;
        if (s) cfg = s.pollingConfig || {};
        if ((s && seconds(cfg.timeoutIn, 1) === 0) || now() - started >= LIMIT_MS) throw new Error(NOT_CHOSEN);
        const woke = new Promise((r) => (wake = r));
        await Promise.race([sleep(Math.max(1000, seconds(cfg.pollInterval, 3000))), woke]);
        wake = null;
        checkAbort();
      }

      onStage("downloading");
      const items = [];
      let pageToken = "";
      do {
        const q = new URLSearchParams({ sessionId: session.id, pageSize: "100" });
        if (pageToken) q.set("pageToken", pageToken);
        const page = await api("GET", `/mediaItems?${q}`);
        checkAbort();
        items.push(...(page.mediaItems || []));
        pageToken = page.nextPageToken || "";
      } while (pageToken);

      const files = [];
      let skipped = 0;
      for (const [i, item] of items.entries()) {
        onStage("downloading", { current: i + 1, total: items.length });
        const file = await download(item);
        checkAbort();
        if (file) files.push(file);
        else skipped++;
      }
      return { files, skipped };
    } catch (err) {
      if (err?.name === "AbortError") win?.close?.();
      throw err;
    } finally {
      doc?.removeEventListener?.("visibilitychange", onVisible);
      signal?.removeEventListener?.("abort", onAbort);
      if (session?.id) {
        try {
          await authed(`${API}/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" }, bearer);
        } catch {
          // best effort; the session expires on its own
        }
      }
    }
  }

  return { connected, connect, pick, disconnect };
}
