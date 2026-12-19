# Admin selection survives reloads: implementation plan

Date: 2026-12-19
Branch: `feat/admin-selection-survives-reload` (from `feat/admin-tags-menu`)
Spec: `docs/specs/admin-batch-tagging.md` requirement `R13`, decision `D10`, amended assumption `A5`, and the amended `D5` sentence.

## Goal

A full dashboard reload in `/admin/` must no longer wipe the catalog selection, the armed tags, the "Hide tags" choice, or an in-flight batch. The reload prunes the selection to the photos that still exist and are still `ready: true`, keeps armed tags that still make sense, and leaves `busy` alone while a run is in flight. Sign-out and session expiry still wipe everything.

## Why (audit facts, verified in the code on this branch)

- `renderViews()` in `site/admin/admin.js` (around line 540) calls `tagBar.load(shownPhotos(), shownTags(), shownCollections())` on every render. Callers include the undo toast `onChange` (`admin.js` line 321, fired by `toast.js` on schedule, forget and expiry), the 4 s `pendingPoller` tick (`admin.js` lines 137-148, while a photo is `ready: false` and has no `processingError`), delete commit (`scheduleDelete`, around line 745), `#meta-modal` save (line 733), approve (`afterApprove`, line 332), and collection save (line 817).
- `load()` in `site/admin/tag-bar.js` (lines 332-348) sets `armed = []`, `selection.clear()`, `queue.length = 0`, `inFlightIds.clear()`, `batchBusy = false`, `queueRunning = false`, `draft = ""`, `collapsed = false`, and bumps `gen`.
- Resetting `batchBusy` and `queueRunning` during a run lets a second batch start while the first is still writing. Decision `D9` forbids that.
- `collapsed` is reset on every load, so "Hide tags" lasts only until the next poll tick.
- `reset()` (lines 349-366) is the sign-out wipe. It is called from `loadAdminDashboard()` in the signed-out branch (`admin.js` line 569), which `expireSession()` (`admin.js` lines 152-155) reaches on a 401. `tests/test_admin_tag_bar.js` line 303 calls it from `onError`. It must stay a full wipe.

## Decisions (see spec `D10`)

1. `load()` prunes the selection with a new `selection.prune(photos)` (in `photo-selection.js`) instead of `selection.clear()`. Selectable means `ready: true` and present in the array passed to `load()`, which is `shownPhotos()` (pending-delete photos are excluded there, so they are dropped).
2. The range anchor is stored as an index today. `prune()` keeps it only when the photo at the same index is still the anchored photo (same id, still `ready`), otherwise it clears it, as `R13` says. It does not follow the id to a new index. To make that check possible, the selection also remembers the anchor's id.
3. Armed tags: keep an armed name when it still matches (fold-equal) a name in the new palette, and spell it as the palette spells it. Keep an armed name that was typed via `.tag-new` and that no photo carries yet (tracked in a new `typedNew` list). Drop any other armed name, which covers renamed, merged, deleted, and no-longer-carried stored tags. Reason: the 4 s poll would otherwise silently disarm a new tag the owner is in the middle of using.
4. `draft` (the `.tag-new` text and palette filter) is kept, because the poll would otherwise erase typing. `collChoice` is kept only while it still names a listed collection or is `"-"`.
5. `collapsed` is kept.
6. `queueRunning`, `batchBusy`, the queue and `inFlightIds` are not touched by `load()`. A run keeps going and `busy` stays on until it finishes.
7. `gen` is bumped only by `reset()`. Reason: `gen` exists to stop a run started before a wipe from touching a bar that has been wiped (see the 401 test in `tests/test_admin_tag_bar.js`). A reload does not wipe anything, so bumping `gen` there only causes harm: each run's `finally` checks `myGen === gen`, skips its `batchBusy = false` or `queueRunning = false`, and the bar stays `busy` forever. Late replies from a pre-reload run therefore keep working normally.
8. A reload replaces the photo objects. A run holds references to the old objects, and `stampTags`, `approveAiPhotos` and `setCollection` mutate the objects they are given. So:
   - `load()` re-points each queued job to the new object with the same id, and drops jobs whose photo is gone or no longer `ready` (clearing their `inFlightIds` entry).
   - Each run's `onUpdate` copies only the fields that run writes onto the current object with the same id: `categories` for paint and remove, `categories` and `ai_tags` for approve, `collectionId` for collection moves. Copying every field would let stale values from before the reload overwrite fresh ones.
