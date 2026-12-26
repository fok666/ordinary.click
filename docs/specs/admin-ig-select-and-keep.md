# Instagram archive: select new posts in bulk and keep the selection across reloads

Status: shipped in #82 (`f602003`).
Delegated scope: owner decision 2026-12-19: selection behaviour of the Instagram archive modal in /admin/ only. (a) A "Select new loaded" action (adds loaded posts with state new AND available, so Skip/Import never get rows they would refuse) and a Clear control in the IG action bar. (b) Selection survives status-filter changes, search input and other page reloads; #ig-selected-count shows "N selected (M shown)" when some selected posts are not loaded; selected-but-hidden posts are never silently ignored by Import/Skip/Unskip; the owner's item text, verbatim: "selected-but-hidden posts are never silently ignored by Import/Skip (decide: act on the full set — ids suffice if the API allows — or say how many are hidden)"; after import/skip/unskip processed ids leave the selection and unprocessed ones stay; opening another archive or closing the modal still clears. Testable logic goes in site/admin/ig-archive.js with tests in tests/test_admin_ig_archive.js (node --test). Out of scope: keyboard range selection, post preview dialog, the re-import checkbox, any server/API/Terraform change.
Slice: In the Instagram archive modal, add "Select new loaded" and "Clear", keep the selection (a set of media ids) across every page reload of the open archive, show how many selected posts are hidden, act on the full selection, say in the result banner when hidden posts were included, and drop only processed ids afterwards.
Wrong if: in the first curation sessions after release, the owner deletes Instagram photos imported in the same session (the archive line in `#ig-total` shows `removed` rising by the number of posts imported by mistake), or the banner after Import/Skip/Unskip keeps reporting refused or failed posts the owner did not know were still selected; either means acting on hidden selected posts without a confirm (D3) was the wrong call.

Ids (R, A, D, Q, E) are stable across revisions and never reused.

## Problem

"Curating a 1500-post Instagram archive is one click per card." The IG action bar has only Skip, Unskip and Import selected, and the IG code never selects in bulk. The selection is cleared on every status-filter change, search input, after import, after skip/unskip and on open, so the owner cannot narrow the view, select, switch views and keep going. Wanted: a "Select new loaded" action and a Clear control, and a selection that survives filter and search changes, never silently ignores hidden selected posts, and after an action keeps only the posts that were not processed.

## Requirements

- R1: "Select new loaded" adds to the selection every loaded post whose state is `new` and that is available, and changes nothing else.
  Example: GIVEN loaded posts A (state `new`, available), B (state `new`, not available), C (state `skipped`) and an empty selection WHEN the owner clicks `#ig-select-new` THEN the selection is {A}, only A's card has class `selected`, and `#ig-selected-count` reads "1 selected"
  Example: GIVEN the same loaded posts and a selection {C} WHEN the owner clicks `#ig-select-new` THEN the selection is {C, A} and `#ig-selected-count` reads "2 selected"
  Example: GIVEN loaded posts B and C only and an empty selection WHEN the owner clicks `#ig-select-new` THEN the selection stays empty and `#ig-selected-count` reads "0 selected"
- R2: "Clear" empties the whole selection, hidden posts included, and forgets the range anchor.
  Example: GIVEN a selection {A, H} where H is not loaded WHEN the owner clicks `#ig-clear-selection` THEN no card has class `selected` and `#ig-selected-count` reads "0 selected"
  Example: GIVEN the owner clicked A's `.photo-select`, then `#ig-clear-selection` WHEN the owner shift-clicks C's `.photo-select` THEN the selection is {C} only (a plain toggle, no range)
- R3: The selection survives every reload of the open archive's post list: status-filter change, search input, Load more, and the reloads after import, skip/unskip, re-index and zip upload.
  Example: GIVEN filter All with A and B selected WHEN the owner sets `#ig-status-filter` to Skipped and neither A nor B is in the returned page THEN `#ig-selected-count` reads "2 selected (0 shown)"
  Example: GIVEN that state WHEN the owner sets `#ig-status-filter` back to All and A and B are in the returned page THEN A's and B's cards have class `selected` and `#ig-selected-count` reads "2 selected"
  Example: GIVEN A selected WHEN the owner types "alps" into `#ig-search` and the debounced reload returns a page without A THEN `#ig-selected-count` reads "1 selected (0 shown)"
  Example: GIVEN A selected WHEN the owner clicks `#ig-reindex` and the reload returns A THEN A's card has class `selected`
