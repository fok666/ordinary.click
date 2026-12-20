# Instagram Archive Import in `/admin/`

Status: shipped in #56 (`199df59`). Accepted by the owner on 2026-12-15: imports of the real exports work, so slice 7's manual acceptance is done. The slice 2 gate count (media ids of `posts.html` missing from `posts_N` and `archived_posts`) was not recorded; the `posts.html` fill-gaps parser stays in. Remaining items under Not building and Open questions are intentional and not tracked as to-dos.
Slice: Admin can create an Instagram "archive", upload one or more Instagram export zips straight to S3, index the posts server-side, browse them with state (new, imported, skipped, removed), import selected posts into the gallery with tags, collection and geolocation, and keep curating: skip, unskip, re-import, and delete the whole archive. The main upload flow is unchanged.
Wrong if: after deploy, importing the owner's four real exports (about 4.5 GB, 3.4k post media refs in part 1 alone) needs any step outside `/admin/`; or a post imported through this feature appears again as a second PHOTO after a second export of the same post is added to any archive (target: 0 duplicates, dedup by Instagram media id; the one documented exception is D15, photos made by the old local hack); or any DM, like, saved, ad, story, reel or profile file is read, listed, previewed or stored (check: the fake store read log in tests, see Tests); or re-indexing or re-importing overwrites a description, collection, coordinate or scalar field the owner set in the gallery; or a transient S3 error during indexing replaces a good index with a partial one.

Ids (R, A, D, Q, S) are stable across revisions and never reused.

## Problem

Today the owner has a local hack (`server.py` plus an injected `ig-upload.js`) that pushes images from an extracted Instagram HTML export through the presigned upload. It needs a local server, one file at a time, and a prompt per post for tags. The owner wants this as an admin feature: download zips from Instagram, drop them into admin, then browse and import posts with their caption (hashtags become tags), date and location, and keep adding more exports over time.

