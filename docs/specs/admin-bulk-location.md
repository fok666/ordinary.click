# Bulk location for selected photos from the admin tag bar

Status: shipped in #84 (`ef9a076`).
Delegated scope: the owner authorized autonomous design and build of "bulk location from the admin tag bar", scoped exactly as: set latitude/longitude of all selected catalog photos from the tag bar; reuse the existing location picker (`site/admin/location-picker.js`, `location-map.js`, `place-search.js`, `recent-locations.js`); run writes through a sequential one-PUT-per-photo runner modelled on `setCollection` in `site/admin/tag-paint.js`, obeying the job/busy rules of spec `D9` (admin-batch-tagging / selection-survives-reload) and the adopt-after-write rules on this base branch; always send a validated latitude+longitude pair (validate like `parseCoordinatePair`); record the chosen location in recents; report partial failure with how many were written; decide and specify whether a bulk "clear location" is included (default no); no backend change expected. Out of scope: bulk description, bulk date, a batch endpoint.
Slice: A "Set location (N)" action in `/admin/`'s `#tag-bar` opens a form holding a third instance of the existing location picker, and a valid latitude/longitude pair is written to every selected ready photo through one sequential `PUT /api/admin/photos/<id>` per photo, with no backend change.
Wrong if: 30 days after this merges, among the `ready` photos in `GET /api/admin/photos` whose `createdAt` is before the merge time, the count without `latitude` has not gone down (the bulk path is not being used to place existing photos; limiting to photos that existed at merge removes upload and import noise, and the photo editor can also lower the count, so a drop is necessary but not sufficient evidence of bulk use); or any `PUT /api/admin/photos/<id>` sent by a bulk location run (DevTools Network, request payload) carries a key other than `latitude` and `longitude` (0 allowed); or a bulk run leaves a selected photo with no location or only one coordinate (`GET /api/admin/photos` after the run: every written photo has both `latitude` and `longitude`, 0 exceptions); or a bulk run on 20 photos takes more than 30 s from the first `PUT` start to the last `PUT` end in DevTools Network (`A1`).

Ids (R, A, D, Q, E) are stable across revisions and never reused.

## Problem

The owner's audit item: "set latitude/longitude of all selected catalog photos from the tag bar." Today the bar can stamp tags, move photos to a collection and approve AI tags, but a location can only be set one photo at a time in the photo editor (or before upload). The API already accepts `latitude` and `longitude` on `PUT /api/admin/photos/<id>` and removes both when either is missing or invalid, so every write must carry a validated pair. "The location picker is already used by the upload form and the photo editor: reuse it, record the chosen location in recents, report partial failure with how many were written."

## Requirements

- R1: When at least one ready photo is selected, `#tag-bar` shows a "Set location (N)" button (N = selected count); clicking it while the bar is not `busy` opens the bulk location form with empty search and coordinates, focus in `#bulk-location-search`, no error shown, the recent-location chips rendered from `oc.recent-locations`, and a title naming the selected count.
  Example: GIVEN 3 ready photos are selected and `#tag-bar` is not `busy` WHEN the bar renders THEN `.tag-bar-actions` contains `button[data-action="set-location"]` with text `"Set location (3)"`, placed after the collection picker and before `"Approve AI tags"` when those are shown.
  Example: GIVEN 0 photos are selected WHEN the bar renders THEN `.tag-bar-actions` contains no `[data-action="set-location"]` button.
  Example: GIVEN 1 ready photo is selected and `localStorage["oc.recent-locations"]` holds `[{"name":"Grindelwald","lat":46.6242,"lng":8.0414}]` WHEN the admin clicks `"Set location (1)"` THEN `#bulk-location` is shown, `#bulk-location-title` reads `"Set location for 1 photo"`, `#bulk-lat` and `#bulk-lng` are `""`, and `#bulk-location-recent` contains one `.recent-loc-chip` with text `"Grindelwald"`, and `document.activeElement` is `#bulk-location-search`.
  Example: GIVEN 3 photos are selected and the form was earlier filled (`#bulk-location-search` `"Grindelwald"`, coordinates set, `#bulk-location-map` shown, `#bulk-location-error` shown) and then cancelled WHEN the admin clicks `"Set location (3)"` THEN `#bulk-location-search`, `#bulk-lat` and `#bulk-lng` are `""`, `#bulk-location-map` is hidden, and `#bulk-location-error` is hidden with text `""`.

- R2: The bulk location form offers the same place search, map pick, recent chips and manual coordinate entry as the photo editor's picker, each filling `#bulk-lat` and `#bulk-lng`, without changing the editor's or the upload form's picker.
  Example: GIVEN the bulk location form is open and `#bulk-location-recent` shows the chip `"Grindelwald"` (`lat 46.6242`, `lng 8.0414`) WHEN the admin clicks that chip THEN `#bulk-lat` is `"46.624200"`, `#bulk-lng` is `"8.041400"`, `#bulk-location-search` is `"Grindelwald"`, and `#meta-lat`, `#meta-lng`, `#upload-lat` and `#upload-lng` are unchanged.
  Example: GIVEN the bulk location form is open and `#bulk-location-results` lists `"Zürich, Switzerland"` (Nominatim answered `[{"display_name":"Zürich, Switzerland","lat":"47.3769","lon":"8.5417"}]` for `"Zurich"`) WHEN the admin clicks that result THEN `#bulk-lat` is `"47.376900"`, `#bulk-lng` is `"8.541700"` and `#bulk-location-results` is empty.

