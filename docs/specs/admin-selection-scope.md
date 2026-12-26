# Admin selection acts only on the photos in view

Status: shipped in #80 (`4bc86fb`).
Delegated scope: problems (A) and (B) from the owner's UX-audit item, in `site/admin` only: (A) Select all and shift-range must act on the photos the tag filter shows, and hidden selected photos must never be written silently; (B) a way to select untagged photos. Out of scope: collection filter, Instagram archive selection, mobile range mode.
Slice: Select all, shift-range and tile-chip selection in `#tag-bar` act only on the visible ready photos, a filter change or reload drops selected photos that left the view, and a "Select untagged" action selects the visible untagged photos.
Wrong if: during a session with a tag filter active, the browser network panel shows a bulk action (Stamp selected, Remove from selected, collection Add, Approve AI tags) started after the last filter change sending a `PUT /api/admin/photos/<id>` for an id that was not a `.photo-card` in `#photos-grid` when its button was clicked (stamps queued or batches started before a filter change are exempt, per R6); or, after the owner's next tagging session, the count of ready photos with empty `categories` in `GET /api/admin/photos` has not fallen while the owner reports still ticking untagged photos one by one.

Ids (R, A, D, Q, E) are stable across revisions and never reused.

## Problem

(A) Select all and shift-range act on photos hidden by the tag filter. `tagBar.load(shownPhotos())` gives the bar the unfiltered catalog, while the grid draws `visiblePhotos()`. Select all and shift-range therefore select hidden photos, and Stamp, Add-to-collection and Approve then write photos the admin cannot see; the count shows the full total. Wanted: Select all and range use the visible list; the tag palette still comes from the full catalog; already-selected photos that a filter change hides must never be written silently.
(B) No way to select untagged photos. The grid labels untagged photos but the filter bar handles only tags and the selection model has only "select every photo tagged X". Wanted: a "Select untagged" action using the same untagged definition as the label (stored `categories` empty).

## Requirements

Fixtures below: ready photos `p0`..`p3` in that grid order unless stated; each photo's `tags` equals its `categories` unless an Example states otherwise; "filter #nature" means `activeTagFilter` is `nature`, set by clicking the `#nature (n)` badge in `#tags-list` or by `[data-action="filter-selected-tag"]`.

- R1: `[data-action="select-all"]` adds every visible ready photo to the selection and no photo the grid does not show.
  Example: GIVEN `p0` (`categories: ["nature"]`), `p1` (`["water"]`), `p2` (`["nature"]`), filter #nature, nothing selected WHEN the admin clicks `[data-action="select-all"]` THEN `p0` and `p2` are selected, `p1` is not, and `.tag-bar-count` reads `2 photos selected`
  Example: GIVEN no filter, `p0`, `p2`, `p3` ready and `p1` not ready WHEN the admin clicks `[data-action="select-all"]` THEN `p0`, `p2`, `p3` are selected and `p1` is not
- R2: A shift-click on `.photo-select` adds the contiguous run of visible ready photos between the anchor and the clicked photo, counted in grid order, never a photo the grid hides.
  Example: GIVEN `p0` (`["nature"]`), `p1` (`["water"]`), `p2` (`["nature"]`), `p3` (`["nature"]`), filter #nature, the admin clicked `p0`'s `.photo-select` WHEN the admin shift-clicks `p3`'s `.photo-select` THEN `p0`, `p2`, `p3` are selected, `p1` is not, and `.tag-bar-count` reads `3 photos selected`
  Example: GIVEN the same photos, filter #nature, the admin clicked `p2`'s `.photo-select` (anchor on `p2`), then clicked `Clear filter` WHEN the admin shift-clicks `p3`'s `.photo-select` THEN `p2` and `p3` are selected and `p0`, `p1` are not (the anchor no longer sits at its index, so the shift-click is a plain toggle)
- R3: Clicking a `.tile-tag` chip body while no tag is armed adds only visible ready photos carrying that stored tag.
  Example: GIVEN `p0` (`["Nature","woods"]`), `p1` (`["nature"]`), `p2` (`["woods"]`), filter #woods, no tag armed WHEN the admin clicks the `.tile-tag[data-name="Nature"]` chip on `p0` THEN `p0` is selected and `p1` is not
