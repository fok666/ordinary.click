# Photo Replace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Replace action on each admin photo card that uploads a new file and moves everything attached to the old photo onto it, then deletes the old photo.

**Architecture:** The browser uploads the new file through the existing presign + S3 path, then calls `POST /api/admin/photos/<oldId>/replace {newId}` until the new photo is `ready`. The Lambda merges fields (gap-fill only), re-points the collection cover and the IGMEDIA ledger row, and deletes the old photo last. The dev server mirrors the route.

**Tech Stack:** Python 3.14 Lambda (boto3 DynamoDB/S3), vanilla ES modules, `node --test`, stdlib `unittest`.

**Spec:** `docs/superpowers/specs/2026-12-20-google-photos-replace-design.md` (section "Step 1 — Replace"). Step 2 (Google Photos, HEIC) is out of scope here.

## Global Constraints

- Route: `POST /api/admin/photos/<oldId>/replace`, body `{ "newId": "<64 hex>" }`, JWT required (falls under the existing `/api/admin/*` 401 guard). Already covered by API Gateway `POST /api/admin/{proxy+}` (same as `/labels`), so no Terraform change.
- Ids validated with `_HASH_RE` after `strip().lower()`; invalid → 400.
- Gap-fill only: a value already on the new item is never overwritten; an empty/absent old value never removes one.
- Carried: `description`, `collectionId`+`collectionOrder` (as a pair), `igMediaId`, `latitude`+`longitude` (as a pair), `takenAt`; `categories` = union; `createdAt` = the smaller of the two.
- Not carried: `edits`, `editVersion`, `source`, `filename`, `ai_tags`, `ext`, `contentType`, `width`, `height`, `ready`.
- Different non-empty `igMediaId` on both → 409, nothing written.
- Old photo is deleted only after every other write succeeded.
- Responses use `_response`; success returns `_photo_public(new item)` with 200.
- No emoji in UI text; escape user content with `esc()`; API calls via `fetchAuthed`.
- One admin: no version check on the old item between read and delete (spec, "Concurrency").

## Review Focus

1. **Same file chosen again** (new hash == old id): 400 `"same photo"`, nothing deleted; the dialog says "That is the same file." → tests in Task 2 and Task 4.
2. **New photo never becomes ready** (processing error, slow Lambda): client gives up after its attempt budget, old photo untouched, dialog shows a timeout message → test in Task 4.
3. **Old photo is a collection cover**: cover moves to the new id; a collection whose cover is another photo is untouched → test in Task 2.
4. **Retry after a partial failure** (call repeated while the old photo still exists): merge is idempotent, no duplicate/overwritten values → test in Task 1.
5. **Upload rejected** (file over 25 MiB, `.heic` on desktop, non-image): presign/S3 error surfaces in the dialog, replace route never called → test in Task 4.

---

### Task 1: Merge rule

**Files:**
- Modify: `lambda/api/handler.py` (new function next to `_update_photo`)
- Test: `tests/test_api_admin.py` (new class `ReplaceMergeTest`)

**Interfaces:**
- Produces: `_replace_merge(old: dict, new: dict) -> dict` — returns the attributes to SET on the new item (only those that change). Raises `ValueError("instagram link conflict")` when both carry different non-empty `igMediaId`.

- [ ] **Step 1: Write the failing tests**

```python
class ReplaceMergeTest(unittest.TestCase):
    OLD = {"sk": ID1, "categories": {"alps", "hike"}, "description": "Ridge #summer",
           "collectionId": "aabbccdd", "collectionOrder": 3, "igMediaId": "1789",
           "latitude": Decimal("46.5"), "longitude": Decimal("7.9"),
           "takenAt": "2019-07-01T10:00", "createdAt": 1000, "source": "instagram",
           "filename": "ig-1789.jpg", "ai_tags": {"rock"}}

    def test_fills_gaps_on_a_fresh_upload(self):
        new = {"sk": ID2, "createdAt": 5000, "categories": set()}
        got = handler._replace_merge(self.OLD, new)
        self.assertEqual(got, {"categories": {"alps", "hike"}, "description": "Ridge #summer",
                               "collectionId": "aabbccdd", "collectionOrder": 3, "igMediaId": "1789",
                               "latitude": Decimal("46.5"), "longitude": Decimal("7.9"),
                               "takenAt": "2019-07-01T10:00", "createdAt": 1000})

    def test_new_values_win_and_exif_date_and_place_are_kept(self):
        new = {"sk": ID2, "description": "Mine", "collectionId": "11223344", "collectionOrder": 0,
               "latitude": Decimal("1"), "longitude": Decimal("2"), "takenAt": "2019-07-01T09:58",
               "createdAt": 500, "categories": {"lake"}}
        got = handler._replace_merge(self.OLD, new)
        self.assertEqual(got, {"categories": {"lake", "alps", "hike"}, "igMediaId": "1789"})

    def test_empty_old_values_never_blank_new_ones(self):
        got = handler._replace_merge({"sk": ID1, "description": ""}, {"sk": ID2, "description": "Keep"})
        self.assertEqual(got, {})

    def test_conflicting_instagram_links_raise(self):
        with self.assertRaises(ValueError):
            handler._replace_merge(self.OLD, {"sk": ID2, "igMediaId": "9999"})

    def test_idempotent_after_applying(self):
        new = {"sk": ID2, "createdAt": 5000}
        merged = {**new, **handler._replace_merge(self.OLD, new)}
        self.assertEqual(handler._replace_merge(self.OLD, merged), {})
```