- R3: Submitting the form (clicking `#bulk-location-save`, or Enter in a coordinate field) without a valid pair sends no `PUT`, keeps the form open, and shows the one bulk validation message "Enter both latitude and longitude (lat -90..90, lng -180..180)" in `#bulk-location-error` for every refused input: a lone, blank, unparsable, partially typed (`badInput`) or out-of-range coordinate (`D1`, `D6`, `D7`).
  Example: GIVEN the form is open for 3 selected photos with `#bulk-lat` `"46.6242"` and `#bulk-lng` `""` WHEN the admin clicks `#bulk-location-save` THEN 0 `PUT /api/admin/photos/*` requests are sent, `#bulk-location` stays shown, and `#bulk-location-error` is visible with text `"Enter both latitude and longitude (lat -90..90, lng -180..180)"`.
  Example: GIVEN the form is open with `#bulk-lat` and `#bulk-lng` both `""` WHEN the admin clicks `#bulk-location-save` THEN 0 `PUT` requests are sent, `#bulk-location` stays shown, and `#bulk-location-error` shows `"Enter both latitude and longitude (lat -90..90, lng -180..180)"`.
  Example: GIVEN the form is open with `#bulk-lat` `"95"` and `#bulk-lng` `"8"` WHEN the admin clicks `#bulk-location-save` THEN 0 `PUT` requests are sent, no browser validation bubble blocks the submit, and `#bulk-location-error` shows `"Enter both latitude and longitude (lat -90..90, lng -180..180)"`.
  Example: GIVEN the form is open with `#bulk-lng` reporting `validity.badInput === true` (partially typed `"-"`) and `#bulk-lat` `"46.6242"` WHEN the admin clicks `#bulk-location-save` THEN 0 `PUT` requests are sent and `#bulk-location-error` shows `"Enter both latitude and longitude (lat -90..90, lng -180..180)"`.
  Example: GIVEN the form is open with `#bulk-lat` `"46.6242"`, `#bulk-lng` `""` and focus in `#bulk-lng` WHEN the admin presses Enter THEN 0 `PUT` requests are sent, `#bulk-location` stays shown, and `#bulk-location-error` shows `"Enter both latitude and longitude (lat -90..90, lng -180..180)"`.

- R4: Submitting a valid pair closes the form and writes the pair to every photo selected at that moment that does not already hold exactly that pair, through one sequential `PUT /api/admin/photos/<id>` per photo in grid data order whose JSON body is exactly `{"latitude": <lat>, "longitude": <lng>}`; `#tag-bar` carries class `busy` from the first `PUT` until the run ends, and the selection is kept afterwards (`D5`).
  Example: GIVEN ready photos `p1`, `p2`, `p3` (in that order in `GET /api/admin/photos`) are selected, none with a location, every `PUT` answers HTTP `200`, and the form holds `#bulk-lat` `"46.624200"`, `#bulk-lng` `"8.041400"` WHEN the admin clicks `#bulk-location-save` THEN exactly 3 `PUT`s are sent, to `p1`, then `p2`, then `p3`, each started only after the previous one resolved, each with body `{"latitude":46.6242,"longitude":8.0414}`.
  Example: GIVEN `p1` already has `latitude: 46.6242, longitude: 8.0414` and `p2` has `latitude: 47.3769, longitude: 8.5417`, both selected WHEN the admin submits `46.6242`, `8.0414` THEN exactly 1 `PUT` is sent, to `p2`.
  Example: GIVEN 3 photos are selected, the form holds a valid pair, and the second `PUT` will be held open (not answered) WHEN the admin clicks `#bulk-location-save` THEN while that second `PUT` is still open `#tag-bar` has class `busy` and `#bulk-location` is hidden.
  Example: GIVEN 3 photos were selected and a run on them ended with all 3 `PUT`s HTTP `200` WHEN the bar renders THEN `.tag-bar-count` reads `"3 photos selected"`, the 3 cards keep class `selected`, `#tag-bar` has no class `busy`, and opening `#meta-modal` for `p3` shows `#meta-lat` `"46.6242"` and `#meta-lng` `"8.0414"`.
  Example: GIVEN a ready photo `p4` that is not selected WHEN a run on the selected `p1`–`p3` completes THEN 0 `PUT`s were sent to `p4`.

- R5: A bulk location run obeys the bar's job rules (`D9`, `R13` of `docs/specs/admin-batch-tagging.md`): no other tag-bar write starts while it runs and it cannot start while another runs; a dashboard reload during the run keeps the bar `busy` and applies each later response to the reloaded photo of the same id; and a dashboard read that started before a location write landed is read again.
  Example: GIVEN a bulk location run is in flight (`#tag-bar` has class `busy`) WHEN the admin clicks `"Set location (3)"` THEN 0 additional `PUT` requests are sent and `#bulk-location` stays hidden.
  Example: GIVEN the selected `p2`'s bulk location `PUT` is in flight and a not-selected photo `p9` is `ready: false` (so the 4 s pending poll is running) WHEN the pending-poll reload completes before that `PUT` resolves THEN `#tag-bar` still has class `busy`, and once the `PUT` resolves HTTP `200` the reloaded `p2` object has `latitude: 46.6242, longitude: 8.0414` (opening `#meta-modal` for `p2` shows `#meta-lat` `"46.6242"`).
  Example: GIVEN `loadAdminDashboard()` has sent `GET /api/admin/photos` and the bulk location `PUT` for `p1` resolves HTTP `200` before that read returns WHEN the read returns THEN the dashboard sends `GET /api/admin/photos` again and renders from the second answer.

