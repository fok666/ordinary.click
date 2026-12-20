"""Image processor Lambda.

Triggered by S3 ObjectCreated:* events on keys under `originals/`.
The tag-based data model stores each photo once under a content-hash id:

    Read    s3://BUCKET/originals/<id>.<ext>
    Produce s3://BUCKET/display/<id>.<ext>    (display, max 2048px long edge)
    Produce s3://BUCKET/thumbs/<id>.<ext>     (thumb,   max  400px long edge)

The original is left untouched. EXIF orientation is honoured before resizing,
then dropped (we strip metadata for the public derivatives). GPS coordinates
and the EXIF capture time (takenAt) are extracted before stripping and stored on the photo item. Finally the
photo item is marked `ready` with its intrinsic dimensions.
"""

from __future__ import annotations

import io
import logging
import os
import re
import time
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any
from urllib.parse import unquote_plus

import boto3
from PIL import Image, ImageOps
from PIL.ExifTags import GPSTAGS, TAGS

import edits as photo_edits

LOG = logging.getLogger()
LOG.setLevel(os.environ.get("LOG_LEVEL", "INFO"))

BUCKET = os.environ["IMAGE_BUCKET"]
CATALOG_TABLE = os.environ.get("CATALOG_TABLE", "")
DISPLAY_MAX = int(os.environ.get("DISPLAY_MAX_PX", "2048"))
THUMB_MAX = int(os.environ.get("THUMB_MAX_PX", "400"))
JPEG_QUALITY = int(os.environ.get("JPEG_QUALITY", "85"))

REKOGNITION_ENABLED = os.environ.get("REKOGNITION_ENABLED", "false").lower() in ("1", "true", "yes")
REKOGNITION_MIN_CONFIDENCE = float(os.environ.get("REKOGNITION_MIN_CONFIDENCE", "80.0"))
REKOGNITION_MAX_LABELS = int(os.environ.get("REKOGNITION_MAX_LABELS", "5"))
REKOGNITION_AUTO_MERGE = os.environ.get("REKOGNITION_AUTO_MERGE", "false").lower() in ("1", "true", "yes")

ORIGINALS_PREFIX = "originals/"
DISPLAY_PREFIX = "display/"
THUMBS_PREFIX = "thumbs/"

PHOTO_PK = "PHOTO"

_EXIF_SUB_IFD = 0x8769
_TAG_DATETIME = 0x0132
_TAG_DATETIME_ORIGINAL = 0x9003
_TAG_DATETIME_DIGITIZED = 0x9004
_EXIF_DT_RE = re.compile(r"(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})(?::\d{2})?")

# Pillow format -> (encoder name, content type, save kwargs)
_FORMAT_MAP = {
    "JPEG": ("JPEG", "image/jpeg", {"quality": JPEG_QUALITY, "optimize": True, "progressive": True}),
    "PNG":  ("PNG",  "image/png",  {"optimize": True}),
    "WEBP": ("WEBP", "image/webp", {"quality": JPEG_QUALITY, "method": 6}),
    "GIF":  ("GIF",  "image/gif",  {}),
}
# Formats accepted directly by Rekognition DetectLabels (Image.Bytes <= 5 MiB).
_REKOGNITION_FORMATS = frozenset({"JPEG", "PNG"})

_region = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or "eu-west-1"
_s3 = boto3.client("s3", region_name=_region)
_rekognition = boto3.client("rekognition", region_name=_region)
_ddb = boto3.resource("dynamodb", region_name=_region).Table(CATALOG_TABLE) if CATALOG_TABLE else None


def _normalize_tag(label: str) -> str:
    """Normalize a Rekognition label into a valid gallery tag."""
    cleaned = label.strip().lower().replace(" ", "-")
    cleaned = re.sub(r"[^\w-]", "", cleaned, flags=re.UNICODE)
    return cleaned.strip("-_")


def _rekognition_bytes(thumb_img: Image.Image, thumb_bytes: bytes, fmt: str) -> bytes:
    """Return Rekognition-compatible bytes (JPEG or PNG) from the 400px thumbnail."""
    if fmt in _REKOGNITION_FORMATS:
        return thumb_bytes
    jpeg_bytes, _ = _encode(thumb_img, "JPEG")
    return jpeg_bytes