- [ ] **Step 2: Run and see them fail**

Run: `python3 tests/test_api_admin.py ReplaceMergeTest -v`
Expected: FAIL, `AttributeError: module 'handler' has no attribute '_replace_merge'`

- [ ] **Step 3: Implement `_replace_merge(old, new) -> dict` in `lambda/api/handler.py`**

The categories union is emitted only when it differs from the new item's own set; pairs (collectionId/collectionOrder, latitude/longitude) are filled together, only when the new item lacks the first key of the pair.

- [ ] **Step 4: Run and see them pass**

Run: `python3 tests/test_api_admin.py ReplaceMergeTest -v` → `OK`

- [ ] **Step 5: Commit** — `feat(api): replace merge rule (gap-fill)`

---

### Task 2: Replace route

**Files:**
- Modify: `lambda/api/handler.py` (`_replace_photo`, router line next to `/labels`, module docstring route list)
- Modify: `AGENTS.md` (API Endpoints: one line for the route)
- Test: `tests/test_api_admin.py` (new class `ReplaceRouteTest`, using `MagicMock` for `_ddb`/`_s3` the way `AdminAiTagsUpdateTest` does)

**Interfaces:**
- Consumes: `_replace_merge` (Task 1), `_delete_photo`, `_all_collections`, `_conditional_failed`, `_photo_public`.
- Produces: `_replace_photo(old_id: str, body: dict) -> dict` (a `_response`). Status codes and bodies the client (Task 4) relies on:
  - 200 → `_photo_public(new)`
  - 400 `{"error": "invalid photo id"}` / `{"error": "same photo"}`
  - 404 `{"error": "photo not found"}`
  - 409 `{"error": "not ready", "retry": true}` when the new item exists with `ready` false, or does not exist yet (also when it vanishes before the merge write)
  - 409 `{"error": "processing failed: <processingError>"}` (no `retry`) when the new item carries `processingError`; nothing written
  - 409 `{"error": "instagram link conflict"}` / `{"error": "instagram ledger changed"}`

Pre-check before any write: when old has `igMediaId`, read `IGMEDIA/<igMediaId>`; refuse with 409 "instagram ledger changed" unless the row is absent or (`state == "imported"` and `photoId` in (old, new)) — the dev server's rule. The conditional ledger update in step (3) stays as the race guard.

Order of writes: (1) `update_item` on the new item with the merge result (skip when empty), `ConditionExpression="attribute_exists(sk)"` — on `_conditional_failed` return 409 `{"error": "not ready", "retry": true}`; (2) for each COLLECTION with `coverPhotoId == oldId`, `update_item SET coverPhotoId = :new`; (3) if old has `igMediaId`, `update_item` on `IGMEDIA/<igMediaId>` `SET #s = :imported, photoId = :new, updatedAt = :now` with `ConditionExpression="attribute_not_exists(sk) OR (#s = :imported AND photoId IN (:old, :new))"` — on `_conditional_failed` return 409 "instagram ledger changed" without deleting; (4) `_delete_photo(oldId)`; (5) return the new item (re-read).

- [ ] **Step 1: Write the failing tests**