9. Rejected alternatives (spec `D10`): keep clearing but skip while busy (the poll would still wipe the selection every tick); hold reloads until the run ends (stale data and no fresh state meanwhile); bump `gen` on every load (wedges `busy`).

## Files and functions to change

| File | Function | Change |
|---|---|---|
| `site/admin/photo-selection.js` | `createSelection` | Store `anchorId` next to `anchor`. Set it in `toggleAt` where `anchor = index` is set. Clear it in `clear()`. Add `prune(photos)`. |
| `site/admin/tag-bar.js` | new state | Add `let typedNew = []` (names added by `commitNewTag` that no photo carries yet). |
| `site/admin/tag-bar.js` | `commitNewTag` | When `existing === undefined`, also `typedNew.push(name)`. |
| `site/admin/tag-bar.js` | `drainQueue` `onUpdate` | Call `adopt(p, ["categories"])` before the existing `if (myGen === gen) onChange()`. |
| `site/admin/tag-bar.js` | `runJob` `onUpdate` | Take the fields to adopt as a parameter. `runBatch` passes `["categories"]`, `approve` passes `["categories", "ai_tags"]`, `moveToCollection` passes `["collectionId"]`. |
| `site/admin/tag-bar.js` | new helper `adopt(p, fields)` | Find the current object with `p.id` in `photos`. If it is not `p`, copy the listed fields. For `collectionId`, delete it when `p.collectionId` is falsy. |
| `site/admin/tag-bar.js` | `load(ps, catalogTags, collections)` | See the body below. |
| `site/admin/tag-bar.js` | `reset()` | Also clear `typedNew`. Keep everything else as it is (it already bumps `gen`). |

Intended body of `load()`:

```js
load(ps, catalogTags, collections = []) {
  photos = ps;
  colls = collections;
  collChoice = colls.some((c) => c.id === collChoice) || collChoice === "-" ? collChoice : "";
  const fresh = paletteNames(photos, catalogTags);
  const same = (list, x) => list.find((n) => foldTag(n) === foldTag(x));
  typedNew = typedNew.filter((x) => same(armed, x) && !same(fresh, x));
  names = [...fresh, ...typedNew];
  armed = armed
    .filter((x) => same(names, x))
    .map((x) => same(names, x));
  selection.prune(photos);
  const byId = new Map(photos.map((p) => [p.id, p]));
  for (let i = queue.length - 1; i >= 0; i--) {
    const cur = byId.get(queue[i].photo.id);
    if (cur?.ready) queue[i].photo = cur;
    else {
      inFlightIds.delete(queue[i].photo.id);
      queue.splice(i, 1);
    }
  }
  bar.hidden = !photos.some((p) => p.ready);
  render();
},
```

Note on the `armed` filter: after `typedNew` is filtered, every armed name is either in `names` (fresh palette or `typedNew`), so the last two statements keep all armed names that survived and drop the rest. Check that `armed` still dedupes by fold (it does, because `armTag` and `toggleArmed` dedupe). The `typedNew` filter removes a name once a photo carries it, so the palette spelling then comes from `fresh`.

The stale `typedNew` entries that are no longer armed are removed by the first filter, so a disarmed `.tag-new` chip disappears at the next reload, as the spec says.

Also `photo-selection.js` `prune` (intended):

```js
prune(photos) {
  for (const id of [...ids]) {
    if (!photos.some((p) => p.ready && p.id === id)) ids.delete(id);
  }
  const kept = anchor !== null && photos[anchor]?.ready && photos[anchor].id === anchorId;
  if (!kept) {
    anchor = null;
    anchorId = null;
  }
},
```

