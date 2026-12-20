# Google Photos Picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "From Google Photos" source in the admin upload box and the Replace dialog, using the Google Photos Picker API from the browser.

**Architecture:** The API only exposes the OAuth client id through `/api/config`. Everything else runs in the browser:
- Google Identity Services token client
- Picker session in a new window
- polling
- download of `baseUrl=d` with the bearer token

Each picked photo becomes a `File` and enters the existing upload or Replace path unchanged.

**Tech Stack:** Vanilla ES modules, Google Identity Services (`https://accounts.google.com/gsi/client`), Photos Picker REST API (`https://photospicker.googleapis.com/v1`), Python Lambda config, Terraform.

**Spec:** `docs/superpowers/specs/2026-12-20-google-photos-replace-design.md` — section "Step 2 — From Google Photos" (Test results, Owner decisions, Design).

## Global Constraints

- Scope: `https://www.googleapis.com/auth/photospicker.mediaitems.readonly`; API base `https://photospicker.googleapis.com/v1`.
- The access token stays in browser memory only: never sent to our API, never written to `localStorage`, never logged.
- `maxItemCount` is a string: `"1"` for Replace, `"50"` for upload.
- Picker URL opened is `pickerUri + "/autoclose"`; a blank window is opened synchronously inside the tap, then pointed at it; if blocked, show a plain link instead.
- Poll at `pollingConfig.pollInterval` (seconds string, e.g. `"3s"`; fallback 3 s), wake early on `visibilitychange`, stop on `mediaItemsSet`, `timeoutIn` 0, or 10 minutes.
- Only `type === "PHOTO"`; only response `content-type` in `image/jpeg, image/png, image/webp, image/gif, image/avif`; others skipped and counted.
- File name: Google `filename` with extension replaced by the type's (`jpeg→jpg`, `png`, `webp`, `gif`, `avif`), e.g. `IMG_4227.HEIC` → `IMG_4227.jpg`.
- Button labels: "Connect Google Photos" until connected, then "Choose from Google Photos". No button at all when `googleClientId` is absent.
- No HEIC support; no new API routes besides the config field.
- AGENTS.md frontend rules: no build step, no emoji in UI text, `esc()` for user content.

## Review Focus

1. **Popup blocked** (iOS Safari, strict desktop settings): no navigation away from admin; a visible "Open Google Photos" link with the same session → test in Task 2.
2. **User closes the picker without choosing:** polling ends at 10 minutes or `timeoutIn` 0 with a clear message, no files, session deleted → test in Task 2.
3. **Mixed selection** (videos, an unsupported type, one failed download): good photos still upload; the message reports the skipped count → tests in Task 2 and Task 3.
4. **Token expired mid-session** (401 from Picker API): the connection resets to "Connect Google Photos" and says so; nothing reaches our API → test in Task 2.
5. **No client id configured:** no Google script loaded, no buttons, nothing else changes → tests in Task 1 and Task 3.

---

### Task 1: Client id in config, Terraform and dev server