Tests (each asserts status and the exact `_ddb`/`_s3` calls made):
- `test_requires_claims` — `_route("POST", f"/api/admin/photos/{ID1}/replace", {"newId": ID2}, None)` → 401.
- `test_bad_ids_and_same_photo` — `newId="x"` → 400 `invalid photo id`; `newId=ID1` → 400 `same photo`; neither deletes (`_s3.delete_objects` not called).
- `test_missing_old_is_404_and_missing_new_is_retryable` — old absent → 404; new absent → 409 with `retry: true`.
- `test_new_not_ready_is_retryable_and_writes_nothing` — new `ready: False` → 409 `retry: true`; `update_item`, `delete_item`, `delete_objects` not called.
- `test_happy_path_moves_cover_ledger_and_deletes_old` — old is cover of collection `aabbccdd`, another collection's cover is `ID3`; old has `igMediaId "1789"`. Assert: new item updated with merge fields; exactly one cover update, for `aabbccdd`, value `ID2`; IGMEDIA update for `sk "1789"` carries the `ConditionExpression` above; `delete_objects` keys are `originals|display|thumbs/<ID1>.jpg`; `delete_item` for PHOTO `ID1` is the last `_ddb` call; status 200 with `body["id"] == ID2`.
- `test_ledger_changed_keeps_old` — IGMEDIA `update_item` raises an exception with `response={"Error": {"Code": "ConditionalCheckFailedException"}}` → 409 `instagram ledger changed`; no delete.
- `test_conflicting_links_write_nothing` → 409 `instagram link conflict`; no `update_item`.

- [ ] **Step 2: Run and see them fail**

Run: `python3 tests/test_api_admin.py ReplaceRouteTest -v` → FAIL (404 not found from the router).

- [ ] **Step 3: Implement `_replace_photo` and the router line** `if method == "POST" and len(admin) == 3 and admin[0] == "photos" and admin[2] == "replace": return _replace_photo(unquote(admin[1]), b)`. Add the route to the module docstring and to AGENTS.md API Endpoints: `POST /api/admin/photos/<id>/replace` — body `{newId}`; moves tags, description, collection, cover, date, place and Instagram link onto a ready new photo (gap-fill), then deletes `<id>`; 409 `retry:true` until the new photo is ready.

- [ ] **Step 4: Run all API tests**

Run: `python3 tests/test_api_admin.py && python3 tests/test_api_handler.py && python3 tests/test_api_ig_routes.py` → all OK.

- [ ] **Step 5: Commit** — `feat(api): POST /api/admin/photos/<id>/replace`

---

### Task 3: Dev server mirror

**Files:**
- Modify: `scripts/dev-server.py` (POST handler, docstring route list)
- Test: `tests/test_dev_server.py` (new test)

**Interfaces:**
- Consumes: the Task 2 contract (same status codes and bodies). Gap-fill on dict photos (`MOCK_PHOTOS` items use `id`, `categories` as list, `ready`); move collection `coverPhotoId`; rewrite `_ig_catalog` media state `photoId` when `igMediaId` set; remove the old photo from `MOCK_PHOTOS`. Mock uploads are already marked `ready` by the processor stand-in.
- Produces: nothing new for later tasks.

- [ ] **Step 1: Write the failing test** `test_replace_moves_metadata_and_deletes_old`: seed two photos (old with categories `["alps"]`, description, collectionId; new bare and ready), `send("POST", f"/api/admin/photos/{old}/replace", {"newId": new})` → 200; `GET /api/admin/photos` no longer lists `old`; the new one has `categories == ["alps"]` and the description. Plus `send(... {"newId": old})` → 400.

- [ ] **Step 2: Run, see it fail** — `python3 tests/test_dev_server.py` → FAIL (404/405).

- [ ] **Step 3: Implement** the regex branch `^/api/admin/photos/([^/]+)/replace$` in the POST handler, before the existing `m_photo` match. Mirror the merge rules from Task 1 (a dict-based port; keep it short and say so in a comment, as the dev server already does for `_tags_from`).

- [ ] **Step 4: Run** `python3 tests/test_dev_server.py` → OK.

- [ ] **Step 5: Commit** — `feat(dev-server): mirror the replace route`

---

### Task 4: Client replace helper

**Files:**
- Modify: `site/admin/upload.js` (`uploadFile` resolves to the hash)
- Create: `site/admin/replace.js`
- Test: `tests/test_admin_replace.js` (new), `tests/test_admin_upload.js` (one assertion), `test.sh` (add the new test file)