- R4: `#ig-selected-count` shows the number of selected posts, and also how many of them are loaded whenever some are not.
  Example: GIVEN 3 selected posts, all loaded WHEN the count is rendered THEN it reads "3 selected"
  Example: GIVEN 3 selected posts of which 1 is loaded WHEN the count is rendered THEN it reads "3 selected (1 shown)"
  Example: GIVEN an empty selection WHEN the count is rendered THEN it reads "0 selected"
- R5: Import sends every selected media id, loaded or not, in the order they were selected, at most 10 per request, and the result banner says how many of them were not loaded.
  Example: GIVEN A then H selected, H not loaded WHEN the owner clicks `#ig-import` THEN one `POST /api/admin/archives/<id>/import` is sent with `mediaIds` `["A","H"]`
  Example: GIVEN A then H selected, H not loaded WHEN the import finishes THEN the text of `#ig-banner` starts with "Included 1 not shown. " followed by the existing result summary
  Example: GIVEN A and B selected, both loaded WHEN the import finishes THEN the text of `#ig-banner` does not contain "not shown"
  Example: GIVEN 23 selected posts WHEN the owner clicks `#ig-import` THEN three import requests are sent with 10, 10 and 3 `mediaIds`
  Example: GIVEN an empty selection WHEN the owner clicks `#ig-import` THEN no request is sent and `#ig-banner` reads "Select posts to import first."
- R6: Skip and Unskip send every selected media id, loaded or not, in selection order, at most 10 per request, and the result banner says how many of them were not loaded.
  Example: GIVEN A then H selected, H not loaded WHEN the owner clicks `#ig-skip` THEN one `POST /api/admin/archives/<id>/state` is sent with body `{"mediaIds":["A","H"],"state":"skipped"}`
  Example: GIVEN an empty selection WHEN the owner clicks `#ig-unskip` THEN no request is sent and `#ig-banner` reads "Select posts first."
  Example: GIVEN A, H1 and H2 selected, H1 and H2 not loaded WHEN the owner clicks `#ig-unskip` and the request finishes THEN the text of `#ig-banner` starts with "Included 2 not shown. "
- R7: After an import, ids whose result is `imported` or `already` leave the selection; ids with any other result and ids never answered stay.
  Example: GIVEN selection {A, B, S, R, E} WHEN the import results are A `imported`, B `already`, S `skipped`, R `removed`, E `error` THEN the selection after the reload is {S, R, E}
  Example: GIVEN 15 selected posts WHEN the first request answers all 10 of its ids `imported` and the second request fails with HTTP 400 THEN the selection after the reload holds exactly the 5 ids of the second request
- R8: After Skip or Unskip, ids listed in `updated` leave the selection; refused ids and ids never answered stay.
  Example: GIVEN selection {A, I} WHEN the owner clicks `#ig-skip` and the response is `{"updated":["A"],"refused":[{"mediaId":"I","reason":"already imported"}]}` THEN the selection after the reload is {I}
  Example: GIVEN 12 selected posts WHEN the first state request updates its 10 ids and the second fails with HTTP 500 THEN the selection after the reload holds exactly the 2 ids of the second request
- R9: Shift-click selects a range between the anchor post and the clicked post by their positions in the currently loaded list; when the anchor post is not loaded, shift-click is a plain toggle.
  Example: GIVEN the owner clicked A's `.photo-select` and a reload now lists A at position 3 WHEN the owner shift-clicks the post at position 5 THEN the posts at positions 3, 4 and 5 are selected
  Example: GIVEN the owner clicked A's `.photo-select` and the filter changed so A is not loaded WHEN the owner shift-clicks B THEN only B is added and B becomes the anchor
- R10: Opening an archive or closing the modal empties the selection and forgets the anchor.
  Example: GIVEN 5 posts selected in archive X WHEN the owner closes `#ig-archive-modal` and opens archive X again THEN `#ig-selected-count` reads "0 selected"
  Example: GIVEN 5 posts selected in archive X WHEN the owner opens archive Y from `#ig-archives-list` THEN `#ig-selected-count` reads "0 selected"

## Interfaces and exact values

