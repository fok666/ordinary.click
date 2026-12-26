"""Gallery API Lambda.

Tag-based data model. A photo is stored *once* and can carry any number of
overlapping tags and optionally one curated collection. A photo's effective
tags are the union of its stored tag set and any #hashtags in its
description. All membership + metadata lives in one DynamoDB table; S3 only
stores the image bytes.

ponytail: the DynamoDB attribute and the JSON wire field are still named
`categories` — renaming them means a data migration for zero user-visible
gain. Everything above the wire says "tags".

Public endpoints (cached at CloudFront):

    GET    /api/health                        -> { "status": "ok" }
    GET    /api/config                        -> Cognito client config for the SPA
    GET    /api/catalog                        -> { tags, collections, totals }
    GET    /api/photos                        -> { "photos": [...] }
    GET    /api/tags                          -> { "tags": [...] }
    GET    /api/tags/<name>                   -> { "name": ..., "images": [...] }
    GET    /api/collections                   -> { "collections": [...] }
    GET    /api/collections/<id>              -> { "id", "title", "images": [...] }
    GET    /api/geo                            -> { "images": [...] }  (all geo-tagged)

`categories` is accepted as a path alias for `tags` so old links keep working.

Admin endpoints (require a valid Cognito JWT — enforced by API Gateway *and*
re-checked here, see `_jwt_claims`):

    POST   /api/admin/uploads                 -> presigned POST for direct S3 upload
    PUT    /api/admin/photos/<id>             -> update photo metadata
    DELETE /api/admin/photos/<id>             -> delete a photo (all derivatives + item)
    POST   /api/admin/collections             -> create a collection
    PUT    /api/admin/collections/<id>        -> update a collection
    DELETE /api/admin/collections/<id>        -> delete a collection (unlinks photos)
    PUT    /api/admin/tags/<name>             -> rename a stored tag across all photos
    DELETE /api/admin/tags/<name>             -> remove a stored tag from all photos
    POST   /api/admin/tags/bulk               -> delete or merge many stored tags in one scan
    POST   /api/admin/photos/<id>/replace     -> gap-fill a ready new photo from <id>, then delete <id>

Instagram archive routes (/api/admin/archives/...) live in ig_archive.route; this
module supplies the S3 store and DynamoDB catalog ports and the zip presign.

DynamoDB layout (single table):

    Photo      pk="PHOTO"        sk=<id>            (id = sha256 hex of the bytes)
    Collection pk="COLLECTION"   sk=<collectionId>
    IG archive pk="IGARCHIVE"    sk=<archiveId>
    IG zip     pk="IGZIP"        sk=<archiveId>#<zipId>
    IG media   pk="IGMEDIA"      sk=<mediaId>       (curation ledger: skipped or imported)

S3 layout:

    originals/<id>.<ext>    # uploaded original (private, kept forever)
    display/<id>.<ext>      # display image, max 2048px on the long edge
    thumbs/<id>.<ext>       # thumbnail, max 400px on the long edge

Display + thumbnail derivatives are produced asynchronously by the processor
Lambda when an object is created under `originals/`.
"""

from __future__ import annotations

import base64
import json
import logging
import math
import os
import re
import time
import unicodedata
import uuid
from decimal import Decimal
from typing import Any
from urllib.parse import parse_qsl, unquote

import boto3
from boto3.dynamodb.conditions import Key
from botocore.config import Config

import ig_archive

LOG = logging.getLogger()
LOG.setLevel(os.environ.get("LOG_LEVEL", "INFO"))

BUCKET = os.environ["IMAGE_BUCKET"]
CATALOG_TABLE = os.environ.get("CATALOG_TABLE", "")
IMAGE_HOST = os.environ.get("IMAGE_HOST", "").rstrip("/")

COGNITO_DOMAIN = os.environ.get("COGNITO_DOMAIN", "")
COGNITO_CLIENT_ID = os.environ.get("COGNITO_CLIENT_ID", "")
# OAuth web client id for the Google Photos Picker (public); empty leaves it out of the config.
GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")
COGNITO_REGION = os.environ.get("COGNITO_REGION", "")
SITE_URL = os.environ.get("SITE_URL", "").rstrip("/")
# Processor Lambda name: it owns Pillow + Rekognition, so on-demand labels go through it.
PROCESSOR_FUNCTION = os.environ.get("PROCESSOR_FUNCTION", "")

ORIGINALS_PREFIX = "originals/"
DISPLAY_PREFIX = "display/"
THUMBS_PREFIX = "thumbs/"

PHOTO_PK = "PHOTO"
COLLECTION_PK = "COLLECTION"
IGARCHIVE_PK = "IGARCHIVE"
IGZIP_PK = "IGZIP"
IGMEDIA_PK = "IGMEDIA"

# content-type -> canonical file extension used for the stored object.
CONTENT_TYPE_EXT = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
}
ALLOWED_CONTENT_TYPES = set(CONTENT_TYPE_EXT)

MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MiB
PRESIGN_EXPIRES_SECONDS = 600
MAX_TAGS_PER_PHOTO = 25
MAX_DESCRIPTION_LEN = 2000
SUPPORTED_PRESETS = frozenset({"ifok"})
MIN_CROP_SIZE = 0.05

# [^\W_] = Unicode alnum (so "ü"/"ö" work); \w adds underscore.
_NAME_RE = re.compile(r"^[^\W_][\w .-]{0,63}$")
# "#cars" in a description tags the photo "cars". No spaces, must end on an
# alnum so sentence punctuation ("#cars.") stays out; the lookbehind keeps
# "&#39;"-style entities and infix hashes ("foo#bar") from matching.
_HASHTAG_RE = re.compile(r"(?<![&\w])#([^\W_](?:[\w.-]*[^\W_])?)")
_HASH_RE = re.compile(r"^[a-f0-9]{64}$")
_COLLECTION_ID_RE = re.compile(r"^[a-f0-9]{8,32}$")
_TAKEN_AT_RE = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}")  # EXIF or Instagram, no zone

_s3 = boto3.client(
    "s3",
    config=Config(retries={"max_attempts": 3, "mode": "standard"}, signature_version="s3v4"),
)
_dynamodb = boto3.resource("dynamodb")
_ddb = _dynamodb.Table(CATALOG_TABLE) if CATALOG_TABLE else None
# Synchronous invoke must finish inside the 30 s API timeout; no retry doubles the wait.
_lambda = boto3.client("lambda", config=Config(read_timeout=25, retries={"max_attempts": 1}))


# ---------------------------------------------------------------------------
# HTTP helpers
# ---------------------------------------------------------------------------

def _response(status: int, body: Any, *, cache_seconds: int = 0) -> dict:
    return {
        "statusCode": status,
        "headers": {
            "content-type": "application/json",
            "cache-control": f"public, max-age={cache_seconds}" if cache_seconds else "no-store",
            # Static, never reflected from the request: the CloudFront cache key
            # for /api/* excludes headers, so a reflected Origin would poison it.
            "access-control-allow-origin": SITE_URL or "*",
            "access-control-allow-headers": "content-type, authorization",
            "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
        },
        "body": json.dumps(body, separators=(",", ":")),
    }


def _public_url(prefix: str, obj: str) -> str:
    base = IMAGE_HOST or ""
    return f"{base}/{prefix}{obj}"


def _display_url(obj: str) -> str:
    # /images/* is rewritten to the display/ prefix at the CloudFront edge.
    return _public_url("images/", obj)


def _thumb_url(obj: str) -> str:
    return _public_url("thumbs/", obj)


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def _fold(name: str) -> str:
    """Comparison key for tag names: casefold + strip accents, so "ISS"/"iss"
    and "münchen"/"munchen" count as the same tag. Display keeps the original."""
    return "".join(c for c in unicodedata.normalize("NFKD", name.casefold())
                   if not unicodedata.combining(c))


def _safe_name(name: str) -> str | None:
    name = unicodedata.normalize("NFC", (name or "").strip())
    if not name or not _NAME_RE.match(name):
        return None
    return name