def _labels(image_bytes: bytes) -> list[str]:
    """Rekognition DetectLabels as normalized tags; raises on API errors."""
    resp = _rekognition.detect_labels(
        Image={"Bytes": image_bytes},
        MaxLabels=REKOGNITION_MAX_LABELS,
        MinConfidence=REKOGNITION_MIN_CONFIDENCE,
    )
    tags: list[str] = []
    seen: set[str] = set()
    for item in resp.get("Labels") or []:
        norm = _normalize_tag(item.get("Name", ""))
        if norm and norm not in seen and len(norm) <= 64:
            seen.add(norm)
            tags.append(norm)
            if len(tags) >= REKOGNITION_MAX_LABELS:
                break
    LOG.info("Rekognition detected %d labels: %s", len(tags), tags)
    return tags


def _detect_labels(image_bytes: bytes) -> list[str]:
    """Upload-time labels: [] when disabled or on any error (never fails processing)."""
    if not REKOGNITION_ENABLED:
        return []
    try:
        return _labels(image_bytes)
    except Exception:
        LOG.warning("Rekognition label detection failed (non-fatal)", exc_info=True)
        return []


def _extract_gps(img: Image.Image) -> tuple[float, float] | None:
    """Extract GPS coordinates from EXIF data. Returns (lat, lon) or None."""
    try:
        exif_data = img._getexif()
        if not exif_data:
            return None

        gps_info = {}
        for tag_id, value in exif_data.items():
            tag = TAGS.get(tag_id, tag_id)
            if tag == "GPSInfo":
                for gps_tag_id, gps_value in value.items():
                    gps_tag = GPSTAGS.get(gps_tag_id, gps_tag_id)
                    gps_info[gps_tag] = gps_value
                break

        if not gps_info or "GPSLatitude" not in gps_info or "GPSLongitude" not in gps_info:
            return None

        def _to_degrees(dms) -> float:
            d, m, s = [float(v) for v in dms]
            return d + m / 60.0 + s / 3600.0

        lat = _to_degrees(gps_info["GPSLatitude"])
        if gps_info.get("GPSLatitudeRef", "N") == "S":
            lat = -lat

        lon = _to_degrees(gps_info["GPSLongitude"])
        if gps_info.get("GPSLongitudeRef", "E") == "W":
            lon = -lon

        if -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0:
            return (lat, lon)
        return None
    except Exception:
        LOG.debug("no GPS EXIF in image", exc_info=True)
        return None


def _parse_exif_datetime(raw: Any) -> str | None:
    """EXIF "YYYY:MM:DD HH:MM[:SS]" -> "YYYY-MM-DDTHH:MM" (no zone). None if unusable."""
    if isinstance(raw, bytes):
        raw = raw.decode("ascii", "ignore")
    if not isinstance(raw, str):
        return None
    m = _EXIF_DT_RE.match(raw.strip(" \t\r\n\x00"))
    if not m:
        return None
    try:
        taken = datetime(*(int(g) for g in m.groups()))
    except ValueError:
        return None
    if taken.year < 1900 or taken > datetime.now() + timedelta(days=1):
        return None
    return taken.strftime("%Y-%m-%dT%H:%M")


def _extract_taken_at(img: Image.Image) -> str | None:
    """Capture time from EXIF: DateTimeOriginal, then DateTimeDigitized, then DateTime."""
    try:
        exif = img.getexif()
        sub = exif.get_ifd(_EXIF_SUB_IFD)
        for raw in (sub.get(_TAG_DATETIME_ORIGINAL),
                    sub.get(_TAG_DATETIME_DIGITIZED),
                    exif.get(_TAG_DATETIME)):
            taken = _parse_exif_datetime(raw)
            if taken:
                return taken
        return None
    except Exception:
        LOG.debug("no capture time in EXIF", exc_info=True)
        return None


def _mark_ready(photo_id: str, ext: str, width: int, height: int,
                gps: tuple[float, float] | None,
                ai_tags: list[str] | None = None,
                taken_at: str | None = None) -> None:
    """Mark the photo item ready and record dimensions (+ GPS, AI tags, capture time when present)."""
    if not _ddb:
        return
    sets = [
        "#ready = :true",
        "width = :w",
        "height = :h",
        "ext = if_not_exists(ext, :ext)",
        "updatedAt = :ts",
    ]
    vals: dict[str, Any] = {
        ":true": True,
        ":w": int(width),
        ":h": int(height),
        ":ext": ext,
        ":ts": int(time.time()),
    }
    if gps:
        sets.append("latitude = if_not_exists(latitude, :lat)")
        sets.append("longitude = if_not_exists(longitude, :lon)")
        vals[":lat"] = Decimal(str(round(gps[0], 6)))
        vals[":lon"] = Decimal(str(round(gps[1], 6)))
    if taken_at:
        sets.append("takenAt = if_not_exists(takenAt, :taken)")
        vals[":taken"] = taken_at
    if ai_tags:
        sets.append("ai_tags = :aitags")
        vals[":aitags"] = set(ai_tags)

    update_expr = "SET " + ", ".join(sets)
    if ai_tags and REKOGNITION_AUTO_MERGE:
        update_expr += " ADD categories :aitags"

    try:
        _ddb.update_item(
            Key={"pk": PHOTO_PK, "sk": photo_id},
            UpdateExpression=update_expr,
            ExpressionAttributeNames={"#ready": "ready"},
            ExpressionAttributeValues=vals,
        )
        LOG.info("marked %s ready (%dx%d)%s%s", photo_id, width, height,
                 " with GPS" if gps else "",
                 f" with {len(ai_tags)} AI tags" if ai_tags else "")
    except Exception:
        LOG.exception("failed to mark %s ready", photo_id)