- Button `#ig-select-new`: `<button type="button" class="ghost sm">`, label "Select new loaded".
- Button `#ig-clear-selection`: `<button type="button" class="ghost sm">`, label "Clear".
- Both buttons sit in `.ig-action-buttons` after `#ig-selected-count` and before `#ig-skip`, in this order: `#ig-select-new`, then `#ig-clear-selection`.
- `#ig-selected-count` text: "N selected" when every selected post is loaded (including "0 selected"); otherwise "N selected (M shown)", where N is the number of selected media ids and M the number of them among the loaded posts.
- "Loaded posts": the posts of all pages fetched for the open archive since the last reload from offset 0 (today's `igPosts`), whether or not scrolled into view.
- Import results that leave the selection: `imported`, `already`. Results that keep it: `skipped`, `removed`, `error` (any reason, `deadline` and `no result` included).
- Hidden-ids prefix: the `#ig-banner` text shown when an Import, Skip or Unskip finishes (success, partial or error) is prefixed with "Included H not shown. " when H > 0, where H is the number of selected ids not among the loaded posts at the moment the action started; H = 0 adds nothing. H is computed in `site/admin/ig-archive.js` (Constraints). Example values: H = 1 gives "Included 1 not shown. "; H = 2 gives "Included 2 not shown. ".
- Empty-selection banners, unchanged: "Select posts to import first." (Import), "Select posts first." (Skip, Unskip).
- Request bodies are unchanged: import `{tags, force, collectionId?, latitude?, longitude?, mediaIds}`, state `{mediaIds, state}`, `mediaIds` 1 to 10 ids.

## Constraints

- The selection model (ids in selection order, mediaId anchor, select-new, clear, count text, which ids leave after import or state results) and the hidden-ids banner prefix are pure logic in `site/admin/ig-archive.js`, tested in `tests/test_admin_ig_archive.js` with `node --test`; `site/admin/admin.js` only wires DOM events and calls it (AGENTS.md: small testable steps; `site/admin/ig-archive.js` header: pure helpers behind the archive view).
- `site/admin/photo-selection.js` stays unchanged: the photo grid uses `createSelection`, whose `selected(photos)` filters to loaded items and whose `prune` drops unloaded ids (`site/admin/photo-selection.js`), which is exactly what this slice must not do for IG posts.
- No change under `lambda/`, `scripts/`, `terraform/`, or to any request or response shape (delegated scope); the import and state requests keep their current bodies, at most 10 ids each.
- No emoji in UI text; button styling reuses existing `ghost sm` classes (AGENTS.md, JavaScript conventions).
- `docs/specs/admin-ig-import.md` gets at most a one-line pointer to this spec in its Admin UI "Grid" selection bullet.

## Non-goals

- Keyboard range selection, a post preview dialog, and any change to the "Re-import removed" checkbox (delegated scope).
- A "select all posts matching the filter" across unloaded pages; "Select new loaded" covers loaded pages only.
- A confirm dialog before acting on hidden selected posts (D3).
- Keeping the selection across archives, modal closes, page reloads of /admin/ or session expiry (no persistence to `localStorage`).
- Unspecified: selection clicks, "Select new loaded" or "Clear" pressed while an import or state update is in flight; any behavior is acceptable as long as R7 and R8 remove only processed ids, and none is tested.
- Unspecified: selected ids that a re-index removed from the archive index; they stay selected and the server's refusal shows in the banner; no extra handling is tested.

## Assumptions

- A1: The "(M shown)" count is enough warning for the owner to notice hidden selected posts before Import, Skip or Unskip, so acting on them without a confirm does not cause unwanted imports with tags, collection or location meant for the visible posts. If wrong: posts are imported into the gallery by mistake, with the visible batch's tags, collection, location and force, and must be deleted one by one (the ledger then shows them as `removed`); hidden ids skipped or unskipped by mistake must be found and flipped back. Find out: before release, by hand in `python3 scripts/dev-server.py 8000`: select 3 posts under All, switch the filter to Skipped, and check that the count reads "3 selected (0 shown)" next to the Import button and that the owner reads it as a warning. Status: accepted in autonomous mode: the owner's item text names this option ("decide: act on the full set — ids suffice if the API allows — or say how many are hidden", quoted in Delegated scope); the count line states the hidden number next to the buttons; the result banner reports per-status counts and, after this slice, "Included H not shown. " (R5, R6); the Wrong if check after release watches for it. The cost if wrong is real, not cheap: each mistaken import is deleted one by one in the gallery and the ledger then shows it `removed`; it is bounded by the selection size
- A2: The server finds every selected id in the archive index whether or not it is on a loaded page, so sending hidden ids works without any API change. If wrong: hidden ids fail and R5/R6 need a server change outside the scope. Find out: read `lambda/api/ig_archive.py` `import_posts` and `set_state` (E1). Status: checked: `import_posts` builds `posts = {p["mediaId"]: p for p in doc["posts"]}` from the whole index and `set_state` checks `known = {p["mediaId"] for p in doc["posts"]}`; neither reads paging parameters (E1)
- A3: `runImport` already leaves the results it received in the caller's `results` array when it throws (non-transient error, or transient after retries), so R7 needs no change to its contract. If wrong: R7's second example cannot be met without changing `runImport`. Find out: the R7 second Example's test; read `site/admin/ig-archive.js` `runImport` (E2). Status: checked: `results.push(...)` runs per answered request before the next `post(pending)`, and `throw err` leaves earlier pushes in place (E2)
- A4: Selection order is the order ids were added (click order; "Select new loaded" and range add in list order), and that order decides which ids go in which import request. If wrong: harmless, only the request grouping differs. Find out: R5 first Example. Status: accepted in autonomous mode: routine, no user-visible effect beyond request grouping
- A5: "Select new loaded" does not show a banner and does not move the range anchor; "Clear" shows no banner. If wrong: the owner gets less feedback than expected; the count line is the feedback. Find out: by hand in the dev server before release. Status: accepted in autonomous mode: the count line already gives the feedback, adding a banner later is cheap
- A6: A shift-click range adds every loaded post between anchor and click whatever its state, and does not move the anchor, as `createSelection.toggleAt` does today. If wrong: ranges may add posts Skip/Import refuse, which then stay selected (R7, R8). Find out: R9 first Example. Status: accepted in autonomous mode: keeps today's shift-click behavior; refused rows stay visible in the count and banner and Clear removes them
- A7: When a reload fails (banner "Failed to load posts: ...") or returns 409 (not indexed), the selection is kept and the count reflects the loaded posts (for 409, "N selected (0 shown)"). If wrong: a stale selection is acted on after a re-index; the banner reports refusals. Find out: read `loadArchivePage` error branches in `site/admin/admin.js` (E5). Status: checked: `loadArchivePage` at `23192236bca4bbb7238453476ba39fb334f424f7` sets `igPosts = [];` in its `err?.status === 409` branch and only shows the banner "Failed to load posts: ..." in the else branch, leaving `igPosts` as it was; the selection is only cleared on the success path (`if (reset) igSelection.clear();`), which this slice removes (E5)

## Decisions

- D1: Where the IG selection lives. Chosen: a new pure selection model in `site/admin/ig-archive.js` that holds media ids independent of the loaded page, with the anchor kept by media id. Rejected: extending `createSelection` in `site/admin/photo-selection.js`, because its `selected(photos)` and `prune` are built to forget unloaded ids, which the photo grid relies on, and the delegated scope puts testable logic in `ig-archive.js`. Decided by: design orchestrator (autonomous). Undo: cheap (client-only module, no stored state).
- D2: Range anchor across reloads. Chosen: anchor by media id, resolved to its current position in the loaded list; plain toggle when not loaded. Rejected: today's index anchor, because a filter or search reload replaces `igPosts`, so the index points at a different post (E3). Decided by: design orchestrator (autonomous). Undo: cheap.
- D3: Hidden selected posts on Import/Skip/Unskip. Chosen: act on the full selected set without a confirm; the count line says how many are hidden before the action, and the result banner is prefixed "Included H not shown. " after it (R5, R6). Rejected: acting on loaded posts only (silently ignores hidden ones, forbidden by the delegated scope); a confirm naming the hidden count (an extra click per action in a one-click-per-card complaint). Evidence: the server accepts any indexed id, so ids suffice (A2, E1). Decided by: design orchestrator (autonomous), within the owner's delegated "decide: act on the full set … or say how many are hidden". Undo: costly: changing the code later is cheap (add a confirm or act on loaded posts only), but each wrong action already taken is not: mistaken imports are deleted one by one in the gallery and the ledger then shows them `removed`, and mistaken skips or unskips must be flipped back by hand; the damage is bounded by the selection size. A1 tracks the risk.
- D4: Which ids leave the selection after an action. Chosen: after import `imported` and `already`; after skip/unskip the ids in `updated`; everything else stays, including unanswered ids after a stop. Rejected: clearing all (today's behavior, loses the unprocessed rest) and keeping all (re-sends done ids). Decided by: design orchestrator (autonomous). Undo: cheap.
- D5: When the selection is cleared. Chosen: only on archive open and modal close (today's `resetIgView`) and on "Clear"; never on `loadArchivePage`. Rejected: clearing on reset reloads (today, `if (reset) igSelection.clear()`, E3). Decided by: design orchestrator (autonomous). Undo: cheap.
- D6: Count text and button labels. Chosen: "N selected (M shown)", "Select new loaded", "Clear", as given in the delegated scope. Decided by: owner's item text (2026-12-19), adopted by the design orchestrator (autonomous). Undo: cheap.

## Evidence

- E1: Documentation for A2, D3. Source: `lambda/api/ig_archive.py` at `23192236bca4bbb7238453476ba39fb334f424f7` (branch `feat/admin-ig-select-and-keep`, equal to `origin/main`; quotes re-checked there, PR #77 since `de783268` touched only `site/admin/tag-paint.js`, admin tests and docs), `set_state` and `import_posts`.
  Quote: "known = {p[\"mediaId\"] for p in doc[\"posts\"]}" (set_state); "posts = {p[\"mediaId\"]: p for p in doc[\"posts\"]}" (import_posts); refusals: "refused.append({\"mediaId\": mid, \"reason\": \"unknown post\"})", reasons "removed; skip or re-import" and "already imported"; import statuses `imported`, `already`, `skipped`, `removed`, `error`.
  Applies because: both routes resolve ids against the whole archive index loaded by `_load_index`, not the page the client fetched, so ids of unloaded posts are valid input.
- E2: Documentation for A3. Source: `site/admin/ig-archive.js` `runImport` at `23192236bca4bbb7238453476ba39fb334f424f7`.
  Quote: "if (attempt >= retries || !transient(err)) throw err;" and "results.push(...got.filter((x) => !late.includes(x)));"
  Applies because: results of answered requests are pushed into the caller's array before the next request, so a later throw leaves them readable; `igImport` in `site/admin/admin.js` already passes `{ results }`.
- E3: Documentation for the Problem, D2, D5. Source: `site/admin/admin.js` and `site/admin/photo-selection.js` at `23192236bca4bbb7238453476ba39fb334f424f7`.
  Quote: "if (reset) igSelection.clear();" (loadArchivePage); "const igSelectedIds = () => igSelection.selected(igPosts).map((p) => p.mediaId);"; "selected: (photos) => photos.filter((p) => p.ready && ids.has(p.id))"; "anchor = index;" (toggleAt); `$("ig-selected-count").textContent = \`${n} selected\`;` (syncIgSelection).
  Applies because: these lines are the clearing, the loaded-only filter, the index anchor and the count text this slice replaces; no other slice on `origin/main` touches them.
- E4: Documentation for the Non-goals' in-flight case. Source: `site/admin/modal.js` at `23192236bca4bbb7238453476ba39fb334f424f7`.
  Quote: "if (busy) return false;" and "if (cancel) cancel.disabled = busy;"
  Applies because: `setBusy` only blocks closing the modal; grid clicks stay live during an import, so selection changes in flight are possible and are left unspecified.
- E5: Documentation for A7. Source: `site/admin/admin.js` `loadArchivePage` at `23192236bca4bbb7238453476ba39fb334f424f7`.
  Quote: "if (err?.status === 409) {" … "igPosts = [];" … "} else {" … "showBanner($(\"ig-banner\"), `Failed to load posts: ${apiError(err)}`);" (the else branch has no other statement); success path: "if (reset) igSelection.clear();"
  Applies because: on 409 the loaded posts become empty, so the count reads "N selected (0 shown)"; on other errors `igPosts` is untouched, so the count still matches the cards on screen; neither branch touches the selection.

## Deferred

- R11: "Select all matching the filter" across unloaded pages (needs the ids of every matching post). Deferred: not asked for; "Select new loaded" plus Load more covers it for now.

## Open questions

- none