`anchorId` must be set wherever `anchor` is set (`toggleAt`, single-toggle branch: `anchor = index` plus `anchorId = photo.id`). `clear()` resets both.

## Ordered steps (test first, each step runnable on its own)

Run each test file with `node --test <file>`. Each step must end green before the next one starts. Expected failures are noted per step.

### Step 1: selection prune

Test file: `tests/test_admin_photo_selection.js` (add tests after the existing `clear` test near line 95).

Tests to write first:
- `prune keeps selected ids that are still ready and present and drops the rest`: select `p0`, `p1`, `p2` (all ready), call `prune([p0, p2])` with `p1` missing, expect `has("p0")` and `has("p2")` true and `has("p1")` false, and `selected([p0, p2])` length 2.
- `prune drops a selected photo that is no longer ready`: `p1` selected, then `prune([p0, {id:"p1", ready:false}])`, expect `has("p1")` false.
- `prune keeps the anchor only while its photo is still at the same index`: `toggleAt(list, 0)` so the anchor is `p0` at index 0; `prune([p0, p1])` keeps `anchor === 0`; `prune([p1, p0])` (p0 moved) sets `anchor === null`; `prune([p1])` (p0 gone) sets `anchor === null`.
- `prune leaves an unchanged selection alone`: select `p0`, `prune` with the same list, `has("p0")` and `anchor === 0` still true.

Expected first result: fails with `sel.prune is not a function`.

Implementation: the `prune` method and `anchorId` as described above.

Expected after step: all photo-selection tests pass, including the existing range and clear tests (the public API is unchanged).

### Step 2: `load()` keeps the selection

Test file: `tests/test_admin_tag_bar.js` (the `setup` helper is at line 100; use `mk` for photos, `pick`/`clickCard` for selection, and `countText(bar)` for the count).

Tests to write first:
- `load keeps the photos that survive selected and drops the rest`: `setup({ photos: [mk("p0"), mk("p1"), mk("p2")] })`, click cards `p0` and `p2`, then `tb.load([mk("p0"), mk("p2")], [])` with fresh objects. Expect `tb.isSelected("p0")` and `tb.isSelected("p2")` true, and `countText(bar)` equal to `"2 photos selected"`.
- `load drops a selected photo that is no longer ready`: `tb.load([mk("p0"), {id:"p2", ready:false, categories:[]}], [])`, expect `isSelected("p2")` false.
- `load keeps collapsed`: click `[data-action="toggle-palette"]`, then `tb.load(...)`, expect `bar.className` to include `collapsed`.
- `load keeps the typed draft`: type `"nat"` via the `input` event on `.tag-new`, then `tb.load(...)`, expect `bar.innerHTML` to still contain `value="nat"`.

Expected first result: the selection test fails (`isSelected("p0")` is false after load). The collapsed test fails (`collapsed` class is gone).

Implementation: the `load()` body above, but only its selection, `collapsed`, `draft`, `collChoice` and `gen` parts. Replace `selection.clear()` with `selection.prune(photos)`, and remove `gen += 1`, `collapsed = false` and `draft = ""`. Leave the `armed`, `queue`, `inFlightIds`, `batchBusy` and `queueRunning` lines as they are: step 3 changes `armed`, step 4 changes the queue and the flags. Dropping `gen += 1` is safe on its own: `runJob` and `drainQueue` only reset their flags when `myGen === gen`, and nothing else bumps `gen` except `reset()`.

Also in this step, the `#10` amendment in `tests/test_admin_dashboard.js` (see Step 5). After `load()` keeps the selection, `#10` fails at this step, so it is amended here, not later.

Note on ordering: the `batchBusy`/`queueRunning` reset and the queue clear stay until step 4. Do not remove the flag resets in step 2 without also changing the queue, or a run in flight loses its `busy` flag while the queue is cleared.

### Step 3: armed tags survive, with the typed-new rule

Test file: `tests/test_admin_tag_bar.js`.

