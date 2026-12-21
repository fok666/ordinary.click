#!/usr/bin/env python3
"""Zero-dependency local development server with mock API for ordinary.click.

Usage:
    python3 scripts/dev-server.py [port] [--lan]
    Default port: 8000. Binds 127.0.0.1 unless --lan is given (every interface).

Features:
- Serves static files from site/ with proper MIME types and no caching.
- Mock API endpoints:
    GET  /api/config
    GET  /api/catalog
    GET  /api/tags
    GET  /api/tags/<name>
    GET  /api/collections
    GET  /api/collections/<id>
    GET  /api/geo
    GET  /api/health
    POST /api/admin/uploads
    POST /api/admin/photos/<id>
    POST /api/admin/photos/<id>/labels  (fixed mock Rekognition labels; nothing stored)
    POST /api/admin/photos/<id>/replace  (gap-fill the new photo from this one, then delete this one)
    PUT  /api/admin/photos/<id>
    DELETE /api/admin/photos/<id>
    POST /api/admin/collections
    PUT  /api/admin/collections/<id>
    DELETE /api/admin/collections/<id>
    PUT  /api/admin/tags/<name>         (bulk stored-tag rename/merge; alias: categories)
    DELETE /api/admin/tags/<name>       (bulk stored-tag removal; alias: categories)
    POST /api/admin/tags/bulk           (delete or merge many stored tags in one call; always done)
    GET/POST/DELETE /api/admin/archives/...  (Instagram archives, shared ig_archive logic)
    POST /api/dev/archive-receiver?key=<key>  (streamed zip upload target)
    GET  /api/dev/auth  (provides a mock JWT token for offline admin testing)
- Dynamic image generator for /images/<id>.<ext> and /thumbs/<id>.<ext>
  so local development does not require S3 or CloudFront.
"""

from __future__ import annotations

import base64
import http.server
import json
import os
import re
import socketserver
import sys
import time
import unicodedata
import urllib.parse
from typing import Any

CONTENT_TYPE_EXT = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
}
_HASH_RE = re.compile(r"^[a-f0-9]{64}$")
_NAME_RE = re.compile(r"^[^\W_][\w .-]{0,63}$")
_TAG_ROUTE_RE = re.compile(r"^/api/admin/(?:tags|categories)/([^/]+)$")
_HASHTAG_RE = re.compile(r"(?<![&\w])#([^\W_](?:[\w.-]*[^\W_])?)")
# hash -> {ext, filename, meta} remembered from the presign for the receiver.
PENDING_UPLOADS: dict[str, dict[str, Any]] = {}

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE_DIR = os.path.join(REPO_ROOT, "site")
# `lambda` is a keyword, so lambda/api is not importable as a package (spec D12).
sys.path.insert(0, os.path.join(REPO_ROOT, "lambda", "api"))
import ig_archive  # noqa: E402

# Instagram archives: zips and index.json under .dev-data/<key> (gitignored).
DEV_DATA = os.path.join(REPO_ROOT, ".dev-data")
MOCK_ARCHIVES: dict[str, dict[str, Any]] = {}  # archiveId -> {id, name, createdAt, indexedAt?, ...}
MOCK_IG_ZIPS: dict[str, dict[str, dict[str, Any]]] = {}  # archiveId -> zipId -> zip item
MOCK_IG_MEDIA: dict[str, dict[str, Any]] = {}  # ledger: mediaId -> {state, photoId?, archiveId, updatedAt}
PENDING_ZIPS: dict[str, int] = {}  # presigned key -> exact size (the S3 POST policy stand-in)
_ZIP_KEY_RE = re.compile(r"archives/[0-9a-f]{32}/[0-9a-f]{32}\.zip")
PRIVATE_PREFIXES = ("/api/admin/archives", "/api/dev/archive-receiver")  # real archive data: no CORS
CHUNK = 1024 * 1024
MAX_TAGS_PER_PHOTO = 25

# ---------------------------------------------------------------------------
# In-Memory Mock Catalog
# ---------------------------------------------------------------------------