- R6: The run stops at the first failed `PUT`; a non-`401` failure shows `"Failed to update location: <message> (<k> of <m> photos updated)"` in `#dashboard-error`, where `k` is the number of successful `PUT`s and `m` the number of photos the run set out to write; a `401` takes the existing session-expiry path instead.
  Example: GIVEN 5 selected photos without a location and a valid pair submitted WHEN the third `PUT` responds HTTP `500` with message `"Internal error"` THEN no fourth or fifth `PUT` is sent, `#tag-bar` loses class `busy`, `#dashboard-error` shows `"Failed to update location: Internal error (2 of 5 photos updated)"`, and the first two photos hold the new pair while the last three keep their old values.
  Example: GIVEN 5 selected photos, 2 of which already hold the submitted pair WHEN the first `PUT` responds HTTP `500` with message `"Internal error"` THEN `#dashboard-error` shows `"Failed to update location: Internal error (0 of 3 photos updated)"`.
  Example: GIVEN 3 selected photos and a valid pair submitted WHEN the second `PUT` responds HTTP `401` THEN no third `PUT` is sent, the stored tokens are cleared, and `#dashboard-error` shows `"Session expired. Please sign in again."`.

- R7: The submitted location is recorded in `oc.recent-locations` (most recent first, the existing de-duplication and cap of 10) once the run has written at least one photo or found every selected photo already at that pair; the entry's name is the text in `#bulk-location-search` at submit, or the existing coordinate fallback label when that text is blank; a run whose first `PUT` fails records nothing.
  Example: GIVEN `localStorage["oc.recent-locations"]` is `[]` and the admin picked the search result `"Grindelwald"` (`46.624200`, `8.041400`) WHEN a run on 2 photos ends with both `PUT`s HTTP `200` THEN `localStorage["oc.recent-locations"]` is `[{"name":"Grindelwald","lat":46.6242,"lng":8.0414}]`.
  Example: GIVEN `oc.recent-locations` is `[]` and the admin typed `#bulk-lat` `"46.5"` and `#bulk-lng` `"7.25"` with `#bulk-location-search` blank WHEN a run on 1 photo ends HTTP `200` THEN `oc.recent-locations` is `[{"name":"46.5000, 7.2500","lat":46.5,"lng":7.25}]`.
  Example: GIVEN `oc.recent-locations` is `[]` WHEN the first `PUT` of a run responds HTTP `500` THEN `oc.recent-locations` is still `[]`.
  Example: GIVEN `oc.recent-locations` was `[]` and a run's 3 `PUT`s succeeded with the search text `"Grindelwald"` WHEN the admin next opens `#meta-modal` for any photo THEN `#meta-location-recent`'s first `.recent-loc-chip` reads `"Grindelwald"`.

- R8: The open form counts as an open admin modal and cancelling it changes nothing: while it is shown, the `u`, `n`, `r` and `?` shortcuts do nothing and the pending-poll reload is skipped; cancelling (`#bulk-location-cancel` or Escape) sends no `PUT`, leaves every photo's location, the selection and `oc.recent-locations` unchanged, and clears the form's search, results, coordinates and error.
  Example: GIVEN the form is open for 3 selected photos with `#bulk-lat` `"46.624200"`, `#bulk-lng` `"8.041400"` and `#bulk-location-error` showing `"Enter both latitude and longitude (lat -90..90, lng -180..180)"` WHEN the admin clicks `#bulk-location-cancel` THEN `#bulk-location` is hidden, 0 `PUT` requests are sent, `#bulk-location-error` is hidden with text `""`, `.tag-bar-count` still reads `"3 photos selected"`, and `oc.recent-locations` is unchanged.
  Example: GIVEN the form is open for 3 selected photos with a valid pair filled and `#bulk-location-map` shown WHEN the admin presses Escape THEN `#bulk-location` is hidden, 0 `PUT` requests are sent, `#bulk-location-map` is hidden, and `.tag-bar-count` still reads `"3 photos selected"`.
  Example: GIVEN the form is open and photo `p9` is `ready: false` (the pending poll is running) WHEN the 4 s poll tick fires THEN no `GET /api/admin/photos` is sent and `#bulk-location` stays shown.
  Example: GIVEN the form is open and focus is on `#bulk-location-save` WHEN the admin presses `r` THEN no `GET /api/admin/photos` is sent and `#bulk-location` stays shown.

## Interfaces and exact values