Tests to write first:
- `load keeps an armed stored tag that is still in the palette, spelled as the palette spells it`: photos `[mk("p0", ["Nature"])]`, arm `"nature"` via `arm("nature")` helper or by clicking the `nature` chip, then `load([mk("p0", ["Nature"])], [])`, expect `hasArmed()` true and the chip `data-name="Nature"` with class `on`.
- `load drops an armed stored tag that vanished (renamed or deleted)`: arm `"Old"` from `[mk("p0", ["Old"])]`, then `load([mk("p0", ["New"])], [])`, expect `hasArmed()` false and `bar.innerHTML` not to contain `data-name="Old"`.
- `load keeps an armed new tag that no photo carries yet`: `setup({ photos: [mk("p0", ["Alpine"])] })`, submit `"autumn"` via `Enter` in `.tag-new` (the `newTagInput` pattern from `tests/test_admin_dashboard.js` line 3123 adapted to this file), then `load([mk("p0", ["Alpine"])], [])`, expect `hasArmed()` true and `bar.innerHTML` to contain `data-name="autumn"`.
- `load drops a typed new tag once it is disarmed`: same setup, click the `autumn` chip to disarm it, then `load(...)`, expect `bar.innerHTML` not to contain `data-name="autumn"`.
- `load drops a typed new tag once a photo carries it`: after typing `"autumn"`, `load([mk("p0", ["autumn"])], [])`, expect exactly one chip `data-name="autumn"` and `hasArmed()` true.

Expected first result: the first and third tests fail because `armed = []` runs on every load.

Implementation: add `let typedNew = []` near the other state (line 27-39 block) and push in `commitNewTag` when `existing === undefined`. Replace `armed = []` in `load()` with the armed and palette logic from the body above, and `names = [...fresh, ...typedNew]`. Clear `typedNew` in `reset()`.

### Step 4: in-flight runs are not interrupted by a reload

Test file: `tests/test_admin_tag_bar.js`. Use `setup` with a `respond` that returns a deferred promise (see the `deferred` pattern in `tests/test_admin_dashboard.js`, or write `const d = {}; d.promise = new Promise((r) => (d.resolve = r));`).

Tests to write first:
- `a reload during a batch keeps busy and refuses a second run`: photos `p0`, `p1`, select both, arm `"Alpine"`, click the stamp-selected action (`[data-action="stamp-selected"]`) with `respond` deferred for `p0`. Call `tb.load([mk("p0"), mk("p1")], [])` with fresh objects. Expect `bar.className` to include `busy`. Click the `Alpine` chip or stamp again; expect `saves.length` unchanged. Resolve `p0`, flush, then expect `bar.className` without `busy` (exactly `"tag-bar"` or the collapsed/other class as applicable) and the save of `p1` happened once.
- `a late reply after a reload updates the reloaded photo object and not the stale one`: same setup with one photo `p0` selected, deferred `respond`, arm `"Alpine"`, stamp. Call `tb.load([freshP0], [])` where `freshP0 = mk("p0", [])`. Resolve the deferred with `{categories:["Alpine"]}`, flush. Expect `freshP0.categories` (the object the test passed to `load`, which the grid renders) to deep-equal `["Alpine"]`. Do not assert through a second card click: with `Alpine` already on the photo, a card click computes `add = false` (`grid` click handler, `add = !hasAllTags(...)`) and sends a removal PUT, so "no PUT" is the wrong expectation.
- `a queued job for a photo removed by a reload is dropped and the others use the reloaded object`: enqueue `p0` and `p1` by clicking cards while armed (the queue path in `grid` click handler, lines 315-321), with `respond` deferred for `p0`. Call `tb.load([freshP1], [])` (`p0` gone). Resolve `p0`, flush. Expect no `save` call with `p0` after the load, and that `p1` was saved with the categories of `freshP1` (use `mk("p1", ["Zebra"])` as fresh data to see the difference).
- `reset still wipes everything and a late reply after reset changes nothing`: deferred `respond`, run started, `tb.reset()`, resolve, flush. Expect `bar.hidden === true`, `bar.innerHTML === ""`, `bar.className === "tag-bar"`, and `afterWrite.calls.length === 0`. (The existing 401 test at line 303 covers part of this; keep both.)