def _safe_collection_id(cid: Any) -> str | None:
    cid = str(cid or "").strip().lower()
    if not cid or not _COLLECTION_ID_RE.match(cid):
        return None
    return cid


def _safe_coordinate(val: Any) -> float | None:
    if val is None or val == "":
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    if not (-180.0 <= f <= 180.0):
        return None
    return f


def _clean_tags(raw: Any) -> list[str]:
    """Validate + de-duplicate a list of tag names (order preserved)."""
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        name = _safe_name(item if isinstance(item, str) else "")
        if name and _fold(name) not in seen:
            seen.add(_fold(name))
            out.append(name)
        if len(out) >= MAX_TAGS_PER_PHOTO:
            break
    return out


def _clean_description(raw: Any) -> str | None:
    if raw is None:
        return None
    # NFC so decomposed umlauts don't split #hashtags mid-character.
    return unicodedata.normalize("NFC", str(raw))[:MAX_DESCRIPTION_LEN]


def _edit_float(val: Any, default: float) -> float:
    if isinstance(val, Decimal):
        return float(val)
    if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val):
        return float(val)
    return default


_ADJUSTMENT_BOUNDS: dict[str, tuple[int, int]] = {
    "shadows": (-100, 100),
    "blacks": (-100, 100),
    "contrast": (-100, 100),
    "clarity": (-100, 100),
    "dehaze": (-100, 100),
    "vibrance": (-100, 100),
    "sharpness": (0, 150),
    "vignette": (-100, 100),
}

_PRESET_DEFAULTS: dict[str, dict[str, int]] = {
    "ifok": {
        "shadows": 9,
        "blacks": 8,
        "contrast": 17,
        "clarity": 12,
        "dehaze": 15,
        "vibrance": 6,
        "sharpness": 150,
        "vignette": -23,
    },
}


def _clean_edits(raw: Any) -> dict[str, Any] | None:
    """Validate and normalize a non-destructive edit recipe. Returns None when neutral."""
    if not isinstance(raw, dict):
        return None

    preset = raw.get("preset")
    if isinstance(preset, str):
        preset = preset.strip().lower()
    if preset not in SUPPORTED_PRESETS:
        preset = None

    try:
        r90 = int(raw.get("rotate90", 0)) % 360
    except (TypeError, ValueError):
        r90 = 0
    if r90 not in (0, 90, 180, 270):
        r90 = 0

    straighten = round(max(-45.0, min(45.0, _edit_float(raw.get("straighten"), 0.0))), 2)
    if abs(straighten) < 0.05:
        straighten = 0.0

    crop_raw = raw.get("crop")
    x, y, w, h = 0.0, 0.0, 1.0, 1.0
    if isinstance(crop_raw, dict):
        x = max(0.0, min(1.0 - MIN_CROP_SIZE, _edit_float(crop_raw.get("x"), 0.0)))
        y = max(0.0, min(1.0 - MIN_CROP_SIZE, _edit_float(crop_raw.get("y"), 0.0)))
        w = max(MIN_CROP_SIZE, min(1.0 - x, _edit_float(crop_raw.get("w"), 1.0)))
        h = max(MIN_CROP_SIZE, min(1.0 - y, _edit_float(crop_raw.get("h"), 1.0)))
        x, y, w, h = round(x, 5), round(y, 5), round(w, 5), round(h, 5)

    base_adj = _PRESET_DEFAULTS[preset] if preset in _PRESET_DEFAULTS else {k: 0 for k in _ADJUSTMENT_BOUNDS}
    clean_adj: dict[str, int] = {}
    raw_adj = raw.get("adjustments")
    if isinstance(raw_adj, dict):
        for key, (lo, hi) in _ADJUSTMENT_BOUNDS.items():
            if key in raw_adj:
                val = _edit_float(raw_adj.get(key), float("nan"))
                if math.isfinite(val):
                    clamped = max(lo, min(hi, int(round(val))))
                    if clamped != base_adj[key]:
                        clean_adj[key] = clamped

    has_crop = abs(x) > 1e-4 or abs(y) > 1e-4 or abs(w - 1.0) > 1e-4 or abs(h - 1.0) > 1e-4
    if preset is None and r90 == 0 and straighten == 0.0 and not has_crop and not clean_adj:
        return None

    out: dict[str, Any] = {}
    if preset is not None:
        out["preset"] = preset
    if clean_adj:
        out["adjustments"] = clean_adj
    if r90:
        out["rotate90"] = r90
    if straighten:
        out["straighten"] = straighten
    if has_crop:
        out["crop"] = {"x": x, "y": y, "w": w, "h": h}
    return out


