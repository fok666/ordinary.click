# Two-Column Admin Photo Grid on Phones (`/admin/`)

Status: shipped in #79 (`6711a77`).
Delegated scope: CSS-only change to the admin photo grid (and the Instagram grid that shares its class) on narrow viewports (max-width 640px) in site/admin/admin.css, plus a static CSS test in tests/test_admin_markup.js. Out of scope: sticky tag bar height, touch target sizes, range selection, any JS/HTML change.
Slice: Inside the existing `@media (max-width: 640px)` block of `site/admin/admin.css`, lay out `.photo-admin-grid` (both `#photos-grid` and `#ig-grid`) in two columns at 360 and 390 px wide with a 120 px image, a pending/error placeholder at least 120 px tall that grows to fit its text, compact card padding and long-word wrapping inside cards, so Edit/Delete, the select circle and all card text stay inside every card; desktop (> 640 px) is unchanged.
Wrong if: on the owner's phone at `/admin/` after deploy (390 px wide, or 360 px), `#photos-grid` shows fewer than `2` cards per row, or any `#photos-grid` or `#ig-grid` card's `"Edit"` or `"Delete"` button is cut off by its card, or a card of either grid, or any of its content (including a processing error's text), crosses its card's edge or the viewport's edge.

Ids (R, A, D, Q, E) are stable across revisions and never reused.

## Problem

In the owner's words: "at max-width 640px the admin photo grid is one column (site/admin/admin.css ~1127-1128); each card is ~322px tall with a 180px image. Measured at 390px wide: one card per row, and the sticky tag bar takes ~225px, so bulk-selecting dozens of photos means many screens of scrolling. Wanted: about two columns at 390px [...] with a shorter image; the Edit/Delete action row stays visible and usable (it is the only phone access to those actions, site/admin/admin.js ~248-252); the select circle stays reachable; tag chips, the 'in <collection>' label and pending/AI states fit at 360px without overflow. .photo-admin-grid is also used by the Instagram grid (.ig-grid): decide deliberately and specify."

## Requirements

- R1: At viewport widths `360` and `390` px, `#photos-grid` lays out its cards in exactly two columns.
  Example: GIVEN `/admin/` signed in on the dev server with the 6 seed photos, viewport `390×844` WHEN `#photos-grid` has rendered THEN its computed `grid-template-columns` holds exactly `2` track sizes and its computed `column-gap` is `9.6px`.
  Example: GIVEN the same page at viewport `360×800` WHEN `#photos-grid` has rendered THEN its computed `grid-template-columns` holds exactly `2` track sizes, each at least `130px`.
  Example: GIVEN `site/admin/admin.css` WHEN the `@media (max-width: 640px)` block is parsed THEN it has a `.photo-admin-grid` rule with `grid-template-columns: repeat(auto-fill, minmax(130px, 1fr))` and `gap: 0.6rem`, and no rule in that block sets `.photo-admin-grid` to `grid-template-columns: 1fr`.

- R2: On phones every card keeps its action buttons and select circle fully inside the card box.
  Example: GIVEN viewport `360×800` with the stress fixture applied WHEN every `#photos-grid .photo-card` is measured THEN each `"Edit"` and `"Delete"` button's `getBoundingClientRect()` lies within its card's rect (left, right, top, bottom).
  Example: GIVEN viewport `390×844` and `#photos-grid` rendered WHEN every `.photo-card .photo-select` is measured THEN its rect lies within its card's rect.
  Example: GIVEN viewport `360×800` with the stress fixture applied (second ready card shows a `"Saving…"` stamp, third a `"✓ Stamped"` stamp) WHEN each of those cards' `.photo-select` and `.photo-stamp` are measured THEN their rects do not intersect.
  Example: GIVEN `site/admin/admin.css` WHEN the 640 px block is parsed THEN `.photo-card` has `min-width: 0`, `.photo-info` has `padding: 0.5rem` and `gap: 0.3rem`, and `.photo-actions` has `padding: 0.4rem 0.5rem`, `gap: 0.35rem` and `flex-wrap: wrap`.

- R3: On phones no card content, including the text of a pending or error placeholder, extends past its card, even with long unbroken text.
  Example: GIVEN viewport `360×800` with the stress fixture applied (tile tag `"supercalifragilisticexpialidocious_longtag"`, `"✨ 12"`, `"in AVeryLongCollectionTitleWithoutBreaksWhatsoever"`, `"#averyveryverylonghashtagwithoutbreaks"`) WHEN every descendant element of every `#photos-grid .photo-card` is measured THEN none has a rect whose right edge exceeds its card's right edge or whose left edge is left of its card's left edge, and `document.documentElement.scrollWidth` is at most `360`.
  Example: GIVEN viewport `360×800` with the stress fixture applied WHEN a `Range` over the contents of the error card's `.photo-status` (text `"originals/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.jpg: cannot identify image file"`) is measured with `getBoundingClientRect()` THEN that rect lies within the `.photo-status` element's rect and within the card's rect on all four edges.
  Example: GIVEN `site/admin/admin.css` WHEN the 640 px block is parsed THEN it has the rule `.photo-card :is(.photo-status, .photo-desc, .tile-collection, .tile-tag, .tag-badge, .ig-muted)` setting `overflow-wrap: anywhere` and `min-width: 0`, and no rule in that block sets `overflow-wrap` on a bare `.tag-badge` or `.ig-muted` selector.
  Example: GIVEN viewport `360×800` and `#tags-list` showing at least one `.tag-badge` WHEN that badge and `#ig-total` are inspected THEN both computed `overflow-wrap` values are `normal`.

- R4: On phones the card image is `120px` tall, and the pending/error placeholder is at least `120px` tall and grows to fit its text.
  Example: GIVEN viewport `390×844` with the stress fixture applied WHEN a ready card's `img` and the pending card's `.photo-status` (`"Pending processing"`) are measured THEN the `img` computed `height` is `120px`, the placeholder's computed `min-height` is `120px` and its rendered height is at least `120`.
  Example: GIVEN viewport `360×800` with the stress fixture applied WHEN the error card's `.photo-status` is measured THEN its rendered height is greater than `120` and at least the height of its text range.
  Example: GIVEN `site/admin/admin.css` WHEN the 640 px block is parsed THEN `.photo-card img` has `height: 120px` and `.photo-status` has `height: auto` and `min-height: 120px`.

- R5: The Instagram grid `#ig-grid` follows the same phone layout as `#photos-grid`.
  Example: GIVEN `/admin/` signed in with an indexed Instagram archive showing at least 2 posts in `#ig-grid`, viewport `390×844` WHEN `#ig-grid` has rendered THEN its computed `grid-template-columns` holds exactly `2` track sizes and its computed `column-gap` is `9.6px`.

- R6: Above 640 px wide the admin grids look as they do today.
  Example: GIVEN viewport `1280×800` WHEN `#photos-grid` has rendered THEN its computed `column-gap` is `20px`, a ready card's `img` computed `height` is `180px`, and `.photo-info` computed `padding-top` is `13.6px`.
  Example: GIVEN viewport `1280×800` and posts in `#ig-grid` WHEN it has rendered THEN its computed `column-gap` is `14.4px`.

## Interfaces and exact values

- Breakpoint: the existing `@media (max-width: 640px)` block in `site/admin/admin.css`; no new media query.
- `.photo-admin-grid` (phone): `grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 0.6rem;` replacing `grid-template-columns: 1fr`. `0.6rem` computes to `9.6px`.
- `.photo-card` (phone): `min-width: 0`.
- `.photo-card img` (phone): `height: 120px` (desktop stays `180px`).
- `.photo-status` (phone): `height: auto; min-height: 120px` (desktop stays `height: 180px`). Applies to every placeholder in a card: `"Pending processing"`, a processing error, and the Instagram card's `"Not in uploaded zips"` and `"Loading preview…"` (`igThumbHtml`).
- `.photo-info` (phone): `padding: 0.5rem; gap: 0.3rem`.
- `.photo-actions` (phone): `padding: 0.4rem 0.5rem; gap: 0.35rem; flex-wrap: wrap`.
- `.photo-card :is(.photo-status, .photo-desc, .tile-collection, .tile-tag, .tag-badge, .ig-muted)` (phone): `overflow-wrap: anywhere; min-width: 0`. Elements of those classes outside a `.photo-card` (`#tags-list .tag-badge`, `#ig-total`, `#ig-zip-count`, `#ig-selected-count`, `#ig-empty`) keep `overflow-wrap: normal`.
- Desktop values unchanged: `.photo-admin-grid` `repeat(auto-fill, minmax(260px, 1fr))`, gap `1.25rem` (`20px`); `.ig-grid` `repeat(auto-fill, minmax(200px, 1fr))`, gap `0.9rem` (`14.4px`); `.photo-card img` and `.photo-status` `180px`; `.photo-info` padding `0.85rem` (`13.6px`).
- Card texts used in examples (`site/admin/admin.js` `photoCardHtml`, and the stress fixture in Evidence): `"Edit"`, `"Delete"`, `"Saving…"`, `"✓ Stamped"`, `"Pending processing"`, `"✨ 12"`, `"in AVeryLongCollectionTitleWithoutBreaksWhatsoever"`, `"supercalifragilisticexpialidocious_longtag"`, `"#averyveryverylonghashtagwithoutbreaks"`, `"originals/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.jpg: cannot identify image file"`.

## Constraints

- Every new or changed rule lives inside the existing `@media (max-width: 640px)` block (`site/admin/admin.css` line 1078 at `de78326`), which comes after `.ig-grid` (line 1034); with equal single-class specificity, source order makes the phone `.photo-admin-grid` rule win over `.ig-grid` (E8). Do not add a selector that raises `.ig-grid`'s specificity in that block.
- No change to `site/admin/admin.js` or `site/admin/index.html`; the card markup (`photoCardHtml`, `igCardHtml`) is fixed input.
- Static assertions go in `tests/test_admin_markup.js` (node `--test`, reads the real `admin.css`). They must recognise a selector containing `:is(...)` whose argument has commas; the file's existing helper that splits selector lists on commas does not.
- Browser acceptance runs R1-R6 in both engines when available: Chromium (the T3 preview browser) and WebKit (a Playwright probe outside the repository, as in E10), against `python3 scripts/dev-server.py`, with the stress fixture from Evidence applied.
- Use only the admin tokens already listed in `tests/test_admin_markup.js` if any custom property is needed (none is expected).

## Non-goals

- Height of the sticky `#tag-bar` on phones (the ~225 px the owner measured).
- Touch target sizes: `"Edit"`/`"Delete"` keep their current `sm` button size (about 25 px tall, E5).
- Range selection or any change to how selection works.
- Any JS or HTML change, including card markup.
- The empty-grid note (`mutedNote`, e.g. `"No photos found. Drop files above to upload!"`) stays a grid item in the first column on phones, as it does on desktop today; no change and no test.
- Unspecified: viewports narrower than 360 px (e.g. 320 px), where `2 × 130px + 9.6px` may not fit and the grid may fall back to one column; any layout without horizontal page scroll is acceptable and none is tested.
- Unspecified: widths between 391 and 640 px, where auto-fill may give three or four columns; not tested beyond the absence of horizontal scroll.

## Assumptions

- A1: A real phone browser (iOS Safari, WebKit, overlay scrollbars) gives the same two columns and no overflow as the desktop Chromium measurements in E1-E7, including `overflow-wrap: anywhere` breaking unbroken tag names. If wrong: on the owner's iPhone the grid is one column or a long tag pushes the page sideways, and `Wrong if` fires. Find out: the owner glances at `#photos-grid` and `#ig-grid` on the real iPhone after merge (two cards per row, no sideways scroll, Edit/Delete visible). Status: checked: `Playwright WebKit (build 2405) at 360 and 390, isMobile+hasTouch+DPR3 and desktop, candidate CSS injected with the E6 stress cards` showed two columns (146.2px at 360, 161.2px at 390), scrollWidth equal to the viewport, and no card descendant outside its card (E10); emulation on macOS, not a physical iPhone. E12 repeated it at `2319223` with the revised `.photo-status` rules (D3, D6) and the fixture's error card: two columns, no overflow, placeholder text inside its box (E10, E12)
- A2: A 120 px tall, about 139-154 px wide cropped thumbnail is still large enough for the owner to recognise photos while bulk-selecting. If wrong: the owner opens `"Edit"` to see which photo it is, and the row savings are spent elsewhere. Find out: the owner judges thumbnail recognisability in the first phone session after merge. Status: accepted in autonomous mode: bounded and reversible (one CSS value); the owner can tune it after use
- A3: Scoping D6 to `.photo-card` descendants leaves `#tags-list .tag-badge` and the IG header `.ig-muted` counters exactly as today on phones. If wrong: a tag-manager badge or IG counter wraps mid-word where it did not before. Find out: the R3 example that asserts `overflow-wrap: normal` on `#tags-list .tag-badge` and `#ig-total` at `360×800`. Status: accepted in autonomous mode: the scoped selector removes the side effect the unscoped rule had; R3 asserts it
- A4: The grid cards' rendered content is the markup of `photoCardHtml` and `igCardHtml` at `de78326`, and later `origin/main` commits do not change `site/admin/admin.css`, `site/admin/index.html` or those templates (E9). If wrong: a later markup change adds a card element the D6 list does not cover. Find out: `git diff de78326 origin/main -- site/admin/admin.css site/admin/index.html site/admin/admin.js` before hand-off. Status: accepted in autonomous mode: E9 shows main moved only GPS code in admin.js (PR #78, now in the base) and tag-paint.js (PR #77); the branch is rebased on de78326

## Decisions

- D1: Phone column rule. Chosen: `grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 0.6rem` replacing `1fr`, because at 360 the grid content box is 287 px on desktop Chromium and about 302 px with overlay scrollbars (E1), and 130 px gives two columns at both 360 (138.7 px tracks, E2) and 390 (153.7 px, E3). Rejected: the owner's example `minmax(150px, 1fr)`, because `2 × 150 + gap` exceeds both 287 and 302 px, so 360 px phones would stay at one column (E1). Decided by: design orchestrator (autonomous). Undo: cheap, one value in one rule.
- D2: Instagram grid. Chosen: `#ig-grid` takes the same phone rule (two columns), because IG review is also bulk selection with the same card structure (`.photo-select`, `.photo-status`/`.ig-thumb img`, `.photo-actions` with one `"Edit"`), and the phone `.photo-admin-grid` rule already overrides `.ig-grid`'s `minmax(200px, 1fr)` by source order (E4, E8). Rejected: keeping `minmax(200px, 1fr)` on phones with a more specific rule, because `2 × 200px` does not fit in 302 px, so it would stay one column; rejected: a separate IG phone rule, because it would duplicate D1 for no difference. Decided by: design orchestrator (autonomous). Undo: cheap, add one `.ig-grid` rule in the block.
- D3: Shorter image. Chosen: `.photo-card img { height: 120px }` and `.photo-status { height: auto; min-height: 120px }` on phones, so pending and error placeholders are at least the image height and grow to fit wrapped text. Rejected: keeping `180px`, because cards measured 270-326 px tall at 360 (E6) and the owner asked for a shorter image; rejected: a fixed `.photo-status { height: 120px }`, because a wrapped processing error is `163` px tall and spills out of a `120` px box (E11). Decided by: design orchestrator (autonomous). Undo: cheap.
- D4: `.photo-card { min-width: 0 }` on phones. Chosen: set it, because grid items default to `min-width: auto` and a card would otherwise size to its longest unbreakable content instead of its track. Rejected: leaving the default. Decided by: design orchestrator (autonomous). Undo: cheap.
- D5: Compact padding. Chosen: `.photo-info { padding: 0.5rem; gap: 0.3rem }` and `.photo-actions { padding: 0.4rem 0.5rem; gap: 0.35rem; flex-wrap: wrap }`, keeping button size, because in a 139 px card `"Edit"` (45×25) and `"Delete"` (61×25) then sit fully inside the card (E5). Rejected: larger buttons, because touch target sizes are out of the delegated scope. Decided by: design orchestrator (autonomous). Undo: cheap.
- D6: Long-word wrapping, scoped to cards. Chosen: `.photo-card :is(.photo-status, .photo-desc, .tile-collection, .tile-tag, .tag-badge, .ig-muted) { overflow-wrap: anywhere; min-width: 0 }` on phones, because with wrapping no card descendant element crossed its card edge under the stress cards (E6 unscoped in Chromium, E10 scoped in WebKit), without it `.tag-badge`, `.tile-tag` and `.tile-tag-del` did (E7), and without `.photo-status` in the list a long processing error's text ran from `-229` to `441` px across a card spanning `29` to `183` (E11). Rejected: no wrap rule (E7); rejected: the unscoped selector list, because `.tag-badge` and `.ig-muted` are also used outside cards (`#tags-list` badges, `admin.js` line 407-409; IG header counters, `index.html` lines 136, 153, 171, 180), which the change must not alter. Decided by: design orchestrator (autonomous). Undo: cheap.

## Evidence

All of E1-E7 were run by the design orchestrator, not by the author, and are recorded as reported. Common setup: `python3 scripts/dev-server.py 8000`, Chromium preview browser, `/admin/` signed in with the dev server's mock token, 6 seed photos plus stress cards injected into the DOM, with D1-D6 applied to `site/admin/admin.css` in the browser. Revision: `83df686` (branch `feat/admin-phone-grid`, before its rebase onto `de78326`; no `admin.css` or card-markup difference between the two, E9). Limitation: the probe scripts were not handed over, and E6, E7 and E10 used stress cards as described in each entry; the stress fixture below was written down with E11 and is the one acceptance runs use.

Stress fixture (injected DOM that mirrors `photoCardHtml` markup, because the dev server seeds only ready photos). Sign in by clicking `[data-action="login"]` (dev-mode token), wait for `#photos-grid` to render, then inject into `#photos-grid`:

- (a) into the first ready card's `.tile-tags`, append the first line below; into its `.photo-info`, prepend the second.
- (b) into the second ready card, prepend the third line; into the third ready card, prepend the fourth line (the widest stamp label).
- (c) prepend to `#photos-grid` the error card, then a pending card of the same shape with `data-status="pending"` and `.photo-status` text `Pending processing`.

  ```html
  <span class="tile-tag">supercalifragilisticexpialidocious_longtag<button class="tile-tag-del">×</button></span>
  <span class="ai-pending-badge">✨ 12</span><p class="tile-collection">in AVeryLongCollectionTitleWithoutBreaksWhatsoever</p>
  <button type="button" class="photo-stamp">Saving…</button>
  <button type="button" class="photo-stamp is-stamped">✓ Stamped</button>
  <div class="photo-card" data-status="error"><p class="photo-status">originals/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.jpg: cannot identify image file</p><div class="photo-info"><p class="photo-desc">No description</p><span class="ai-pending-badge">✨ 3</span><div class="photo-meta-tags"><span class="tag-badge">#averyveryverylonghashtagwithoutbreaks</span></div></div><div class="photo-actions"><button class="ghost sm">Edit</button><button class="danger sm">Delete</button></div></div>
  ```

- E1: Experiment for D1 (option `minmax(150px, 1fr)`). Revision: `83df686`.
  Falsifier: `#photos-grid` content width at 360 px is at least `2 × 150px + gap`.
  Setup and replay: viewport `360` wide; read `#photos-grid` `clientWidth` minus padding.
  Observed: content width `287px` (desktop Chromium, 15 px classic scrollbar); phones with overlay scrollbars estimated at about `302px` (not measured on a device). Verdict: refutes `minmax(150px, 1fr)` for two columns at 360.
- E2: Experiment for D1 (`minmax(130px, 1fr)`, gap `0.6rem`) at 360. Revision: `83df686`.
  Falsifier: fewer than two tracks, or `scrollWidth > 360`.
  Setup and replay: viewport `360`; read `getComputedStyle(#photos-grid).gridTemplateColumns` and `document.documentElement.scrollWidth`.
  Observed: two columns of `138.7px`; `scrollWidth` ≤ viewport. Verdict: supports.
- E3: Experiment for D1 at 390. Revision: `83df686`.
  Falsifier: fewer than two tracks, or `scrollWidth > 390`.
  Setup and replay: as E2 at viewport `390`.
  Observed: two columns of `153.7px`; `scrollWidth` ≤ viewport. Verdict: supports.
- E4: Experiment for D2. Revision: `83df686`.
  Falsifier: `#ig-grid` keeps `minmax(200px, 1fr)` at 390.
  Setup and replay: viewport `390`; read `getComputedStyle(#ig-grid)` `gridTemplateColumns` and `columnGap`.
  Observed: template `repeat(auto-fill, minmax(130px, 1fr))`, gap `9.6px`. Verdict: supports.
- E5: Experiment for D5 / R2. Revision: `83df686`.
  Falsifier: an `"Edit"` or `"Delete"` rect extends outside its card.
  Setup and replay: viewport `360`; compare button and card `getBoundingClientRect()`.
  Observed: `"Edit"` `45×25`, `"Delete"` `61×25` inside a `139px` card, both fully inside. Verdict: supports.
- E6: Experiment for D6 / R3 / R2. Revision: `83df686`.
  Falsifier: any card descendant's right or left edge outside its card, or `scrollWidth > 360`, or `.photo-select` overlapping the stamp button.
  Setup and replay: viewport `360`; stress cards: a ready card with a 41-character unbroken tile tag, AI badge `"✨ 12"`, a long `"in <collection>"` label, `"Saving…"` and `"✓ Stamped"` stamps; an error pending card with a long `#hashtag` `.tag-badge` and a long processing error. Compare every descendant rect with its card rect.
  Observed: no descendant past its card's left or right edge; page `scrollWidth` `345` ≤ `360`; select circle and stamp button did not overlap; card heights `270-326px`. Verdict: supports.
- E7: Experiment for D6 (contrary, necessity). Revision: `83df686`.
  Falsifier: with D6 removed, nothing overflows (D6 unnecessary).
  Setup and replay: as E6 with the D6 rule removed.
  Observed: `.tag-badge`, `.tile-tag` and `.tile-tag-del` extended past the card edge. Verdict: supports D6 being required.
- E8: Documentation for D2 and Constraints. Source: `site/admin/admin.css` at `83df686` (identical at `de78326`, E9), lines 174-178, 1034-1037, 1078 and 1127-1128; `site/admin/index.html` line 177.
  Quote: "`.ig-grid { grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));`" (line 1034); "`.photo-admin-grid { grid-template-columns: 1fr; }`" inside "`@media (max-width: 640px) {`" (lines 1078, 1127); "`<div id=\"ig-grid\" class=\"photo-admin-grid ig-grid\">`" (index.html 177).
  Applies because: both selectors are one class, and the media block comes later in the file, so the phone `.photo-admin-grid` rule wins for `#ig-grid` today and will after the change.
- E9: Documentation for A4 (drift). Source: `git diff --stat 83df686 de78326` and `git diff --stat de78326 origin/main` (`origin/main` at `2319223` when re-checked during this revision).
  Quote: "`site/admin/admin.js | 6 ++`" (GPS pair check, PR #78, now the branch base `de78326`); then "`site/admin/tag-paint.js | 8 +++`" (stale tags after stamp, PR #77, `2319223`). Neither touches `site/admin/admin.css`, `site/admin/index.html` or `photoCardHtml`/`igCardHtml`.
  Applies because: the stylesheet and card templates this slice depends on are the same at `83df686`, `de78326` and `2319223`. The branch is rebased on `de78326`; PR #77 is a later, non-overlapping change on main.
- E10: Experiment for A1 (WebKit) and D1, D3-D5, scoped D6. Revision: `de78326`. Run by the design orchestrator, recorded as reported.
  Falsifier: in WebKit at 360 or 390, fewer than two `#photos-grid` tracks, `scrollWidth` greater than the viewport, or a card descendant outside its card.
  Setup and replay: Playwright `playwright-core` `1.67.0-alpha-2026-12-17`, WebKit build `2405` (UA "AppleWebKit/605.1.15 ... Version/27.2 Safari/605.1.15"), outside the repository; `python3 scripts/dev-server.py 8000`, `/admin/` signed in via dev auth; candidate CSS (D1, D3-D5, scoped D6) injected with `page.addStyleTag`; the E6 stress cards. Run twice: `isMobile: true, hasTouch: true, deviceScaleFactor: 3`, and desktop WebKit. Limitation: probe script not handed over.
  Observed (both runs): viewport `360` → `#photos-grid` `clientWidth` `302`, two columns of `146.2px`, `scrollWidth` `360`, no card descendant outside its card; viewport `390` → `clientWidth` `332`, two columns of `161.2px`, `scrollWidth` `390`, no overflow. Caveat: WebKit with mobile emulation on macOS, not a physical iPhone. Verdict: supports.
- E11: Experiment for D3 and D6 (`.photo-status` text in an error card). Revision: `de78326` (`admin.css` identical at `2319223`, E9). Run by the design orchestrator in the Chromium preview, recorded as reported.
  Falsifier: with `.photo-status` in the D6 list and `height: auto; min-height: 120px`, the text range of an error placeholder still lies outside its box or card, or a short placeholder is below `120` px.
  Setup and replay: `python3 scripts/dev-server.py 8000`, viewport `360`, signed in; candidate CSS injected; an error card whose `.photo-status` text is `originals/` + 64 hex characters + `.jpg: cannot identify image file` (as in fixture (c)). Measure `Range.getBoundingClientRect()` over the `.photo-status` contents against the `.photo-status` and card rects, in three variants.
  Observed: without `.photo-status` in the wrap list: text range left `-229`, right `441` against card `29`..`183` (runs out of the card). With wrap but fixed `height: 120px`: text horizontally inside (`38`..`173`) but `163` px tall in a `120` px box (spills vertically). With wrap, `height: auto` and `min-height: 120px`: box `30`..`182` × `2137`..`2321`, text `38`..`173` × `2148`..`2311`, fully inside box and card; the two error-card placeholders present measured `136` and `184` px tall, both at least `120`. E6's element-rect check missed this because the `.photo-status` element stayed inside its card while its text did not. Verdict: supports D3 and D6 as revised; refutes the fixed-height variant.
- E12: Experiment for A1 (WebKit) with D1, D3 and D6 as revised. Revision: `2319223`. Run by the design orchestrator, recorded as reported.
  Falsifier: in WebKit at 360 or 390, fewer than two `#photos-grid` tracks, `scrollWidth` greater than the viewport, a card descendant outside its card, or the error placeholder's text range outside its `.photo-status` box.
  Setup and replay: as E10 (Playwright `playwright-core` `1.67.0-alpha-2026-12-17`, WebKit build `2405`, dev server, dev auth, `page.addStyleTag`), with the revised candidate CSS (`.photo-card img { height: 120px }`, `.photo-status { height: auto; min-height: 120px }`, `.photo-card :is(.photo-status, .photo-desc, .tile-collection, .tile-tag, .tag-badge, .ig-muted) { overflow-wrap: anywhere; min-width: 0 }`, D1, D4, D5) and the stress cards, including the error card whose text is `originals/` + `0123456789abcdef`×4 + `.jpg: cannot identify image file`. Run with `isMobile: true, hasTouch: true, deviceScaleFactor: 3` and with desktop WebKit, each at viewports `360` and `390`. Limitation: probe script not handed over.
  Observed (all four runs): two columns (`146.2px` at 360, `161.2px` at 390); `scrollWidth` equal to the viewport; no card descendant outside its card; the error placeholder's text `Range` inside its `.photo-status` box on all four edges, and that box inside the card horizontally; placeholder height `184px`. Caveat: WebKit with mobile emulation on macOS, not a physical iPhone. Verdict: supports.

## Deferred

- R7: Shorter or collapsible sticky `#tag-bar` on phones. Deferred: out of the delegated scope.
- R8: Larger touch targets for `"Edit"`/`"Delete"` and the select circle on phones. Deferred: out of the delegated scope.

## Open questions

- none