- R4: Whenever the tag filter is set, toggled or cleared, the selection keeps only photos that are visible and ready, and clearing the filter re-adds nothing; so the count equals the number of selected visible ready photos, and no bulk action (Stamp selected, Remove from selected, collection Add, Approve AI tags) started after the filter change sends a `PUT` for a photo that is not a `.photo-card` in `#photos-grid` at click time. Work queued or started before the change is exempt (R6).
  Example: GIVEN `p0` (`["nature"]`) and `p1` (`["water"]`) both selected, no filter WHEN the admin sets filter #nature THEN `p1` is not selected and `.tag-bar-count` reads `1 photo selected`
  Example: GIVEN the state after the previous Example WHEN the admin clicks `[data-action="clear-tag-filter"]` THEN `p1` is still not selected and `.tag-bar-count` reads `1 photo selected`
  Example: GIVEN `p0` (`["nature"]`) and `p1` (`["water"]`) both selected, then filter #nature set, tag `sunset` armed WHEN the admin clicks `[data-action="stamp-selected"]` (label `Stamp selected (1)`) THEN exactly one `PUT /api/admin/photos/p0` is sent and none for `p1`
- R5: Every dashboard reload keeps only selected photos that are visible and ready under the filter in force after the reload.
  Example: GIVEN filter #nature, `p0` (`["nature"]`) selected and `p1` (`["nature"]`) not selected WHEN a dashboard reload returns `p0` with `categories: []` and `tags: []` and `p1` still tagged `nature` (so the catalog still lists `nature` and the filter stays) THEN `p0` is not shown, not selected, and `.tag-bar-count` reads `Select tags, then click photos to stamp`
  Example: GIVEN filter #nature, `p0` and `p2` selected, both still tagged `nature` WHEN a dashboard reload completes THEN `p0` and `p2` are still selected
- R6: Pruning the selection never cancels or shrinks a batch already started or a stamp already queued.
  Example: GIVEN filter #nature, `p0` and `p2` selected, tag `sunset` armed, `[data-action="stamp-selected"]` clicked, the first PUT still pending, and the filter cleared WHEN the admin sets filter #water THEN `PUT /api/admin/photos/p0` and `PUT /api/admin/photos/p2` are both sent
- R7: `#tag-bar` shows a `[data-action="select-untagged"]` button whenever at least one visible ready photo has empty stored `categories`, and clicking it adds every such photo to the selection, keeping photos already selected and the anchor.
  Example: GIVEN no filter, `p0` (`[]`), `p1` (`["nature"]`), `p2` (`[]`, not ready), `p3` (`[]`) WHEN the bar renders THEN it contains `<button type="button" class="ghost sm" data-action="select-untagged">Select untagged</button>`
  Example: GIVEN the photos of the previous Example, nothing selected WHEN the admin clicks `[data-action="select-untagged"]` THEN `p0` and `p3` are selected, `p1` and `p2` are not, and `.tag-bar-count` reads `2 photos selected`
  Example: GIVEN `p0` (`[]`), `p1` (`["nature"]`), `p2` (`["water"]`), `p3` (`[]`), no filter, the admin clicked `p1`'s `.photo-select` and then `[data-action="select-untagged"]` WHEN the admin shift-clicks `p3`'s `.photo-select` THEN `p0`, `p1`, `p2`, `p3` are all selected
  Example: GIVEN every ready photo has non-empty `categories` WHEN the bar renders THEN it contains no `data-action="select-untagged"`
  Example: GIVEN no filter, `p0` (`[]`) and `p1` (`["nature"]`), the button shown WHEN the admin sets filter #nature THEN `#tag-bar` contains no `data-action="select-untagged"`
  Example: GIVEN `p0` with `categories: []`, description `Shore #beach` and `tags: ["beach"]`, `p1` (`["beach"]`), filter #beach WHEN the admin clicks `[data-action="select-untagged"]` THEN `p0` is selected and `p1` is not