def _edits_to_ddb(edits: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "preset" in edits:
        out["preset"] = edits["preset"]
    if "adjustments" in edits:
        out["adjustments"] = {k: int(v) for k, v in edits["adjustments"].items()}
    if "rotate90" in edits:
        out["rotate90"] = int(edits["rotate90"])
    if "straighten" in edits:
        out["straighten"] = Decimal(str(edits["straighten"]))
    if "crop" in edits:
        c = edits["crop"]
        out["crop"] = {k: Decimal(str(c[k])) for k in ("x", "y", "w", "h")}
    return out


def _edits_from_ddb(raw: Any) -> dict[str, Any] | None:
    return _clean_edits(raw)


# ---------------------------------------------------------------------------
# DynamoDB reads
# ---------------------------------------------------------------------------

def _query_all(pk: str, sk_prefix: str | None = None) -> list[dict]:
    if not _ddb:
        return []
    items: list[dict] = []
    cond = Key("pk").eq(pk)
    if sk_prefix:
        cond = cond & Key("sk").begins_with(sk_prefix)
    kwargs: dict[str, Any] = {"KeyConditionExpression": cond}
    while True:
        resp = _ddb.query(**kwargs)
        items.extend(resp.get("Items", []))
        lek = resp.get("LastEvaluatedKey")
        if not lek:
            break
        kwargs["ExclusiveStartKey"] = lek
    return items


def _all_photos() -> list[dict]:
    return _query_all(PHOTO_PK)


def _all_collections() -> list[dict]:
    return _query_all(COLLECTION_PK)


def _photo_key(item: dict) -> str:
    return f"{item['sk']}.{item.get('ext', 'jpg')}"


def _derivative_key(item: dict) -> str:
    try:
        ver = max(0, int(item.get("editVersion") or 0))
    except (TypeError, ValueError):
        ver = 0
    ext = item.get("ext", "jpg")
    return f"{item['sk']}-v{ver}.{ext}" if ver > 0 else f"{item['sk']}.{ext}"


def _photo_tags(item: dict) -> set[str]:
    """Effective tags: the stored set plus #hashtags found in the description."""
    tags = set(item.get("categories", set()))
    keys = {_fold(t) for t in tags}
    for t in _HASHTAG_RE.findall(str(item.get("description") or "")):
        # Stored spelling wins over a fold-equal hashtag variant.
        if _NAME_RE.match(t) and _fold(t) not in keys:
            keys.add(_fold(t))
            tags.add(t)
    return tags


def _photo_public(item: dict) -> dict:
    obj = _photo_key(item)
    deriv = _derivative_key(item)
    out: dict[str, Any] = {
        "id": item["sk"],
        "filename": item.get("filename", obj),
        "url": _display_url(deriv),
        "thumb": _thumb_url(deriv),
        # `categories` is the stored, editable set; `tags` adds description hashtags.
        "categories": sorted(item.get("categories", set())),
        "tags": sorted(_photo_tags(item)),
        "ready": bool(item.get("ready", False)),
    }
    desc = item.get("description")
    if desc:
        out["description"] = str(desc)
    if "latitude" in item and "longitude" in item:
        out["latitude"] = float(item["latitude"])
        out["longitude"] = float(item["longitude"])
    if item.get("collectionId"):
        out["collectionId"] = item["collectionId"]
        if "collectionOrder" in item:
            out["collectionOrder"] = int(item["collectionOrder"])
    if "width" in item and "height" in item:
        out["width"] = int(item["width"])
        out["height"] = int(item["height"])
    if "createdAt" in item:
        out["createdAt"] = int(item["createdAt"])
    if "updatedAt" in item:
        out["updatedAt"] = int(item["updatedAt"])
    if "ai_tags" in item and item["ai_tags"]:
        out["ai_tags"] = sorted(item["ai_tags"])
    taken = item.get("takenAt")
    if isinstance(taken, str) and _TAKEN_AT_RE.fullmatch(taken):
        out["takenAt"] = taken
    edits = _edits_from_ddb(item.get("edits"))
    if edits:
        out["edits"] = edits
    try:
        ver = int(item.get("editVersion") or 0)
    except (TypeError, ValueError):
        ver = 0
    if ver > 0:
        out["editVersion"] = ver
    return out


def _tags_from(photos: list[dict]) -> list[dict]:
    cats: dict[str, dict] = {}
    photo_keys: list[set[str]] = []  # each ready photo's tag fold keys
    for p in photos:
        if not p.get("ready"):
            continue
        obj = _derivative_key(p)
        keys: set[str] = set()
        for name in _photo_tags(p):
            # Grouped by fold key so spelling variants collapse into one
            # entry; the first-seen spelling is the display name.
            k = _fold(name)
            keys.add(k)
            entry = cats.setdefault(k, {"name": name, "count": 0, "_cover": None})
            entry["count"] += 1
            if entry["_cover"] is None:
                entry["_cover"] = obj
        if keys:
            photo_keys.append(keys)
    # A single-photo tag is clutter when that photo is reachable through its
    # other tags: mark it hidden (public Tags page filters, admins see all).
    hidden = {k for keys in photo_keys if len(keys) > 1
              for k in keys if cats[k]["count"] == 1}
    # ...but never orphan a photo: if ALL its tags got hidden, un-hide the
    # alphabetically first one. Safe: a hidden tag belongs to one photo only.
    for keys in photo_keys:
        if keys <= hidden:
            hidden.discard(min(keys, key=lambda k: cats[k]["name"].lower()))
    result = []
    for k, e in sorted(cats.items(), key=lambda kv: kv[1]["name"].lower()):
        cover = e["_cover"]
        result.append({
            "name": e["name"],
            "count": e["count"],
            "cover": _thumb_url(cover) if cover else None,
            "coverFallback": _display_url(cover) if cover else None,
            **({"hidden": True} if k in hidden else {}),
        })
    return result


def _collections_from(photos: list[dict], coll_items: list[dict]) -> list[dict]:
    members: dict[str, list[tuple]] = {}
    for p in photos:
        cid = p.get("collectionId")
        if not cid:
            continue
        members.setdefault(cid, []).append((
            int(p.get("collectionOrder", 0)),
            p["sk"],
            _derivative_key(p),
            bool(p.get("ready")),
        ))
    result = []
    for c in coll_items:
        cid = c["sk"]
        mem = sorted(members.get(cid, []))
        ready_mem = [m for m in mem if m[3]]
        # The stored cover counts only while it is still a ready member.
        stored = next((m for m in ready_mem if m[1] == c.get("coverPhotoId")), None)
        chosen = stored or (ready_mem[0] if ready_mem else None)
        cover = chosen[2] if chosen else None
        result.append({
            "id": cid,
            "title": str(c.get("title", cid)),
            "description": str(c.get("description", "")) or None,
            "count": len(ready_mem),
            "cover": _thumb_url(cover) if cover else None,
            "coverFallback": _display_url(cover) if cover else None,
            "coverPhotoId": stored[1] if stored else None,
        })
    result.sort(key=lambda x: x["title"].lower())
    return result


def _catalog() -> dict:
    photos = _all_photos()
    colls = _all_collections()
    tags = _tags_from(photos)
    collections = _collections_from(photos, colls)
    ready = sum(1 for p in photos if p.get("ready"))
    return {
        "tags": tags,
        "categories": tags,  # ponytail: legacy alias for cached clients, drop later
        "collections": collections,
        "totals": {
            "photos": ready,
            "tags": len(tags),
            "categories": len(tags),  # ponytail: legacy alias, drop later
            "collections": len(collections),
        },
    }


def _list_tag(name: str) -> dict | None:
    safe = _safe_name(name)
    if not safe:
        return None
    key = _fold(safe)
    photos = _all_photos()
    matched = [p for p in photos if key in {_fold(t) for t in _photo_tags(p)}]
    if not matched:
        return None
    imgs = [_photo_public(p) for p in matched]
    # ready photos first (by id), pending ones last.
    imgs.sort(key=lambda i: (not i["ready"], i["id"]))
    return {"name": safe, "images": imgs}


def _collection_detail(cid: str) -> dict | None:
    safe = _safe_collection_id(cid)
    if not safe or not _ddb:
        return None
    citem = _ddb.get_item(Key={"pk": COLLECTION_PK, "sk": safe}).get("Item")
    if not citem:
        return None
    photos = _all_photos()
    mem = [p for p in photos if p.get("collectionId") == safe]
    mem.sort(key=lambda p: (not p.get("ready"), int(p.get("collectionOrder", 0)), p["sk"]))
    cover_id = citem.get("coverPhotoId")
    return {
        "id": safe,
        "title": str(citem.get("title", safe)),
        "description": str(citem.get("description", "")) or None,
        "coverPhotoId": cover_id if any(p["sk"] == cover_id and p.get("ready") for p in mem) else None,
        "images": [_photo_public(p) for p in mem],
    }


def _list_geotagged() -> list[dict]:
    photos = _all_photos()
    out = []
    for p in photos:
        if not p.get("ready") or "latitude" not in p or "longitude" not in p:
            continue
        pub = _photo_public(p)
        out.append(pub)
    return out


def _config() -> dict:
    # Cognito sends the browser back to the admin portal after login and logout.
    admin_url = f"{SITE_URL}/admin/" if SITE_URL else "/admin/"
    config = {
        "cognito": {
            "domain": COGNITO_DOMAIN,
            "clientId": COGNITO_CLIENT_ID,
            "region": COGNITO_REGION,
            "redirectUri": admin_url,
            "logoutUri": admin_url,
        }
    }
    if GOOGLE_CLIENT_ID:
        config["googleClientId"] = GOOGLE_CLIENT_ID
    return config


def _admin_photos() -> list[dict]:
    """Every photo, ready or not, newest first; failed ones carry processingError."""
    photos = []
    for item in _all_photos():
        photo = _photo_public(item)
        if item.get("processingError"):
            photo["processingError"] = str(item["processingError"])
        photos.append(photo)
    photos.sort(key=lambda x: (-int(x.get("createdAt") or 0), x["id"]))
    return photos


# ---------------------------------------------------------------------------
# DynamoDB writes
# ---------------------------------------------------------------------------

def _upsert_photo_on_upload(hash_: str, ext: str, filename: str, content_type: str,
                            categories: list[str], collection_id: str | None,
                            description: str | None, lat: float | None, lng: float | None,
                            edits: dict[str, Any] | None = None) -> None:
    """Create or merge a photo item at upload time.

    Immutable-ish identity fields use if_not_exists so a re-upload of the same
    bytes doesn't clobber them; categories are ADDed (merged) into the set;
    supplied metadata overwrites.
    """
    if not _ddb:
        return
    sets = [
        "createdAt = if_not_exists(createdAt, :now)",
        "filename = if_not_exists(filename, :fn)",
        "ext = if_not_exists(ext, :ext)",
        "contentType = if_not_exists(contentType, :ct)",
        "#ready = if_not_exists(#ready, :false)",
    ]
    names = {"#ready": "ready"}
    vals: dict[str, Any] = {
        ":now": int(time.time()),
        ":fn": filename,
        ":ext": ext,
        ":ct": content_type,
        ":false": False,
    }
    if description is not None:
        sets.append("description = :desc")
        vals[":desc"] = description
    if collection_id:
        sets.append("collectionId = :cid")
        vals[":cid"] = collection_id
    if lat is not None and lng is not None:
        sets.append("latitude = :lat")
        sets.append("longitude = :lng")
        vals[":lat"] = Decimal(str(lat))
        vals[":lng"] = Decimal(str(lng))
    if edits:
        sets.append("edits = :edits")
        vals[":edits"] = _edits_to_ddb(edits)

    expr = "SET " + ", ".join(sets)
    if categories:
        expr += " ADD categories :cats"
        vals[":cats"] = set(categories)

    _ddb.update_item(
        Key={"pk": PHOTO_PK, "sk": hash_},
        UpdateExpression=expr,
        ExpressionAttributeNames=names,
        ExpressionAttributeValues=vals,
    )


def _presign_upload(body: dict) -> dict:
    hash_ = str(body.get("hash", "")).strip().lower()
    if not _HASH_RE.match(hash_):
        return _response(400, {"error": "invalid or missing content hash"})

    content_type = str(body.get("contentType", "")).lower()
    if content_type not in ALLOWED_CONTENT_TYPES:
        return _response(400, {"error": "unsupported content type"})
    ext = CONTENT_TYPE_EXT[content_type]

    filename = str(body.get("filename", "") or f"{hash_[:12]}.{ext}")[:160]
    categories = _clean_tags(body.get("categories"))
    collection_id = _safe_collection_id(body.get("collectionId")) if body.get("collectionId") else None
    description = _clean_description(body.get("description"))
    lat = _safe_coordinate(body.get("latitude"))
    lng = _safe_coordinate(body.get("longitude"))
    if (lat is None) != (lng is None):
        lat = lng = None
    if lat is not None and not (-90.0 <= lat <= 90.0):
        lat = lng = None

    key = f"{ORIGINALS_PREFIX}{hash_}.{ext}"
    post = _s3.generate_presigned_post(
        Bucket=BUCKET,
        Key=key,
        Fields={"Content-Type": content_type},
        Conditions=[
            {"Content-Type": content_type},
            ["content-length-range", 1, MAX_UPLOAD_BYTES],
        ],
        ExpiresIn=PRESIGN_EXPIRES_SECONDS,
    )

    edits = _clean_edits(body.get("edits"))
    _upsert_photo_on_upload(hash_, ext, filename, content_type,
                            categories, collection_id, description, lat, lng, edits=edits)

    return _response(200, {
        "url": post["url"],
        "fields": post["fields"],
        "key": key,
        "id": hash_,
    })


def _update_photo(photo_id: str, body: dict) -> dict:
    pid = str(photo_id or "").strip().lower()
    if not _HASH_RE.match(pid) or not _ddb:
        return _response(400, {"error": "invalid photo id"})

    item = _ddb.get_item(Key={"pk": PHOTO_PK, "sk": pid}).get("Item")
    if not item:
        return _response(404, {"error": "photo not found"})

    sets: list[str] = []
    removes: list[str] = []
    names: dict[str, str] = {}
    vals: dict[str, Any] = {}

    if "categories" in body:
        cats = _clean_tags(body.get("categories"))
        if cats:
            sets.append("categories = :cats")
            vals[":cats"] = set(cats)
        else:
            removes.append("categories")
    elif body.get("approveAiTags") and item.get("ai_tags"):
        existing_cats = set(item.get("categories") or set())
        ai_set = set(item.get("ai_tags") or set())
        merged = existing_cats | ai_set
        clean_merged = _clean_tags(list(merged))
        if clean_merged:
            sets.append("categories = :cats")
            vals[":cats"] = set(clean_merged)
        removes.append("ai_tags")

    if "ai_tags" in body and "approveAiTags" not in body:
        raw_ai = body.get("ai_tags")
        if isinstance(raw_ai, list):
            clean_ai = _clean_tags(raw_ai)
            if clean_ai:
                sets.append("ai_tags = :aitags")
                vals[":aitags"] = set(clean_ai)
            else:
                removes.append("ai_tags")
        elif raw_ai is None:
            removes.append("ai_tags")

    if "description" in body:
        desc = _clean_description(body.get("description"))
        if desc:
            sets.append("description = :desc")
            vals[":desc"] = desc
        else:
            removes.append("description")

    if "collectionId" in body:
        cid = _safe_collection_id(body.get("collectionId")) if body.get("collectionId") else None
        if cid:
            sets.append("collectionId = :cid")
            vals[":cid"] = cid
            order = body.get("collectionOrder")
            if order is not None:
                try:
                    vals[":co"] = int(order)
                except (TypeError, ValueError):
                    pass
                else:
                    sets.append("collectionOrder = :co")
        else:
            removes.append("collectionId")
            removes.append("collectionOrder")
    elif "collectionOrder" in body:
        # Append the clause only once the value parses, or DynamoDB rejects the
        # whole update for a placeholder with no matching value (a 500, not a 400).
        try:
            vals[":co"] = int(body["collectionOrder"])
        except (TypeError, ValueError):
            pass
        else:
            sets.append("collectionOrder = :co")

    if "latitude" in body or "longitude" in body:
        lat = _safe_coordinate(body.get("latitude"))
        lng = _safe_coordinate(body.get("longitude"))
        if lat is not None and lng is not None and -90.0 <= lat <= 90.0:
            sets.append("latitude = :lat")
            sets.append("longitude = :lng")
            vals[":lat"] = Decimal(str(lat))
            vals[":lng"] = Decimal(str(lng))
        else:
            removes.append("latitude")
            removes.append("longitude")

    if not sets and not removes:
        return _response(200, _photo_public(item))

    clauses = []
    if sets:
        clauses.append("SET " + ", ".join(sets))
    if removes:
        clauses.append("REMOVE " + ", ".join(removes))

    kwargs: dict[str, Any] = {
        "Key": {"pk": PHOTO_PK, "sk": pid},
        "UpdateExpression": " ".join(clauses),
        "ReturnValues": "ALL_NEW",
    }
    if vals:
        kwargs["ExpressionAttributeValues"] = vals
    if names:
        kwargs["ExpressionAttributeNames"] = names

    resp = _ddb.update_item(**kwargs)
    return _response(200, _photo_public(resp["Attributes"]))


def _replace_merge(old: dict, new: dict) -> dict:
    """Attributes to SET on the new item when it replaces the old one (gap-fill).

    A value already on the new item is never overwritten and an empty old value
    never counts. Pairs (collectionId/collectionOrder, latitude/longitude) move
    together, only when the new item lacks the first key. Tags are unioned and
    createdAt keeps the older stamp. Raises ValueError when both items carry
    different Instagram media ids.
    """
    def has(item: dict, key: str) -> bool:
        return item.get(key) not in (None, "") and item.get(key) != set()

    out: dict = {}
    if has(old, "igMediaId"):
        if has(new, "igMediaId"):
            if old["igMediaId"] != new["igMediaId"]:
                raise ValueError("instagram link conflict")
        else:
            out["igMediaId"] = old["igMediaId"]
    for keys in (("description",), ("takenAt",),
                 ("collectionId", "collectionOrder"), ("latitude", "longitude")):
        if has(old, keys[0]) and not has(new, keys[0]):
            for key in keys:
                if has(old, key):
                    out[key] = old[key]
    new_cats = set(new.get("categories") or ())
    union = new_cats | set(old.get("categories") or ())
    if union != new_cats:
        out["categories"] = union
    if has(old, "createdAt") and (not has(new, "createdAt") or old["createdAt"] < new["createdAt"]):
        out["createdAt"] = old["createdAt"]
    return out


def _detect_photo_labels(photo_id: str) -> dict:
    """Admin "Enhance": fresh Rekognition labels for a ready photo's thumbnail.

    Returns {"labels": [...]} only; nothing is stored. The tag editor merges
    them into its chips and the admin saves (or not) as usual.
    """
    pid = str(photo_id or "").strip().lower()
    if not _HASH_RE.match(pid) or not _ddb:
        return _response(400, {"error": "invalid photo id"})
    if not PROCESSOR_FUNCTION:
        return _response(503, {"error": "label detection is not configured"})
    item = _ddb.get_item(Key={"pk": PHOTO_PK, "sk": pid}).get("Item")
    if not item:
        return _response(404, {"error": "photo not found"})
    if not item.get("ready"):
        return _response(409, {"error": "photo is still processing"})
    try:
        resp = _lambda.invoke(
            FunctionName=PROCESSOR_FUNCTION,
            Payload=json.dumps({"detectLabels": f"{THUMBS_PREFIX}{_derivative_key(item)}"}).encode(),
        )
        payload = json.loads(resp["Payload"].read() or b"{}")
    except Exception:  # noqa: BLE001
        LOG.exception("label detection invoke failed for %s", pid)
        return _response(502, {"error": "label detection failed"})
    if resp.get("FunctionError") or not isinstance(payload, dict):
        LOG.warning("label detection failed for %s: %s", pid, payload)
        return _response(502, {"error": "label detection failed"})
    labels = [t for t in payload.get("labels") or [] if isinstance(t, str) and _NAME_RE.match(t)]
    return _response(200, {"labels": labels})


def _replace_photo(old_id: str, body: dict) -> dict:
    """Admin "Replace": move the old photo's metadata onto a ready new photo, then delete the old.

    Writes in order: new item (merge), collection covers, Instagram ledger, then the
    old photo's delete, so a failure part-way leaves the old photo in place.
    """
    old_pid = str(old_id or "").strip().lower()
    new_pid = str((body or {}).get("newId") or "").strip().lower()
    if not _HASH_RE.match(old_pid) or not _HASH_RE.match(new_pid) or not _ddb:
        return _response(400, {"error": "invalid photo id"})
    if old_pid == new_pid:
        return _response(400, {"error": "same photo"})
    old = _ddb.get_item(Key={"pk": PHOTO_PK, "sk": old_pid}).get("Item")
    if not old:
        return _response(404, {"error": "photo not found"})
    new = _ddb.get_item(Key={"pk": PHOTO_PK, "sk": new_pid}).get("Item")
    if new and new.get("processingError"):
        return _response(409, {"error": f"processing failed: {new['processingError']}"})
    if not new or not new.get("ready"):
        return _response(409, {"error": "not ready", "retry": True})
    try:
        merged = _replace_merge(old, new)
    except ValueError:
        return _response(409, {"error": "instagram link conflict"})
    if old.get("igMediaId"):
        # Refuse before any write; the conditional ledger update below stays as the race guard.
        row = _ddb.get_item(Key={"pk": IGMEDIA_PK, "sk": str(old["igMediaId"])}).get("Item")
        if row and not (row.get("state") == "imported" and row.get("photoId") in (old_pid, new_pid)):
            return _response(409, {"error": "instagram ledger changed"})

    if merged:
        names = {f"#a{i}": k for i, k in enumerate(merged)}
        vals = {f":v{i}": v for i, v in enumerate(merged.values())}
        sets = ", ".join(f"#a{i} = :v{i}" for i in range(len(merged)))
        try:
            _ddb.update_item(
                Key={"pk": PHOTO_PK, "sk": new_pid},
                UpdateExpression=f"SET {sets}",
                ConditionExpression="attribute_exists(sk)",
                ExpressionAttributeNames=names,
                ExpressionAttributeValues=vals,
            )
        except Exception as exc:  # noqa: BLE001
            if not _conditional_failed(exc):
                raise
            return _response(409, {"error": "not ready", "retry": True})
    for coll in _all_collections():
        if coll.get("coverPhotoId") == old_pid:
            _ddb.update_item(
                Key={"pk": COLLECTION_PK, "sk": coll["sk"]},
                UpdateExpression="SET coverPhotoId = :new",
                ExpressionAttributeValues={":new": new_pid},
            )
    if old.get("igMediaId"):
        try:
            _ddb.update_item(
                Key={"pk": IGMEDIA_PK, "sk": str(old["igMediaId"])},
                UpdateExpression="SET #s = :imported, photoId = :new, updatedAt = :now",
                ConditionExpression="attribute_not_exists(sk) OR (#s = :imported AND photoId IN (:old, :new))",
                ExpressionAttributeNames={"#s": "state"},
                ExpressionAttributeValues={":imported": "imported", ":new": new_pid,
                                           ":old": old_pid, ":now": int(time.time())},
            )
        except Exception as exc:  # noqa: BLE001
            if not _conditional_failed(exc):
                raise
            return _response(409, {"error": "instagram ledger changed"})

    deleted = _delete_photo(old_pid)
    if deleted["statusCode"] != 200:
        return deleted
    item = _ddb.get_item(Key={"pk": PHOTO_PK, "sk": new_pid}).get("Item") or new
    return _response(200, _photo_public(item))


def _get_photo_original(photo_id: str) -> dict:
    """Short-lived presigned GET URL for an untouched original (admin photo editor)."""
    pid = str(photo_id or "").strip().lower()
    if not _HASH_RE.match(pid) or not _ddb:
        return _response(400, {"error": "invalid photo id"})
    item = _ddb.get_item(Key={"pk": PHOTO_PK, "sk": pid}).get("Item")
    if not item:
        return _response(404, {"error": "photo not found"})
    key = f"{ORIGINALS_PREFIX}{_photo_key(item)}"
    url = _s3.generate_presigned_url(
        "get_object",
        Params={"Bucket": BUCKET, "Key": key},
        ExpiresIn=PRESIGN_EXPIRES_SECONDS,
    )
    out: dict[str, Any] = {
        "id": pid,
        "url": url,
        "edits": _edits_from_ddb(item.get("edits")),
    }
    if "width" in item and "height" in item:
        out["width"] = int(item["width"])
        out["height"] = int(item["height"])
    return _response(200, out)


def _update_photo_edits(photo_id: str, body: dict) -> dict:
    """Save non-destructive edits and synchronously re-render versioned derivatives."""
    pid = str(photo_id or "").strip().lower()
    if not _HASH_RE.match(pid) or not _ddb:
        return _response(400, {"error": "invalid photo id"})
    if not PROCESSOR_FUNCTION:
        return _response(503, {"error": "photo reprocessing is not configured"})
    item = _ddb.get_item(Key={"pk": PHOTO_PK, "sk": pid}).get("Item")
    if not item:
        return _response(404, {"error": "photo not found"})

    raw_edits = body.get("edits") if isinstance(body, dict) else None
    clean = _clean_edits(raw_edits)
    ext = str(item.get("ext", "jpg"))
    old_deriv = _derivative_key(item)
    try:
        old_ver = max(0, int(item.get("editVersion") or 0))
    except (TypeError, ValueError):
        old_ver = 0
    new_ver = old_ver + 1

    try:
        resp = _lambda.invoke(
            FunctionName=PROCESSOR_FUNCTION,
            Payload=json.dumps({
                "reprocess": {
                    "photoId": pid,
                    "ext": ext,
                    "edits": clean,
                    "editVersion": new_ver,
                }
            }).encode(),
        )
        payload = json.loads(resp["Payload"].read() or b"{}")
    except Exception:  # noqa: BLE001
        LOG.exception("photo reprocess invoke failed for %s", pid)
        return _response(502, {"error": "photo reprocessing failed"})
    if resp.get("FunctionError") or not isinstance(payload, dict) or not payload.get("width"):
        LOG.warning("photo reprocess failed for %s: %s", pid, payload)
        return _response(502, {"error": "photo reprocessing failed"})

    sets = [
        "editVersion = :ver",
        "width = :w",
        "height = :h",
        "updatedAt = :ts",
        "#ready = :true",
    ]
    removes: list[str] = []
    vals: dict[str, Any] = {
        ":ver": new_ver,
        ":w": int(payload["width"]),
        ":h": int(payload["height"]),
        ":ts": int(time.time()),
        ":true": True,
    }
    if clean:
        sets.append("edits = :edits")
        vals[":edits"] = _edits_to_ddb(clean)
    else:
        removes.append("edits")

    clauses = ["SET " + ", ".join(sets)]
    if removes:
        clauses.append("REMOVE " + ", ".join(removes))

    updated = _ddb.update_item(
        Key={"pk": PHOTO_PK, "sk": pid},
        UpdateExpression=" ".join(clauses),
        ExpressionAttributeNames={"#ready": "ready"},
        ExpressionAttributeValues=vals,
        ReturnValues="ALL_NEW",
    )["Attributes"]

    new_deriv = _derivative_key(updated)
    if old_deriv != new_deriv:
        try:
            _s3.delete_objects(
                Bucket=BUCKET,
                Delete={
                    "Objects": [
                        {"Key": f"{DISPLAY_PREFIX}{old_deriv}"},
                        {"Key": f"{THUMBS_PREFIX}{old_deriv}"},
                    ],
                    "Quiet": True,
                },
            )
        except Exception:  # noqa: BLE001
            LOG.warning("failed to clean up old derivatives %s", old_deriv, exc_info=True)

    return _response(200, _photo_public(updated))


def _delete_photo(photo_id: str) -> dict:
    pid = str(photo_id or "").strip().lower()
    if not _HASH_RE.match(pid) or not _ddb:
        return _response(400, {"error": "invalid photo id"})

    item = _ddb.get_item(Key={"pk": PHOTO_PK, "sk": pid}).get("Item")
    if not item:
        return _response(404, {"error": "photo not found"})

    obj = _photo_key(item)
    deriv = _derivative_key(item)
    keys = list({
        f"{ORIGINALS_PREFIX}{obj}",
        f"{DISPLAY_PREFIX}{deriv}",
        f"{THUMBS_PREFIX}{deriv}",
        f"{DISPLAY_PREFIX}{obj}",
        f"{THUMBS_PREFIX}{obj}",
    })
    _s3.delete_objects(
        Bucket=BUCKET,
        Delete={"Objects": [{"Key": k} for k in keys], "Quiet": True},
    )
    _ddb.delete_item(Key={"pk": PHOTO_PK, "sk": pid})
    return _response(200, {"deleted": pid})


# --- Collections -----------------------------------------------------------

def _create_collection(body: dict) -> dict:
    if not _ddb:
        return _response(500, {"error": "no catalog table"})
    title = str(body.get("title", "") or "").strip()[:120]
    if not title:
        return _response(400, {"error": "title is required"})
    description = _clean_description(body.get("description")) or ""
    cid = uuid.uuid4().hex
    _ddb.put_item(Item={
        "pk": COLLECTION_PK,
        "sk": cid,
        "title": title,
        "description": description,
        "createdAt": int(time.time()),
    })
    return _response(201, {"id": cid, "title": title, "description": description or None})


def _update_collection(cid: str, body: dict) -> dict:
    safe = _safe_collection_id(cid)
    if not safe or not _ddb:
        return _response(400, {"error": "invalid collection id"})
    existing = _ddb.get_item(Key={"pk": COLLECTION_PK, "sk": safe}).get("Item")
    if not existing:
        return _response(404, {"error": "collection not found"})

    sets: list[str] = []
    removes: list[str] = []
    vals: dict[str, Any] = {}
    if "title" in body:
        title = str(body.get("title", "") or "").strip()[:120]
        if not title:
            return _response(400, {"error": "title cannot be empty"})
        sets.append("title = :t")
        vals[":t"] = title
    if "description" in body:
        desc = _clean_description(body.get("description")) or ""
        sets.append("description = :d")
        vals[":d"] = desc
    if "coverPhotoId" in body:
        cover = str(body.get("coverPhotoId", "") or "").strip().lower()
        if cover and _HASH_RE.match(cover):
            sets.append("coverPhotoId = :c")
            vals[":c"] = cover
        else:
            removes.append("coverPhotoId")

    if not sets and not removes:
        return _response(200, {"id": safe})

    clauses = []
    if sets:
        clauses.append("SET " + ", ".join(sets))
    if removes:
        clauses.append("REMOVE " + ", ".join(removes))
    kwargs: dict[str, Any] = {
        "Key": {"pk": COLLECTION_PK, "sk": safe},
        "UpdateExpression": " ".join(clauses),
        "ReturnValues": "ALL_NEW",
    }
    if vals:
        kwargs["ExpressionAttributeValues"] = vals
    resp = _ddb.update_item(**kwargs)
    attrs = resp["Attributes"]
    return _response(200, {
        "id": safe,
        "title": str(attrs.get("title", safe)),
        "description": str(attrs.get("description", "")) or None,
        "coverPhotoId": attrs.get("coverPhotoId"),
    })


def _delete_collection(cid: str) -> dict:
    safe = _safe_collection_id(cid)
    if not safe or not _ddb:
        return _response(400, {"error": "invalid collection id"})
    # Unlink member photos.
    for p in _all_photos():
        if p.get("collectionId") == safe:
            _ddb.update_item(
                Key={"pk": PHOTO_PK, "sk": p["sk"]},
                UpdateExpression="REMOVE collectionId, collectionOrder",
            )
    _ddb.delete_item(Key={"pk": COLLECTION_PK, "sk": safe})
    return _response(200, {"deleted": safe})


# --- Tags (bulk operations across photos) ----------------------------------
# These touch the *stored* tag set only. Hashtag-derived tags live in the
# description text and stay as written — edit the description to change them.

def _rename_tag(name: str, body: dict) -> dict:
    old = _safe_name(name)
    new = _safe_name(body.get("newName", ""))
    if not old or not new or not _ddb:
        return _response(400, {"error": "invalid category name(s)"})
    if old == new:
        return _response(200, {"renamed": 0})
    old_key = _fold(old)
    count = 0
    for p in _all_photos():
        # The catalog shows one entry per fold key, so move every stored
        # spelling variant ("iss", "ISS"), not just the exact string.
        stored = set(p.get("categories", set()))
        hits = {t for t in stored if _fold(t) == old_key}
        if not hits or hits == {new}:
            continue
        # One SET on a single path: DynamoDB rejects DELETE + ADD on the
        # same attribute in one expression (overlapping document paths).
        _ddb.update_item(
            Key={"pk": PHOTO_PK, "sk": p["sk"]},
            UpdateExpression="SET categories = :cats",
            ExpressionAttributeValues={":cats": (stored - hits) | {new}},
        )
        count += 1
    return _response(200, {"renamed": count, "from": old, "to": new})


def _delete_tag(name: str) -> dict:
    old = _safe_name(name)
    if not old or not _ddb:
        return _response(400, {"error": "invalid category name"})
    old_key = _fold(old)
    count = 0
    for p in _all_photos():
        hits = {t for t in p.get("categories", set()) if _fold(t) == old_key}
        if hits:
            _ddb.update_item(
                Key={"pk": PHOTO_PK, "sk": p["sk"]},
                UpdateExpression="DELETE categories :old",
                ExpressionAttributeValues={":old": hits},
            )
            count += 1
    return _response(200, {"removed": count, "category": old})


# Wall-clock budget for the bulk route's write loop (seconds since it started).
_BULK_BUDGET_SECONDS = 20
_BULK_MAX_NAMES = 500


def _parse_bulk_request(body: Any) -> tuple[str, dict[str, str], str | None] | dict:
    """Validate a bulk body in the spec's order.

    Returns (op, first, into) where `first` maps each fold key to the first
    spelling given, or a 400 response.
    """
    if not isinstance(body, dict) or body.get("op") not in ("delete", "merge"):
        return _response(400, {"error": "invalid op"})
    op = body["op"]
    raw = body.get("names")
    if not isinstance(raw, list):
        return _response(400, {"error": "invalid category name(s)"})
    if len(raw) > _BULK_MAX_NAMES:
        return _response(400, {"error": f"too many names (max {_BULK_MAX_NAMES})"})
    names = [_safe_name(n) if isinstance(n, str) else None for n in raw]
    into = _safe_name(body["into"]) if op == "merge" and isinstance(body.get("into"), str) else None
    if not names or None in names or (op == "merge" and not into) or not _ddb:
        return _response(400, {"error": "invalid category name(s)"})
    first: dict[str, str] = {}
    for n in names:
        first.setdefault(_fold(n), n)
    return op, first, into


def _bulk_tags(body: Any) -> dict:
    """POST /api/admin/tags/bulk: {op: delete|merge, names, [into]} -> {op, changed, names[, into], done}."""
    deadline = time.monotonic() + _BULK_BUDGET_SECONDS
    parsed = _parse_bulk_request(body)
    if isinstance(parsed, dict):
        return parsed
    op, first, into = parsed
    keys = set(first)
    drop = keys | {_fold(into)} if into else keys
    changed = 0
    done = True
    for p in _all_photos():
        stored = set(p.get("categories", set()))
        hits = {t for t in stored if _fold(t) in keys}
        if not hits:
            continue
        if op == "delete":
            update = {
                "UpdateExpression": "DELETE categories :hits",
                "ExpressionAttributeValues": {":hits": hits},
            }
        else:
            cats = {t for t in stored if _fold(t) not in drop} | {into}
            if cats == stored:
                continue
            update = {
                "UpdateExpression": "SET categories = :cats",
                "ExpressionAttributeValues": {":cats": cats},
            }
        if time.monotonic() >= deadline:
            done = False
            break
        _ddb.update_item(Key={"pk": PHOTO_PK, "sk": p["sk"]}, **update)
        changed += 1
    out = {"op": op, "changed": changed, "names": list(first.values())}
    if into:
        out["into"] = into
    out["done"] = done
    return _response(200, out)


# --- Instagram archives: ports for ig_archive -------------------------------

def _conditional_failed(exc: Exception) -> bool:
    return (getattr(exc, "response", None) or {}).get("Error", {}).get("Code") == "ConditionalCheckFailedException"


def _plain(item: dict) -> dict:
    return {k: int(v) if isinstance(v, Decimal) else v for k, v in item.items()}


def _archive_out(item: dict) -> dict:
    out = _plain({k: v for k, v in item.items() if k not in ("pk", "sk")})
    out["id"] = item["sk"]
    return out


class _S3Store:
    """Store port over the images bucket (archives/ keys; import also writes originals/)."""

    def head(self, key: str) -> int | None:
        # Listing, not HeadObject: no error branch for a missing key (ListImages grant).
        resp = _s3.list_objects_v2(Bucket=BUCKET, Prefix=key, MaxKeys=1)
        for obj in resp.get("Contents") or []:
            if obj["Key"] == key:
                return int(obj["Size"])
        return None

    def read(self, key: str, start: int, length: int) -> bytes:
        if length <= 0:
            return b""
        resp = _s3.get_object(Bucket=BUCKET, Key=key, Range=f"bytes={start}-{start + length - 1}")
        return resp["Body"].read()

    def put(self, key: str, data: bytes, content_type: str) -> None:
        _s3.put_object(Bucket=BUCKET, Key=key, Body=data, ContentType=content_type)

    def exists(self, key: str) -> bool:
        return self.head(key) is not None

    def delete_many(self, keys) -> None:
        keys = list(keys)
        for i in range(0, len(keys), 1000):
            resp = _s3.delete_objects(Bucket=BUCKET, Delete={
                "Objects": [{"Key": k} for k in keys[i:i + 1000]], "Quiet": True})
            if resp.get("Errors"):
                raise RuntimeError(f"{len(resp['Errors'])} objects not deleted")

    def list_keys(self, prefix: str) -> list[str]:
        keys: list[str] = []
        kwargs: dict[str, Any] = {"Bucket": BUCKET, "Prefix": prefix}
        while True:
            resp = _s3.list_objects_v2(**kwargs)
            keys += [o["Key"] for o in resp.get("Contents") or []]
            if not resp.get("IsTruncated"):
                return keys
            kwargs["ContinuationToken"] = resp["NextContinuationToken"]


class _DdbCatalog:
    """Catalog port over the single table (IGARCHIVE, IGZIP, IGMEDIA items; PHOTO import upserts)."""

    def get_archive(self, archive_id: str) -> dict | None:
        item = _ddb.get_item(Key={"pk": IGARCHIVE_PK, "sk": archive_id}).get("Item")
        return _archive_out(item) if item else None

    def save_archive(self, item: dict) -> bool:
        fields = [(k, v) for k, v in item.items() if k != "id"]
        try:
            _ddb.update_item(
                Key={"pk": IGARCHIVE_PK, "sk": item["id"]},
                UpdateExpression="SET " + ", ".join(f"#f{i} = :v{i}" for i in range(len(fields))),
                ConditionExpression="attribute_exists(sk)",
                ExpressionAttributeNames={f"#f{i}": k for i, (k, _) in enumerate(fields)},
                ExpressionAttributeValues={f":v{i}": v for i, (_, v) in enumerate(fields)},
            )
        except Exception as exc:
            if _conditional_failed(exc):
                return False
            raise
        return True

    def list_archives(self) -> list[dict]:
        return [_archive_out(i) for i in _query_all(IGARCHIVE_PK)]

    def create_archive(self, item: dict) -> None:
        _ddb.put_item(Item={"pk": IGARCHIVE_PK, "sk": item["id"], "name": item["name"],
                            "createdAt": item["createdAt"]},
                      ConditionExpression="attribute_not_exists(sk)")

    def delete_archive_items(self, archive_id: str) -> None:
        for z in _query_all(IGZIP_PK, f"{archive_id}#"):
            _ddb.delete_item(Key={"pk": IGZIP_PK, "sk": z["sk"]})
        _ddb.delete_item(Key={"pk": IGARCHIVE_PK, "sk": archive_id})

    def put_zip(self, archive_id: str, item: dict) -> bool:
        try:
            _ddb.put_item(Item={"pk": IGZIP_PK, "sk": f"{archive_id}#{item['zipId']}", "name": item["name"],
                                "size": item["size"], "createdAt": item["createdAt"]},
                          ConditionExpression="attribute_not_exists(sk)")
        except Exception as exc:
            if _conditional_failed(exc):
                return False
            raise
        return True

    def list_zips(self, archive_id: str) -> list[dict]:
        return [{"zipId": z["sk"].split("#", 1)[1], "name": z["name"], "size": int(z["size"]),
                 "createdAt": int(z["createdAt"])} for z in _query_all(IGZIP_PK, f"{archive_id}#")]

    def media_states(self) -> dict:
        return {i["sk"]: _plain({k: v for k, v in i.items() if k not in ("pk", "sk")})
                for i in _query_all(IGMEDIA_PK)}

    def get_media_state(self, media_id: str) -> dict | None:
        item = _ddb.get_item(Key={"pk": IGMEDIA_PK, "sk": media_id}).get("Item")
        return _plain({k: v for k, v in item.items() if k not in ("pk", "sk")}) if item else None

    def put_media_state(self, media_id: str, item: dict) -> None:
        _ddb.put_item(Item={"pk": IGMEDIA_PK, "sk": media_id, **item})

    def delete_media_state(self, media_id: str) -> None:
        _ddb.delete_item(Key={"pk": IGMEDIA_PK, "sk": media_id})

    def photo_status(self, ids) -> dict:
        """{photoId: {ready, processingError?}} for PHOTO items that exist (BatchGetItem, 100 keys)."""
        ids, out = list(ids), {}
        for i in range(0, len(ids), 100):
            request = {CATALOG_TABLE: {
                "Keys": [{"pk": PHOTO_PK, "sk": pid} for pid in ids[i:i + 100]],
                "ProjectionExpression": "sk, #r, processingError",
                "ExpressionAttributeNames": {"#r": "ready"},
            }}
            for _attempt in range(5):
                resp = _dynamodb.batch_get_item(RequestItems=request)
                for item in resp.get("Responses", {}).get(CATALOG_TABLE, []):
                    out[item["sk"]] = {k: v for k, v in item.items() if k != "sk"}
                request = resp.get("UnprocessedKeys") or None
                if not request:
                    break
            else:
                raise RuntimeError("photo status keys left unprocessed")
        return out


    def collection_exists(self, cid: str) -> bool:
        if _safe_collection_id(cid) != cid:
            return False
        return bool(_ddb.get_item(Key={"pk": COLLECTION_PK, "sk": cid}).get("Item"))

    def upsert_photo(self, photo_id: str, fields: dict, categories: list) -> dict:
        """Import write (spec D9): every scalar is if_not_exists, tags are ADDed. Returns {ready, ext}."""
        items = sorted(fields.items())
        sets = [f"#f{i} = if_not_exists(#f{i}, :v{i})" for i in range(len(items))]
        names = {f"#f{i}": k for i, (k, _) in enumerate(items)}
        vals: dict[str, Any] = {f":v{i}": Decimal(str(v)) if isinstance(v, float) else v
                                for i, (_, v) in enumerate(items)}
        expr = "SET " + ", ".join(sets)
        cats = _clean_tags(categories)
        if cats:
            expr += " ADD categories :cats"
            vals[":cats"] = set(cats)
        resp = _ddb.update_item(Key={"pk": PHOTO_PK, "sk": photo_id}, UpdateExpression=expr,
                                ExpressionAttributeNames=names, ExpressionAttributeValues=vals,
                                ReturnValues="ALL_NEW")
        attrs = resp.get("Attributes") or {}
        return {"ready": bool(attrs.get("ready")), "ext": attrs.get("ext")}


_ig_store = _S3Store()
_ig_catalog = _DdbCatalog()


def _presign_zip(key: str, size: int) -> dict:
    """One presigned POST per zip: exact size, 7-day expiry (spec D2)."""
    post = _s3.generate_presigned_post(
        Bucket=BUCKET,
        Key=key,
        Conditions=[["content-length-range", size, size]],
        ExpiresIn=ig_archive.ZIP_PRESIGN_SECONDS,
    )
    return {"url": post["url"], "fields": post["fields"]}


# ---------------------------------------------------------------------------
# Routing
# ---------------------------------------------------------------------------

def _jwt_claims(event: dict) -> dict | None:
    """Claims the API Gateway JWT authorizer attached, or None if it never ran.

    API Gateway builds requestContext, so a client cannot forge this. Checking
    it is not belt-and-braces: the `ANY /{proxy+}` catch-all route carries no
    authorizer, and several paths reach the Lambda as an admin request without
    ever matching the JWT-protected `.../api/admin/{proxy+}` routes — e.g.
    `/admin/uploads` on the public API Gateway URL (no `/api` prefix), or
    `/api//admin/uploads` (empty segment) through CloudFront.
    """
    auth = (event.get("requestContext") or {}).get("authorizer") or {}
    return (auth.get("jwt") or {}).get("claims") or None


def _route(method: str, path: str, body: dict | None, claims: dict | None = None,
           query: dict | None = None) -> dict:
    parts = [p for p in path.strip("/").split("/") if p]
    if parts and parts[0] == "api":
        parts = parts[1:]

    if not parts:
        return _response(404, {"error": "not found"})

    if method == "OPTIONS":
        return _response(204, "")

    # Admin routes — must carry authorizer claims, whatever method matched.
    if parts[0] == "admin" and not claims:
        return _response(401, {"error": "unauthorized"})

    if parts[:2] == ["admin", "archives"]:
        status, out = ig_archive.route(_ig_store, _ig_catalog, method, [unquote(p) for p in parts[2:]],
                                       body, _presign_zip, query=query or {})
        return _response(status, out)

    if method in ("GET", "HEAD"):
        if parts == ["admin", "photos"]:
            return _response(200, {"photos": _admin_photos()})
        if len(parts) == 4 and parts[0] == "admin" and parts[1] == "photos" and parts[3] == "original":
            return _get_photo_original(unquote(parts[2]))
        if parts == ["health"]:
            return _response(200, {"status": "ok"})
        if parts == ["config"]:
            return _response(200, _config(), cache_seconds=300)
        if parts == ["catalog"]:
            return _response(200, _catalog(), cache_seconds=60)
        if parts == ["photos"]:
            all_p = _all_photos()
            if not claims:
                all_p = [p for p in all_p if p.get("ready")]
            photos = [_photo_public(p) for p in all_p]
            photos.sort(key=lambda x: (not x.get("ready", False), -int(x.get("createdAt") or 0), x.get("id", "")))
            return _response(200, {"photos": photos}, cache_seconds=60 if not claims else 0)
        if parts == ["geo"]:
            return _response(200, {"images": _list_geotagged()}, cache_seconds=60)
        if parts == ["tags"] or parts == ["categories"]:
            tags = _tags_from(_all_photos())
            return _response(200, {"tags": tags, "categories": tags}, cache_seconds=60)
        if len(parts) == 2 and parts[0] in ("tags", "categories"):
            result = _list_tag(unquote(parts[1]))
            if result is None:
                return _response(404, {"error": "tag not found"})
            return _response(200, result, cache_seconds=60)
        if parts == ["collections"]:
            return _response(200, {"collections": _collections_from(_all_photos(), _all_collections())}, cache_seconds=60)
        if len(parts) == 2 and parts[0] == "collections":
            result = _collection_detail(unquote(parts[1]))
            if result is None:
                return _response(404, {"error": "collection not found"})
            return _response(200, result, cache_seconds=60)
        return _response(404, {"error": "not found"})

    if parts[0] == "admin":
        admin = parts[1:]
        b = body or {}
        if method == "POST" and admin == ["uploads"]:
            return _presign_upload(b)
        if method == "POST" and len(admin) == 3 and admin[0] == "photos" and admin[2] == "labels":
            return _detect_photo_labels(unquote(admin[1]))
        if method == "POST" and len(admin) == 3 and admin[0] == "photos" and admin[2] == "replace":
            return _replace_photo(unquote(admin[1]), b)
        if method == "PUT" and len(admin) == 3 and admin[0] == "photos" and admin[2] == "edits":
            return _update_photo_edits(unquote(admin[1]), b)
        if method == "PUT" and len(admin) == 2 and admin[0] == "photos":
            return _update_photo(unquote(admin[1]), b)
        if method == "DELETE" and len(admin) == 2 and admin[0] == "photos":
            return _delete_photo(unquote(admin[1]))
        if method == "POST" and admin == ["collections"]:
            return _create_collection(b)
        if method == "PUT" and len(admin) == 2 and admin[0] == "collections":
            return _update_collection(unquote(admin[1]), b)
        if method == "DELETE" and len(admin) == 2 and admin[0] == "collections":
            return _delete_collection(unquote(admin[1]))
        if method == "POST" and admin == ["tags", "bulk"]:
            return _bulk_tags(body)
        if method == "PUT" and len(admin) == 2 and admin[0] in ("tags", "categories"):
            return _rename_tag(unquote(admin[1]), b)
        if method == "DELETE" and len(admin) == 2 and admin[0] in ("tags", "categories"):
            return _delete_tag(unquote(admin[1]))
        return _response(404, {"error": "not found"})

    return _response(405, {"error": "method not allowed"})


def _parse_body(event: dict) -> dict | None:
    raw = event.get("body")
    if not raw:
        return {}
    if event.get("isBase64Encoded"):
        try:
            raw = base64.b64decode(raw).decode("utf-8")
        except Exception:
            return None
    try:
        return json.loads(raw)
    except Exception:
        return None


def _query(event: dict) -> dict | None:
    """Query parameters from rawQueryString: HTTP API v2 queryStringParameters keep '+' (a form-encoded
    space from URLSearchParams) as a literal '+'. Same parsing as the dev server."""
    raw = event.get("rawQueryString")
    if isinstance(raw, str):
        return dict(parse_qsl(raw, keep_blank_values=True))
    return event.get("queryStringParameters")


def handler(event: dict, _context) -> dict:
    http = event.get("requestContext", {}).get("http", {})
    method = http.get("method", event.get("httpMethod", "GET"))
    path = event.get("rawPath") or http.get("path") or event.get("path") or "/"
    # Archive routes carry captions, names and coordinates: no event dump, no
    # traceback text, only the request id and the status (spec D14).
    archive = "archives" in path.split("/")
    if not archive:
        LOG.debug("event: %s", json.dumps(event)[:1000])

    body = _parse_body(event)
    if body is None:
        resp = _response(400, {"error": "invalid json body"})
    else:
        try:
            resp = _route(method, path, body, _jwt_claims(event), _query(event))
        except Exception as exc:
            if archive:
                LOG.error("unhandled %s on archive route", type(exc).__name__)
            else:
                LOG.exception("unhandled error for %s %s", method, path)
            resp = _response(500, {"error": "internal error"})
    if archive:
        LOG.info("archive route %s: %s", event.get("requestContext", {}).get("requestId"), resp["statusCode"])
    return resp