Expected first result: the busy and refuse-second-run tests fail (busy cleared by `load`, second run starts).

Implementation:
- In `load()`: remove `batchBusy = false` and `queueRunning = false`. Replace `queue.length = 0` and `inFlightIds.clear()` with the queue re-pointing loop from the body above. Do not bump `gen`.
- Add `adopt(p, fields)` next to `commitNewTag`:
  ```js
  function adopt(p, fields) {
    const cur = photos.find((x) => x.id === p.id);
    if (!cur || cur === p) return;
    for (const f of fields) {
      if (f === "collectionId" && !p.collectionId) delete cur.collectionId;
      else cur[f] = p[f];
    }
  }
  ```
- `drainQueue`: `onUpdate: (p) => { adopt(p, ["categories"]); if (myGen === gen) onChange(); }`.
- `runJob(runner, after, what, fields)`: inside, pass `onUpdate: (p) => { adopt(p, fields); ... }` to the runner. The runner callback signature is `(onUpdate) => ...`; `runBatch`, `approve`, `moveToCollection` each pass the field list. Easiest: `runJob` takes `fields` and wraps `onUpdate` before calling `runner(wrapped)`.
  Note: `stampTags` and friends call `onUpdate?.(p)` with the object they mutated, so the wrapper receives `p`.
- `afterWrite` and the `totalChanged`/`changed` checks are unchanged.

Expected after step: all tag-bar tests pass, including the existing `busy` tests (lines 230, 520, 653) and the 25-tag, approve, and collection tests.

### Step 5: dashboard integration (full reload path)

Test file: `tests/test_admin_dashboard.js`. The batch-tagging tests are at lines 3167-3480 (`admin-batch-tagging #10` is at line 3446).

This step adds no code change beyond steps 1-4. The `#10` amendment is made in Step 2, the step that first breaks it (see Step 2).
- `admin-batch-tagging #10` (line 3446, in Step 2): rename the title to `"a full reload after a photo delete rebuilds the palette and keeps the surviving selection"`. Replace the assertions: `ID_1` stays selected (`photo-card selected` for `ID_1`, `photoCards(html).length` still 1), the `autumn` chip stays (`data-name="autumn"` present with class `tag-chip on`, because it is armed), and the count text is `"1 tag armed · 1 photo selected"` (`countLabel`), not `IDLE_TEXT`. Update the `GIVEN`/`WHEN`/`THEN`/`AND` comment lines to match.

Add (optional but recommended):
- `admin-batch-tagging #14: the pending-poll reload keeps the selection and an armed tag`: reuse the `bootSignedIn` helper with a pending photo (`ready: false`) so the poller starts, select a ready photo, arm a chip, advance the poll (use the same timer approach the existing pending-poll dashboard tests use; grep `pending` in `tests/test_admin_dashboard.js` for the pattern), and assert the selection and the armed chip persist.

Run: `node --test tests/test_admin_dashboard.js`.

Expected: the amended #10 fails until the Step 2 change lands, then passes and stays green through Step 4.

### Step 6: full suite and spec cross-check

- `./test.sh` (all Python and Node suites). The admin Node suites are in the list at `test.sh` line 33-44; they include `tests/test_admin_tag_bar.js`, `tests/test_admin_photo_selection.js`, and `tests/test_admin_dashboard.js`.
- Grep the spec for stale wording: `grep -n "clear" docs/specs/admin-batch-tagging.md` and confirm the only clear-on-load statement left is `reset()`/sign-out.
- Grep the tests for `clears the selection` and `clear` assertions on reload: `grep -n "clears the selection" tests/test_admin_dashboard.js`.

### Step 7: commit

One commit per step is fine (small commits are preferred by `AGENTS.md`), but the spec and plan commit was made separately. Commit message format:

