# Replace a photo, and pick from Google Photos — design

Date: 2026-12-20 · Status: step 1 (Replace photo) implemented; step 2 (Google Photos picker) not started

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

### Throwaway test first (not shipped)

A single local test page run against the dev server (`http://localhost:8000`) and, for the
phone checks, the deployed admin. It answers, with the owner's account:

1. Can the browser call `photospicker.googleapis.com` (sessions, mediaItems) directly?
2. Can the browser `fetch` a `baseUrl=d` with the bearer token (CORS)?
3. Is `=d` the full original resolution and byte size? Compare with a download from photos.google.com.
4. What does an iPhone HEIC photo arrive as with `=d` (mime type), and does `=w…-h…` give a JPEG?
5. On Android Chrome and iPhone Safari: does `pickerUri` open the Google Photos app or a
   web page, and does the gallery tab resume and finish the poll afterwards?

Owner prerequisite: a Google Cloud project with the Picker API enabled, an OAuth web client
whose authorized JavaScript origins are the site's domains and `http://localhost:8000`,
consent screen in Testing with the owner as test user. I'll provide a walkthrough.

### Intended design (adjusted by the test results)

- Config: Terraform variable `google_client_id` (default empty); `/api/config` returns it;
  the "From Google Photos" buttons appear only when it is set.
- Sign-in: Google Identity Services *token* client in the browser (short-lived access
  token, no refresh token), requested on the button click.
- Planning: step 2 is planned in detail only after the owner has run the test and the
  answers are written into this doc; step 1 and the test page are planned now.
- Flow: create a picking session (`maxItemCount` 1 for Replace; 50 for upload, my call,
  then fed one at a time through the existing one-file-at-a-time upload batch), open `pickerUri + "/autoclose"` in a window opened synchronously in the click handler
  (popup blockers, iOS), poll `sessions.get` at the given interval until
  `mediaItemsSet` or timeout, list the items, download, delete the session.
- Download, depending on test answer 2:
  - **Browser can fetch:** turn each item into a `File` and hand it to the existing
    upload / Replace path unchanged.
  - **Browser cannot:** new admin route `POST /api/admin/gphotos/fetch`
    `{accessToken, baseUrl, mimeType, filename}`. Lambda allowlists the `baseUrl` host
    (Google user-content hosts only, https) to prevent SSRF, fetches `=d`, enforces the
    25 MiB and type allowlist, hashes server-side, writes `originals/<sha>.<ext>`, and creates
    the PHOTO item like the presign route does. It returns `{id}`. It never logs or stores the token.
  - If the Picker API itself is CORS-blocked, the session calls go through the same Lambda
    the same way.
- Location: Google strips it. For Replace, step 1's rule copies the old location. For new
  uploads, the existing pre-upload location picker applies, as for any file without GPS.
- HEIC (owner's choice): keep the true original. Add `image/heic` (and `image/heif`) to the
  upload allowlist (presign route and the Google fetch route), store `originals/<sha>.heic`,
  and have the processor decode it with `pillow-heif` and write JPEG display and thumbnail
  versions. EXIF date extraction must work for HEIC too. Fallback, only if `pillow-heif` has no usable
  wheel for Python 3.14 on Lambda ARM64: request a full-size JPEG rendition from Google
  (`=w<width>-h<height>`) instead. This also lets desktop users pick `.heic` files with
  the normal chooser. It is built as the first part of step 2, before the Google button.

## Left to the builder

File and function layout, dialog markup and styling (follow AGENTS.md page conventions),
test layout (extend `tests/test_api_handler.py`, `tests/test_site.js`), the exact poll
timeout, error wording, and whether Replace is also offered in the photo editor.
