# Replace a photo, and pick from Google Photos — design

Date: 2026-12-20 · Status: step 1 (Replace photo) implemented; step 2 (Google Photos picker) implemented

## Intent

The owner wants to bring photos in straight from Google Photos, on desktop, Android and
iPhone, and to swap the lower-quality copies imported from Instagram for their originals,
one photo at a time, with as little friction as possible. Nothing attached to a photo
(tags, description, collection, cover, date, place, Instagram link) may be lost in a swap.

## Goals

1. **Replace** on any photo in admin: choose a new file, and the new image takes the old
   photo's place with everything attached to it carried over. The old photo is then removed.
2. **From Google Photos** as a source, in two places: the upload box (new photos) and the
   Replace dialog. It must work in desktop browsers, Android Chrome and iPhone Safari.
3. The normal file chooser stays in both places as the fallback.

## Non-goals

- Automatic matching of Google originals to Instagram posts (owner: "no auto-match for now").
- Bulk replace; video; Android "share to gallery" (share target is Android-only and cannot
  name which photo to replace).
- Keeping old permalinks or migrating browser-local favourites to the new id.
- The Google Photos Library API (it can no longer read a user's existing photos since 31 March 2025).

## Anti-goals (fail even if it "works")

- A replace that deletes the old photo before the new one is processed and the copy succeeded.
- Storing Google tokens server-side, or using Google refresh tokens.
- A replaced Instagram post that later shows as "removed" in the archive screen, or that an
  archive import can bring back as a duplicate.

## Constraints found

- Photo id = SHA-256 of the bytes (computed in the browser, `site/admin/upload.js`), so a
  better original is always a **new** PHOTO item. Nothing carries over by itself today.
- `DELETE /api/admin/photos/<id>` removes S3 keys and the item only; it does not touch the
  IGMEDIA ledger or `COLLECTION.coverPhotoId` (`lambda/api/handler.py` `_delete_photo`).
- `takenAt` is not editable through `PUT /api/admin/photos/<id>`.
- The Google Photos Picker API is the only way to read existing Google photos. It opens
  Google Photos in a new tab or window (it cannot be embedded in an iframe), the page learns completion by polling,
  scope `photospicker.mediaitems.readonly`. Download via `baseUrl=d` keeps EXIF
  **except location**; base URLs live 60 minutes and need an `Authorization` header.
- Unknown until tested: whether the browser may call the Picker API and download `baseUrl`
  directly (CORS), whether `=d` is full original resolution, what iPhone HEIC photos arrive
  as, and what `pickerUri` does on Android and iPhone (app or web).
- The upload allowlist is JPEG, PNG, WebP, GIF, AVIF; HEIC is not accepted and Pillow cannot decode it without an extra library.
- The owner has already run `scripts/link-ig-media.py --apply`, so photos from the old
  local import that could be matched carry `igMediaId`. Replace relies on that and does not
  warn about unlinked photos.

## Approaches considered

- **A. Device file pickers only.** No Google setup; Android's system picker shows Google
  Photos backups, but iPhone and desktop need a manual export first. Not "direct" on two
  of three devices.
- **B. Google Photos Picker everywhere — chosen.** Same flow on every device; the owner
  sets up a Google Cloud OAuth client once; location must come from elsewhere.
- **C. Share from the Google Photos app (PWA share target).** Dropped: Android only, and
  cannot target "replace this photo".

The owner picked **B in two steps**: step 1 Replace with the normal file chooser (usable on
its own); step 2 the Google Photos source, after a throwaway test settles the unknowns.

## Step 1 — Replace

### What the owner sees

Each admin photo card gets a **Replace** button next to Edit and Delete. It opens a dialog
showing the current thumbnail and a file chooser (and, after step 2, "From Google Photos").
After a file is chosen: "Uploading…", then "Processing…", then the card shows the new
image in the same place in the list. On failure the old photo is untouched and the dialog
says what went wrong.

### How it works

1. The browser uploads the file through the existing path (`uploadFile`: hash, presign,
   S3 POST) with **no** pre-upload metadata, then waits until the new photo is `ready`
   (reuse the pending poller pattern).
2. It calls a new route: `POST /api/admin/photos/<oldId>/replace` with body `{ "newId": "<sha>" }`.
3. The route (Lambda, also in `scripts/dev-server.py`):
   - validates both ids with `_HASH_RE`; 400 if equal; 404 if either is missing; 409 if
     the new photo is not `ready`;
   - copies onto the new item, **filling only what the new item lacks** (a value already
     on the new item is never overwritten, and an empty old value never blanks one):
     `description`, `collectionId` + `collectionOrder`, `igMediaId`,
     `latitude`/`longitude`, `takenAt` (owner-confirmed: the original's camera date wins over the
     Instagram post date, which can move a photo to another day in the time views);
     `categories` are the union; `createdAt` becomes the earlier of the two (so the admin
     list order and the "recent" views don't move);
   - refuses with 409, changing nothing, if both items carry different `igMediaId`s;
   - if any COLLECTION has `coverPhotoId == oldId`, sets it to `newId`;
   - if the old item has `igMediaId`, rewrites `IGMEDIA.<igMediaId>.photoId = newId`
     (state stays `imported`), conditional on the row still pointing at `oldId` (or
     already at `newId`), so a concurrent archive action is never silently overwritten;
   - only then deletes the old photo exactly as `_delete_photo` does;
   - returns the new photo (`_photo_public`).
   Every step before the delete is safe to repeat, so a failed call can simply be retried.
4. If the new bytes already belong to an existing photo (the original was uploaded
   separately before), the same route merges the old photo into it — this is intended.

Concurrency (my call): one admin, so the old item is not version-checked between the read
and the delete; an edit made to the old photo during the few seconds of a replace can be
lost. Add a version condition if more admins ever appear.

Local testing: `scripts/dev-server.py` already marks uploads `ready` (processor stand-in),
so the replace route is testable locally; EXIF date/location carry-over is tested in the
unit tests, not the dev server.

Not carried over (my calls): `edits` and `editVersion` (crop, rotation and preset from the photo editor refer to the old image; re-apply them in the editor), `source` and `filename` (the new file's own values), `ai_tags`
(the new photo gets its own), favourites and old permalinks (non-goal).

## Step 2 — From Google Photos

### Test results (2026-12-20, desktop Edge on macOS, `spikes/gphotos-picker` on a local branch)

1. **Picker API from the browser: yes.** `POST /sessions`, `GET /sessions/<id>`, `GET /mediaItems`
   and `DELETE /sessions/<id>` all returned 200 from `http://localhost:8765`; no CORS block.
2. **`baseUrl` download from the browser: yes.** `fetch(baseUrl + "=d", {Authorization: Bearer})`
   returned 200 with the bytes. No Lambda fetch route is needed.
3. **Full resolution: yes** (5712 × 3213 decoded, the camera size, EXIF kept). Whether `=d`
   returns a camera JPEG byte-for-byte is not tested.
4. **HEIC arrives as JPEG.** An iPhone photo listed as `image/heif` downloaded as
   `image/jpeg` (2.7 MB) with `=d`; `=w5712-h3213` also gave JPEG (2.2 MB, no GPS block).
   The `=d` file kept a GPS block; whether it holds a position is not tested.
5. **Desktop flow:** a Google Photos web tab opened from the click, closed itself
   (`/autoclose`), and the gallery page finished polling on its own.
   **Phones (Android, iPhone): not tested** (owner: skip for now).

### Owner decisions after the test

- **HEIC support dropped.** Google's JPEG rendition from `=d` is accepted as the stored
  original. No `pillow-heif`, no `image/heic` in the allowlist.
- Phone behaviour is not verified before building; the design keeps a fallback link for a
  blocked popup, and the owner checks phones after release.

### Design

- **Config:** Terraform variable `google_client_id` (default `""`), passed to the API Lambda
  as `GOOGLE_CLIENT_ID`; `/api/config` returns `googleClientId` only when set. The dev server
  reads the same env var. With no client id, no Google button is shown.
- **Sign-in:** Google Identity Services *token* client (`photospicker.mediaitems.readonly`),
  loaded once on the admin page when `googleClientId` is set. Access token kept in memory
  only (about 1 hour), never sent to our API, never stored.
- **Two taps when not connected (my call):** the button reads "Connect Google Photos" until a
  token exists, then "Choose from Google Photos". Reason: both the Google sign-in popup and the
  picker window need their own user tap, and browsers block the second popup in one tap.
- **Picking:** create a session (`maxItemCount` `"1"` for Replace, `"50"` for upload), open a
  blank window inside the tap and point it at `pickerUri + "/autoclose"`. While waiting, the status
  always shows "Waiting for Google Photos…" with a plain "Open Google Photos" link (the window may be
  blocked or lost behind the admin page). Poll `sessions.get` at `pollingConfig.pollInterval`, at
  least 1 s (wake early on `visibilitychange`); a poll that fails at the network is retried, an HTTP
  error ends the pick. Stop on `mediaItemsSet`, on `timeoutIn` 0, or after 10 minutes. Then list all
  pages of `mediaItems`, download each `baseUrl + "=d"` with the bearer token ("Downloading N of M
  from Google Photos…"), and delete the session.
- **Google hosts only:** `pickerUri` must be `https:` on a `*.google.com` host, else the pick fails
  with "Google Photos failed: bad picker address" (window closed, session deleted). A `baseUrl` must be
  `https:` on a `*.googleusercontent.com` host before the token is attached, else the item is skipped.
- **Files:** only `type == "PHOTO"` items; each download becomes a `File` named after the
  Google filename with its extension set from the response type (`IMG_4227.HEIC` → `IMG_4227.jpg`),
  typed by the response `content-type`. Types outside the existing upload allowlist, videos and failed
  downloads are skipped and reported by count.
- **Upload box:** a "From Google Photos" button next to the drop zone; picked files go through the
  existing `uploadFiles` path (pre-upload tags, collection, description and location apply). If an
  upload is already running when they arrive, the status says "An upload is already running; choose
  from Google Photos again when it finishes."
- **Replace dialog:** a "From Google Photos" button next to the file chooser; the one picked
  file goes through `replacePhoto` exactly like a chosen file. Closing the dialog while waiting
  aborts the pick; the aborted pick then leaves the (possibly reopened) dialog alone.
- **Location:** unchanged rules. If Google's `=d` keeps the position, the processor picks it up
  from EXIF as for any upload; otherwise Replace copies the old location and new uploads use the
  pre-upload location picker.

## Left to the builder

File and function layout, dialog markup and styling (follow AGENTS.md page conventions),
test layout (extend `tests/test_api_handler.py`, `tests/test_site.js`), the exact poll
timeout, error wording, and whether Replace is also offered in the photo editor.
