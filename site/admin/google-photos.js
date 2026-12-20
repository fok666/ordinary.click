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

export function createGooglePhotos({
  clientId,
  gis = () => globalThis.google,
  fetch = globalThis.fetch,
  openWindow = (u) => globalThis.open(u, "_blank"),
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
    const res = await authed(API + path, body === undefined
      ? { method }
      : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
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
    if (item.type !== "PHOTO" || !media.baseUrl) return null;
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
      const bytes = await res.arrayBuffer();
      return new File([bytes], fileNameFor(media.filename || "photo", type), { type });
    } catch {
      return null;
    }
  }

  // `signal` (optional AbortSignal) stops the pick at its next await: the window is closed, the session
  // still deleted, and the promise rejects with an error named "AbortError".
  async function pick({ max, onStage = () => {}, onBlocked = () => {}, signal }) {
    const win = openWindow("about:blank"); // synchronous, inside the tap
    const bearer = token; // for the final DELETE, even after a 401 cleared the token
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
      try {
        session = await api("POST", "/sessions", { pickingConfig: { maxItemCount: String(max) } });
      } catch (err) {
        win?.close?.();
        throw err;
      }
      checkAbort();
      const url = `${session.pickerUri}/autoclose`;
      if (win) win.location = url;
      else onBlocked(url);

      onStage("waiting");
      const started = now();
      for (;;) {
        const s = await api("GET", `/sessions/${encodeURIComponent(session.id)}`);
        checkAbort();
        if (s.mediaItemsSet) break;
        const cfg = s.pollingConfig || {};
        if (seconds(cfg.timeoutIn, 1) === 0 || now() - started >= LIMIT_MS) throw new Error(NOT_CHOSEN);
        const woke = new Promise((r) => (wake = r));
        await Promise.race([sleep(seconds(cfg.pollInterval, 3000)), woke]);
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
      for (const item of items) {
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