- R8: The stamp palette and the queued-stamp reconciliation keep using every shown photo, not only the visible ones.
  Example: GIVEN `p0` (`["nature"]`) and `p1` (`["water"]`), filter #nature, palette expanded WHEN the bar renders THEN `.tag-palette` contains a `.tag-chip` with `data-name="water"`
- R9: On the re-scope from `renderPhotos()`, `#tag-bar` re-renders exactly when (a) the ordered list of visible ready photo ids changed, (b) pruning removed a selected id, or (c) whether any visible ready photo is untagged changed; otherwise it does not re-render.
  Example: GIVEN no filter, `p0` (`["nature"]`) and `p1` (`["water"]`), tag `sunset` armed, `.tag-new` holding draft text `sun`, a click-stamp on `p0` draining WHEN its PUT resolves and the grid re-renders THEN `#tag-bar`'s `innerHTML` is not reassigned before the drain ends
  Example: GIVEN no filter, `p0` (`[]`) and `p1` (`["water"]`), tag `sunset` armed, a click-stamp on `p0` running and a second click-stamp on `p1` queued WHEN the PUT for `p0` resolves THEN `#tag-bar` contains no `data-action="select-untagged"`

## Interfaces and exact values

- Select untagged button: `<button type="button" class="ghost sm" data-action="select-untagged">Select untagged</button>`, inside `.tag-bar-actions`, directly after the `Select all` button.
- Select all button (unchanged): `data-action="select-all"`, label `Select all`.
- Count text: `countLabel()` in `site/admin/tag-rules.js`, e.g. `1 photo selected`, `2 photos selected`, `3 photos selected`, idle `Select tags, then click photos to stamp`.
- Stamp button: `Stamp selected (N)` with `data-action="stamp-selected"`, N = selected visible ready photos.
- Clear filter button: `data-action="clear-tag-filter"` in `#photos-filter-bar`.
- Untagged: a ready photo whose stored `categories` is missing or empty, the same test `tileTagsHtml` uses for the `untagged` label.
- Visible: the photos `visiblePhotos()` in `site/admin/admin.js` returns, matching `tags` (falling back to `categories`) against `activeTagFilter` by `foldTag`.

## Constraints

- The change lives in `site/admin/photo-selection.js` (selection model), `site/admin/tag-bar.js` (controller) and the wiring in `site/admin/admin.js`; no API, Lambda or Terraform change.
- "Visible" is defined once, by `visiblePhotos()` (`site/admin/admin.js:281-286`); the tag bar must read it, not reimplement the filter.
- `load()` keeps receiving the shown, unfiltered list (`site/admin/admin.js:541`), because `paletteNames`, collection choice and queue reconciliation depend on it (`site/admin/tag-bar.js:366-391`).
- Every path that changes `activeTagFilter` ends in `renderPhotos()` or `renderViews()` (`site/admin/admin.js:553`, `:592`, `:1618`, `:1653`, `:1686`); the bar learns of the visible set there, not by a new hook at each handler.
- Reuse `selection.prune()` semantics (`site/admin/photo-selection.js:39-48`): ids kept while ready and present; anchor kept only while the same photo sits at its index.
- No new runtime dependency; vanilla ES modules, no build step (AGENTS.md, JavaScript).

## Non-goals

- A collection filter, Instagram archive selection, or a mobile range mode.
- An "Untagged" filter mode in `#photos-filter-bar` (see Deferred R10).
- Refreshing a photo's `tags` after an in-session stamp so the filtered grid updates before the next reload (see A2 and Deferred R11).
- A toast, banner or count note announcing that a filter change dropped selected photos.
- Changing the click-to-stamp queue: a queued stamp on a photo that a filter later hides still saves (R6).
- Unspecified: what `Select all` shows or does when the filter leaves zero visible ready photos; any behavior is acceptable and none is tested.
- Unspecified: whether `Select untagged` stays visible when every visible untagged photo is already selected; any behavior is acceptable and none is tested.

## Assumptions