Facts that shape the design (measured on the owner's exports):

- Exports are HTML format with entries STORED (method 0). Deflate (method 8) must still work.
- A split export is two zips sharing a date prefix. Part 1 holds `your_instagram_activity/media/posts_1.html` with 3434 media refs, of which 1486 resolve inside part 1. Part 2 holds only media, so 1948 refs resolve only across zips. Resolution must span all zips of one archive.
- Media ids are stable across exports (2025 vs 2026-04 share 29, 2026-04 vs 2026-07 share 30). Image bytes differ (.jpg vs .webp), so SHA-256 photo ids do not dedupe across exports. The Instagram media id is the dedup key.
- The 2026-07 export also has `your_instagram_activity/media/posts.html` (nested tables, Caption, Creation time, Latitude, Longitude, Place). It duplicates most of `posts_1.html`. Whether it adds any media id that `posts_N` lacks is unverified (see Slice 2).
- Privacy: `messages/inbox/...` (DM photos), likes, saved, ads and reels/stories sit beside the posts. They are never read.
- The local hack created PHOTO items with no `igMediaId` and no ledger row. Those are handled by D15.

## Decisions

Numbered so that R-references (D5 to D9) resolve.

- D1 Archive = one user-created container of zips. The user adds every zip of one export (or several exports) to an archive. No automatic grouping by filename.
- D2 Zip bytes go to S3 with one presigned POST per zip, with an exact-size `content-length-range` condition. The presigned POST expiry is 604800 seconds (7 days, the SigV4 maximum). Assumption: a 2.5 GB zip on a slow uplink can take hours, and the spec does not depend on whether S3 enforces the policy expiry only at request start. The longer expiry is accepted; the key is random per zip, bound to one archive, and the size is fixed. The browser never sends photo bytes again.
- D3 Indexing and import run server-side in the API Lambda, reading zips with S3 range GETs through stdlib `zipfile` and `RangeReader` (below). No JS zip parser.
- D4 The post index is a JSON document in S3, not DynamoDB (items are capped at 400 KB). The index document has no timestamp, so the same zips always give the same bytes. `indexedAt` lives on the archive item.
- D5 Allowlist of HTML entries and media entries (see Parser rules, Allowlist). Nothing else is opened.
- D6 Merge, dedup and split resolution (see Parser rules). First occurrence wins for the media id, except that an unavailable first occurrence takes the media locator of a later available one. Resolution spans all zips of the archive.
- D7 Input validation table (see Validation table). Every route input is checked server-side.
- D8 Import and state rules (see Import and state rules).
- D9 PHOTO writes: scalar fields use `if_not_exists`. Tags are the only merged field and use `ADD`. Nothing else on an existing PHOTO changes.
- D10 Curation state is global per Instagram media id in DynamoDB (`IGMEDIA`). Only decisions are stored. "new" is the absence of an item. "removed" is derived.
- D11 Import writes the existing `PHOTO` item shape and then `originals/<sha256>.<ext>`. The existing processor does display, thumbs, size and GPS. The import path does NOT call `_presign_upload`, because that overwrites `description`, `collectionId` and coordinates on every call.
- D12 Parsing is pure stdlib code in `lambda/api/ig_archive.py`, with no boto3 and no import of `handler.py`. The dev server imports the same module through a `sys.path` insert of `lambda/api` (the directory `lambda` is a keyword-named path, so it is not a package import).
- D13 Concurrency: one DynamoDB item per zip (`IGZIP`), so two concurrent `complete` calls cannot lose each other's zip. The index is written whole and is only written after every recorded zip read cleanly (Index).
- D14 Logging: archive index and import code log counts and ids only. No caption, path, tag or coordinate is logged at any level from these paths. The generic DEBUG event dump in `handler.py` is not called on archive routes (they log a request id and status only).
- D15 Photos created by the old local hack. They were created with no `igMediaId` and no ledger row, so a first archive import of the same post created a second PHOTO (different bytes, different sha), and the browser showed those posts as "new". Backfill: `scripts/link-ig-media.py` (dry run by default, `--apply` writes) links them. It matches each photo's filename with the matching of `scripts/backfill-taken-at.py` (media id, media file name, or that name without the trailing `_<mediaId>`) and links a photo only when the key names exactly one post and no other photo or IGMEDIA row claims that media id. For a linked photo it writes the IGMEDIA row (`state` imported, `photoId`, `archiveId`, `updatedAt`) conditional on no row existing, then sets `igMediaId` on the photo conditional on it being absent. It never changes a ledger row that exists, and it does not set `source` or change `filename`. Evidence (the reason for revisiting the earlier rejection of a filename backfill): the filename match is one-to-one for 1185 photos, with no conflicts across four archives; 30 of 30 sampled matches were pixel-identical to the archive media, so SHA dedup would not catch them. Photos the match cannot resolve (no post, an ambiguous key, or a claimed media id) stay unlinked and keep the duplicate risk; the owner can delete those in the gallery before the first import. Test: tests/test_link_ig_media.py.

## Facts verified against the code (corrections to earlier drafts)

- `site/admin/upload-batch.js` `known` only changes the message and the metadata. `uploadFile` still POSTs the presign and still uploads the bytes. This spec does not reuse `uploadFile` for import.
- The API role's `s3:GetObject` is granted on `${bucket}/*` (`terraform/lambda.tf` statement `ReadImageMetadata`), not on `*`. `s3:ListBucket` is granted on the bucket by `ListImages`.
- The API role's `s3:PutObject` covers only `originals/*` (`PresignUploadOriginals`). Archive writes need a new grant on `archives/*`.
- The API role has `dynamodb:Query` and `dynamodb:BatchGetItem` already (`terraform/lambda.tf`, around line 83).
- The API Lambda timeout is 10 s (`terraform/lambda.tf:117`). It becomes 30 s, the API Gateway HTTP API integration maximum.
- Lambda sync payloads are capped at 6 MB in both directions. Preview responses are capped at 4 MiB raw (base64 adds 33 percent).
- `MAX_UPLOAD_BYTES` is 25 MiB (`handler.py:101`). It is the per-photo limit and applies to import too.
- `PRESIGN_EXPIRES_SECONDS` is 600 (`handler.py:102`). Archive zip presigns do NOT reuse it (D2).
- `zipfile` supports Zip64 natively, so no Zip64 rejection is needed.
- `CONTENT_TYPE_EXT` maps `image/jpeg` to `jpg`, `image/png` to `png`, `image/webp` to `webp`, `image/gif` to `gif`, and `image/avif` to `avif` (`handler.py:92`). Import sniffs JPEG, PNG, WEBP and GIF only.
- `_mark_failed` in `lambda/processor/handler.py` sets `ready=false` and `processingError`. `_mark_ready` does `ADD categories` for AI labels only when `REKOGNITION_AUTO_MERGE` is true (`variables.tf` default false). AI auto-merge applies to imported photos exactly as it does to uploads, because the processor runs on the same ObjectCreated event. With the default, imported photos get no AI tags.
- `scripts/dev-server.py` `_raw_body` reads Content-Length bytes into memory. The archive receiver must not call it.
- `.gitignore` does not yet ignore `.dev-data/`. Slice 3 adds it.

## Requirements

- R1 (Archive lifecycle): `POST /api/admin/archives` creates an archive. Its name is required, trimmed, 1 to 120 characters. Archives list with `GET /api/admin/archives`. Deleting an archive (`DELETE`) requires the exact archive name in the body (D7). It deletes every object under `archives/<archiveId>/` and the archive item and its `IGZIP` items. It never deletes `PHOTO` items, `IGMEDIA` ledger items or `originals/` objects.
- R2 (Zip upload): Each zip uploads straight to S3 with one presigned POST. The browser then calls `complete`, which checks that the object exists and its size equals the declared size before the zip is recorded. A zip is recorded once even if `complete` is retried or called twice in parallel (D13). `POST zips` for a name and size already recorded in the archive returns `{zipId, duplicate: true}` with no upload target, so the bytes are not sent again.
- R3 (Index): `POST /api/admin/archives/<id>/index` rebuilds the post index from all recorded zips. It is idempotent and deterministic for the same zips. If any recorded zip fails to read, or the deadline passes, nothing is written and the previous index stays. Partial indexes are never written.
- R4 (Browse): `GET /api/admin/archives/<id>` returns a page of posts with `state` joined from the ledger, plus counts. Filters: `status` and `q` (caption or hashtag substring, case-insensitive).
- R5 (Preview): `GET /api/admin/archives/<id>/media/<mediaId>` returns the raw image as base64 when the raw size is 4 MiB or less. Larger or unavailable items return a status and no bytes (table below).
- R6 (Import): `POST /api/admin/archives/<id>/import` imports 1 to 10 posts. It skips posts with state `skipped`, returns `already` for posts already imported with a ready photo, and returns `removed` for posts whose photo was deleted unless `force` is true. Import never changes a scalar field that already has a value on an existing PHOTO. Tags are the only merged field (D9).
- R7 (State): `POST /api/admin/archives/<id>/state` sets `skipped` or returns a post to `new`. It refuses changes that would hide or drop an imported post with its photo (see State route rules).
- R8 (Privacy): only zip entries on the allowlist in D5 are read. Nothing else is parsed, decompressed, previewed or stored.
- R9 (Parity): the local dev server runs the same parser, index, import and state logic with a local-directory store and in-memory ledger.
- R10 (Limits): every request body and id is validated server-side (D7). The admin UI never trusts a response field it did not validate.

## Validation table (D7)

Every route input is checked server-side. Failure is 400 `{error}` unless stated.

| Input | Rule |
|---|---|
| `archiveId` (path) | `^[0-9a-f]{32}$`. Not found: 404. |
| `zipId` (path) | `^[0-9a-f]{32}$`, generated server-side with `secrets.token_hex(16)`. Not recorded in this archive: 404. |
| `mediaId` (path or body) | `^[0-9]{6,25}$`. Not in the index: 404 `{error:"unknown post"}`. |
| `mediaIds` (body) | List, 1 to 10 items, each a valid `mediaId`, no duplicates. Otherwise 400. |
| zip `name` | `^[A-Za-z0-9_.-]{1,120}\.zip$` (same as client). |
| zip `size` | Integer, 1 to 5368709120 bytes (5 GiB). Booleans and floats are rejected. |
| zip count per archive | Maximum 50. At the 51st `POST zips`: 409 `{error:"zip limit reached"}`. The cap is checked by a count, so two parallel presigns can exceed it by one; this is accepted for a single-owner admin. Likewise the duplicate check in `complete` (same name and size) is a read then a write: two parallel `complete` calls for two copies of the same file can both be recorded. Resolution is unchanged (the first zip wins); only storage and index time grow. Accepted. |
| archive `name` | Trimmed, 1 to 120 characters. |
| `state` (state route) | Exactly `skipped` or `new`. |
| `status` (query) | Exactly `all`, `new`, `imported`, `skipped`, `removed`, `unavailable`. Default `all`. |
| `q` (query) | Trimmed, at most 100 characters. |
| `offset` (query) | Integer 0 to 100000. |
| `limit` (query) | Integer 1 to 200. Default 200. `201` gives 400. |
| `tags` (body) | List of at most 25 strings. Each goes through `_clean_tags`; invalid names are dropped as today. |
| `collectionId` (body) | `_safe_collection_id`. Unknown collection: 400. |
| `latitude`, `longitude` (body) | Both or neither. One alone is 400. Both must be finite numbers, latitude within ±90 and longitude within ±180. `(0, 0)` is not special in the request. |
| `force` (body) | Boolean `true` or `false`, or absent (false). Other values: 400. |
| `confirm` (DELETE archive body) | Must equal the archive name exactly. Otherwise 400. |

## Interfaces and exact values

### S3 keys (images bucket, private, no CloudFront behavior, no bucket policy grant)

- `archives/<archiveId>/<zipId>.zip`: uploaded zip.
- `archives/<archiveId>/index.json`: post index.
- Not under `originals/`, so the processor notification (`filter_prefix = "originals/"`) never fires for archive writes. A test asserts this.

### DynamoDB (single table `CATALOG_TABLE`)

- `pk="IGARCHIVE"`, `sk=<archiveId>`: `name` (S), `createdAt` (N), `indexedAt` (N, optional), `postCount` (N, optional), `unresolved` (N, optional).
- `pk="IGZIP"`, `sk="<archiveId>#<zipId>"`: `name` (S), `size` (N), `createdAt` (N). Written with `attribute_not_exists(sk)`. Zip order for resolution is `createdAt` ascending, then `sk`.
- `pk="IGMEDIA"`, `sk=<mediaId>`: `state` (S, `skipped` or `imported`), `photoId` (S, only when imported), `archiveId` (S, last archive that touched it, informational), `updatedAt` (N).
- `pk="PHOTO"`, `sk=<sha256>` gains on import only: `igMediaId` (S), `takenAt` (S, `YYYY-MM-DDTHH:MM`, as written by Instagram, no timezone conversion), `source` (S, `instagram`). `filename` is `ig-<mediaId>.<ext>` (no path, no caption). Written with `if_not_exists` (D9).

Archive and zip items are not capped at 50 by a list attribute, so there is no whole-item read-modify-write on archive state.

### Index document (`archives/<archiveId>/index.json`)

```json
{"version": 1, "zips": ["<zipId>"], "postCount": 3434, "unresolved": 1948, "warnings": [],
 "posts": [{"mediaId": "17900000000000001", "caption": "Dawn #mist", "takenAt": "2025-05-25T03:17",
            "latitude": 46.5197, "longitude": 7.9597, "src": "media/posts/202505/a_b_c_n_17900000000000001.webp",
            "zipId": "<zipId>", "off": 12345, "csize": 98765, "usize": 120000, "method": 0,
            "sourceHtml": "posts_1.html"}]}
```

- Serialized with `json.dumps(sort_keys=True, separators=(",", ":"))`. No timestamp inside. Two runs on the same zips give identical bytes.
- `latitude`, `longitude`, `takenAt` may be `null`. A post whose media is not in any recorded zip has `available: false` and no `zipId`, `off`, `csize`, `usize`, `method`.
- `posts` are sorted by `takenAt` descending, nulls last, then by `mediaId`.
- One entry per media file. A carousel child is its own entry that shares its parent's caption, date and coordinates.
- `src` and `sourceHtml` are internal. They are never returned by any route (R4 locator rule).

### Routes (all under `/api/admin`, JWT required, no new API Gateway route blocks)

| Method and path | Request | Response |
|---|---|---|
| POST `/archives` | `{name}` | 201 `{id, name}` |
| GET `/archives` | none | 200 `{archives:[{id, name, zipCount, postCount, indexedAt}]}` |
| POST `/archives/<id>/zips` | `{name, size}` | 200 `{zipId, key, url, fields}` (presign, D2); 200 `{zipId, duplicate:true}` (no presign) when a zip with the same name and size is already recorded |
| POST `/archives/<id>/zips/<zipId>/complete` | `{name, size}` | 200 `{zipId, name, size, duplicate}` |
| POST `/archives/<id>/index` | none | 200 `{written:true, postCount, unresolved, indexedAt, zips:[{zipId, ok:true}], warnings:[]}`; 409 `{error:"archive has no zips"}`; 503 `{written:false, reason:"zip read failed"\|"deadline", zips:[{zipId, ok, error?}]}` |
| GET `/archives/<id>?status=&q=&offset=&limit=` | query | 200 `{archive:{id,name,zipCount,postCount,indexedAt,counts,unresolved,warnings}, total, offset, posts:[...]}`; 409 (not indexed) |
| GET `/archives/<id>/media/<mediaId>` | none | 200 `{contentType, data}` (base64); 404 `{error:"unknown post"}`; 404 `{error:"not in uploaded zips"}` (unavailable); 413 `{error:"too large for preview"}`; 415 `{error:"not a supported image"}`; 409 (not indexed) |
| POST `/archives/<id>/import` | `{mediaIds, tags?, latitude?, longitude?, collectionId?, force?}` | 200 `{results:[{mediaId, status, photoId?, reason?}]}`; 409 (not indexed) |
| POST `/archives/<id>/state` | `{mediaIds, state}` | 200 `{updated:[mediaId], refused:[{mediaId, reason}]}`; 409 (not indexed) |
| DELETE `/archives/<id>` | `{confirm}` | 200 `{deleted: id}` |

Rules:

- Unknown archive: 404. Malformed id, body or query: 400 with `{error}` (validation table).
- Not indexed (`indexedAt` missing): every route that needs the index (GET archive, preview, import, state) returns 409 `{error:"archive not indexed"}`. An archive with zero zips cannot be indexed, so the index route returns 409 `{error:"archive has no zips"}` and the other routes return the not-indexed 409. The list route (`GET /archives`) and delete work without an index.
- `GET /archives/<id>` `counts`: `{new, imported, skipped, removed, unavailable}`, exclusive buckets that sum to the archive's post count. Each post goes to one bucket by its derived state (below). `unavailable` counts only posts whose derived state is `new` and whose `available` is false. So an unavailable imported post counts as `imported`.
- `status` filters: `all`, `new`, `imported`, `skipped`, `removed`, and `unavailable` (which returns the same set as the `unavailable` count). Default `all`.
- `posts` items are `{mediaId, caption, takenAt, latitude, longitude, state, photoId?, available}`. State is `new`, `imported`, `skipped` or `removed`. Locator fields are never returned.
- Response headers on archive, media and import routes: `Cache-Control: no-store`.
- Import `results[].status`: `imported` (photo created, or a photo that is not ready gets its original re-put), `already` (imported and photo ready, no write), `skipped`, `removed` (needs `force: true`), `error` (with `reason`). A per-request deadline of 20 s: once passed, remaining ids return `error` with `reason: "deadline"` and the browser retries them.
- State route rules (R7). Per `mediaId`:
  - Not in the index: refused, `reason: "unknown post"`.
  - Set `skipped`:
    - Derived `new` or `skipped`: updated (ledger item `skipped`).
    - Derived `imported` (photo present): refused, `reason: "already imported"`.
    - Derived `removed`: updated (ledger item overwritten with `skipped`). The photo is already gone, so nothing is hidden; this is how the owner clears a removed post from the Removed filter.
  - Set `new`:
    - Derived `skipped`: updated (ledger item deleted).
    - Derived `new`: no-op, reported as updated.
    - Derived `imported`: refused, `reason: "already imported"`.
    - Derived `removed`: refused, `reason: "removed; skip or re-import"` (the photo was deleted in the gallery and the ledger item stays until skip, re-import with `force`; see Open question 14).

## Parser rules (`lambda/api/ig_archive.py`)

### RangeReader

- `RangeReader(store, key, size)` subclasses `io.RawIOBase`. It implements `readable() -> True`, `seekable() -> True`, `seek(offset, whence=0)` (whence 0, 1 and 2; whence 2 uses `size`), `tell()`, and `read(n=-1)` (n < 0 or past end reads to EOF, clamped to `size`). `read` calls `store.read(key, pos, length)` and advances `pos`.
- `zipfile.ZipFile(RangeReader(...))` reads the central directory through these calls. Test: a read-only fake store that has only `head`, `read`, `put`, `exists`, `delete_many`, `list_keys` opens a stored and a deflated zip and lists names.

### Allowlist (R8, D5)

- HTML entries read: name matches `^(?:[^/]+/)?your_instagram_activity/media/(posts_\d{1,2}|posts|archived_posts)\.html$`. Read order: `posts_N` by N ascending, then `archived_posts`, then `posts`. Any other entry is not opened.
- Media candidates: name matches `(?:^|/)(media/(?:posts|archived_posts)/[A-Za-z0-9_./-]+\.(?:webp|jpe?g|png))$` and contains no `..` and no `messages/` segment. The resolution key is the captured `media/...` part.
- Decompressed HTML is capped at 20 MiB (check `usize` before reading).
- Entry bytes: read 30 bytes at `off` and check the signature `PK\x03\x04`. Let `n` and `m` be the local name and extra lengths. Data starts at `off + 30 + n + m`. Read `csize` bytes there. The local name must equal the allowlisted HTML name, or have the post's `src` as its media key; otherwise `bad entry header` (a crafted central directory cannot redirect an allowlisted name to another entry).
- Method 0: bytes as-is. Method 8: `zlib.decompressobj(-15).decompress(data, MAX + 1)`, failing if the output exceeds the limit. Any other method is an error.
- Limit for media: `csize` and output both at most `MAX_UPLOAD_BYTES` (25 MiB). Preview and import reject larger entries before reading.

### `posts_N.html` and `archived_posts.html` (block rules)

Real snippet, as the fixture to reproduce in tests:

```html
<div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder">
  <h2 class="_3-95 _a6-h _a6-i">Dawn #mist</h2>
  <div class="_3-95 _a6-p">
    <a href="media/posts/202505/a_b_c_n_17900000000000001.webp"><img src="media/posts/202505/a_b_c_n_17900000000000001.webp" class="_a6_o _3-96"/></a>
  </div>
  <table><tr><td><div class="_a6-q">Latitude</div></td><td><div><div class="_a6-q">46.5197</div></div></td></tr>
  <tr><td><div class="_a6-q">Longitude</div></td><td><div><div class="_a6-q">7.9597</div></div></td></tr></table>
  <div class="_3-94 _a6-o">May 25, 2025 3:17 am</div>
</div>
```

- Parser: `html.parser.HTMLParser` with `convert_charrefs=True` (entities decoded).
- Block extent: a post block opens at a `div` start tag whose class tokens include `pam` and `_a6-g`. Keep a depth counter of `div` start and end tags inside the open block. The block closes when the depth returns to zero. Nested `div`s (carousel wrappers, the coordinate cells) only change the depth.
- Labels are scoped to the block. No text outside the block is read for a block.
- Caption: text of the first `h2` in the block, whitespace-trimmed, NFC, max 2000 characters. Empty is allowed and gives an empty caption.
- Media: each `img` in the block with class token `_a6_o` whose `src` matches the media rule. Use `img` only, not the `a href` duplicate. A carousel has several.
- Coordinates: within the block, collect the texts of `div` elements with class token `_a6-q` in document order. A label `Latitude` takes the next `_a6-q` text as its value, and the same for `Longitude`. Both must parse as finite floats within ±90 and ±180. Otherwise both are `null`. `(0, 0)` is treated as absent.
- Date: the text of the `div` with class tokens `_3-94` and `_a6-o`, parsed with the English month names hard-coded (a map of `Jan`..`Dec`, not `%b`, so the process locale is irrelevant), then `%d, %Y %I:%M %p` for the rest. Result `YYYY-MM-DDTHH:MM`. Failure gives `null`. No timezone.
- Media id: basename of the resolution key matched by `(?:^|_)(\d{6,25})\.(?:webp|jpe?g|png)$`, case-insensitive. A media without an id is dropped with a warning.
- Fixture for tests (synthetic, committed): the snippet above, plus a carousel block with nested wrapper divs and an empty `h2`, plus a block whose date does not parse.

Expected results on the snippet: one post, `mediaId "17900000000000001"`, `caption "Dawn #mist"`, `takenAt "2025-05-25T03:17"`, `latitude 46.5197`, `longitude 7.9597`.

### `posts.html` (2026-07 export)

- Its exact nested markup is not in the design maps. Slice 2 builds its parser against a local fixture derived from the owner's real file, and the build checks the owner's real file (the owner runs the build on their machine). The real fixture is never committed. Commit only a synthetic copy that keeps the same tag and class shape.
- Rule (as built in slice 2): a record is an outermost post block (`div.pam._a6-g`) whose label/value table rows (`tr > td, td`, at any nesting depth; `td`/`tr` end tags are optional, a new sibling cell or row closes the open one) contain `Caption` or `Creation time`. Its media are every `img._a6_o` in the block, the cover and the carousel children, and all of them share the record's fields. `Caption` maps to caption (`h2` texts are section headings there, not captions). The date is the bottom `_3-94 _a6-o` div of the block (same format as above), falling back to the record's `Creation time` row: on the owner's 2026-07 file `Creation time` is missing on carousel covers and disagrees with the `posts_N` date in most cases, while the bottom div matches it. Coordinates: the record's `Latitude`/`Longitude` rows first, then the per-media `_a6-q` pair, with the bounds and (0, 0) rule above.
- Field-level fill rule (replaces the earlier "never override" wording): `posts.html` is read last. For a media id already present from `posts_N` or `archived_posts`, a field that is `null` or empty in the earlier record may be filled from `posts.html`. A non-null earlier value is never changed. A media id not present earlier is added whole.
- Gate result (measured 2026-12-14 on the owner's 2026-07 export): `posts.html` has 386 media ids, `posts_1.html` 326; 60 ids exist only in `posts.html` and 0 only in `posts_1.html`; `posts.html` carries 433 Latitude labels vs 47 in `posts_1.html`. Slice 2 is built, not cut.
- Original gate wording: slice 2 starts by counting, on the owner's real file, how many media ids of `posts.html` are absent from `posts_N` and `archived_posts`. If the count is zero and no field would be filled, slice 2 is cut: `posts.html` is removed from the allowlist and from the reading order, and the owner gets a note. The count is reported in the slice 2 PR.
- If `posts.html` yields zero records but has at least one media ref, add the warning `posts.html: no records parsed` to the index and continue.
- Acceptance (replaces the old "identical" check): for shared ids, the index has the `posts_N` value wherever it was non-null. The fill count (ids with at least one filled field) is logged as a number only (D14) and is not stored in the index.

### Merge, dedup and split resolution (D6)

- Dedup key is the media id. First occurrence wins (HTML read order above, then zip order of the archive's zips). Exception for the locator only: when the first occurrence is unavailable and a later occurrence's media resolves (a later export names the same media id with another file name), the first occurrence takes that later `src` and locator and becomes available. Caption, date and coordinates stay from the first occurrence.
- Resolution: build one map from resolution key to `{zipId, off, csize, usize, method}` from the central directories of all recorded zips. First zip wins on duplicates.
- A media whose key is not in the map is kept with `available: false` and counted in `unresolved`. The warning text for the UI is `N posts reference media not in the uploaded zips; add the missing part and re-index`.
- Split exports: both parts are added to the same archive. Part 2's media resolves against part 1's HTML.

### Index build and write (R3, D13, D14)

1. Load the archive (404) and list its `IGZIP` items. Zero zips: 409 `archive has no zips`.
2. For each zip in zip order: `head(key)` must equal the recorded size, then read the central directory. A zip that fails (missing object, size mismatch, zip error, unsupported method) is recorded `ok:false` with a short error, and the build continues to collect the others.
3. Parse HTML entries and media entries, then resolve (D6).
4. Deadline: 20 s from request start, checked between zips, before each HTML entry is read and between 256 Ki-character chunks while one document is parsed. Each document is parsed as soon as it is read and its text is dropped. Passing the deadline aborts the build.
5. If any zip has `ok:false` or the deadline passed: write nothing, return 503 with `written:false` and the reason. The previous index stays in S3, and `indexedAt` is not changed.
6. Otherwise `put(index.json)` (whole document, deterministic bytes), then update `indexedAt`, `postCount`, `unresolved` on the archive item. Return 200.
7. Two concurrent index runs each write a complete document from a consistent set of recorded zips. The last writer wins. The UI runs index after each upload batch, so the only window is a rare double click.

## Constraints

- Shared zip and HTML logic lives only in `ig_archive.py`. Handler and dev server each supply a store and a catalog port (below). Neither reimplements the parser.
- `ig_archive.py` is stdlib only: `zipfile`, `zlib`, `hashlib`, `html.parser`, `re`, `json`, `datetime`, `unicodedata`, `base64`, `io`, `time`. No boto3.
- Ports (duck-typed, implemented by `handler.py` with boto3 and DynamoDB, and by `scripts/dev-server.py` with a directory and dicts):
  - store: `head(key) -> int | None`, `read(key, start, length) -> bytes`, `put(key, data, content_type)`, `exists(key) -> bool`, `delete_many(keys)`, `list_keys(prefix) -> list[str]`.
  - catalog:
    - `get_archive(id)`, `save_archive(item)` (updates only the given attributes, conditional on `attribute_exists(sk)`, returns `False` if the archive is gone; index then deletes its `index.json` and returns 404), `list_archives()`, `create_archive(item)`, `delete_archive_items(id)`.
    - `put_zip(archiveId, zipItem) -> bool` (conditional `attribute_not_exists`), `list_zips(archiveId) -> list`.
    - `get_media_state(mediaId)`, `put_media_state(mediaId, item)`, `delete_media_state(mediaId)`.
    - `media_states() -> dict`: Query on `pk=IGMEDIA`, paginated. Cost is proportional to the owner's curated decisions (skips and imports), not to archive size. Called once per request that needs counts or derived state.
    - `photo_status(ids) -> dict`: BatchGetItem on `pk=PHOTO` for the given ids, projection `ready, processingError`, 100 keys per batch, missing ids absent from the result. Called once per request for the ids of the page (GET) or for all imported ids (counts). Note: counts need all imported photo ids, so each GET costs about one BatchGetItem per 100 imported posts.
    - `upsert_photo(id, fields, categories)`.
- API Lambda memory is 1024 MB (`lambda_memory_mb`, was 256). The index parses tens of MB of HTML with pure-Python `html.parser`, and Lambda CPU scales with memory (256 MB is about 0.14 vCPU, too slow for the 20 s deadline). Peak memory is one 25 MB entry plus one decompressed copy plus the index JSON (about 1 MB).
- `handler.py` reads query parameters from `rawQueryString` with `parse_qsl` (like the dev server). HTTP API v2 `queryStringParameters` keeps a `+` (a space from `URLSearchParams`) literally.
- Index writes overwrite the whole document (Index build and write).

## Import and state rules (D8, D9)

Per `mediaId`, after validation. The request deadline applies before each id.

1. Ledger state `skipped`: result `skipped`. Nothing else happens.
2. Ledger state `imported` and `photo_status` shows `ready: true`: result `already`. Nothing is written.
3. Ledger state `imported` and photo missing (removed): result `removed` unless `force` is true. With `force`, continue.
4. Post missing from the index, or `available: false`: result `error`, reason `not in uploaded zips`.
5. Read entry bytes (Parser rules, media limits). Reject over 25 MiB or unsupported type (sniffing below) with `error`.
6. `sha = sha256(bytes)`. `ext` and `contentType` from sniffing.
7. Photo fields: `latitude` and `longitude` come from the request when both are given, else from the post when both exist. `description` is the caption (empty means not written). `collectionId` from the request only. `takenAt` from the post. `filename` is `ig-<mediaId>.<ext>`. `source` is `instagram`. `categories` is `tags` from the request, normalized by `_clean_tags`. Hashtags are not copied to `categories`, because `_photo_tags` reads them from the description.
8. `upsert_photo(sha, fields, categories)`: `if_not_exists` for `createdAt`, `filename`, `ext`, `contentType`, `ready`, `description`, `collectionId`, `latitude`, `longitude`, `takenAt`, `igMediaId`, `source`, and `ADD categories` for tags (D9). An existing photo keeps every scalar value it has. Tags are added to its set.
9. If the photo is not ready after the upsert, or `originals/<sha>.<ext>` does not exist: `put(...)`. The processor runs on that ObjectCreated event. This covers an orphan PHOTO (step 8 done, step 9 failed earlier), and a photo whose processing failed (`processingError` set, `ready` false). Re-putting identical bytes to the same key is idempotent.
10. `put_media_state(mediaId, {state: "imported", photoId: sha, archiveId, updatedAt})`. Written last, so a crash before it is retried safely (same bytes give the same sha and the same key).
11. Result `imported` with `photoId`.

Rules that follow:

- Two tabs importing the same post race harmlessly: both produce the same sha, the same key and the same `if_not_exists` and `ADD` writes. The `ADD` on a set is idempotent for the same tags.
- Two different media ids with identical bytes (same sha): one PHOTO. The first caption wins (`description` is `if_not_exists`), tags from both requests merge, and `takenAt`, coordinates and `igMediaId` keep the first post's values. The second media id's ledger row points to the same photoId. Test: see Tests.
- A `ready` photo that is later deleted in the gallery shows as `removed` (derived), and re-import needs `force`.
- Tags on an already imported post are not applied through the archive view (`already` returns untouched). Use the gallery editor.

Derived state for listing: no ledger item gives `new`. `skipped` gives `skipped`. `imported` with `photo_status` present and ready gives `imported`. `imported` with the photo missing gives `removed`. `imported` with a photo present but not ready gives `imported` (it is pending processing, shown as imported).

Deleting a photo in the gallery needs no hook: its ledger item becomes `removed` on the next read.

## Sniffing (import and preview)

- JPEG: starts `FF D8 FF` gives `image/jpeg`. PNG: starts `89 50 4E 47 0D 0A 1A 0A` gives `image/png`. WEBP: `RIFF`, 4 bytes, then `WEBP` gives `image/webp`. GIF: `GIF87a` or `GIF89a` gives `image/gif`. Anything else (MP4, HEIC, HTML, AVIF) is an error `not a supported image`.
- The extension comes from the sniffed type via `CONTENT_TYPE_EXT`, never from the zip path.

## Client rules (admin UI)

- Pure helpers in `site/admin/ig-archive.js`:
  - `parseCoordinatePair(latText, lngText)`: both blank gives `{ok:true, value:null}`. Both valid (lat ±90, lng ±180, finite) gives `{ok:true, value:[lat,lng]}`. One blank or anything else gives `{ok:false, message}`.
  - `parseTagInput(text)`: split on commas, strip a leading `#`, normalize with `normalizeTagName` from `tag-rules.js`, drop invalid names, dedupe, cap at 25.
  - `validateZipFiles(files)`: name matches `^[A-Za-z0-9_.-]{1,120}\.zip$`, size from 1 to 5 GiB (5368709120 bytes). Returns `{ok: [...], errors: [...]}`.
  - `chunkIds(ids, size = 10)`.
  - `summarizeResults(results)`: counts by status, for the banner.
- Entry point is `#ig-section` on `index.html`, hidden when signed out. `ig-section` is added to `CONTROL_IDS` in `site/admin/admin.js` (`const CONTROL_IDS = [...]`), which is the existing signed-out hiding path.
- Zip upload loop: for each valid file, sequentially: `POST zips`, then multipart POST of the file to the returned `url` with the returned `fields` first and `file` last, then `POST complete`. Each file has a row in `#ig-zip-list` (`.upload-pending`, `.upload-ok`, `.upload-fail`). After the batch, run `index` automatically. Failures stay in the list with a retry (the retry requests a new presign, so a failed attempt leaves an orphan object, removed when the archive is deleted, see Open question 2).
- If `POST zips` or `complete` returns `duplicate: true`, the row says "already added" and no index is needed for that file.
- A row whose bytes reached storage keeps its `zipId` when `complete` fails with 401, 5xx or a network error, so Retry only re-sends `complete`. Only a 4xx rejection (size mismatch, object gone) clears it. Uploaded zips awaiting `complete` are also kept in `localStorage` (`oc.igPendingZips`, `{archiveId, zipId, name, size}`), because a session expiry closes the archive view. Opening that archive again re-sends `complete` for them and indexes as after an upload. Entries of archives no longer listed are dropped.
- Previews: an `IntersectionObserver` requests `/media/<id>` for each visible card, at most 4 in flight. A card with `available: false`, `too large` or an error shows a placeholder. Image `src` is set from the returned base64.
- Everything that comes from the server (captions, tags, reasons, zip names) goes through `esc()`.
- Requests use `fetchAuthed` and `fetchJSON`. Errors use `runBusy` and `showBanner`. A 401 expires the session through the existing path.

## Admin UI views

- Card `#ig-section`: heading "Instagram archives", `#ig-new-archive` button (`data-action="ig-new-archive"`), list `#ig-archives-list` with name, zip count, post count and last indexed time, and a row action "Open" (`data-action="ig-open" data-id`).
- Archive modal `#ig-archive-modal` (`createModal`):
  - Header `#ig-archive-title`, with `#ig-delete-archive` (`data-action="ig-delete-archive"`). It asks the owner to type the archive name, shows how many posts are not yet imported, and sends `confirm`. There is no per-zip delete in v1 (Not building).
  - Zips: file input `#ig-zip-input` (`multiple`, `accept=".zip"`), progress list `#ig-zip-list`, a count of recorded zips, and `#ig-reindex` (`data-action="ig-reindex"`).
  - Warning line `#ig-warnings` (shows `unresolved`, index `warnings` and the 503 reason when a write was refused).
  - Filters: `#ig-status-filter` (options listed in the route table), `#ig-search` text input.
  - Grid `#ig-grid` of `.photo-card` elements: `.photo-select` checkbox, preview image, caption (escaped), date, coordinates, and a state badge. Selection (shift-click range, bulk select, Clear, kept across reloads): see [admin-ig-select-and-keep.md](admin-ig-select-and-keep.md).
  - Action bar: `#ig-import-tags` (comma-separated text, via `parseTagInput`), `#ig-import-collection` (select, filled from `GET /api/catalog`), `#ig-import-lat` and `#ig-import-lng` (plain number inputs, via `parseCoordinatePair`), `#ig-reimport-removed` checkbox (sends `force: true`), and buttons `#ig-import` (`data-action="ig-import"`), `#ig-skip`, `#ig-unskip`.
  - `#ig-more` button loads the next page (`offset += 200`).
  - Result banner `#ig-banner` (`showBanner`) after each action, using `summarizeResults`.
- Import runs `chunkIds(selected, 10)` sequentially, merges results, then reloads the archive page.
- Archive views for a never-indexed archive show "Add zips, then index" and no grid.
- No keyboard shortcuts in v1.

## Dev-server parity (R9)

- `scripts/dev-server.py` holds `MOCK_ARCHIVES`, `MOCK_IG_MEDIA` (ledger) and the photo dict in memory, like `MOCK_PHOTOS`. The catalog port is a small class over these dicts. `media_states()` returns the dict. `photo_status` reads the photo dict.
- The dev server binds 127.0.0.1 unless started with `--lan`. Archive routes and the receiver send no CORS headers (same origin only), because they serve the owner's real archive data without auth.
- Zip bytes and index JSON live under `.dev-data/archives/` (gitignored), read and written through a directory store that implements `head`, `read`, `put`, `exists`, `delete_many`, `list_keys`.
- `sys.path` insert: `scripts/dev-server.py` inserts the absolute path of `lambda/api` at the front of `sys.path`, then `import ig_archive`.
- Zip presign returns `url: http://<host>/api/dev/archive-receiver?key=<urlencoded key>` and `fields: {}`.
- Receiver (streamed, not via `_raw_body`): it copies `rfile` to a temp file under `.dev-data/tmp/` in 1 MiB chunks, reading Content-Length bytes. Then it parses the multipart from that file: the boundary comes from `Content-Type`, the header block of the first part (the one with `filename="`) ends at the first `\r\n\r\n` in its first 64 KiB, the body ends at the last `\r\n--<boundary>` from the end of the file. The body is copied to `.dev-data/<key>` in 1 MiB chunks. The temp file is deleted. Memory stays at one chunk.
- Dev testing uses synthetic small zips (a few MB). A 2.5 GB dev run is not a goal; the owner's big zip is tested in the manual acceptance step (Tests).
- Photos created by import use the same SVG placeholder as the existing dev uploads. Thumbnails and originals are not generated.
- Routes mirror production exactly, including 400, 404, 409, 413, 415, 503.

## Terraform

- `terraform/lambda.tf` `api_inline`: new statement `ArchiveObjects` with actions `s3:PutObject` and `s3:DeleteObject` on `${aws_s3_bucket.images.arn}/archives/*`.
- Reads and head checks use the existing `ReadImageMetadata` grant (`s3:GetObject` on `${bucket}/*`). Prefix listing for archive delete and for the zip size check uses the existing `ListImages` grant (`s3:ListBucket` on the bucket).
- `terraform/lambda.tf:117`: API Lambda `timeout` from 10 to 30. Index and import use a 20 s internal deadline so a response is sent before the 30 s gateway limit.
- Import writes to `originals/<sha>.<ext>` with the existing `PresignUploadOriginals` grant.
- No change to `terraform/s3.tf` (CORS stays POST-only, lifecycle unchanged, `archives/` stays in Standard), `terraform/cloudfront.tf` (no `/archives` behavior), or the bucket notification.

## Logging (D14)

- Archive routes do not log request bodies, query strings, captions, tags, paths or coordinates at any level. Index and import log counts and ids (archive id, zip ids, mediaId counts, results by status).
- Test: run index and import with a log handler at DEBUG; assert no caption, tag, `media/` path or coordinate string appears in any record.

## Tests

- `tests/test_ig_archive.py` (new, stdlib unittest, synthetic zips built in memory with `zipfile`, both stored and deflated, fake store and catalog ports; the fake store records every `read` call name):
  - RangeReader: a read-only fake (head, read, put, exists, delete_many, list_keys only) opens a stored and a deflated zip; `seekable()` is True; `zipfile` lists names and reads one entry.
  - Allowlist: a fixture with `messages/inbox/x/photos/a.jpg`, `your_instagram_activity/likes/liked_posts.html`, `stories.html`, `reels.html`, `profile_photos.html`, `other_content.html`, `igtv_videos.html` and `saved/` files produces zero posts, and the read log contains none of those names. Every read name is on the allowlist (privacy check by read log, not by grep of the index or captions).
  - Snippet fixture gives the expected post (see Parser rules).
  - Block rules: carousel with nested wrapper divs, an empty `h2`, an unparseable date, a coordinate pair with one value out of range (both null), an entity in the caption (`&amp;` decoded).
  - Media id regex on the 2025 path shape (`a_b_c_n_<id>.webp`) and the 2026 shapes (`<id>.webp`, folder `202604/<id>.webp`).
  - Split: part 1 has the HTML, part 2 has media only, index is complete and `unresolved` equals the count missing from both.
  - Dedup within an archive: the same media id in `posts_1` and `archived_posts` gives one post, first wins.
  - Dedup across archives and exports (main promise): archive A (2025 export, `a_b_c_n_<id>.webp`) imports the post, then archive B (2026 export, `<id>.jpg`, different bytes) lists the same id with state `imported`, and importing it from B returns `already` with the same photoId. One PHOTO.
  - Hack-created PHOTO (no `igMediaId`, no ledger row) plus a later export import: the import creates a second PHOTO with `igMediaId`; the hack photo's fields are unchanged (D15 documented behavior for photos the link script does not match). Linked hack photos: `tests/test_link_ig_media.py`.
  - Two media ids with identical bytes: one PHOTO, first caption kept, tags merged, second ledger row points to the same photoId.
  - `mp4` and `srt` media are not indexed.
  - Truncated or non-zip input gives a zip error for that zip and the other zips still index (index result `ok:false` for the bad zip and 503, nothing written; the same input with the bad zip removed succeeds).
  - Partial failure: a fake store that raises on one zip's `read` leaves the previous `index.json` bytes unchanged and returns 503.
  - Deadline: a fake store with a clock that advances per read passes 20 s; index returns 503 `deadline`, writes nothing.
  - Deflate bomb: output over the limit gives an error, not a crash.
  - Import: `skipped`, `already` (ready photo), `removed` with and without force, `imported` with curated scalar fields kept on re-import (`if_not_exists`), tags merged on re-import, a non-image gives `error`.
  - Processor-failed photo: photo exists with `ready: false` and `processingError`; import re-puts the original and returns `imported`; a later import returns `already` once ready.
  - Orphan PHOTO: fake `put` raises after `upsert_photo`; the next import of the same post re-puts the original and returns `imported`.
  - Import with an existing photo that has a description keeps the description while tags are merged.
  - Index is deterministic (two runs produce identical bytes, no timestamp in the document).
  - Logging: DEBUG capture during index and import contains no caption, tag, path or coordinate string.
- `tests/test_api_ig_routes.py` (new, MagicMock boto as in `test_api_admin.py`):
  - Every new route returns 401 without claims.
  - Validation table: invalid archive id, zip name, zip size (0, 5 GiB + 1, float, bool), mediaIds length 0 and 11, duplicate mediaIds, state value, `limit` 201, status value, one coordinate alone, latitude 91, longitude 181, `force` as a string, all give 400.
  - Zip `complete` with size mismatch gives 400 and records nothing.
  - A repeated `complete` records the zip once and returns `duplicate: false` then `duplicate: true` for the same name and size; the second object is deleted.
  - Two parallel `complete` calls for two different zips (fake catalog interleaves `put_zip`): both zips recorded, none lost.
  - 51st `POST zips` returns 409.
  - `POST zips` presign uses exact-size `content-length-range` and `ExpiresIn` equal to 604800.
  - Routes that need an index return 409 `archive not indexed` for a never-indexed archive: GET archive, preview, import, state. Index with zero zips returns 409 `archive has no zips`.
  - Preview: unavailable post gives 404 `not in uploaded zips`; unknown id gives 404 `unknown post`; a 5 MiB image gives 413; an MP4 gives 415.
  - State route refusals: skipped on imported (refused), new on imported (refused), new on removed (refused), unknown id (refused), new on skipped (updated), skipped on removed (updated).
  - `DELETE archive` with a wrong `confirm` gives 400 and deletes nothing; with the right name it deletes objects under `archives/<id>/` and keeps PHOTO and IGMEDIA items.
  - `GET archive` strips locators (`src`, `sourceHtml`, `zipId`, `off`, `csize`, `usize`, `method`).
  - `counts` sum to the post count; `unavailable` counts only derived `new` posts.
- `tests/test_dev_server.py`: one end-to-end flow (create archive, upload a synthetic zip through the receiver, complete, index, list, import, re-import returns `already`, skip, delete). The receiver test also checks that the body is not read with `_raw_body`.
- `tests/test_admin_ig_archive.js` (new, node, added to the node list in `test.sh`): `parseCoordinatePair`, `parseTagInput`, `validateZipFiles`, `chunkIds`, `summarizeResults`. Markup check: every `#ig-*` id used in `admin.js` exists in `index.html` (extend `test_admin_markup.js`). `ig-section` is in `CONTROL_IDS`.
- `tests/test_infra.py`: API timeout is 30; `api_inline` grants `PutObject` and `DeleteObject` on `archives/*`; processor notification filter prefix is still `originals/`; no CloudFront behavior path contains `archives`.
- `test.sh` wiring: add `tests/test_ig_archive.py` and `tests/test_api_ig_routes.py` to section 1 (API), and `tests/test_admin_ig_archive.js` to the node list in section 4. `tests/test_dev_server.py` is already in section 3.
- Manual acceptance (not automated): upload the owner's 2.56 GB zip through the POST from Chrome and Safari, because browser FormData support above 2 GB is unverified. Then index, import 10 posts, re-import, and confirm the gallery shows them with tags, date and location.

## Slices

Each slice is green on `./test.sh` before the next starts.

1. Parser core (`ig_archive.py`): RangeReader, entry reading, allowlist, media rules, block parser for `posts_N` and `archived_posts`, dedup and split resolution, index build with the 503 and deadline rules (no route yet). Tests: `test_ig_archive.py` parser, index and RangeReader sections. Acceptance: snippet fixture, split, privacy by read log, partial-failure and determinism tests pass.
2. `posts.html` parser (gated, see Parser rules): count the owner's real `posts.html` media ids missing from `posts_N` and `archived_posts`. Zero missing and no fill: cut slice 2 and drop `posts.html` from the allowlist. Otherwise build the parser against a synthetic fixture and apply the field-level fill rule. Acceptance: the fill rule test and the gate count are in the PR.
3. Archive CRUD (create, list, delete with `confirm` and prefix delete), zip presign (7 days), `complete` (per-zip items, dedupe, conditional put), index route (409 and 503 rules), `archives/` IAM grant, timeout to 30, `.gitignore` entry for `.dev-data/`. Tests: `test_api_ig_routes.py` for these routes, `test_infra.py` additions. No zip delete route.
4. Listing (`GET /archives/<id>`) with exclusive counts and locator stripping, preview (status codes), state route (refusal rules). Tests in both files.
5. Import route, PHOTO upsert with `if_not_exists` and tags `ADD`, the photo-ready rule and orphan re-put, ledger writes, 20 s deadline, logging rule. Tests: import sections of `test_ig_archive.py`, route tests.
6. Dev-server parity: catalog and store classes, `sys.path` insert, streamed receiver, flow test in `test_dev_server.py`.
7. Admin UI: `index.html` markup, `ig-archive.js`, wiring in `admin.js` (including `CONTROL_IDS`), node tests, markup test, `test.sh` wiring. Manual acceptance with the 2.56 GB zip in Chrome and Safari.
8. Docs: AGENTS.md Data Layout (`archives/` prefix, `IGARCHIVE`, `IGZIP`, `IGMEDIA`, PHOTO additions) and the API endpoint list. README only if it lists endpoints.

## Not building

- Browser-side zip parsing or re-upload of bytes. Server-side range reads reuse S3 and the processor.
- Multipart upload and resume. One presigned POST per zip, retried as a whole. Revisit if a real 2.5 GB POST fails.
- Per-zip delete. To fix a wrong zip, delete the archive (typed confirm) and recreate it. Orphan objects from failed uploads are removed with the archive.
- Step Functions, SQS, or any background worker. Browser batches of 10 with a 20 s deadline are enough.
- Index in DynamoDB. Items are capped at 400 KB.
- Thumbnails generated at index time. Previews are on demand (R5).
- Overwriting curated fields on re-import, or syncing edits from a newer export. This is data loss.
- Linking hack-created photos that the filename match cannot resolve (no post, an ambiguous key, or a media id already claimed). They stay unlinked, see D15. Linking them by hand is not planned.
- SHA-based dedup across exports. Bytes differ, so the media id is the key.
- Stories, reels, profile photos, DMs, likes, saved and ads. Out of scope and a privacy risk. The allowlist excludes them.
- Video in the gallery. Photos only.
- Sorting the gallery by `takenAt`. It is stored only.
- CloudFront behavior or a public bucket path for `archives/`. Everything goes through the API.
- Zip64 rejection. `zipfile` handles it.
- Automatic grouping of zips by filename. The user picks the archive.
- Bulk tag or collection changes on already imported posts from the archive view. Use the existing gallery editor and tag bar.
- Reconciling orphan `PHOTO` items left by an upload that never finished (existing risk, tracked separately). Import itself repairs the orphan for posts it imports (step 9).
- Keyboard shortcuts for the archive view.

## Open questions

Each has a default. The build proceeds with the default unless the owner overrides it.

1. Timezone for Instagram dates. Default: store the string as written (`YYYY-MM-DDTHH:MM`, no zone).
2. Keep zips after import. Default: keep (about $0.08 a month for 3.5 GB). Zips are removed only with the archive. Orphan objects from failed uploads are removed with the archive too. Accepted gap: an upload that lands after its archive was deleted (presigned POST still valid) leaves an object under `archives/<deletedId>/` that no route can reach (`complete` and `DELETE` return 404), and a `complete` racing the delete can leave a stray `IGZIP` item. Rare for a single owner; clean up by hand. A lifecycle rule is out of scope.
3. Included HTML. Default: `posts_N.html`, `archived_posts.html`, and `posts.html` (fills gaps only, and cut if the slice 2 gate finds nothing to fill). Stories, reels and profile photos are excluded.
4. Carousels. Default: each child is its own photo with the parent's caption, date and coordinates.
5. `takenAt` and sort. Default: stored only, gallery sort unchanged (`createdAt` from import time).
6. `(0, 0)` coordinates. Default: treated as absent in the index. The request does not special-case it.
7. Same-day exports. Default: no automatic grouping (the archive is user-created), so there is no merge ambiguity.
8. Bucket CORS. Default: unchanged, because uploads are a single POST.
9. Large zip upload. Default: one presigned POST per zip, exact-size condition, 7-day expiry (D2), whole-file retry on failure. Resume is deferred.
10. Preview cap. Default: 4 MiB raw. Larger items show a placeholder.
11. Import budget. Default: API timeout 30 s, batches of 10, 20 s internal deadline, remaining ids return `error: deadline` for retry.
12. Real `posts.html` shape. Default: `posts_N` is authoritative. `posts.html` fills nulls only, and slice 2 is cut if it adds nothing.
13. Tags on already imported posts. Default: not applied (`already` returns untouched).
14. Gallery delete of an imported photo. Default: the post becomes `removed` (not `new`), so re-import needs `force`. Setting `new` on a removed post is refused (State route rules) to avoid a silent re-import, so the owner uses import with `force`, or skips it (allowed: the photo is gone) to clear it from Removed.
15. Deleting an archive with unimported posts. Default: allowed only with the exact archive name typed in the confirm prompt (`confirm` in the body). The UI shows the unimported count first. Ledger and photos are kept.
16. Preview of `archived_posts` media paths. Default: the same media rule applies to `media/posts/` and `media/archived_posts/`.
17. Hack-created photos (D15). Default (revised): `scripts/link-ig-media.py` links the unambiguous filename matches before any archive import. Photos it cannot resolve keep the accepted duplicate on first import of the same post; the owner may delete those in the gallery first.
