# Admin editor: save GPS as a pair

Audit item 4. Client-only fix. Server unchanged.

## Problem (verified)

- `site/admin/admin.js:714-725` (`saveMeta`) sends `latitude: lat ? parseFloat(lat) : null` and `longitude: lng ? parseFloat(lng) : null` independently. Filling only one field sends one number and `null` for the other. No pairing check.
- `lambda/api/handler.py:656-668` (`_update_photo`): if `_safe_coordinate` yields `None` for either value, or latitude is out of `[-90, 90]`, the handler runs `REMOVE latitude, longitude`. A lone coordinate therefore erases the photo's stored location.
- The current test `tests/test_admin_dashboard.js:3036-3056` ("admin-location-modal #11") asserts the bug: `body.longitude === null` after typing only a latitude. It must change.
- Facts check: all audit claims hold. Line numbers are close. `docs/specs/admin-location-picker.md` cites stale lines (admin.js 175-176, handler 634-645); fixed only in the bullet this change touches.
- Upload form already pairs GPS (`readUploadGps`, `admin.js:615-624`, alert). The editor does not.

## Decisions

- Reuse `validCoords(lat, lng)` from `site/admin/location-map.js:9-15`. It is already exported and tested (`tests/test_admin_location_map.js:176`). Returns `null` for blank, non-finite or out-of-range input. Add a new import line to `admin.js`: `import { validCoords } from "./location-map.js";`.
- Both blank: keep sending `null, null` (clears location, as today).
- Error: existing `showBanner($("meta-error"), ...)` with text `Enter both latitude and longitude, or clear both`. The banner is already cleared at the top of `saveMeta`. Not an `alert`, matching other editor errors.
- Check runs before `runBusy`, so the PUT is never sent and Save stays enabled. `locationPicker.recordSave` is not reached (no recent entry on error).
- Do not reuse `readUploadGps`: it reads upload DOM ids and returns the `[]`/`null` shape. Refactoring it for one caller is not worth it.
- Native constraints already block out-of-range and `badInput` (spec A8/A12). The JS check is the backstop and covers the one-blank case, which native validation allows.
- Spec `docs/specs/admin-location-picker.md` Example at line 49 and the payload bullet at line 71 describe this behaviour. Both are amended in the docs commit.

## Steps (test first)

1. Red test: edit `tests/test_admin_dashboard.js` #11 (line 3036). Given latitude `47.37`, longitude blank. Assert after submit: `photoPuts().length === 0`, `el("meta-error").hidden === false`, `el("meta-error").innerHTML === "Enter both latitude and longitude, or clear both"`, `el("meta-modal").hidden === false`, recents key null. Run `node --test tests/test_admin_dashboard.js`. Expect failure (a PUT is sent).
2. Red tests, same file, new cases: (a) longitude only; (b) latitude `95` with longitude `0` (out of range, bypasses native validation in the harness); (c) both valid is unchanged (existing #8/#9 keep passing). Expect (a) and (b) to fail.
3. Green: in `site/admin/admin.js` `saveMeta`, after reading `lat` and `lng`:
   `const blank = lat.trim() === "" && lng.trim() === "";`
   `if (!blank && !validCoords(lat, lng)) { showBanner($("meta-error"), "Enter both latitude and longitude, or clear both"); return; }`
   Leave the payload expressions unchanged. Add the import.
4. Run `node --test tests/test_admin_dashboard.js tests/test_admin_location_map.js tests/test_admin_location_picker.js tests/test_admin_e2e.js`, then `./test.sh`. All green.
5. Docs: spec lines 49 and 71 (already edited in this commit).
6. Implementation (steps 1-4) is for the implementer; this planning commit contains docs only.

## Edge cases

- Lat `0`, lng blank: one filled, so banner (not treated as blank).
- Lat and lng both whitespace: `trim()` makes them blank, so `null, null` (cannot happen from `type=number`, but safe).
- Error then fix: next submit clears the banner first (`clearBanner` at the top of `saveMeta`).
- Tags committed by `commitTagInput` before the check remain as chips. Harmless: nothing saved.
- `lat` set to `"0x10"`: `Number` gives 16 and `validCoords` accepts it. Native `type=number` already rejects it. Not handled.
- Map click or recent chip fills both fields, so those paths are never half-filled.

## Out of scope

- Server `_update_photo` still erases both coordinates on a lone or invalid value. Hardening it (keep old values, or 400) is a server change; not this item.
- Unifying the upload and editor pair checks.
- Stale line references in other specs (`admin-segregation.md` line 75 etc.).
- `ig-archive.js` has a similar coordinate pair message; not touched.