- Tag bar button: `<button type="button" class="ghost sm" data-action="set-location">Set location (N)</button>`, rendered only when N ≥ 1 ready photos are selected; position in `.tag-bar-actions`: after the collection picker (`.coll-pick-row`), before `"Approve AI tags (n)"`.
- Bulk location dialog (`D3`): `<div id="bulk-location" class="modal" role="dialog" aria-modal="true" aria-labelledby="bulk-location-title" hidden>`, styled like `#meta-modal`; Escape or `#bulk-location-cancel` closes it and focus returns to the opener as for the other admin modals; title `#bulk-location-title` with text `"Set location for N photos"`, or `"Set location for 1 photo"` when N is 1, where N is the selected count when the form opens; opening focuses `#bulk-location-search` (the dialog's `initialFocus`, as `#meta-modal` passes `initialFocus: $("meta-desc")` in `site/admin/admin.js`).
- Bulk location form: `<form id="bulk-location-form" novalidate>` inside the dialog (`D6`); Enter in `#bulk-lat` or `#bulk-lng` submits it; Enter in `#bulk-location-search` runs the place search and does not submit (existing picker behavior).
- Form picker elements, mirroring the `#meta-location-picker` markup in `site/admin/index.html`: `#bulk-location-picker`, `#bulk-location-search` (placeholder `"Search city or place…"`), `#bulk-location-search-btn` (`"🔍"`, title `"Search place"`), `#bulk-location-results`, `#bulk-location-attribution` (`"Search © OpenStreetMap contributors"`), `#bulk-lat` (`type="number" step="any" min="-90" max="90"`, `aria-label="Latitude"`), `#bulk-lng` (`type="number" step="any" min="-180" max="180"`, `aria-label="Longitude"`), `#bulk-location-map-btn` (`"📍"`, title `"Pick on map"`), `#bulk-location-map`, `#bulk-location-recent` (chips `.recent-loc-chip`, label `"Recent:"`).
- Form error banner: `#bulk-location-error`, classes `admin-banner admin-banner-error`, `role="alert"`, hidden and `""` until a validation failure; hidden and emptied whenever the dialog closes.
- Form buttons: `#bulk-location-cancel` `type="button"` `"Cancel"`; `#bulk-location-save` `type="submit"` `"Set location"`.
- Validation message, the only one the bulk form shows, for a lone, blank, unparsable, partially typed (`badInput`) or out-of-range coordinate (`D7`): `"Enter both latitude and longitude (lat -90..90, lng -180..180)"`. The editor's `"Enter both latitude and longitude, or clear both"` is not used.
- Valid pair: both fields non-blank, neither input `validity.badInput`, and `parseCoordinatePair(lat, lng)` (`site/admin/ig-archive.js`) returns `{ ok: true, value: [lat, lng] }` with `value` not `null`; lat in `[-90, 90]`, lng in `[-180, 180]`, bounds inclusive.
- Write: `PUT /api/admin/photos/<id>` with `Authorization: Bearer <id_token>` (`fetchAuthed`), body exactly `{"latitude": <number>, "longitude": <number>}`, the numbers from `parseCoordinatePair` (`"46.624200"` is sent as `46.6242`).
- "Already at that pair": the photo's `latitude === lat && longitude === lng` (number equality); such photos get no `PUT` and are not counted in `m`.
- Failure banner in `#dashboard-error`: `"Failed to update location: <message> (<k> of <m> photos updated)"`, `<message>` = `errorText(err)` (`site/admin/feedback.js`).
- Session expiry text (existing, `SESSION_EXPIRED` in `site/admin/feedback.js`): `"Session expired. Please sign in again."`
- Shortcuts suppressed while the dialog is open (existing set, `site/admin/admin.js` keydown handler): `u`, `n`, `r`, `?`.
- Recents: key `oc.recent-locations`, entry `{"name": <string>, "lat": <number>, "lng": <number>}`, cap `RECENT_MAX = 10`, de-duplicated on coordinates rounded to 5 decimals, blank-name fallback label `"${lat.toFixed(4)}, ${lng.toFixed(4)}"` (all existing, `site/admin/recent-locations.js`).

## Constraints

- Frontend only, in `site/admin/` and its tests. No change to `lambda/api/handler.py`, `terraform/` or `scripts/dev-server.py`: the API already sets both coordinates from a valid pair and leaves every other attribute alone (`E1`, `E3`), and the dev server stores `latitude`/`longitude` as sent (`scripts/dev-server.py`, PUT photo branch).
- One `PUT` per photo, sequential, through a runner with `setCollection`'s shape in `site/admin/tag-paint.js`: skip photos already at the target, stop at the first failure, and report how many succeeded and how many it set out to write (`m` for `R6`).
- The run is a tag-bar job like stamping, collection "Add" and "Approve AI tags", so the existing job rules apply unchanged and observably: `#tag-bar` is `busy` for the whole run and ignores clicks; a sign-out or session expiry mid-run drops its follow-ups; each written pair lands on the reloaded photo of the same id; and a dashboard read that started before a write is read again (`R5`). The fields copied onto a reloaded photo are `latitude` and `longitude`.
- The form reuses `createLocationPicker` (`site/admin/location-picker.js`) as a third instance wired to the form's own elements; `location-picker.js`, `location-map.js`, `place-search.js` and `recent-locations.js` stay unchanged unless recording recents after the form closes needs a change (`E2`). Observable results the builder must keep, each following from reading the code at `2319223`: clicking inside `#bulk-location-picker` keeps `#bulk-location-results` and clicking elsewhere in the form clears it (`createLocationPicker` defaults `pickerSelector` to `"#meta-location-picker"` and clears results on any click outside it, so the instance needs `pickerSelector: "#bulk-location-picker"`); every opening shows the current `oc.recent-locations` chips, including ones recorded by the editor or upload form since the last opening (each instance renders its chips in its own `open()`, from storage); closing the dialog destroys its Leaflet map, so the next opening shows the map hidden and a fresh map when expanded (`reset()` calls `miniMap.destroy()` and hides the map). All picker state lives in per-instance closures, so a third instance shares only `localStorage` and the global `L` with the other two. `E5` is a single unreplayed Chrome observation consistent with this reading, not proof of it.
- Recents are recorded after the dialog has closed and the run has written, so the name and pair are captured at submit: the picker's own `recordSave` records nothing once the picker has been reset on close (`E2`).
- Validation reuses `parseCoordinatePair` from `site/admin/ig-archive.js` and the `badInput` check that `saveMeta` applies on `main`; it differs from the editor only in refusing the blank pair (`D1`), in disabling native form validation (`D6`) and in its one message (`D7`).
- A `401` goes through the existing session-expiry path (tokens cleared, signed-out view, `"Session expired. Please sign in again."` in `#dashboard-error`); other errors use `#dashboard-error` as the other bar actions do (`docs/specs/admin-ux-polish.md` `D15`), with the counts added.
- No `window.alert()` anywhere in the new path (`docs/specs/admin-ux-polish.md` Wrong-if).
- Admin UI text: no new emoji beyond the picker's existing `"🔍"` and `"📍"`.

## Non-goals

- A bulk "clear location" (removing coordinates from many photos at once) (`D1`).
- Bulk description, bulk date (`takenAt`), or a server-side batch endpoint (outside the delegated scope).
- Any change to the photo editor's or the upload form's location behavior, including the editor's pair check on `main` (`D5` of `docs/specs/admin-location-picker.md`).
- Showing a photo's location on `#photos-grid` cards, or a "has location" filter.
- Reverse geocoding of map clicks (`R6` of `docs/specs/admin-location-picker.md`, still deferred).
- Prefilling the form from the selected photos' existing locations.
- Cancelling a run once it has started.
- A confirmation message after a fully successful run (`D4`).
- Unspecified: what happens when the selection shrinks (a reload prunes it) between opening the form and submitting; the title may show the old count, and any behavior that writes only to photos selected at submit is acceptable.
- Unspecified: a submit with 0 photos still selected; sending no `PUT` is required, whether the form closes or shows a message is not tested.
- Unspecified: a submit while `#tag-bar` is `busy` (not reachable while the dialog covers the page); any behavior that starts no second concurrent job is acceptable.
- Unspecified: whether the form closes or stays open when the session expires while it is open.
- Unspecified: the banner text when `errorText(err)` is empty.
- Unspecified: where focus lands after a valid submit (the bar re-renders, so the opener may be gone); any target is acceptable.
- Unspecified: where focus lands on cancel when the bar re-rendered `[data-action="set-location"]` while the form was open.
- Unspecified: a photo deleted (or inside its undo window) after the run started; its `PUT` may fail and stop the run as `R6` describes.

## Assumptions

- A1: One `PUT` per photo, sent one after another, finishes fast enough for the bulk sizes the owner uses (the owner waits for the run; no batch endpoint). If wrong: a 100-photo run takes a minute or more and the owner abandons it, which `Wrong if` catches; the fix is a batch endpoint, which is outside this scope. Find out: time a 20-photo run against the deployed API in DevTools (first `PUT` start to last `PUT` end) before release; at 300 ms each it is about 6 s, and over 30 s means wrong; follow-up: the owner times a 20-photo run in DevTools after release, as written here. Status: accepted in autonomous mode: reversible, the owner waits on a visible busy bar, a batch endpoint is explicitly out of scope
- A2: A third `createLocationPicker` instance (and a second Leaflet map that may be open on the page while the editor's map was created earlier) works independently of the other two: no shared module state, no cross-talk in results, map or recents rendering. If wrong: picking in one picker moves another's fields or map, or the map renders blank in the form. Find out: the pre-PR real-browser probe of `D8` (outside the repository, Chrome headless via playwright-core on `python3 scripts/dev-server.py <free port>` serving `site/` from the branch (no build step)) opens the editor's map, picks a point and cancels, then opens the real bulk form's map and picks a point, and checks that the bulk lat/lng changed, the editor's did not, and the bulk map has a nonzero size with tiles and panes; the line's gated tests are fake-DOM only and do not check this; still not run: Nominatim search in the third instance, Safari and Firefox (`E2`, `E5`, `D8`). Status: accepted in autonomous mode: bounded and reversible — E5 supports it in one browser and the four modules hold no shared mutable state by code reading; follow-up: the build orchestrator runs the `D8` probe after the review panel passes and before the PR is opened; a failure keeps the PR closed and reopens the line
- A7: The user-visible strings and ids in Interfaces other than the validation message (`"Set location (N)"`, `"Set location for N photos"`, `"Set location"`, the failure banner, `bulk-*` ids, initial focus on `#bulk-location-search`) follow the bar's and the picker's existing wording, id scheme and modal focus convention. If wrong: a label reads oddly next to the bar's other actions; a cheap text change. Find out: owner review of the PR screenshots. Status: accepted in autonomous mode: follows the bar's and the picker's existing wording and id scheme; a text change is cheap
- A4: Photos already at exactly the submitted pair are skipped and not counted, mirroring `setCollection`'s skip of photos already in the collection. If wrong: the failure banner's `m` looks smaller than the selection, which could confuse. Find out: R6's second Example, read by the owner at review. Status: accepted in autonomous mode: mirrors `setCollection`'s skip
- A5: The runner adopts the pair it sent rather than the `PUT` response's `latitude`/`longitude`, as `setCollection` adopts the `collectionId` it sent. `E1` shows the server echoes the same numbers for in-range input. If wrong: the client shows a pair the server stored differently until the next reload. Find out: `E1`. Status: accepted in autonomous mode: `E1` shows the server echoes the pair
- A6: No catalog refresh follows a location run, because no tag count, collection or tag list depends on coordinates, and the next full reload re-reads the photos. If wrong: some admin view shows stale location data until the next poll. Find out: `grep -n latitude site/admin/admin.js` (at `2319223` only the upload form, the editor, the Instagram import and the archive preview read it). Status: accepted in autonomous mode: no view depends on coordinates beyond the editor, upload and archive views
- A8: Writes go in grid data order (the selection is read by filtering the loaded `photos` array, `site/admin/photo-selection.js`), as every other bar action does. If wrong: nothing user-visible except which photos are written before a failure. Find out: R4's first Example. Status: accepted in autonomous mode: same order as the other bar actions
- A9: The form opens with empty coordinates every time, so the pair is always one the admin chose in this session. If wrong: the owner wants the shared location of the selection prefilled to adjust it. Find out: owner review. Status: accepted in autonomous mode: safest, never writes a pair the admin did not choose

## Decisions

- D1: Bulk "clear location" is not included; a blank pair is refused with the bulk validation message (`D7`). Chosen: exclude, because the delegated scope sets "default no", clearing many locations at once is destructive and has no undo, and a blank pair that silently clears would be the exact failure the owner's note warns about. Rejected: a separate "Clear location" action with confirmation, because it adds a destructive path the Problem does not ask for. Decided by: design orchestrator (autonomous), per the delegated scope's default. Undo: cheap (accept the blank pair and send `null` for both, plus a confirmation).
- D2: Bulk location editing from `#tag-bar` moves out of Non-goals into this spec. Chosen: build it, reversing the "bulk GPS editing from `#tag-bar`" Non-goal of `docs/specs/admin-batch-tagging.md`. Rejected: keeping it a Non-goal. Decided by: fok666@gmail.com (owner), 2026-12-19. Undo: cheap (remove the button and the form).
- D3: The bulk location form is a modal dialog built on the shared admin modal lifecycle (`site/admin/modal.js`), like `#meta-modal` (was `Q1`). Chosen: modal, because the picker's element bindings need markup that the bar's re-render does not replace, the shared lifecycle already gives Escape, cancel and focus return, the page behind is covered so no other bar job starts while a place is being chosen, and it is the cheaper option to undo (moving the markup into a panel later touches no runner code). Rejected: an inline panel below `#tag-bar`, because it keeps the grid clickable mid-choice and needs its own close and focus handling. Not relied on: `E5` (an unreplayed single-browser observation); the third instance's independence rests on the code reading recorded in Constraints. Decided by: design orchestrator (autonomous), within delegated scope. Undo: cheap (move the markup into a panel and drop the modal wiring).
- D4: A fully successful run shows no confirmation (was `Q2`). Chosen: none, because the collection "Add" action shows none either and the bar leaving `busy` ends the run visibly; no new string. Rejected: a status line such as `"Location set on 3 photos"` in a polite live region, kept as the cheap follow-up (`R11`). Decided by: design orchestrator (autonomous), within delegated scope. Undo: cheap (add the status line).
- D5: The form closes at a valid submit and the run continues behind the `busy` `#tag-bar`, with a failure reported in `#dashboard-error` (was `A3`). Chosen: close and run on the bar, because every bar job shares one busy and banner model and the bar's banner is where partial failure is already reported for stamping, collection "Add" and "Approve AI tags". Rejected: keep the dialog open and busy until the run ends, as `#meta-modal` does for its single save, because it would need a second banner location for partial failure and a dialog-level job model alongside the bar's. Decided by: design orchestrator (autonomous), within delegated scope. Undo: cheap (keep the dialog open with the save button busy until the run resolves; the runner is unchanged).
- D6: The form is `<form id="bulk-location-form" novalidate>` with `#bulk-location-save` as `type="submit"`, so Enter in a coordinate field submits, and validation is entirely the custom check (`parseCoordinatePair` plus `badInput`, blank pair refused), so the custom message always shows. Chosen: `novalidate` and custom check, because with native validation an out-of-range or partial value (`min`/`max`, `badInput`) shows the browser's bubble and blocks the `submit` event before the custom message can appear (`A8`/`A12` of `docs/specs/admin-location-picker.md` record that blocking in Chrome, Firefox and WebKit). Rejected: native validation as in `#meta-form`, because `R3` then shows a browser bubble for `"95"` or `"-"` instead of the message, differently per browser; rejected: a `type="button"` save with a click handler, because Enter in a coordinate field would then do nothing. Decided by: design orchestrator (autonomous), within delegated scope. Undo: cheap (drop `novalidate`; the custom check stays as a second line).
- D7: The bulk form shows one message for every refused input (lone, blank, unparsable, `badInput`, out of range): "Enter both latitude and longitude (lat -90..90, lng -180..180)". Chosen: one message, because it names both fields and the ranges, so it fits every refusal, and offers no clear the bulk form would refuse. Rejected: reusing the editor's `"Enter both latitude and longitude, or clear both"`, because "or clear both" invites a clear that `D1` refuses; rejected: two messages (the editor's plus a blank-pair message), because they read as contradictory side by side. Decided by: design orchestrator (autonomous), within delegated scope. Undo: cheap (change one string constant and the `R3`/`R8` example texts).
- D8: The real-browser check for `A2` (and `R3`'s "no browser validation bubble") is a throwaway probe the build orchestrator runs outside the repository before the PR is opened, not a gated test of the line. Chosen: the line's gated checks stay fake-DOM tests (`node --test`), with no browser runner or dependency added to the repository; after the line's review panel passes and before the PR is opened, the build orchestrator runs a probe outside the repository (playwright-core driving the installed Google Chrome headless, as `E5` did) against `python3 scripts/dev-server.py <free port>` serving `site/` from the branch (no build step): open the editor's map, pick a point, cancel; open the real bulk form's map, pick a point; check that `#bulk-lat`/`#bulk-lng` changed, `#meta-lat`/`#meta-lng` did not, and `#bulk-location-map` has a nonzero size, Leaflet panes and at least one `img.leaflet-tile` element (tile loading needs network and is not required); type `"95"` in `#bulk-lat` and submit, and check that `#bulk-location-error` shows the custom message and no native validation bubble blocks the submit. The probe script, the Chrome and playwright-core versions and the exit status are recorded in the PR description; if the probe fails, the PR is not opened and the line reopens. Rejected: adding a browser runner to the repository, because it is a new dependency outside the delegated scope (the repository has no `package.json` and no Playwright); rejected: deferring the check to post-merge only, because `A2` is the riskiest assumption and a post-merge check would let a broken map ship. Decided by: design orchestrator (autonomous), within delegated scope, after the plan gate stopped the line as spec-ambiguous on this check. Undo: cheap (the probe lives outside the repository; moving it into a repository test later needs only a browser runner).

## Evidence

- E1: Experiment for the no-backend-change constraint, `A5` and `D1`. Revision: `58e562f` (branch `feat/admin-bulk-location` before its rebase). Still applies at `2319223` (`origin/main`, the rebased `HEAD`): `git diff --stat 58e562f 2319223 -- lambda scripts` is empty.
  Falsifier: a lat/lng-only `PUT` touches another attribute, rejects a valid pair, or does not remove both coordinates for a lone or out-of-range one.
  Setup and replay: Python 3.15.3; probe reuses the boto3 stubs and `FakeTable` of `tests/test_api_admin.py`. Saved outside the repo as `probe_put_pair.py` and run as `python3 -I probe_put_pair.py <repo>`:
  ```python
  import json, os, sys
  REPO = sys.argv[1]
  sys.path.insert(0, os.path.join(REPO, "tests"))
  import test_api_admin as t
  h = t.handler
  PID = "a" * 64
  def put(body, extra=None):
      item = {"pk": "PHOTO", "sk": PID, "categories": {"nature"}, "description": "Pine", "collectionId": "c1"}
      item.update(extra or {})
      h._ddb = t.FakeTable(item)
      r = h._route("PUT", f"/api/admin/photos/{PID}", body, t.CLAIMS)
      b = json.loads(r["body"])
      print(r["statusCode"], {k: b.get(k) for k in ("latitude", "longitude", "categories", "description", "collectionId")})
  put({"latitude": 46.5197, "longitude": 7.9597})
  put({"latitude": 46.5197, "longitude": 7.9597}, {"latitude": 1, "longitude": 2})
  put({"latitude": 46.5197}, {"latitude": 1, "longitude": 2})
  put({"latitude": -90, "longitude": 180})
  put({"latitude": 10, "longitude": 181}, {"latitude": 1, "longitude": 2})
  ```
  Observed: exit 0;
  ```text
  200 {'latitude': 46.5197, 'longitude': 7.9597, 'categories': ['nature'], 'description': 'Pine', 'collectionId': 'c1'}
  200 {'latitude': 46.5197, 'longitude': 7.9597, 'categories': ['nature'], 'description': 'Pine', 'collectionId': 'c1'}
  200 {'latitude': None, 'longitude': None, 'categories': ['nature'], 'description': 'Pine', 'collectionId': 'c1'}
  200 {'latitude': -90.0, 'longitude': 180.0, 'categories': ['nature'], 'description': 'Pine', 'collectionId': 'c1'}
  200 {'latitude': None, 'longitude': None, 'categories': ['nature'], 'description': 'Pine', 'collectionId': 'c1'}
  ```
  Verdict: supports (a valid pair is set and echoed, other attributes are untouched, a lone or out-of-range coordinate removes both). Limitation: `FakeTable` stands in for DynamoDB; the real `update_item` was not called.
- E2: Experiment for `A2` and the recents constraint. Revision: `58e562f`. Still applies at `2319223`: `git diff --stat 58e562f 2319223 -- site/admin/location-picker.js site/admin/location-map.js site/admin/place-search.js site/admin/recent-locations.js` is empty.
  Falsifier: picking in one picker instance changes the other's fields, or `recordSave` after `reset()` still records.
  Setup and replay: Node v26.15.1; probe with fake elements and in-memory storage, saved outside the repo as `probe_picker.mjs` and run as `node probe_picker.mjs <repo>`:
  ```js
  const REPO = process.argv[2];
  const { createLocationPicker } = await import(`${REPO}/site/admin/location-picker.js`);
  class El { constructor(){ this.value=""; this.innerHTML=""; this.hidden=true; this.l={}; }
    addEventListener(t,f){ (this.l[t] ??= []).push(f); }
    fire(t,e){ for (const f of this.l[t] ?? []) f(e); } }
  const store = new Map(); const storage = { getItem:k=>store.get(k) ?? null, setItem:(k,v)=>store.set(k,v) };
  const mk = () => ({ modal:new El(), search:new El(), searchBtn:new El(), results:new El(), lat:new El(), lng:new El(), mapBtn:new El(), map:new El(), recent:new El() });
  const esc = (s) => String(s);
  const a = mk(), b = mk();
  const pa = createLocationPicker({ els:a, esc, storage, search:{ fetchFn: async()=>({ok:false}) } });
  const pb = createLocationPicker({ els:b, esc, storage, search:{ fetchFn: async()=>({ok:false}) } });
  pa.open(); pb.open();
  const ctl = (d) => ({ target: { closest: () => ({ dataset: d }) } });
  b.recent.fire("click", ctl({ name:"Grindelwald", lat:"46.6242", lng:"8.0414" }));
  console.log("b:", b.lat.value, b.lng.value, b.search.value, "| a:", JSON.stringify(a.lat.value), JSON.stringify(a.search.value));
  pb.reset();
  pb.recordSave("46.624200", "8.041400");
  console.log("after reset+recordSave:", store.get("oc.recent-locations") ?? null);
  b.recent.fire("click", ctl({ name:"Grindelwald", lat:"46.6242", lng:"8.0414" }));
  pb.recordSave(b.lat.value, b.lng.value);
  console.log("before reset recordSave:", store.get("oc.recent-locations"));
  ```
  Observed: exit 0;
  ```text
  b: 46.624200 8.041400 Grindelwald | a: "" ""
  after reset+recordSave: null
  before reset recordSave: [{"name":"Grindelwald","lat":46.6242,"lng":8.0414}]
  ```
  Verdict: supports separate instance state; supports the constraint that `recordSave` after `reset()` records nothing. Limitation: no real DOM and no Leaflet; two live maps on one page were not tried here (see `E5`).
- E3: Documentation for the no-backend-change constraint.
  Source: `lambda/api/handler.py`, `_update_photo`, lines 658–668 at `2319223` (unchanged since `58e562f`).
  Quote: "if lat is not None and lng is not None and -90.0 <= lat <= 90.0: sets.append(\"latitude = :lat\") ... else: removes.append(\"latitude\") removes.append(\"longitude\")".
  Applies because: the server writes both coordinates only for a valid pair and removes both otherwise, so the client must always send a validated pair and needs no new endpoint.
- E4: Documentation for the validation constraint.
  Source: `site/admin/ig-archive.js`, `parseCoordinatePair`, lines 23–31 at `2319223`; `site/admin/admin.js`, `saveMeta`, at `2319223`.
  Quote: "if (!lat && !lng) return { ok: true, value: null }; if (!DECIMAL_RE.test(lat) || !DECIMAL_RE.test(lng)) return { ok: false, message: COORD_MESSAGE };" and, in `saveMeta`, "if (badInput || !parseCoordinatePair(lat, lng).ok) { showBanner($(\"meta-error\"), \"Enter both latitude and longitude, or clear both\");".
  Applies because: the helper accepts the blank pair as "no location", so the bulk form must additionally refuse `value: null` (`D1`); the editor on `main` shows its own banner string, not the helper's `COORD_MESSAGE` (which ends "or leave both blank."), and the bulk form uses neither: it shows its own message (`D7`), because the editor's "or clear both" invites a clear the bulk form refuses.
- E5: Experiment for `A2` and `D3`. Revision: `58e562f`; the four picker modules are unchanged at `2319223` (see `E2`).
  Falsifier: a third picker instance shares module state with the others, renders a blank map, or its clicks, recents or reset change the editor's or upload form's fields, markers or map.
  Setup and replay: Chrome headless via playwright-core against `python3 scripts/dev-server.py 8000`. Read `site/admin/location-picker.js`, `location-map.js`, `place-search.js`, `recent-locations.js` for module-level mutable state. In the page: open the editor's map, click it, cancel the editor; inject a third picker with `bulk-*` ids (`pickerSelector: "#bulk-location-picker"`) and open its map; click it; with the bulk map alive and hidden, reopen the editor and click the upload map; call bulk `recordSave`; call bulk `reset()`.
  Observed: no module-level mutable state in the four modules; all state is in per-instance closures; the only shared resources are `localStorage["oc.recent-locations"]` and global `L`. Bulk map rendered 542x240, 7 panes, 8/8 OSM tiles loaded; its click set bulk lat/lng only; editor and upload fields and markers unchanged; with the bulk map alive and hidden, editor reopen and upload clicks did not affect bulk; bulk `recordSave` updated bulk recents only (the others re-render on `open()`); bulk `reset()` destroyed only the bulk map. Not run: the real form (not built yet), Nominatim search in the third instance, Safari and Firefox.
  Verdict: supports, in one browser. Limitation: not replayable as recorded: the steps above are prose only, the probe script was not kept, and no Playwright or Chrome version or exit status was captured; it ran in Chrome headless only. `A2` therefore stays an accepted risk, not `checked`, with the pre-PR real-browser probe of `D8` as follow-up. Build hand-offs: give the instance its own picker selector; refresh the recents on every opening; destroy the map on close.

## Deferred

- R9: Bulk "clear location" with a confirmation step. Deferred: excluded by `D1`; revisit if the owner asks.
- R10: Showing which selected photos already have a location (count or badge) in the form. Deferred: not needed to show the Problem solved.
- R11: A short status line after a fully successful run, e.g. `"Location set on 3 photos"`. Deferred: `D4`; add if the owner finds the silent finish unclear.

## Open questions

- none