- A1: The owner does not rely on a selection surviving a filter round trip (select, filter to look, clear, expect the earlier selection back); D3 drops hidden selected photos for good. If wrong: the owner loses selections built across filters and rebuilds them by hand, and D3 should become "keep but ignore hidden, show the hidden count". Find out: after merge, the owner reports whether they ever set a tag filter while a selection is open and expect it back after `Clear filter`. Status: accepted in autonomous mode: the owner delegated this exact choice ("decide what happens to already-selected photos that a filter change hides"); the cost of being wrong is bounded to rebuilding an in-page selection, no data is written, and D3 is cheap to reverse
- A2: Within a session, stamping or unstamping a photo does not change whether the filter shows it: `stampTags` copies only `categories` (`site/admin/tag-paint.js:11`), `visiblePhotos()` matches `p.tags || p.categories` (`site/admin/admin.js:285`), and `afterWrite` only re-reads the catalog lists (`site/admin/admin.js:335-337`). So "Remove from selected" of the filter's own tag leaves the photo visible and selected until the next dashboard reload, which then hides and deselects it (R5). If wrong: R9's no-re-render rule and R6 meet a visible-set change mid-batch more often than expected. Find out: the first `R5` Example and a dashboard test that unstamps the filter tag and asserts the photo stays selected until reload. Status: checked: `sed -n 1,20p site/admin/tag-paint.js` shows only `p.categories` assigned; `sed -n 281,286p site/admin/admin.js` shows the filter on `p.tags || p.categories`; `sed -n 330,342p site/admin/admin.js` shows `afterWrite` calling only `refreshCatalogLists()`
- A3: `renderPhotos()` runs after every change of the visible set (each filter handler, every `renderViews()` from load, undo and pending-poll), so one notification point in it reaches the bar every time. If wrong: some path leaves a hidden photo selected and a bulk action writes it. Find out: `grep -n "activeTagFilter =" site/admin/admin.js` and the `R4` Examples. Status: checked: `grep -n "activeTagFilter\|renderPhotos()\|renderViews" site/admin/admin.js` at 58e562f shows assignments at 553 (sign-out, followed by `tagBar.reset()`), 592 (followed by `renderViews()`), 1618, 1653, 1686 (each followed by `renderPhotos()`)
- A4: The new button reads `Select untagged`, uses `class="ghost sm"`, and sits directly after `Select all`, following the existing action buttons in `site/admin/tag-bar.js:100-101`. If wrong: a label or position change. Find out: the owner looks at the bar after merge. Status: accepted in autonomous mode: follows the existing action-button convention; a one-string change if wrong
- A5: `Select all` keeps its label under a filter rather than becoming e.g. `Select all shown`; the count already says how many were taken. If wrong: a one-string change. Find out: the owner looks at the bar with a filter on after merge. Status: accepted in autonomous mode: the count names what was taken; a one-string change if wrong
- A6: Untagged means stored `categories` missing or empty, even when description `#hashtags` give the photo effective `tags`, matching the `untagged` tile label (`site/admin/admin.js:207-215`, spec A8 in `docs/specs/admin-batch-tagging.md`). If wrong: the button selects photos whose tags exist only in the description. Find out: the last `R7` Example. Status: accepted in autonomous mode: the owner's item defines untagged as "stored categories empty; spec A8"

## Decisions