MOCK_PHOTOS = [
    {
        "id": "mock_photo_1",
        "url": "/images/mock_photo_1.jpg",
        "thumb": "/thumbs/mock_photo_1.jpg",
        "categories": ["nature", "forest"],
        "tags": ["nature", "forest", "sunlight"],
        "ai_tags": ["conifer", "pine", "wilderness"],
        "description": "Golden hour through the tall pine trees. #sunlight",
        "ready": True,
        "width": 1600,
        "height": 1067,
        "collectionId": "c_travel",
        "takenAt": "2024-05-18T18:42",
        "latitude": 47.3769,
        "longitude": 8.5417,
        "createdAt": 1710000000,
        "updatedAt": 1710000000,
        "filename": "forest-light.jpg",
    },
    {
        "id": "mock_photo_2",
        "url": "/images/mock_photo_2.jpg",
        "thumb": "/thumbs/mock_photo_2.jpg",
        "categories": ["architecture", "street"],
        "tags": ["architecture", "street", "brutalist"],
        "ai_tags": ["facade", "monochrome", "urban"],
        "description": "Geometric facade on a cloudy afternoon. #brutalist",
        "ready": True,
        "width": 1200,
        "height": 1200,
        "collectionId": "c_travel",
        "takenAt": "2024-02-03T14:10",
        "latitude": 47.3686,
        "longitude": 8.5392,
        "createdAt": 1710100000,
        "updatedAt": 1710100000,
        "filename": "concrete-grid.jpg",
    },
    {
        "id": "mock_photo_3",
        "url": "/images/mock_photo_3.jpg",
        "thumb": "/thumbs/mock_photo_3.jpg",
        "categories": ["nature", "water"],
        "tags": ["nature", "water", "mist"],
        "description": "Gentle morning mist hovering over the cold lake. #mist",
        "ready": True,
        "width": 1800,
        "height": 1200,
        "collectionId": "c_water",
        "takenAt": "2023-11-04T07:25",
        "latitude": 47.3500,
        "longitude": 8.5500,
        "createdAt": 1710200000,
        "updatedAt": 1710200000,
        "filename": "misty-lake.jpg",
    },
    {
        "id": "mock_photo_4",
        "url": "/images/mock_photo_4.jpg",
        "thumb": "/thumbs/mock_photo_4.jpg",
        "categories": ["street", "minimal"],
        "tags": ["street", "minimal", "shadows"],
        "description": "Lone cyclist crossing the empty plaza at dawn. #shadows",
        "ready": True,
        "width": 1400,
        "height": 933,
        "collectionId": "",
        "takenAt": "2024-08-21T06:58",
        "latitude": 47.3780,
        "longitude": 8.5400,
        "createdAt": 1710300000,
        "updatedAt": 1710300000,
        "filename": "empty-plaza.jpg",
    },
    {
        "id": "mock_photo_5",
        "url": "/images/mock_photo_5.jpg",
        "thumb": "/thumbs/mock_photo_5.jpg",
        "categories": ["architecture"],
        "tags": ["architecture", "modern"],
        "description": "Curved glass staircase reflecting daylight. #modern",
        "ready": True,
        "width": 1200,
        "height": 1600,
        "collectionId": "c_travel",
        "takenAt": "2024-03-09T12:31",
        "latitude": 48.1351,
        "longitude": 11.5820,
        "createdAt": 1710400000,
        "updatedAt": 1710400000,
        "filename": "glass-spiral.jpg",
    },
    {
        "id": "mock_photo_6",
        "url": "/images/mock_photo_6.jpg",
        "thumb": "/thumbs/mock_photo_6.jpg",
        "categories": ["coffee", "still-life"],
        "tags": ["coffee", "still-life", "morning"],
        "description": "Ceramic cup, notebook, and quiet minutes before work. #morning",
        "ready": True,
        "width": 1500,
        "height": 1000,
        "collectionId": "",
        "takenAt": "2024-09-30T08:15",
        "latitude": 48.1374,
        "longitude": 11.5755,
        "createdAt": 1710500000,
        "updatedAt": 1710500000,
        "filename": "morning-coffee.jpg",
    },
]

MOCK_COLLECTIONS = [
    {
        "id": "c_travel",
        "title": "Urban Exploration",
        "description": "Architecture, streets, and quiet corners from recent travels.",
        "coverPhotoId": "mock_photo_2",
        "createdAt": 1710000000,
        "updatedAt": 1710400000,
    },
    {
        "id": "c_water",
        "title": "By the Water",
        "description": "Lakes, rivers, and coastal moods.",
        "coverPhotoId": None,
        "createdAt": 1710200000,
        "updatedAt": 1710200000,
    },
]


def _collection_resolve(coll: dict) -> tuple[list, str | None, dict | None]:
    """Return (members, valid coverPhotoId, cover photo) for a stored collection."""
    members = sorted(
        (p for p in MOCK_PHOTOS if p.get("collectionId") == coll["id"] and p.get("ready")),
        key=lambda p: (p.get("collectionOrder") or 0, p["id"]),
    )
    chosen = next((p for p in members if p["id"] == coll.get("coverPhotoId")), None)
    photo = chosen or (members[0] if members else None)
    return members, (chosen["id"] if chosen else None), photo


def _collection_view(coll: dict) -> dict:
    """Project a stored collection like the Lambda's _collections_from."""
    members, cover_id, photo = _collection_resolve(coll)
    return {
        "id": coll["id"],
        "title": coll["title"],
        "description": coll.get("description") or None,
        "count": len(members),
        "cover": (photo["thumb"] or None) if photo else None,
        "coverFallback": (photo["url"] or None) if photo else None,
        "coverPhotoId": cover_id,
    }


def _make_mock_jwt(email: str = "dev@ordinary.click") -> str:
    """Generate an unverified JWT token valid for 24h for local testing."""
    header = base64.urlsafe_b64encode(b'{"alg":"none","typ":"JWT"}').decode().rstrip("=")
    exp = int(time.time()) + 86400
    payload = {
        "sub": "mock-dev-user-id",
        "email": email,
        "cognito:username": "dev-admin",
        "exp": exp,
        "iat": int(time.time()),
    }
    payload_b64 = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    return f"{header}.{payload_b64}."


def _fold(name: str) -> str:
    """Comparison key for tag names: casefold + strip accents."""
    return "".join(c for c in unicodedata.normalize("NFKD", name.casefold())
                   if not unicodedata.combining(c))


def _safe_name(name: Any) -> str | None:
    name = unicodedata.normalize("NFC", (name or "").strip()) if isinstance(name, str) else ""
    if not name or not _NAME_RE.match(name):
        return None
    return name


_BULK_MAX_NAMES = 500  # per POST /api/admin/tags/bulk call, as in the Lambda


def _effective_tags(p: dict[str, Any]) -> list[str]:
    """Stored categories plus description #hashtags (stored spelling wins)."""
    tags = list(p.get("categories") or [])
    keys = {_fold(t) for t in tags}
    for t in _HASHTAG_RE.findall(str(p.get("description") or "")):
        key = _fold(t)
        if _NAME_RE.match(t) and key not in keys:
            keys.add(key)
            tags.append(t)
    return tags