**Files:**
- Modify: `lambda/api/handler.py` (`GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")` next to `COGNITO_CLIENT_ID`; `_config()` adds `"googleClientId"` only when non-empty)
- Modify: `scripts/dev-server.py` (`/api/config` adds `googleClientId` from env `GOOGLE_CLIENT_ID` only when set)
- Modify: `terraform/variables.tf` (`variable "google_client_id"`, string, default `""`, description: OAuth web client id for the Google Photos Picker; empty hides the Google Photos buttons)
- Modify: `terraform/lambda.tf` (API Lambda env `GOOGLE_CLIENT_ID = var.google_client_id`)
- Modify: `docs/DEPLOYMENT_GUIDE.md` (a "Google Photos (optional)" section: the Google Cloud steps from the spec's test, authorized JavaScript origins `https://<domain>` per alias and `http://localhost:8000` for the dev server, Testing status with the owner as test user, set `google_client_id` in tfvars)
- Test: `tests/test_api_admin.py` (`ConfigTest`), `tests/test_dev_server.py`, `tests/test_infra.py`

**Interfaces:**
- Produces: `GET /api/config` → `{..., "googleClientId": "<id>"}` when configured, key absent otherwise. Task 3 reads `config.googleClientId`.

- [ ] **Step 1: Write the failing tests**
  - `ConfigTest.test_google_client_id_only_when_set`: with `handler.GOOGLE_CLIENT_ID = ""` the body has no `googleClientId`; with `"abc.apps.googleusercontent.com"` it equals that (restore the module global afterwards).
  - Dev server: with env `GOOGLE_CLIENT_ID` unset, `/api/config` has no key; patched to `"abc"`, it is `"abc"`.
  - Infra: `terraform/lambda.tf` API function env contains `GOOGLE_CLIENT_ID = var.google_client_id`, and `terraform/variables.tf` declares `google_client_id` with `default = ""` (follow how `tests/test_infra.py` already reads Terraform files).
- [ ] **Step 2: Run, see them fail** — `python3 tests/test_api_admin.py ConfigTest -v`, `python3 tests/test_dev_server.py`, `python3 tests/test_infra.py`.
- [ ] **Step 3: Implement** the five file changes above.
- [ ] **Step 4: Run** the three test files → OK; `cd terraform && terraform fmt -check` (skip with a note if terraform is not installed).
- [ ] **Step 5: Commit** — `feat(config): optional Google Photos client id`

---

### Task 2: Picker client module

**Files:**
- Create: `site/admin/google-photos.js`
- Test: `tests/test_admin_google_photos.js` (new; add to `test.sh`)

**Interfaces:**
- Produces:
  - `fileNameFor(filename: string, contentType: string) -> string`.
  - `createGooglePhotos({ clientId, gis = () => globalThis.google, fetch = globalThis.fetch, openWindow = (u) => globalThis.open(u, "_blank"), sleep, now = Date.now, doc = globalThis.document })` returning:
    - `connected(): boolean` — a token exists and has not expired (expiry = grant time + `expires_in` − 60 s).
    - `connect(): Promise<void>` — calls `gis().accounts.oauth2.initTokenClient({client_id, scope, callback, error_callback})` once and `requestAccessToken()`. It must be called from a tap. It rejects with `Error("Google sign-in was cancelled.")` on an error or a popup close.
    - `pick({ max, onStage = () => {}, onBlocked = () => {} }): Promise<{ files: File[], skipped: number }>` — must be called from a tap while `connected()`.
      - Order: open a blank window synchronously, create the session, then point the window at `pickerUri + "/autoclose"`.
      - If the window is null, call `onBlocked(url)` once and keep polling.
      - Stages, in order: `"waiting"`, `"downloading"`.
      - It lists every `mediaItems` page via `nextPageToken`, downloads `=d`, and deletes the session in a `finally`, ignoring errors.
    - `disconnect(): void` — forgets the token.
  - Errors (`.message` is shown to the owner):
    - `"Google Photos sign-in expired. Connect again."` — any Picker API or download 401. It also calls `disconnect()`.
    - `"No photos were chosen in Google Photos."` — the 10-minute limit or `timeoutIn` 0 was reached without `mediaItemsSet`.
    - `"Google Photos failed: <status>"` — any other non-OK session or list call.
  - A failed single download counts as skipped. It is not an error.

- [ ] **Step 1: Write the failing tests** (fake `gis`, `fetch` routing by URL+method, `openWindow`, `sleep`, `now`, a fake `doc` with `hidden` and `addEventListener`/`removeEventListener`):
  - `fileNameFor` — `("IMG_4227.HEIC","image/jpeg")→"IMG_4227.jpg"`, `("a.png","image/png")→"a.png"`, `("noext","image/webp")→"noext.webp"`, `("x.jpeg","image/jpeg")→"x.jpg"`.
  - `connect stores the token and connected() turns false after expiry` — callback `{access_token:"T", expires_in:3600}`; `connected()` true; advancing `now` by 3600 s → false.
  - `pick opens the window before the session request` — record call order: `openWindow` first, then `POST /v1/sessions` with body `{pickingConfig:{maxItemCount:"1"}}` and header `Authorization: Bearer T`; window `location` set to `pickerUri + "/autoclose"`.
  - `blocked popup reports the link and still finishes` — `openWindow` returns null; `onBlocked` called once with `pickerUri/autoclose`; result still has the file.
  - `polls until mediaItemsSet, pages through items, downloads =d, deletes the session` — two `GET /sessions/<id>` (first `mediaItemsSet:false`, `pollingConfig:{pollInterval:"2s"}`) → `sleep(2000)`; two `mediaItems` pages (`pageToken` passed); downloads hit `<baseUrl>=d` with the bearer; `DELETE /v1/sessions/<id>` called; returned `File`s have the right `name`, `type` and bytes.
  - `skips videos, unsupported types and failed downloads` — items: a VIDEO, a PHOTO whose download content-type is `image/heif`, a PHOTO whose download is 500, a good JPEG → `files.length === 1`, `skipped === 3`.
  - `gives up after 10 minutes with the not-chosen message` — `now` advanced past 600 s while `mediaItemsSet` stays false; rejects with the exact message; session deleted.
  - `401 disconnects` — `GET /sessions/<id>` returns 401 → rejects with the expired message; `connected()` false.
  - `token never leaves Google hosts` — across all tests, every request carrying `Authorization` goes to `photospicker.googleapis.com` or the item's `baseUrl` host (assert in the fake `fetch`).
- [ ] **Step 2: Run, see them fail** — `node --test tests/test_admin_google_photos.js`.
- [ ] **Step 3: Implement** `site/admin/google-photos.js`. Add the file to the `node --test` list in `test.sh`.
- [ ] **Step 4: Run** `node --test tests/test_admin_google_photos.js` → pass.
- [ ] **Step 5: Commit** — `feat(admin): Google Photos picker client`

---

### Task 3: Buttons in the upload box and the Replace dialog

**Files:**
- Modify: `site/admin/index.html`
  - Upload box: `<button type="button" id="gphotos-upload" class="ghost sm" hidden>` next to `#admin-dropzone`, outside the dropzone so its click does not open the file input.
  - Replace dialog: `<button type="button" id="gphotos-replace" class="ghost sm" hidden>` next to `#replace-file-input`.
  - Upload box status: `<p id="gphotos-upload-status" aria-live="polite" hidden>`. The Replace dialog reuses its existing `#replace-status`.
- Modify: `site/admin/admin.js`
  - After config loads, when `config.googleClientId` is set: append `<script src="https://accounts.google.com/gsi/client" async>` once, create the client from Task 2, and show both buttons with the right label.
  - Refactor `runReplace` into `runReplace(file)`; the file-input handler passes `input.files[0]`.
- Modify: `site/admin/admin.css` (only if the buttons need placement rules)
- Test: `tests/test_admin_markup.js`, `tests/test_admin_dashboard.js`

**Interfaces:**
- Consumes: `config.googleClientId` (Task 1); `createGooglePhotos`, `connected`, `connect`, `pick` and the error messages (Task 2); existing `uploadFiles(files)`, `runReplace`, `showBanner`/`clearBanner`, `replaceModal.setBusy`.
- Behaviour:
  - Label is "Connect Google Photos" when `!connected()`; a tap runs `connect()` and the label becomes "Choose from Google Photos".
  - Upload tap when connected: `pick({max: 50})` and status text per stage:
    - "Waiting for Google Photos…"
    - "Downloading from Google Photos…"
  - When `onBlocked` fires, the status holds the link `<a href="<url>" target="_blank" rel="noopener">Open Google Photos</a>`, with the URL escaped via `esc()`.
  - Then `uploadFiles(files)`, and if `skipped > 0` the status says `Skipped <n> item(s): videos or unsupported files.`
  - Errors show their `.message`; after the expired-token error the label returns to "Connect Google Photos".
  - Replace tap when connected: `pick({max: 1})`, then `runReplace(files[0])`. The dialog is busy (`setBusy(true)`) from the tap until the replace ends.
  - No `googleClientId`: no `<script>` for GIS is added and both buttons stay `hidden`.

- [ ] **Step 1: Write the failing tests**
  - Markup: `#gphotos-upload` and `#gphotos-replace` exist, are `hidden`, are `type="button"`; `#gphotos-upload` is not inside `#admin-dropzone`.
  - Dashboard (fake DOM, as the file already does for config and modals):
    - `no client id: no GIS script and buttons stay hidden`.
    - `client id: buttons shown with "Connect Google Photos"`.
    - `after connect the label is "Choose from Google Photos"` — fake `google` global.
    - `upload tap uploads picked files and reports skipped` — fake client: `pick` resolves two Files, `skipped: 1` → the presign route is called twice and the status has `Skipped 1 item(s)`.
    - `replace tap replaces with the picked file` — the replace route is called with the picked file's hash as `newId`.
    - `blocked popup shows an Open Google Photos link`.
  - For these tests, inject the Task 2 client through the same seam the dashboard tests use for other collaborators. If none exists, export a small `setGooglePhotosFactory(fn)` for tests and say so in the report.
- [ ] **Step 2: Run, see them fail** — `node --test tests/test_admin_markup.js tests/test_admin_dashboard.js`.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run the full suite** — `./test.sh` → "All test suites passed successfully!"
- [ ] **Step 5: Manual check** — `GOOGLE_CLIENT_ID=<owner's client id> python3 scripts/dev-server.py 8000`, open `http://localhost:8000/admin/`. Upload two photos from Google Photos and replace one photo from Google Photos. This needs the owner's client id with `http://localhost:8000` as an authorized origin; if unavailable, record that it was not run.
- [ ] **Step 6: Commit** — `feat(admin): From Google Photos in upload and Replace`; then set the spec's Status line to "step 2 implemented".