**Interfaces:**
- Consumes: Task 2 status codes; `fetchAuthed` errors carry `err.status` and `err.body`.
- Produces:
  - `uploadFile(file, metaFor) -> Promise<string>` (resolves to the 64-hex hash; callers that ignore it are unaffected).
  - `replacePhoto(oldId, file, { upload = uploadFile, post, sleep, attempts = 40, delayMs = 3000, onStage = () => {} }) -> Promise<photo>` in `site/admin/replace.js`. `post(path, body)` defaults to a `fetchAuthed` JSON POST. `onStage` is called with `"uploading"`, then `"processing"`. It throws an `Error` whose `.message` is the user-facing text:
    - `"That is the same file."` (hash equals `oldId`, route not called)
    - `"Still processing after 2 minutes. The old photo is unchanged; try again later."` (attempts exhausted)
    - upload failure: the upload error's message, prefixed `"Upload failed: "` unless it already starts with that
    - any other route error: `err.body?.error ?? err.message`

- [ ] **Step 1: Write the failing tests** (fakes for `upload`, `post`, `sleep`; no network):
  - `same file is refused before calling the route` — upload resolves `oldId`; rejects with "That is the same file."; `post` never called.
  - `retries while not ready, then returns the photo` — `post` rejects twice with `{status: 409, body: {error: "not ready", retry: true}}`, then resolves `{id: NEW}`; result `.id === NEW`; `sleep` called twice with 3000; stages `["uploading", "processing"]`.
  - `gives up after the attempt budget` — `post` always 409 retry, `attempts: 3`; rejects with the 2-minute message; `post` called 3 times.
  - `upload failure never calls the route` — `upload` rejects `new Error("Upload failed: 400 Bad Request")`; same message; `post` not called.
  - `non-retryable 409 surfaces the server reason` — `{status: 409, body: {error: "instagram link conflict"}}` → rejects with "instagram link conflict" after one call.
  - In `tests/test_admin_upload.js`: the existing success test also asserts `await uploadFile(...) === HASH_OF_X`.

- [ ] **Step 2: Run, see them fail** — `node --test tests/test_admin_replace.js tests/test_admin_upload.js` → FAIL (module not found / undefined).

- [ ] **Step 3: Implement** `replace.js` and `return hash;` at the end of `uploadFile`. Add `tests/test_admin_replace.js` to the `node --test` list in `test.sh`.

- [ ] **Step 4: Run** `node --test tests/test_admin_replace.js tests/test_admin_upload.js` → pass.

- [ ] **Step 5: Commit** — `feat(admin): replacePhoto helper`

---

### Task 5: Replace button and dialog

**Files:**
- Modify: `site/admin/index.html` (a `#replace-modal` dialog built like `#upload-modal`), `site/admin/admin.js` (card button, modal, action handler), `site/admin/admin.css` (only if the dialog needs a rule the upload modal does not have)
- Test: `tests/test_admin_markup.js` (dialog markup), `tests/test_admin_dashboard.js` (button present on a rendered card, next to its existing `delete-photo` assertions)

**Interfaces:**
- Consumes: `replacePhoto` (Task 4), `createModal`, `allModals`, `esc`, existing photo list refresh used after delete.
- Produces: `data-action="replace-photo" data-id="<id>"` button on each card, between Edit and Delete, text "Replace".

Dialog content: title "Replace photo", the current thumbnail (`<img>` with `alt=""`), one line "Tags, description, collection, cover, date, place and Instagram link move to the new file. The current file is deleted.", a file input `#replace-file-input` (`accept="image/*"`, single), a status line `#replace-status` (`aria-live="polite"`) showing "Uploading…", "Processing…", or the error message, and Cancel. Choosing a file starts at once. While running, `setBusy(true)` so the dialog cannot close. On success: close, refresh the photo list, toast "Photo replaced". On error: status shows the message, the input is re-enabled.

- [ ] **Step 1: Write the failing tests** — markup: `#replace-modal` exists and is `hidden`, contains `#replace-file-input` with `accept="image/*"` and no `multiple`, and `#replace-status` with `aria-live="polite"`. Card: rendered card HTML contains `data-action="replace-photo"` with the photo id.

- [ ] **Step 2: Run, see them fail** — `node --test tests/test_admin_markup.js tests/test_admin_dashboard.js`.

- [ ] **Step 3: Implement** the markup, the modal (added to `allModals`), and the `"replace-photo"` handler in the action map next to `"delete-photo"`.

- [ ] **Step 4: Run the full suite** — `./test.sh` → "All test suites passed successfully!"

- [ ] **Step 5: Manual check on the dev server** — `python3 scripts/dev-server.py 8000`, open `http://localhost:8000/admin/`, Replace a photo that has tags and a collection: the card shows the new image in place with the same tags; choose the same file twice: "That is the same file."

- [ ] **Step 6: Commit** — `feat(admin): Replace button and dialog`; then mark the spec's step 1 as implemented in its Status line.