def _upload_meta(body: dict[str, Any]) -> dict[str, Any]:
    """Valid pre-upload metadata from a presign body (mirrors production rules)."""
    meta: dict[str, Any] = {}
    cats = body.get("categories")
    if isinstance(cats, list):
        seen: list[str] = []
        for c in cats:
            if isinstance(c, str) and c.strip() and c not in seen:
                seen.append(c)
        if seen:
            meta["categories"] = seen
    coll = body.get("collectionId")
    if isinstance(coll, str) and coll:
        meta["collectionId"] = coll
    if isinstance(body.get("description"), str):
        meta["description"] = body["description"]
    lat, lng = body.get("latitude"), body.get("longitude")
    if (all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (lat, lng))
            and -90 <= lat <= 90 and -180 <= lng <= 180):
        meta["latitude"], meta["longitude"] = lat, lng
    return meta


def _apply_upload_meta(photo: dict[str, Any], meta: dict[str, Any]) -> None:
    """Merge pre-upload metadata into a photo (production's create-or-merge upsert)."""
    cats = photo.setdefault("categories", [])
    keys = {_fold(c) for c in cats}
    for c in meta.get("categories", []):
        if _fold(c) not in keys:
            keys.add(_fold(c))
            cats.append(c)
    for k in ("description", "collectionId", "latitude", "longitude", "edits"):
        if k in meta:
            photo[k] = meta[k]
    photo["tags"] = _effective_tags(photo)
    photo["updatedAt"] = int(time.time())


def _catalog_tags() -> list[dict[str, Any]]:
    """Literal port of the API handler's _tags_from (ready photos only)."""
    cats: dict[str, dict[str, Any]] = {}
    photo_keys: list[set[str]] = []
    for p in MOCK_PHOTOS:
        if not p.get("ready"):
            continue
        keys: set[str] = set()
        for name in _effective_tags(p):
            k = _fold(name)
            keys.add(k)
            entry = cats.setdefault(k, {"name": name, "count": 0})
            entry["count"] += 1
        if keys:
            photo_keys.append(keys)
    hidden = {k for keys in photo_keys if len(keys) > 1
              for k in keys if cats[k]["count"] == 1}
    for keys in photo_keys:
        if keys <= hidden:
            hidden.discard(min(keys, key=lambda k: cats[k]["name"].lower()))
    return [
        {
            "name": e["name"],
            "count": e["count"],
            "cover": f"/thumbs/{e['name']}_cover.jpg",
            **({"hidden": True} if k in hidden else {}),
        }
        for k, e in sorted(cats.items(), key=lambda kv: kv[1]["name"].lower())
    ]


def _tag_counts() -> dict[str, int]:
    counts: dict[str, int] = {}
    for p in MOCK_PHOTOS:
        for t in p.get("tags") or p.get("categories") or []:
            counts[t] = counts.get(t, 0) + 1
    return counts


# ---------------------------------------------------------------------------
# Instagram archive ports (same ig_archive logic as the Lambda, spec R9)
# ---------------------------------------------------------------------------

class _DirStore:
    """Store port over DEV_DATA. Keys are server-made; a key that leaves DEV_DATA is refused."""

    def _path(self, key: str) -> str:
        root = os.path.realpath(DEV_DATA)
        path = os.path.realpath(os.path.join(root, key))
        if not path.startswith(root + os.sep):
            raise ValueError("key outside dev data")
        return path

    def head(self, key: str) -> int | None:
        path = self._path(key)
        return os.path.getsize(path) if os.path.isfile(path) else None

    def read(self, key: str, start: int, length: int) -> bytes:
        with open(self._path(key), "rb") as fh:
            fh.seek(start)
            return fh.read(length)

    def put(self, key: str, data: bytes, content_type: str) -> None:
        path = self._path(key)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as fh:
            fh.write(data)
        if key.startswith("originals/"):
            # Processor stand-in: no display or thumbs, the SVG placeholder serves them.
            photo_id = key.split("/", 1)[1].rsplit(".", 1)[0]
            for p in MOCK_PHOTOS:
                if p["id"] == photo_id:
                    p["ready"] = True

    def exists(self, key: str) -> bool:
        return self.head(key) is not None

    def delete_many(self, keys) -> None:
        for key in keys:
            try:
                os.remove(self._path(key))
            except FileNotFoundError:
                pass

    def list_keys(self, prefix: str) -> list[str]:
        root = os.path.realpath(DEV_DATA)
        keys = []
        for dirpath, _dirs, files in os.walk(root):
            for f in files:
                key = os.path.relpath(os.path.join(dirpath, f), root).replace(os.sep, "/")
                if key.startswith(prefix):
                    keys.append(key)
        return sorted(keys)