```
feat(admin): keep selection, armed tags and busy state across reloads

<two or three lines on R13/D10 and why>

Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>
```

Do not push and do not open a PR (the owner's instruction for this run).

## Edge cases to keep in mind (and to test where noted)

- Pending-delete photo (undo window): `shownPhotos()` excludes it, so `prune` drops it from the selection when the delete is scheduled. Undoing the delete does not restore the selection. This is intended by the owner's rule (not selectable while hidden). Not tested beyond the dashboard #10 amendment.
- Tag filter (`activeTagFilter`): `tagBar.load` receives `shownPhotos()`, which does not apply the filter, so filtered-out photos stay selectable and selected. This matches today. Do not change it (out of scope).
- Anchor after reorder (step 1 test) and after the anchored photo disappears (step 1 test).
- Focus: `render()` rewrites the whole `#tag-bar` every 4 s tick, so a `.tag-new` input loses focus during a poll even though `draft` keeps its text. Pre-existing (the poll already rewrote the bar); not fixed here. Follow-up: keep focus across `render()`, or skip the input rewrite.
- Smaller alternative not taken: store job ids in `queue` and look the photo up in `drainQueue`, which removes the re-pointing loop in `load()`. Kept as written because `runBatch` still holds object references, so `adopt` is needed either way.
- Reload that makes the armed photo count zero (all selected photos deleted): `selection` becomes empty, the bar shows the idle count, armed tags stay armed. Covered by the `load drops ... no longer ready` test plus `hasArmed` assertions.
- Late reply after reload from a run that started before it: covered in step 4 (reply lands on the reloaded object, busy clears).
- Late reply after sign-out: `reset()` bumps `gen`, the `drainQueue` loop stops and `runJob` skips its `finally` work (step 4 test). Note: `stampTags` (and `approveAiPhotos`, `setCollection`) loops do not check `gen`, so a `runBatch` already inside its loop keeps issuing `PUT`s until it finishes or errors. That is pre-existing behaviour, not introduced here, and is out of scope; record it as a follow-up if the owner cares.
- Fetch race: a poll whose `GET /api/admin/photos` was sent before a `PUT` finished can return the old `categories` after that `PUT` was adopted, so the card shows the old value until the next tick. Accepted: the next reload corrects it, and it only lasts one poll interval. Not tested.
- Batch member objects not yet written: a run still reads `categories` from the pre-reload objects for photos it has not reached yet. Accepted for a single-owner admin; a reload with changed server data from another session could be overwritten by the next `PUT`. Not tested; record as a follow-up.
- `collChoice`: kept only while it names a listed collection or `"-"`. Test in step 2 is optional; it is covered by the collection tests if they reload.

## Out of scope

- Making `"Select all"` respect the tag filter.
- Selection in the Instagram archive view (`site/admin/ig-archive.js`).
- Any server, Terraform, or `scripts/dev-server.py` change.
- Changing `stampTags`, `approveAiPhotos` or `setCollection` to check `gen` or to read from the current objects (see the edge cases above; follow-ups).
- Changing the spec's other rules (R1 to R5, D3 to D9, the deferred items).
- Pushing, opening a PR, or touching `main`.

## As built (deviations from the steps above)

- Steps 2 and 3 landed in one commit. The amended `#10` dashboard test needs the armed-tag rule (step 3) to pass, so step 2 alone left it red.
- Step 4's queue test queues a third photo (`p3`) that the reload removes, so the drop branch of the re-pointing loop is exercised. The original test only removed an in-flight photo.
- Step 5's optional `#14` pending-poll test was not added. The 4 s poll timer is a real timer in the dashboard harness (`setTimeout` shim routes only 5 s undo timers), so the test would need a timer hook or a 4 s real wait. The reload path is covered by the `#10` dashboard test (delete reload) and the `tag-bar` unit tests.
- The spec's `D10` sentence was amended: `load()` re-points or drops queued jobs, and does not touch `batchBusy`, `queueRunning` or the queue's existence while a run is in flight.
