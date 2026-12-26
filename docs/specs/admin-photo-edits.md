# Admin Photo Edits (`iFok` Preset + Crop / Straighten / Zoom)

Status: shipped in #89 (`8a5ccd8`).

Non-destructive Lightroom-style preset and framing adjustments during upload and for re-editing existing photos in the Admin portal.

## Goals

- Replicate the user's `iFok` Lightroom preset (`Contrast +17`, `Shadows +9`, `Blacks +8`, `Clarity +12`, `Dehaze +15`, `Vibrance +6`, `Sharpness 150 / r=1.0`, `Post-Crop Vignette -23 / midpoint 50 / feather 75`).
- Support crop (freeform + aspect presets: Original, 4:5, 1:1, 3:2, 16:9), 90° rotation, ±45° straighten (auto-inscribed so no black corners appear), and zoom/pan.
- Keep `originals/<id>.<ext>` untouched in S3 (preserving EXIF GPS, `takenAt`, and SHA-256 deduplication).
- Default `iFok` **on** for new uploads, with a live staging editor (filmstrip for multi-file batches, Before/After toggle).
- Allow re-editing already-uploaded photos from the Admin catalog.

## Data Model

`PHOTO` item in DynamoDB gains two optional attributes:

- `edits`: Map `{ preset?: "ifok", rotate90?: 0|90|180|270, straighten?: Decimal, crop?: { x, y, w, h } }`
  - `preset`: `"ifok"` or omitted/`null`
  - `rotate90`: `0`, `90`, `180`, or `270` (clockwise degrees)
  - `straighten`: float in `[-45.0, 45.0]` (clockwise degrees)
  - `crop`: normalized `[0..1]` rectangle within the straightened, auto-inscribed frame (`w > 0`, `h > 0`, `x + w <= 1`, `y + h <= 1`)
  - Omitted (removed) when all values are neutral.
- `editVersion`: integer (`>= 1` after re-editing an existing photo).

### Immutable Derivative Keys (CloudFront Cache Busting)

CloudFront `/images/*` and `/thumbs/*` use `CachingOptimized` (query strings excluded from cache key).
To bust caches without CloudFront invalidations:

- When `editVersion` is absent or `0`: `display/<id>.<ext>` and `thumbs/<id>.<ext>` (unchanged for all existing photos).
- When `editVersion >= 1`: `display/<id>-v<editVersion>.<ext>` and `thumbs/<id>-v<editVersion>.<ext>`.
- After a synchronous re-edit succeeds, the API Lambda deletes the previous derivative keys if they differ from the new ones.

## Endpoints (Admin, JWT-protected, `Cache-Control: no-store`)

- `POST /api/admin/uploads`: accepts optional `edits` in the JSON body; validates and stores it on the `PHOTO` item before S3 upload.
- `GET /api/admin/photos/<id>/original`: returns `{ url, edits, width, height }` with a 10-minute presigned S3 GET URL for `originals/<id>.<ext>` (CORS `GET` is already enabled on the images bucket).
- `PUT /api/admin/photos/<id>/edits`: body `{ edits }` (or `{ edits: null }` to reset). Validates `edits`, increments `editVersion`, persists to DynamoDB, synchronously invokes the processor Lambda with `{"reprocess": {"photoId", "ext", "edits", "editVersion"}}`, deletes the previous derivative keys, and returns the updated photo object.

## Processor Pipeline (`lambda/processor/edits.py`)

Pure Pillow (zero new Python dependencies):

1. EXIF transpose (existing).
2. `rotate90` (clockwise 90/180/270).
3. `straighten` (clockwise ±45°), center-cropped to the largest inscribed rectangle of original aspect ratio (`scale = max(cos|θ| + (W/H)sin|θ|, cos|θ| + (H/W)sin|θ|)`).
4. `crop` (`x, y, w, h` normalized within the straightened frame).
5. Resize to `display` (≤ 2048px) and `thumb` (≤ 400px).
6. Apply `iFok` preset (when `preset == "ifok"`):
   - Tone LUT (Blacks +8, Shadows +9, Contrast +17)
   - Dehaze (+15) via dark-channel veil subtraction
   - Clarity (+12) via large-radius unsharp mask
   - Vibrance (+6) via HSV saturation curve
   - Sharpening (UnsharpMask radius 1.0, scaled for thumbs)
   - Post-Crop Vignette (-23, midpoint 50, feather 75)