class _DictCatalog:
    """Catalog port over the in-memory dicts and MOCK_PHOTOS."""

    def get_archive(self, archive_id: str) -> dict | None:
        item = MOCK_ARCHIVES.get(archive_id)
        return dict(item) if item else None

    def save_archive(self, item: dict) -> bool:
        if item["id"] not in MOCK_ARCHIVES:
            return False
        MOCK_ARCHIVES[item["id"]].update(item)
        return True

    def list_archives(self) -> list[dict]:
        return [dict(a) for a in MOCK_ARCHIVES.values()]

    def create_archive(self, item: dict) -> None:
        MOCK_ARCHIVES[item["id"]] = dict(item)

    def delete_archive_items(self, archive_id: str) -> None:
        MOCK_IG_ZIPS.pop(archive_id, None)
        MOCK_ARCHIVES.pop(archive_id, None)

    def put_zip(self, archive_id: str, item: dict) -> bool:
        zips = MOCK_IG_ZIPS.setdefault(archive_id, {})
        if item["zipId"] in zips:
            return False
        zips[item["zipId"]] = dict(item)
        return True

    def list_zips(self, archive_id: str) -> list[dict]:
        return [dict(z) for z in MOCK_IG_ZIPS.get(archive_id, {}).values()]

    def media_states(self) -> dict:
        return {k: dict(v) for k, v in MOCK_IG_MEDIA.items()}

    def get_media_state(self, media_id: str) -> dict | None:
        item = MOCK_IG_MEDIA.get(media_id)
        return dict(item) if item else None

    def put_media_state(self, media_id: str, item: dict) -> None:
        MOCK_IG_MEDIA[media_id] = dict(item)

    def delete_media_state(self, media_id: str) -> None:
        MOCK_IG_MEDIA.pop(media_id, None)

    def photo_status(self, ids) -> dict:
        wanted = set(ids)
        return {p["id"]: {k: p[k] for k in ("ready", "processingError") if k in p}
                for p in MOCK_PHOTOS if p["id"] in wanted}

    def collection_exists(self, cid: str) -> bool:
        return any(c["id"] == cid for c in MOCK_COLLECTIONS)

    def upsert_photo(self, photo_id: str, fields: dict, categories: list) -> dict:
        """Production's import upsert: scalars only when absent, tags merged (spec D9)."""
        photo = next((p for p in MOCK_PHOTOS if p["id"] == photo_id), None)
        if photo is None:
            ext = fields.get("ext", "jpg")
            photo = {"id": photo_id, "url": f"/images/{photo_id}.{ext}", "thumb": f"/thumbs/{photo_id}.{ext}",
                     "categories": [], "width": 1200, "height": 800}
            MOCK_PHOTOS.append(photo)
        for k, v in fields.items():
            photo.setdefault(k, v)
        cats = photo.setdefault("categories", [])
        keys = {_fold(c) for c in cats}
        for c in categories[:MAX_TAGS_PER_PHOTO]:
            name = _safe_name(c)
            if name and _fold(name) not in keys:
                keys.add(_fold(name))
                cats.append(name)
        photo["tags"] = _effective_tags(photo)
        photo["updatedAt"] = int(time.time())
        return {"ready": bool(photo.get("ready")), "ext": photo.get("ext")}


_ig_store = _DirStore()
_ig_catalog = _DictCatalog()


def _generate_svg_placeholder(photo_id: str, is_thumb: bool = False) -> bytes:
    """Generate an attractive SVG image placeholder."""
    hue = (hash(photo_id) % 360 + 360) % 360
    w = 400 if is_thumb else 1200
    h = 300 if is_thumb else 800
    label = f"{photo_id} ({'thumb' if is_thumb else 'display'})"
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="hsl({hue}, 35%, 30%)" />
      <stop offset="100%" stop-color="hsl({(hue + 45) % 360}, 45%, 15%)" />
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#g)" />
  <circle cx="{w // 2}" cy="{h // 2 - 20}" r="{min(w, h) // 5}" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="2" />
  <text x="{w // 2}" y="{h // 2 + 30}" font-family="sans-serif" font-size="{14 if is_thumb else 22}" fill="rgba(255,255,255,0.85)" text-anchor="middle">{label}</text>
</svg>"""
    return svg.encode("utf-8")


def _replace_photo(old_id: str, body: dict) -> tuple[dict, int]:
    """Dict-based port of the API handler's _replace_photo / _replace_merge (gap-fill)."""
    old_id = str(old_id or "").strip().lower()
    new_id = str((body or {}).get("newId") or "").strip().lower()
    if not _HASH_RE.match(old_id) or not _HASH_RE.match(new_id):
        return {"error": "invalid photo id"}, 400
    if old_id == new_id:
        return {"error": "same photo"}, 400
    old = next((p for p in MOCK_PHOTOS if p["id"] == old_id), None)
    if not old:
        return {"error": "photo not found"}, 404
    new = next((p for p in MOCK_PHOTOS if p["id"] == new_id), None)
    if new and new.get("processingError"):
        return {"error": f"processing failed: {new['processingError']}"}, 409
    if not new or not new.get("ready"):
        return {"error": "not ready", "retry": True}, 409

    def has(item: dict, key: str) -> bool:
        return item.get(key) not in (None, "")

    if has(old, "igMediaId") and has(new, "igMediaId") and old["igMediaId"] != new["igMediaId"]:
        return {"error": "instagram link conflict"}, 409
    media_id = str(old["igMediaId"]) if has(old, "igMediaId") else ""
    row = _ig_catalog.get_media_state(media_id) if media_id else None
    if media_id and row and not (row.get("state") == "imported" and row.get("photoId") in (old_id, new_id)):
        return {"error": "instagram ledger changed"}, 409

    merged: dict[str, Any] = {}
    for keys in (("igMediaId",), ("description",), ("takenAt",),
                 ("collectionId", "collectionOrder"), ("latitude", "longitude")):
        if has(old, keys[0]) and not has(new, keys[0]):
            merged.update({k: old[k] for k in keys if has(old, k)})
    new["categories"] = list(new.get("categories") or []) + [
        c for c in old.get("categories") or [] if c not in (new.get("categories") or [])]
    if has(old, "createdAt") and (not has(new, "createdAt") or old["createdAt"] < new["createdAt"]):
        merged["createdAt"] = old["createdAt"]
    new.update(merged)
    new["tags"] = _effective_tags(new)
    new["updatedAt"] = int(time.time())
    for coll in MOCK_COLLECTIONS:
        if coll.get("coverPhotoId") == old_id:
            coll["coverPhotoId"] = new_id
    if media_id:
        _ig_catalog.put_media_state(media_id, {**(row or {}), "state": "imported", "photoId": new_id,
                                               "updatedAt": int(time.time())})
    MOCK_PHOTOS.remove(old)  # delete the old photo last, like the dev DELETE route
    return new, 200