def _mark_failed(photo_id: str, error_msg: str) -> None:
    """Record processing failure on photo item so it does not hang in ready=false indefinitely."""
    if not _ddb or not photo_id:
        return
    try:
        _ddb.update_item(
            Key={"pk": PHOTO_PK, "sk": photo_id},
            UpdateExpression="SET #ready = :false, #err = :err, updatedAt = :ts",
            ExpressionAttributeNames={"#ready": "ready", "#err": "processingError"},
            ExpressionAttributeValues={
                ":false": False,
                ":err": str(error_msg)[:200],
                ":ts": int(time.time()),
            },
        )
        LOG.warning("marked %s failed: %s", photo_id, error_msg)
    except Exception:
        LOG.exception("failed to mark %s failed in DynamoDB", photo_id)


def _resize(img: Image.Image, max_edge: int) -> Image.Image:
    w, h = img.size
    if max(w, h) <= max_edge:
        return img.copy()
    img = img.copy()
    img.thumbnail((max_edge, max_edge), Image.LANCZOS)
    return img


def _encode(img: Image.Image, fmt: str) -> tuple[bytes, str]:
    encoder, content_type, kwargs = _FORMAT_MAP.get(fmt, _FORMAT_MAP["JPEG"])
    out = io.BytesIO()

    if encoder == "JPEG" and img.mode not in ("RGB", "L"):
        img = img.convert("RGB")
    elif encoder == "PNG" and img.mode not in ("RGB", "RGBA", "L", "LA", "P"):
        img = img.convert("RGBA")

    img.save(out, format=encoder, **kwargs)
    return out.getvalue(), content_type


def _derivative_rel(photo_id: str, ext: str, edit_version: int = 0) -> str:
    if edit_version > 0:
        return f"{photo_id}-v{edit_version}.{ext}"
    return f"{photo_id}.{ext}"


def _read_photo_edits(photo_id: str) -> tuple[dict | None, int]:
    """Fetch stored edits and editVersion from DynamoDB (best-effort for S3 triggers)."""
    if not _ddb:
        return None, 0
    try:
        item = _ddb.get_item(Key={"pk": PHOTO_PK, "sk": photo_id}).get("Item") or {}
    except Exception:
        LOG.warning("failed to read edits for %s (continuing unedited)", photo_id, exc_info=True)
        return None, 0
    raw_edits = item.get("edits")
    try:
        ver = max(0, int(item.get("editVersion") or 0))
    except (TypeError, ValueError):
        ver = 0
    return photo_edits.normalize_edits(raw_edits), ver