- D1: How the tag bar learns the visible list. Chosen: `createTagBar` takes an optional getter for the visible list (defaulting to the loaded list, so existing tag-bar callers and tests keep their behavior), and admin.js asks the bar to re-scope from `renderPhotos()` before drawing cards; `load()` keeps the full shown list for the palette and queue. Rejected: a fourth `load()` argument called from every filter handler, because `load()` also reconciles the stamp queue and running names (`site/admin/tag-bar.js:376-388`) and `renderPhotos()` runs from `onChange` during a drain (`site/admin/admin.js:345-347`), so calling `load()` there would re-run reconciliation mid-drain; a stored `setVisible(list)` copy, close but able to go stale against admin.js's single source (`visiblePhotos()`). Decided by: design orchestrator (autonomous). Undo: cheap, an internal seam between two modules.
- D2: Select all, shift-range (indices over the visible list) and tile-chip `addTagged` act only on visible ready photos. Chosen: visible list for all three, because they are the only selection-growing paths (`site/admin/tag-bar.js:281-282`, `:338-344`, `:357-361`) and the audit found hidden writes through them. Rejected: keep full-list selection and filter only at write time, because the count would then disagree with the grid. Decided by: design orchestrator (autonomous). Undo: cheap.
- D3: Hidden selected photos. Chosen: whenever the visible set changes (any filter set, toggle or clear, and every reload), the selection is pruned to visible ready photos with `prune()` semantics, so the count always equals what bulk actions write; clearing a filter re-adds nothing. Rejected: keep hidden photos selected but exclude them from writes and show "N hidden" (new UI, a second count to keep right); keep them and write them with a confirm (still a hidden write path). Reason: cheapest, no hidden writes, no new UI. Consequence recorded: unstamping the filter's own tag from selected photos removes them from view and selection at the next reload (A2). Decided by: design orchestrator (autonomous). Undo: cheap, the selection is page memory only; switching to "keep and exclude" later adds UI but no data change. Rests on A1.
- D4: Shape of (B). Chosen: a `Select untagged` action in `#tag-bar` that unions the visible ready untagged photos into the selection, anchor unchanged (mirrors `addTagged`), shown only while at least one visible ready photo is untagged. Rejected: an "Untagged" filter, because it needs a second filter mode through `activeTagFilter`, `visiblePhotos()` and `renderFilterBar()` (`site/admin/admin.js:184`, `:281-295`), while the action plus scoped selection covers the job with one button. Because the button depends on the visible set and on stored `categories`, the bar re-renders when the visible ready ids, the selection or the any-untagged state change, and only then (R9): `render()` restores the `.tag-new` draft from state, but a re-render replaces the input element, so the admin loses focus and caret in `.tag-new` (and in `.coll-pick`); re-rendering on every per-photo save during a drain would do that on each save. Decided by: design orchestrator (autonomous). Undo: cheap, one button; the filter can still be added later (R10).

## Evidence

- E1: Code reading for D1-D4, A2, A3, A6. Revision: `58e562fc3f2290735660cf5357b7ae1e4de56012` on branch `feat/admin-selection-scope`; `git diff --stat HEAD origin/main` is empty, and `origin/main` is `83df686` (merge of PR #76), so the build base equals the integration target. The audit's line numbers had drifted; at this revision: `tileTagsHtml` untagged label `site/admin/admin.js:207-215`; `shownPhotos` `:272`; `visiblePhotos` `:281-286`; `renderPhotos` `:297-306`; `tagBar.load(shownPhotos(), …)` `:541`; filter handlers `:1618`, `:1653`, `:1686`; load-time filter clear `:591-593`. In `site/admin/tag-bar.js`: Select all `:281-282` calls `selection.selectAll(photos)` over the loaded list; range `:338-344` calls `selection.toggleAt(photos, photos.findIndex(…), e.shiftKey)`; tile chip `:357-361` calls `selection.addTagged(photos, …)`; `load()` prunes to the loaded list `:375`. `site/admin/photo-selection.js:14-55` has `toggleAt`, `selectAll`, `prune`, `addTagged` and no untagged helper.
- E2: Baseline tests for R1-R9. Revision: `58e562f`. Setup and replay: Node `v26.15.1`, from the repository root run `node --test tests/test_admin_tag_bar.js`, `node --test tests/test_admin_photo_selection.js`, `node --test tests/test_admin_dashboard.js`, `node --test tests/test_admin_e2e.js`. Observed: exit 0; `pass 45 fail 0`, `pass 13 fail 0`, `pass 179 fail 0`, `pass 27 fail 0`. `tests/test_admin_tag_bar.js:463-486` asserts the current full-list Select all and range on an unfiltered list, which R1 and R2's second Examples keep true. Verdict: supports (the baseline is green; no existing test covers a filtered selection).

## Deferred

- R10: An "Untagged" filter mode in `#photos-filter-bar` that shows only photos with empty stored `categories`. Deferred: the `Select untagged` action plus scoped selection covers the job; a filter needs a second mode in `activeTagFilter`, `visiblePhotos()` and `renderFilterBar()`.
- R11: Adopt the PUT response's `tags` onto the photo after a stamp so the filtered grid and selection update without a reload. Deferred: pre-existing staleness (A2), outside the audit item.

## Open questions

- none