class GalleryDevHandler(http.server.SimpleHTTPRequestHandler):
    """HTTP handler supporting static files from site/ and mock API routes."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=SITE_DIR, **kwargs)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        super().end_headers()

    def log_message(self, format: str, *args: Any) -> None:
        """Archive routes log the path only, never the query (spec D14: search text, keys)."""
        path = getattr(self, "path", "")
        if "?" in path and path.startswith(("/api/admin/archives", "/api/dev/archive-receiver")):
            args = tuple(a.replace(path, path.split("?", 1)[0]) if isinstance(a, str) else a for a in args)
        super().log_message(format, *args)

    def _host(self) -> str:
        return self.headers.get("Host") or f"localhost:{self.server.server_address[1]}"

    def _raw_body(self) -> bytes:
        """Read the request body once; later calls return the same bytes."""
        if not hasattr(self, "_body_bytes"):
            length = int(self.headers.get("Content-Length", "0"))
            self._body_bytes = self.rfile.read(length) if length > 0 else b""
        return self._body_bytes

    def _json_body(self) -> dict[str, Any]:
        raw = self._raw_body()
        return json.loads(raw.decode("utf-8")) if raw else {}

    def _send_cors_headers(self) -> None:
        # Archive routes serve the owner's real Instagram data: same-origin only, no CORS for other sites.
        if urllib.parse.urlsplit(self.path).path.startswith(PRIVATE_PREFIXES):
            return
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")

    def _send_json(self, data: Any, code: int = 200) -> None:
        body = json.dumps(data, indent=2).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def _archives(self, parsed: urllib.parse.ParseResult) -> bool:
        """Serve /api/admin/archives/... through ig_archive.route, like the Lambda. True if handled."""
        parts = [p for p in parsed.path.split("/") if p]
        if parts[:3] != ["api", "admin", "archives"]:
            return False
        try:
            raw = self._raw_body()
            body = json.loads(raw.decode("utf-8")) if raw else {}
        except ValueError:
            self._send_json({"error": "invalid json body"}, 400)
            return True
        host = self._host()

        def presign(key: str, size: int) -> dict:
            PENDING_ZIPS[key] = size
            return {"url": f"http://{host}/api/dev/archive-receiver?key={urllib.parse.quote(key, safe='')}",
                    "fields": {}}

        query = dict(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))
        status, out = ig_archive.route(_ig_store, _ig_catalog, self.command,
                                       [urllib.parse.unquote(p) for p in parts[3:]], body, presign, query=query)
        self._send_json(out, status)
        return True

    def _archive_receiver(self, parsed: urllib.parse.ParseResult) -> None:
        """S3 POST stand-in: stream the multipart body to disk, never via _raw_body (spec, dev parity)."""
        key = urllib.parse.parse_qs(parsed.query).get("key", [""])[0]
        size = PENDING_ZIPS.get(key) if _ZIP_KEY_RE.fullmatch(key) else None
        m = re.search(r"boundary=\"?([^\";]+)", self.headers.get("Content-Type", ""))
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self._send_json({"error": "bad content length"}, 400)
        if size is None or not m:
            left = length  # drain the body so the browser reads the 400, not a reset socket
            while left > 0 and (chunk := self.rfile.read(min(CHUNK, left))):
                left -= len(chunk)
            return self._send_json({"error": "unknown upload key or not multipart"}, 400)
        tmp_dir = os.path.join(DEV_DATA, "tmp")
        os.makedirs(tmp_dir, exist_ok=True)
        tmp = os.path.join(tmp_dir, f"{os.getpid()}-{time.time_ns()}.part")
        try:
            with open(tmp, "w+b") as fh:
                left = length
                while left > 0:
                    chunk = self.rfile.read(min(CHUNK, left))
                    if not chunk:
                        break
                    fh.write(chunk)
                    left -= len(chunk)
                fh.seek(0)
                head = fh.read(64 * 1024)
                at = head.find(b'filename="')
                start = head.find(b"\r\n\r\n", at) + 4 if at >= 0 else 3
                end_marker = b"\r\n--" + m.group(1).encode("latin-1")
                tail_at = max(0, fh.seek(0, 2) - 64 * 1024)
                fh.seek(tail_at)
                end = fh.read().rfind(end_marker)
                end = tail_at + end if end >= 0 else -1
                if start < 4 or end < start or end - start != size:
                    return self._send_json({"error": "bad multipart body or size"}, 400)
                dest = _ig_store._path(key)
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                fh.seek(start)
                with open(dest, "wb") as out:
                    left = end - start
                    while left > 0:
                        chunk = fh.read(min(CHUNK, left))
                        out.write(chunk)
                        left -= len(chunk)
        finally:
            os.remove(tmp)
        PENDING_ZIPS.pop(key, None)
        self.send_response(204)
        self.end_headers()

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if self._archives(parsed):
            return

        # 1. API: Config
        if path == "/api/config":
            config = {
                "cognito": {
                    "domain": self._host(),
                    "clientId": "mock-local-client",
                    "redirectUri": f"http://{self._host()}/admin/",
                    "logoutUri": f"http://{self._host()}/admin/",
                },
                "devMode": True,
            }
            google_client_id = os.environ.get("GOOGLE_CLIENT_ID", "")
            if google_client_id:
                config["googleClientId"] = google_client_id
            return self._send_json(config)

        # Admin portal redirect
        if path == "/admin":
            self.send_response(301)
            self.send_header("Location", "/admin/")
            self.end_headers()
            return

        # 2. API: Health
        if path == "/api/health":
            return self._send_json({"status": "ok", "photos": len(MOCK_PHOTOS)})

        # 3. API: Dev mock auth token
        if path == "/api/dev/auth":
            token = _make_mock_jwt()
            return self._send_json({
                "id_token": token,
                "access_token": token,
                "token_type": "Bearer",
                "expires_in": 86400,
            })

        # 4. API: Catalog
        if path == "/api/catalog":
            tags = _catalog_tags()
            return self._send_json({
                "tags": tags,
                "collections": [_collection_view(c) for c in MOCK_COLLECTIONS],
                "totals": {
                    "photos": sum(1 for p in MOCK_PHOTOS if p.get("ready")),
                    "tags": len(tags),
                    "collections": len(MOCK_COLLECTIONS),
                },
            })

        # 4b. API: Photos (admin sees all, public only ready ones)
        if path in ("/api/photos", "/api/admin/photos"):
            photos = [
                p for p in MOCK_PHOTOS
                if path == "/api/admin/photos" or p.get("ready")
            ]
            photos.sort(key=lambda x: (-x.get("createdAt", 0), x["id"]))
            return self._send_json({"photos": photos})

        # 5. API: Tags list
        if path == "/api/tags" or path == "/api/categories":
            return self._send_json({
                "tags": [{"name": k, "count": v} for k, v in _tag_counts().items()]
            })

        # 6. API: Single tag photos
        m_tag = re.match(r"^/api/(?:tags|categories)/([^/]+)$", path)
        if m_tag:
            tag_name = urllib.parse.unquote(m_tag.group(1)).lower()
            matching = [
                p for p in MOCK_PHOTOS
                if any(t.lower() == tag_name for t in (p.get("tags") or p.get("categories") or []))
            ]
            return self._send_json({"name": tag_name, "images": matching})

        # 7. API: Collections list
        if path == "/api/collections":
            return self._send_json({"collections": [_collection_view(c) for c in MOCK_COLLECTIONS]})

        # Admin: original photo URL for non-destructive editor
        m_orig = re.match(r"^/api/admin/photos/([^/]+)/original$", path)
        if m_orig:
            photo_id = urllib.parse.unquote(m_orig.group(1))
            photo = next((p for p in MOCK_PHOTOS if p["id"] == photo_id), None)
            if not photo:
                return self._send_json({"error": "photo not found"}, 404)
            return self._send_json({
                "id": photo["id"],
                "url": f"/images/{photo['id']}.jpg",
                "edits": photo.get("edits"),
                "width": photo.get("width"),
                "height": photo.get("height"),
            })

        # 8. API: Single collection photos
        m_coll = re.match(r"^/api/collections/([^/]+)$", path)
        if m_coll:
            coll_id = urllib.parse.unquote(m_coll.group(1))
            coll = next((c for c in MOCK_COLLECTIONS if c["id"] == coll_id), None)
            if not coll:
                return self._send_json({"error": "Collection not found"}, 404)
            matching = [p for p in MOCK_PHOTOS if p.get("collectionId") == coll_id]
            return self._send_json({
                "id": coll["id"],
                "title": coll["title"],
                "description": coll.get("description", ""),
                "coverPhotoId": _collection_resolve(coll)[1],
                "images": matching,
            })

        # 9. API: Geo photos
        if path == "/api/geo":
            geo_photos = [
                p for p in MOCK_PHOTOS
                if p.get("latitude") is not None and p.get("longitude") is not None
            ]
            return self._send_json({"images": geo_photos})

        # 10. Local Image Placeholders
        m_img = re.match(r"^/(images|thumbs)/([^/]+)\.(jpg|jpeg|png|webp|svg)$", path, re.I)
        if m_img:
            kind, photo_id = m_img.group(1), m_img.group(2)
            svg_data = _generate_svg_placeholder(photo_id, is_thumb=(kind == "thumbs"))
            self.send_response(200)
            self.send_header("Content-Type", "image/svg+xml")
            self.send_header("Content-Length", str(len(svg_data)))
            self.end_headers()
            self.wfile.write(svg_data)
            return

        # 11. Static files from site/
        return super().do_GET()

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path == "/api/dev/archive-receiver":
            return self._archive_receiver(parsed)
        if self._archives(parsed):
            return
        if path == "/api/admin/tags/bulk":
            return self._bulk_tags(self._json_body())

        # Dev: upload receiver (multipart body is consumed, not parsed)
        if path == "/api/dev/mock-upload-receiver":
            self._raw_body()
            photo_id = urllib.parse.parse_qs(parsed.query).get("id", [""])[0]
            if not _HASH_RE.match(photo_id):
                return self._send_json({"error": "invalid or missing content hash"}, 400)
            pending = PENDING_UPLOADS.pop(photo_id, {})
            ext = pending.get("ext", "jpg")
            filename = pending.get("filename", f"{photo_id}.jpg")
            photo = next((p for p in MOCK_PHOTOS if p["id"] == photo_id), None)
            if photo is None:
                now = int(time.time())
                photo = {
                    "id": photo_id,
                    "url": f"/images/{photo_id}.{ext}",
                    "thumb": f"/thumbs/{photo_id}.{ext}",
                    "categories": [],
                    "tags": [],
                    "description": "",
                    "ready": True,
                    "width": 1200,
                    "height": 800,
                    "createdAt": now,
                    "updatedAt": now,
                    "filename": filename,
                }
                MOCK_PHOTOS.append(photo)
            _apply_upload_meta(photo, pending.get("meta", {}))
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            return

        body = self._json_body()

        m_replace = re.match(r"^/api/admin/photos/([^/]+)/replace$", path)
        if m_replace:
            out, status = _replace_photo(urllib.parse.unquote(m_replace.group(1)), body)
            return self._send_json(out, status)

        # Admin: on-demand Rekognition labels (Lambda invokes the processor; offline, fixed labels)
        m_labels = re.match(r"^/api/admin/photos/([^/]+)/labels$", path)
        if m_labels:
            photo = next((p for p in MOCK_PHOTOS if p["id"] == m_labels.group(1)), None)
            if not photo:
                return self._send_json({"error": "photo not found"}, 404)
            if not photo.get("ready"):
                return self._send_json({"error": "photo is still processing"}, 409)
            return self._send_json({"labels": ["sky", "outdoors", "nature"]})

        # Admin: Presigned upload mock
        if path == "/api/admin/uploads":
            photo_hash = str(body.get("hash", ""))
            if not _HASH_RE.match(photo_hash):
                return self._send_json({"error": "invalid or missing content hash"}, 400)
            content_type = str(body.get("contentType", "")).lower()
            if content_type not in CONTENT_TYPE_EXT:
                return self._send_json({"error": "unsupported content type"}, 400)
            ext = CONTENT_TYPE_EXT[content_type]
            meta = _upload_meta(body)
            if isinstance(body.get("edits"), dict) and body["edits"]:
                meta["edits"] = body["edits"]
            PENDING_UPLOADS[photo_hash] = {
                "ext": ext,
                "filename": str(body.get("filename") or f"{photo_hash}.{ext}"),
                "meta": meta,
            }
            return self._send_json({
                "id": photo_hash,
                "key": f"originals/{photo_hash}.{ext}",
                "fields": {},
                "url": f"http://{self._host()}/api/dev/mock-upload-receiver?id={photo_hash}",
            })

        # Admin: Create collection
        if path == "/api/admin/collections":
            new_id = f"c_{int(time.time())}"
            coll = {
                "id": new_id,
                "title": body.get("title", "New Collection"),
                "description": body.get("description", ""),
                "coverPhotoId": None,
                "createdAt": int(time.time()),
                "updatedAt": int(time.time()),
            }
            MOCK_COLLECTIONS.append(coll)
            return self._send_json(_collection_view(coll), 201)

        # Admin: Edit photo metadata
        m_photo = re.match(r"^/api/admin/photos/([^/]+)$", path)
        if m_photo:
            photo_id = m_photo.group(1)
            photo = next((p for p in MOCK_PHOTOS if p["id"] == photo_id), None)
            if not photo:
                return self._send_json({"error": "Photo not found"}, 404)
            if "approveAiTags" in body and body["approveAiTags"]:
                ai = photo.get("ai_tags") or []
                existing = set(photo.get("categories") or [])
                existing.update(ai)
                photo["categories"] = sorted(existing)
                photo.pop("ai_tags", None)
            elif "ai_tags" in body:
                raw_ai = body["ai_tags"] if isinstance(body["ai_tags"], list) else []
                clean_ai = sorted(t for t in raw_ai if isinstance(t, str) and t.strip())
                if clean_ai:
                    photo["ai_tags"] = clean_ai
                else:
                    photo.pop("ai_tags", None)
            if "description" in body:
                photo["description"] = body["description"]
            if "categories" in body:
                photo["categories"] = list(body["categories"])
            # tags = stored categories plus description #hashtags
            tags = list(photo.get("categories") or [])
            seen = {t.lower() for t in tags}
            for t in _HASHTAG_RE.findall(str(photo.get("description") or "")):
                if t.lower() not in seen:
                    seen.add(t.lower())
                    tags.append(t)
            photo["tags"] = tags
            if "collectionId" in body:
                photo["collectionId"] = body["collectionId"]
            if "latitude" in body:
                photo["latitude"] = body["latitude"]
            if "longitude" in body:
                photo["longitude"] = body["longitude"]
            photo["updatedAt"] = int(time.time())
            return self._send_json(photo)

        return self._send_json({"error": "Not found"}, 404)

    def _rename_tag(self, name: str, body: dict[str, Any]) -> None:
        old = _safe_name(name)
        new = _safe_name(body.get("newName", ""))
        if not old or not new:
            return self._send_json({"error": "invalid category name(s)"}, 400)
        if old == new:
            return self._send_json({"renamed": 0})
        old_key = _fold(old)
        count = 0
        for p in MOCK_PHOTOS:
            stored = list(p.get("categories") or [])
            hits = [t for t in stored if _fold(t) == old_key]
            if not hits or hits == [new]:
                continue
            cats = [t for t in stored if t not in hits]
            if new not in cats:
                cats.append(new)
            p["categories"] = cats
            p["tags"] = _effective_tags(p)
            count += 1
        return self._send_json({"renamed": count, "from": old, "to": new})

    def _delete_tag(self, name: str) -> None:
        old = _safe_name(name)
        if not old:
            return self._send_json({"error": "invalid category name"}, 400)
        old_key = _fold(old)
        count = 0
        for p in MOCK_PHOTOS:
            stored = list(p.get("categories") or [])
            kept = [t for t in stored if _fold(t) != old_key]
            if len(kept) != len(stored):
                p["categories"] = kept
                p["tags"] = _effective_tags(p)
                count += 1
        return self._send_json({"removed": count, "category": old})

    def _bulk_tags(self, body: Any) -> None:
        bad_name = {"error": "invalid category name(s)"}
        op = body.get("op") if isinstance(body, dict) else None
        if op not in ("delete", "merge"):
            return self._send_json({"error": "invalid op"}, 400)
        raw = body.get("names")
        if not isinstance(raw, list):
            return self._send_json(bad_name, 400)
        if len(raw) > _BULK_MAX_NAMES:
            return self._send_json({"error": f"too many names (max {_BULK_MAX_NAMES})"}, 400)
        names = [_safe_name(n) for n in raw]
        into = _safe_name(body.get("into")) if op == "merge" else None
        if not names or None in names or (op == "merge" and not into):
            return self._send_json(bad_name, 400)
        first: dict[str, str] = {}
        for n in names:
            first.setdefault(_fold(n), n)
        drop = set(first)
        if into:
            drop.add(_fold(into))
        changed = 0
        for p in MOCK_PHOTOS:
            stored = list(p.get("categories") or [])
            if not any(_fold(t) in first for t in stored):
                continue
            cats = [t for t in stored if _fold(t) not in drop]
            if into:
                cats.append(into)
                if set(cats) == set(stored):
                    continue
            p["categories"] = cats
            p["tags"] = _effective_tags(p)
            changed += 1
        out: dict[str, Any] = {"op": op, "changed": changed, "names": list(first.values())}
        if into:
            out["into"] = into
        out["done"] = True
        return self._send_json(out)

    def do_PUT(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if self._archives(parsed):
            return
        body = self._json_body()

        # Admin: Update photo non-destructive edits
        m_edits = re.match(r"^/api/admin/photos/([^/]+)/edits$", path)
        if m_edits:
            photo_id = urllib.parse.unquote(m_edits.group(1))
            photo = next((p for p in MOCK_PHOTOS if p["id"] == photo_id), None)
            if not photo:
                return self._send_json({"error": "photo not found"}, 404)
            raw_edits = body.get("edits") if isinstance(body, dict) else None
            if isinstance(raw_edits, dict) and raw_edits:
                photo["edits"] = raw_edits
            else:
                photo.pop("edits", None)
            ver = int(photo.get("editVersion") or 0) + 1
            photo["editVersion"] = ver
            photo["url"] = f"/images/{photo_id}-v{ver}.jpg"
            photo["thumb"] = f"/thumbs/{photo_id}-v{ver}.jpg"
            photo["updatedAt"] = int(time.time())
            return self._send_json(photo)

        # Admin: Bulk rename/merge a stored tag
        m_tag = _TAG_ROUTE_RE.match(path)
        if m_tag:
            return self._rename_tag(urllib.parse.unquote(m_tag.group(1)), body)

        # Admin: Edit collection
        m_coll = re.match(r"^/api/admin/collections/([^/]+)$", path)
        if m_coll:
            coll_id = m_coll.group(1)
            coll = next((c for c in MOCK_COLLECTIONS if c["id"] == coll_id), None)
            if not coll:
                return self._send_json({"error": "Collection not found"}, 404)
            if "title" in body:
                coll["title"] = body["title"]
            if "description" in body:
                coll["description"] = body["description"]
            if "coverPhotoId" in body:
                cid = body["coverPhotoId"]
                ok = isinstance(cid, str) and (
                    _HASH_RE.match(cid) or any(p["id"] == cid for p in MOCK_PHOTOS))
                coll["coverPhotoId"] = cid if ok else None
            coll["updatedAt"] = int(time.time())
            return self._send_json(_collection_view(coll))

        return self.do_POST()

    def do_DELETE(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if self._archives(parsed):
            return

        # Admin: Bulk delete a stored tag
        m_tag = _TAG_ROUTE_RE.match(path)
        if m_tag:
            return self._delete_tag(urllib.parse.unquote(m_tag.group(1)))

        # Admin: Delete photo
        m_photo = re.match(r"^/api/admin/photos/([^/]+)$", path)
        if m_photo:
            photo_id = m_photo.group(1)
            idx = next((i for i, p in enumerate(MOCK_PHOTOS) if p["id"] == photo_id), None)
            if idx is not None:
                MOCK_PHOTOS.pop(idx)
                return self._send_json({"deleted": photo_id})
            return self._send_json({"error": "Photo not found"}, 404)

        # Admin: Delete collection
        m_coll = re.match(r"^/api/admin/collections/([^/]+)$", path)
        if m_coll:
            coll_id = m_coll.group(1)
            idx = next((i for i, c in enumerate(MOCK_COLLECTIONS) if c["id"] == coll_id), None)
            if idx is not None:
                MOCK_COLLECTIONS.pop(idx)
                for p in MOCK_PHOTOS:
                    if p.get("collectionId") == coll_id:
                        p.pop("collectionId", None)
                        p.pop("collectionOrder", None)
                return self._send_json({"deleted": coll_id})
            return self._send_json({"error": "Collection not found"}, 404)

        return self._send_json({"error": "Not found"}, 404)


def run(port: int = 8000, host: str = "127.0.0.1") -> None:
    """Loopback only by default; --lan binds every interface (archive routes have no auth)."""
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer((host, port), GalleryDevHandler) as httpd:
        print(f"ordinary.click local dev server running at: http://localhost:{port}")
        print(f"Serving static site from: {SITE_DIR}")
        print(f"Mock API active at: http://localhost:{port}/api/catalog")
        print("Press Ctrl+C to stop.")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nDev server stopped.")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if a != "--lan"]
    run(int(args[0]) if args else 8000, "" if "--lan" in sys.argv[1:] else "127.0.0.1")