def _process_one(
    key: str,
    *,
    edits_override: dict | None = None,
    has_edits_override: bool = False,
    edit_version_override: int | None = None,
    is_reprocess: bool = False,
) -> dict[str, Any]:
    if not key.startswith(ORIGINALS_PREFIX):
        LOG.info("ignoring %s (not under %s)", key, ORIGINALS_PREFIX)
        return {}

    rel = key[len(ORIGINALS_PREFIX):]
    if "/" in rel or "." not in rel:
        LOG.warning("skipping %s: expected originals/<id>.<ext>", key)
        return {}
    photo_id, _, ext = rel.rpartition(".")
    if not photo_id or not ext:
        LOG.warning("skipping %s: invalid layout", key)
        return {}

    LOG.info("processing s3://%s/%s%s", BUCKET, key, " (reprocess)" if is_reprocess else "")

    try:
        if has_edits_override:
            active_edits = photo_edits.normalize_edits(edits_override)
            edit_version = max(0, int(edit_version_override or 0))
        else:
            active_edits, edit_version = _read_photo_edits(photo_id)
            if edit_version_override is not None:
                edit_version = max(0, int(edit_version_override))

        obj = _s3.get_object(Bucket=BUCKET, Key=key)
        raw = obj["Body"].read()

        with Image.open(io.BytesIO(raw)) as src:
            src.load()
            gps = None if is_reprocess else _extract_gps(src)
            taken_at = None if is_reprocess else _extract_taken_at(src)
            oriented = ImageOps.exif_transpose(src)
            framed = photo_edits.apply_geometry(oriented, active_edits)
            width, height = framed.size
            fmt = (src.format or "JPEG").upper()
            if fmt not in _FORMAT_MAP:
                fmt = "JPEG"

            display_img = photo_edits.apply_preset(_resize(framed, DISPLAY_MAX), active_edits, is_thumb=False)
            display_bytes, display_ct = _encode(display_img, fmt)

            thumb_img = photo_edits.apply_preset(_resize(framed, THUMB_MAX), active_edits, is_thumb=True)
            thumb_bytes, thumb_ct = _encode(thumb_img, fmt)

        deriv_rel = _derivative_rel(photo_id, ext, edit_version)
        _s3.put_object(
            Bucket=BUCKET,
            Key=f"{DISPLAY_PREFIX}{deriv_rel}",
            Body=display_bytes,
            ContentType=display_ct,
            CacheControl="public, max-age=31536000, immutable",
        )
        _s3.put_object(
            Bucket=BUCKET,
            Key=f"{THUMBS_PREFIX}{deriv_rel}",
            Body=thumb_bytes,
            ContentType=thumb_ct,
            CacheControl="public, max-age=31536000, immutable",
        )

        LOG.info("done %s display=%dB thumb=%dB", deriv_rel, len(display_bytes), len(thumb_bytes))

        ai_tags = (
            []
            if is_reprocess or not REKOGNITION_ENABLED
            else _detect_labels(_rekognition_bytes(thumb_img, thumb_bytes, fmt))
        )
        _mark_ready(photo_id, ext, width, height, gps, ai_tags=ai_tags, taken_at=taken_at)
        return {"width": width, "height": height, "editVersion": edit_version, "derivative": deriv_rel}
    except Exception as err:
        if not is_reprocess:
            _mark_failed(photo_id, str(err))
        raise


_THUMB_KEY_RE = re.compile(r"^thumbs/[a-f0-9]{64}(?:-v\d+)?\.[a-z0-9]{1,5}$")
_PHOTO_ID_RE = re.compile(r"^[a-f0-9]{64}$")
_EXT_RE = re.compile(r"^[a-z0-9]{1,5}$")


def _reprocess_photo(spec: Any) -> dict:
    """Synchronous re-render of an existing photo's derivatives after an admin edit."""
    if not isinstance(spec, dict):
        raise ValueError("invalid reprocess payload")
    photo_id = str(spec.get("photoId") or "").strip().lower()
    ext = str(spec.get("ext") or "").strip().lower()
    if not _PHOTO_ID_RE.match(photo_id) or not _EXT_RE.match(ext):
        raise ValueError("invalid photoId or ext")
    try:
        edit_version = max(0, int(spec.get("editVersion") or 0))
    except (TypeError, ValueError) as exc:
        raise ValueError("invalid editVersion") from exc
    return _process_one(
        f"{ORIGINALS_PREFIX}{photo_id}.{ext}",
        edits_override=spec.get("edits"),
        has_edits_override=True,
        edit_version_override=edit_version,
        is_reprocess=True,
    )


def _labels_for_thumb(key: str) -> dict:
    """On-demand labels for an existing photo's thumbnail (admin "Enhance").

    Invoked synchronously by the API Lambda; runs even when upload-time
    tagging is disabled, since the admin asked for it. Errors propagate so
    the caller sees a FunctionError instead of an empty list.
    """
    if not _THUMB_KEY_RE.match(key or ""):
        raise ValueError("invalid thumbnail key")
    raw = _s3.get_object(Bucket=BUCKET, Key=key)["Body"].read()
    with Image.open(io.BytesIO(raw)) as img:
        img.load()
        fmt = (img.format or "").upper()
        data = raw if fmt in _REKOGNITION_FORMATS else _encode(img, "JPEG")[0]
    return {"labels": _labels(data)}


def handler(event: dict, _context) -> dict:
    if "detectLabels" in event:
        return _labels_for_thumb(event["detectLabels"])
    if "reprocess" in event:
        return _reprocess_photo(event["reprocess"])
    records = event.get("Records") or []
    processed = 0
    failures: list[str] = []
    for r in records:
        try:
            key = unquote_plus(r["s3"]["object"]["key"])
            _process_one(key)
            processed += 1
        except Exception as exc:  # noqa: BLE001
            LOG.exception("failed to process record")
            failures.append(str(exc))
    return {"processed": processed, "failures": failures}
