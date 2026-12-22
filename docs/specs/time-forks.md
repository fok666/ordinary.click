# Time forks: "around that day / week / month"

Status: shipped on `main`; decisions D1–D7 were implemented as specified.

## Problem

The gallery can walk from a photo to its neighbours in space (`#/near/<lat>,<lng>,<km>`, the lightbox's "nearby" link and the radius chips). It has no way to walk to its neighbours in time. Since photos carry a capture time (`takenAt`, from EXIF or the Instagram import), a visitor should be able to open a photo and see what else was taken around the same day, week or month.

## Decisions

- D1 Route shape: `#/when/<YYYY-MM-DD>,<day|week|month>`. The date is the anchor photo's calendar date (`takenAt` without its time), so the URL is shareable and needs no photo id.
- D2 Window: calendar days centred on the anchor date, inclusive. `day` is that date only. `week` is 3 days either side (7 days). `month` is 15 days either side (31 days). Windows are compared as wall-time strings (`YYYY-MM-DDTHH:MM`), so no timezone applies. Windows cross month and year ends.
- D3 Minimum set: a fork is offered only when its window holds at least 3 dated photos, the anchor included. A unit whose window has the same count as the next smaller offered unit is the same set and is dropped.
- D4 Ordering: the `#/when/` page lists photos by `takenAt`, oldest first (`sortPhotos(..., "date-asc")`), not by distance.
- D5 Lightbox: one row, "🗓 around that day (n) · that week (n) · that month (n)", under the existing 📍 row. It shows only forks that pass D3, and nothing when a photo has no `takenAt` or no fork passes. Counts come from the full photo list (`getPhotos()`), so the row fills in after the lightbox opens.
- D6 Photos without a valid `takenAt` never count and never appear in a window. Their upload time is not a substitute, because most photos were uploaded in bulk on a few days.
- D5a Route home (`#/`): each window is a Route step `d:<YYYY-MM-DD>,<day|week|month>` (`site/route-data.js`), offered under "Drill into" in the desktop panel and the phone sheet, and opening a lane like a tag or place does. Day and week follow D2; on Route the month is the photo's calendar month, keyed by its first day (`d:2026-11-01,month`), so every photo of the month forks into the same lane. D3 and D6 apply; a window that is the same set as an already offered one is dropped (the month is not nested in the week, so it is compared with both). Labels in "Drill into": "around that day", "around that week", "More from November 2026". The opened lane and its dividers carry the date: "November 30, 2026", "Week of November 30, 2026", "November 2026". Order: after the place forks, before collections, day → week → month. A time window never merges with another fork as a near-duplicate: windows nest by design, and a one-day album keeps its own collection fork. Time steps are not offered in "Start from" or the map's tip row (one per dated photo would crowd out tags). Lane hash example: `#/r/d%3A2026-11-30%2Cweek~<photoId>?at=<photoId>`.
- D7 Client-only: no API change, no feature flag, no new data. Counts are computed from `/api/photos` in the browser.

## Requirements

- T1: `parseWhenRoute` accepts only a real calendar date and one of `day`, `week`, `month`; anything else falls through to the home route.
- T2: `windowAround(date, unit)` returns inclusive `from` and `to` wall-time bounds per D2, including month and year crossings and leap days.
- T3: `photosInWindow` returns only photos whose valid `takenAt` lies in the window, oldest first. Photos without a valid `takenAt` are never returned.
- T4: `timeForks(photos, date)` returns the forks that pass D3, with counts, in day, week, month order.
- T5: The lightbox shows the D5 row for a photo with a valid `takenAt` and hides it otherwise.
- T6: The `#/when/` page shows the window's photos oldest first, a chip for the current unit and each other offered unit with its count, and an empty message when the window holds no dated photo.

## Interfaces

- `site/time-forks.js` (pure): `TIME_UNITS`, `TIME_FORK_MIN`, `isCalendarDate`, `parseWhenRoute`, `whenHref`, `shiftDate`, `windowAround`, `photosInWindow`, `timeForks`, `formatDay`.
- `site/app.js`: `route()` matches `/when/…`; `renderWhen(date, unit)`; `fillLightboxWhen(item)`. All user text goes through `esc()`.
- Route hash: `#/when/2026-12-16,week`.

## Tests

`tests/test_route_time.js` (Route steps: parity with `timeForks`/`photosInWindow`, labels, forks, lane hash, exclusions). `tests/test_site.js`, "Time Forks" block: route parsing and invalid dates, window bounds, month and year boundaries, leap days, inclusive edges, photos without `takenAt`, minimum size, duplicate-set removal, anchor without a date.

## Deferred

- Entry points beyond the lightbox and Route's "Drill into" (a "when" link from the map popup or from tag pages).
- A server-side query for large libraries; the client list is a few thousand rows at most.
- Time-of-day windows, or windows other than day, week and month.
- Using the Instagram `postCount` or upload days as a stand-in for capture time.
