# Admin: stamp/unstamp leaves stale rows under a tag filter

Audit item 3. Branch `fix/admin-stamp-stale-tags` (from `feat/admin-tags-menu` @ 533e110). Client-only.

## Problem (verified)

- `site/admin/tag-paint.js:11` `stampTags` sets `p.categories` from the PUT response and never touches `p.tags`.
- `site/admin/tag-paint.js:48` `approveAiPhotos` does the same for `categories` only.
- `site/admin/admin.js:285` `visiblePhotos()` filters on `(p.tags || p.categories)`. `p.tags` is always an array from the API (`lambda/api/handler.py:288`, and the PUT response via `_photo_public` at `:690`), so `[]` or the stale array wins over the fresh `categories`.
- Result: unstamping `#X` while filtered on `#X` keeps the card on screen until a reload. Stamping `#X` onto a photo does not add it to the filtered view either.
- Re-render is already wired: `tag-bar.js:155` and `:197` call `onChange` on each `onUpdate`, and `:172` / `:204` call it at the end; `admin.js:343` maps `onChange` to `renderPhotos()`. So the grid re-filters after every photo once `p.tags` is correct. No admin.js change needed for re-filtering.
- Server `tags` is categories plus description `#hashtags` (`handler.py:267-276`), so a response `tags` array is the correct value for the filter. The dev server returns `tags` too (`scripts/dev-server.py:879`).

## Active filter when its last photo loses the tag (checked)

- `activeTagFilter` is not cleared by `refreshCatalogLists` (`admin.js:~312`). It is cleared only in `loadAdminDashboard` when the tag is missing from the catalog (`admin.js:588`).
- So the grid shows `No photos tagged #X.` (`admin.js:304`) and the filter bar stays with `(0 of N)` until "Clear filter".
- Decision: keep this. It is accurate, one click clears it, and auto-clearing mid-batch would hide the outcome. Out of scope to change.

## Decisions

1. Adopt `res.tags` when it is an array, in both `stampTags` and `approveAiPhotos`. Reason: it is the effective tag set the filter already uses.
2. If the response has no `tags` array, `delete p.tags` so `visiblePhotos` falls back to `categories`. Reason: a stale `p.tags` must never outlive a write. Real API and dev server always send `tags`, so this only covers test fakes.
3. Put the adoption in one local helper in `tag-paint.js` (two call sites in the same file), not exported.
4. Leave `setCollection` alone (it does not change tags).
5. Spec: `docs/specs/admin-batch-tagging.md` R3 and the line 69 "UI adopts" sentence now state `categories` and `tags` adoption. Amended in this docs commit.
6. Hashtag edge: unstamping a stored `#X` whose description still contains `#X` keeps the photo under the `#X` filter. This is correct (it is still tagged), not a bug.

## Steps (test first, each step red then green)

1. Unit, `tests/test_admin_tag_paint.js`:
   - "stampTags adopts the response tags for the filter": `p1 = {categories:["Nature"], tags:["Nature"]}`, save returns `{categories:[], tags:[]}`; assert `p1.tags` deep-equals `[]`. Red today (stays `["Nature"]`).
   - "stampTags drops stale tags when the response has none": save returns `{categories}` only; assert `p.tags === undefined`. Red today.
   - "approveAiPhotos adopts the response tags": `p = {categories:["sky"], tags:["sky"], ai_tags:["sky"]}`, approve returns `{categories:["sky","sea"], tags:["sky","sea"]}`; assert `p.tags` deep-equals `["sky","sea"]`. Red today.
   - Run: `node --test tests/test_admin_tag_paint.js`.
   - Then implement the helper in `tag-paint.js` (used by `stampTags` and `approveAiPhotos`). Existing test "adopts the response categories ... falls back" must stay green.
2. Dashboard regression, `tests/test_admin_dashboard.js` (harness has a DOM fake; `#photos-grid`, `.tile-tag-del`, `#tags-list` badges):
   - "filter on #X, unstamp the only photo, its card leaves the grid and the empty note shows": click the `#tags-list` badge for `#X` (sets `activeTagFilter`), click `.tile-tag-del` on the card, assert no `.photo-card[data-id]` for that photo and `No photos tagged #X` present. Red before step 1, green after.
   - If the fake cannot drive the `#tags-list` click, skip this test and say so in the commit body; step 1 covers the logic.
   - Run: `node --test tests/test_admin_dashboard.js`.
3. Full suite: `./test.sh`. Must be green before the commit.

## Edge cases

- Response `categories` present but `tags` missing: `p.tags` deleted, filter uses `categories`.
- Response `tags` present but `categories` missing: keep `next`/`p.categories` fallback as today.
- Mid-batch error: photos already PUT keep their adopted tags; the failing one is untouched.
- Photo at the 25-tag cap: server `tags` is the capped set; adoption is the source of truth.
- Unready photos (`p.ready` false) never reach these runners.

## Out of scope (report only)

- `activeTagFilter` is not cleared when the filtered tag disappears from all photos mid-session (see above).
- `refreshCatalogLists` does not re-check the active filter against the catalog.
- `tileTagsHtml`, `photoCardHtml` and `hasAllTags` read `categories` only, so hashtag-only tags never show as removable chips. Intended, not changed.

## Implementation deviations (recorded by the implementer)

- `approveAiPhotos` takes `approve(id)` (not `save`); its unit test passes `approve` directly. Code and assertions otherwise as planned.
- `tests/test_admin_dashboard.js` cannot reuse the shared `tagBadge()` fake for the `#tags-list` click because it has no `textContent`, which the filter click reads. The test builds a small badge stub with `textContent: "#Nature (1)"` and sends a PUT response with `tags: []`, as the real API does.
- Red check for step 2 was done by making `adoptTags` a no-op: the dashboard test fails with the card still rendered (`1 !== 0`). Restored afterwards.
- `tag-paint.js` helper is `adoptTags(p, res)` (module-private), as decided.
