"""Instagram archive parsing and indexing. Pure stdlib: no boto3, no handler import.

Zips are read through a duck-typed store port with range reads. Only allowlisted
entries are opened (posts HTML and post media); DMs, likes, saved, stories and
everything else are never read. See docs/specs/admin-ig-import.md.

Store port: head(key) -> int | None, read(key, start, length) -> bytes,
put(key, data, content_type), exists(key), delete_many(keys), list_keys(prefix).
Catalog port (used here): get_archive(id), save_archive(item), list_archives(),
create_archive(item), delete_archive_items(id), put_zip(archiveId, zipItem) -> bool
(conditional on the zip being new), list_zips(id), media_states() -> {mediaId: item},
get_media_state(mediaId), put_media_state(mediaId, item), delete_media_state(mediaId),
photo_status(photoIds) -> {photoId: {ready, processingError?}} (missing photos absent),
collection_exists(cid) -> bool (the port validates the id), upsert_photo(photoId, fields, tags) -> {ready, ext}
(every field if_not_exists, tags cleaned and ADDed, spec D9). Archive items carry "id"; zip items
carry "zipId", "name", "size", "createdAt". save_archive updates only the attributes in item (besides id), conditional on the archive
still existing (UpdateItem with attribute_exists(sk)), and returns False if it is gone.
"""

import base64
import datetime
import hashlib
import html.parser
import io
import json
import logging
import math
import os
import re
import secrets
import struct
import time
import unicodedata
import zipfile
import zlib
from zoneinfo import ZoneInfo

LOG = logging.getLogger()

MAX_HTML_BYTES = 20 * 1024 * 1024  # 20 MiB decompressed
MAX_MEDIA_BYTES = 25 * 1024 * 1024  # same as handler.MAX_UPLOAD_BYTES
INDEX_DEADLINE_SECONDS = 20
MAX_CAPTION = 2000
MAX_ZIP_BYTES = 5368709120  # 5 GiB
MAX_ZIPS = 50
MAX_ARCHIVE_NAME = 120
ZIP_PRESIGN_SECONDS = 604800  # 7 days, the SigV4 maximum (spec D2)
PREVIEW_MAX_BYTES = 4 * 1024 * 1024  # raw; base64 adds a third, under the 6 MB Lambda payload cap
MAX_BATCH = 10
IMPORT_DEADLINE_SECONDS = 20
MAX_TAGS = 25
# Sniffed type -> extension; the same values as handler.CONTENT_TYPE_EXT (checked by a route test).
IMAGE_EXT = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}
STATUSES = ("all", "new", "imported", "skipped", "removed", "unavailable")
IG_EXPORT_TZ = "America/Los_Angeles"  # export dates are US Pacific wall time, unlabelled
PUBLIC_POST_FIELDS = ("mediaId", "caption", "takenAt", "latitude", "longitude", "available")

_HTML_RE = re.compile(r"^(?:[^/]+/)?your_instagram_activity/media/(posts_(\d{1,2})|archived_posts|posts)\.html$")
POSTS_ALL = "posts.html"  # 2026-07 export: read last, fills gaps only (spec, posts.html)
_MEDIA_RE = re.compile(r"(?:^|/)(media/(?:posts|archived_posts)/[A-Za-z0-9_./-]+\.(?:webp|jpe?g|png))$")
_MEDIA_ID_RE = re.compile(r"(?:^|_)(\d{6,25})\.(?:webp|jpe?g|png)$", re.IGNORECASE)
_COORD_RE = re.compile(r"^-?\d{1,3}(?:\.\d+)?$")
_DATE_RE = re.compile(r"^([A-Za-z]{3})[A-Za-z]* (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) ?([AaPp][Mm])$")
_ID_RE = re.compile(r"[0-9a-f]{32}")  # archiveId and zipId, used with fullmatch
_ZIP_NAME_RE = re.compile(r"[A-Za-z0-9_.-]{1,120}\.zip")
_MEDIA_ID_PARAM_RE = re.compile(r"[0-9]{6,25}")  # mediaId in a path or body, used with fullmatch
_UINT_RE = re.compile(r"[0-9]{1,6}")  # offset and limit query values, used with fullmatch
_MONTHS = {m: i for i, m in enumerate(
    ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"), 1)}


def zip_key(archive_id, zip_id):
    return f"archives/{archive_id}/{zip_id}.zip"


def index_key(archive_id):
    return f"archives/{archive_id}/index.json"


class EntryError(Exception):
    """A zip entry could not be read safely. The message is short and has no path."""


class StoreReadError(Exception):
    """A store read failed. Not an OSError, so zipfile does not report it as "not a zip"."""


class RangeReader(io.RawIOBase):
    """Seekable read-only file over store range reads, for zipfile.ZipFile."""

    def __init__(self, store, key, size):
        super().__init__()
        self.store, self.key, self.size, self.pos = store, key, size, 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def seek(self, offset, whence=0):
        base = {0: 0, 1: self.pos, 2: self.size}[whence]
        self.pos = max(0, base + offset)
        return self.pos

    def tell(self):
        return self.pos

    def read(self, n=-1):
        end = self.size if n is None or n < 0 else min(self.size, self.pos + n)
        if end <= self.pos:
            return b""
        try:
            data = self.store.read(self.key, self.pos, end - self.pos)
        except Exception as exc:  # noqa: BLE001 - store errors are port-specific
            raise StoreReadError() from exc
        self.pos += len(data)
        return data


def read_entry(store, key, loc, limit, name):
    """Bytes of one zip entry at loc {off, csize, usize, method}, at most limit bytes out.

    name is the allowlisted entry name (HTML) or media key the locator came from. The local
    header's name must match it, so a crafted central directory cannot redirect an
    allowlisted name to another entry's bytes.
    """
    csize, usize, method = loc["csize"], loc["usize"], loc["method"]
    if method not in (0, 8):
        raise EntryError("unsupported method")
    if csize > limit or usize > limit:
        raise EntryError("too large")
    head = store.read(key, loc["off"], 30)
    if len(head) != 30 or head[:4] != b"PK\x03\x04":
        raise EntryError("bad entry header")
    n, m = struct.unpack("<HH", head[26:30])
    rest = store.read(key, loc["off"] + 30, n + m + csize)
    if len(rest) != n + m + csize:
        raise EntryError("truncated entry")
    local = rest[:n].decode("utf-8", "replace")
    if local != name and media_key(local) != name:
        raise EntryError("bad entry header")
    data = rest[n + m:]
    if method == 8:
        try:
            data = zlib.decompressobj(-15).decompress(data, limit + 1)
        except zlib.error:
            raise EntryError("bad deflate data") from None
        if len(data) > limit:
            raise EntryError("too large")
    if len(data) != usize:
        raise EntryError("size mismatch")
    return data


def html_rank(name):
    """Read-order rank for an allowlisted posts HTML entry, or None if not allowlisted."""
    m = _HTML_RE.match(name)
    if not m:
        return None
    if m.group(2):
        return (0, int(m.group(2)))
    return (1, 0) if m.group(1) == "archived_posts" else (2, 0)


def media_key(name):
    """Resolution key (media/...) for an allowlisted post media path, or None."""
    m = _MEDIA_RE.search(name)
    if not m or ".." in name or "messages/" in name:
        return None
    return m.group(1)


def media_id(key):
    m = _MEDIA_ID_RE.search(key.rsplit("/", 1)[-1])
    return m.group(1) if m else None


def parse_date(text):
    m = _DATE_RE.match(text.strip())
    if not m or m.group(1).title() not in _MONTHS:
        return None
    hour = int(m.group(4))
    if not 1 <= hour <= 12:
        return None
    hour = hour % 12 + (12 if m.group(6).lower() == "pm" else 0)
    try:
        dt = datetime.datetime(int(m.group(3)), _MONTHS[m.group(1).title()], int(m.group(2)), hour, int(m.group(5)))
    except ValueError:
        return None
    return dt.strftime("%Y-%m-%dT%H:%M")


def _coord(text, bound):
    if text is None or not _COORD_RE.match(text):
        return None
    v = float(text)
    return v if math.isfinite(v) and -bound <= v <= bound else None


class _BlockParser(html.parser.HTMLParser):
    """Post blocks (outermost div.pam._a6-g) of posts_N.html / archived_posts.html.

    With rows=True, records of posts.html: caption, Creation time and coordinates come from
    label/value table rows (tr > td, td) anywhere in the block, and every media of the block
    (carousel children included) shares them. h2 texts there are section headings, not captions.
    """

    def __init__(self, rows=False):
        super().__init__(convert_charrefs=True)
        self.rows_mode = rows
        self.posts, self.dropped, self.records, self.refs = [], 0, 0, 0
        self.trs, self.tds = [], []  # rows mode: open rows (level, cells), open cells (level, text)
        self.tables = 0  # rows mode: table nesting level; td/tr end tags are optional in HTML
        self.block = None  # open block state, or None
        self.depth = 0
        self.divs = []  # capture kind per open div inside the block: "q", "date" or None
        self.buf = None  # list collecting text of the current q/date div
        self.in_h2 = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = set((a.get("class") or "").split())
        if self.block is None:
            if tag == "div" and {"pam", "_a6-g"} <= cls:
                self.block = {"caption": None, "media": [], "q": [], "date": None, "rows": []}
                self.depth, self.divs, self.trs, self.tds, self.tables = 1, [], [], [], 0
            return
        b = self.block
        if tag == "div":
            self.depth += 1
            kind = "q" if "_a6-q" in cls else "date" if {"_3-94", "_a6-o"} <= cls and b["date"] is None else None
            self.divs.append(kind)
            if kind:
                self.buf = []
        elif self.rows_mode and tag == "table":
            self.tables += 1
        elif self.rows_mode and tag == "tr":
            self._end_cells(True)
            self.trs.append((self.tables, []))
        elif self.rows_mode and tag == "td":
            self._end_cells(False)
            self.tds.append((self.tables, []))
        elif tag == "h2" and b["caption"] is None and not self.rows_mode:
            b["caption"], self.in_h2 = [], True
        elif tag == "br" and self.in_h2:
            b["caption"].append("\n")
        elif tag == "img" and "_a6_o" in cls:
            key = media_key(a.get("src") or "")
            if key:
                b["media"].append(key)
                self.refs += 1

    def handle_endtag(self, tag):
        if self.block is None:
            return
        if tag == "h2":
            self.in_h2 = False
        elif self.rows_mode and tag in ("td", "tr", "table"):
            self._end_cells(tag != "td")
            if tag == "table":
                self.tables = max(self.tables - 1, 0)
        elif tag == "div":
            kind = self.divs.pop() if self.divs else None
            if kind and self.buf is not None:
                text = "".join(self.buf).strip()
                if kind == "q":
                    self.block["q"].append(text)
                else:
                    self.block["date"] = text
                self.buf = None
            self.depth -= 1
            if self.depth == 0:
                self._close()

    def _end_cells(self, row):
        """Close the open cell (and with row=True the open row) of the current table level."""
        if self.tds and self.tds[-1][0] == self.tables:
            text = "".join(self.tds.pop()[1]).strip()
            if self.trs and self.trs[-1][0] == self.tables:
                self.trs[-1][1].append(text)
        if row and self.trs and self.trs[-1][0] == self.tables:
            cells = self.trs.pop()[1]
            if len(cells) >= 2:
                self.block["rows"].append((cells[0], cells[1]))

    def handle_data(self, data):
        if self.block is None:
            return
        if self.in_h2:
            self.block["caption"].append(data)
        if self.tds:
            self.tds[-1][1].append(data)
        if self.buf is not None:
            self.buf.append(data)

    def _close(self):
        b, self.block, self.in_h2, self.buf = self.block, None, False, None
        labels = {}
        q = b["q"]
        for i, text in enumerate(q[:-1]):
            if text in ("Latitude", "Longitude") and text not in labels:
                labels[text] = q[i + 1]
        pairs = [(labels.get("Latitude"), labels.get("Longitude"))]
        taken = parse_date(b["date"]) if b["date"] else None
        caption = "".join(b["caption"] or [])
        if self.rows_mode:
            rows = {}
            row_pairs, lat_text = [], None  # Latitude row then its Longitude row, in document order
            for label, value in b["rows"]:
                rows.setdefault(label, value)
                if label == "Latitude":
                    lat_text = value
                elif label == "Longitude" and lat_text is not None:
                    row_pairs.append((lat_text, value))
                    lat_text = None
            if "Caption" not in rows and "Creation time" not in rows:
                return  # not a record
            self.records += 1
            caption = rows.get("Caption", "")
            # The bottom date matches posts_N's date; Creation time is the fallback.
            taken = taken or parse_date(rows.get("Creation time") or "")
            pairs = row_pairs + pairs  # record rows first, then the per-media pair
        caption = unicodedata.normalize("NFC", caption.strip())[:MAX_CAPTION]
        lat = lng = None
        for lat_text, lng_text in pairs:
            la, ln = _coord(lat_text, 90), _coord(lng_text, 180)
            if la is not None and ln is not None and not (la == 0 and ln == 0):
                lat, lng = la, ln
                break
        for key in b["media"]:
            mid = media_id(key)
            if mid is None:
                self.dropped += 1
                continue
            self.posts.append({"mediaId": mid, "caption": caption, "takenAt": taken,
                               "latitude": lat, "longitude": lng, "src": key})


PARSE_CHUNK_CHARS = 1 << 18  # the index deadline is checked between chunks of one document


def _parse(text, rows, check=None):
    p = _BlockParser(rows)
    for i in range(0, len(text), PARSE_CHUNK_CHARS):
        if check:
            check()
        p.feed(text[i:i + PARSE_CHUNK_CHARS])
    p.close()
    if p.block is not None:  # truncated or unbalanced document: keep the last block
        p._close()
    return p


def parse_posts_html(text, check=None):
    """Posts from a posts_N.html or archived_posts.html document: (posts, dropped_count)."""
    p = _parse(text, False, check)
    return p.posts, p.dropped


def parse_records_html(text, check=None):
    """Posts from a posts.html document: (posts, dropped_count, record_count, media_ref_count)."""
    p = _parse(text, True, check)
    return p.posts, p.dropped, p.records, p.refs


def _zip_error(exc):
    if isinstance(exc, EntryError):
        return str(exc)
    if isinstance(exc, zipfile.BadZipFile):
        return "not a zip"
    return "read failed"


class _Deadline(Exception):
    pass


def build_index(store, archive_id, zips, deadline, clock):
    """Read every zip and build the index document.

    Returns (doc, zip_results, reason): doc is None when reason is set
    ("zip read failed" or "deadline"). Never writes.
    """
    parsed = []  # (rank, zip_order, basename, parse result); each document is parsed as soon as it is read
    resolve = {}  # media key -> locator; first zip wins
    results = []

    def check():
        if clock() > deadline:
            raise _Deadline()

    try:
        for order, z in enumerate(zips):
            if clock() > deadline:
                raise _Deadline()
            zid = z["zipId"]
            key = zip_key(archive_id, zid)
            try:
                if store.head(key) != int(z["size"]):
                    raise EntryError("missing or size mismatch")
                found_html, found_media = [], {}  # found_html: (rank, order, zipId, key, loc, basename, name)
                with zipfile.ZipFile(RangeReader(store, key, int(z["size"]))) as zf:
                    for info in zf.infolist():
                        rank = html_rank(info.filename)
                        mkey = None if rank else media_key(info.filename)
                        if not rank and not mkey:
                            continue
                        if info.compress_type not in (0, 8) or info.flag_bits & 1:
                            raise EntryError("unsupported method")
                        loc = {"off": info.header_offset, "csize": info.compress_size,
                               "usize": info.file_size, "method": info.compress_type}
                        if rank:
                            if info.file_size > MAX_HTML_BYTES:
                                raise EntryError("html too large")
                            found_html.append((rank, order, zid, key, loc, info.filename.rsplit("/", 1)[-1],
                                               info.filename))
                        else:
                            found_media.setdefault(mkey, dict(loc, zipId=zid))
                # Read this zip's HTML now, so a read error is charged to this zip.
                for entry in found_html:
                    if clock() > deadline:
                        raise _Deadline()
                    text = read_entry(store, key, entry[4], MAX_HTML_BYTES, entry[6]).decode("utf-8", "replace")
                    if entry[5] == POSTS_ALL:
                        result = parse_records_html(text, check)
                    else:
                        result = parse_posts_html(text, check) + (0, 0)
                    del text
                    parsed.append((entry[0], entry[1], entry[5], result))
                for mkey, loc in found_media.items():
                    resolve.setdefault(mkey, loc)
                results.append({"zipId": zid, "ok": True})
            except _Deadline:
                raise
            except Exception as exc:  # noqa: BLE001 - any store or zip error fails this zip only
                LOG.warning("ig index: zip %s failed (%s)", zid, type(exc).__name__)
                results.append({"zipId": zid, "ok": False, "error": _zip_error(exc)})
    except _Deadline:
        return None, results, "deadline"
    if not all(r["ok"] for r in results):
        return None, results, "zip read failed"

    posts, seen, dropped, filled, warnings = [], {}, 0, set(), []
    for _rank, _order, name, (found, n, records, refs) in sorted(parsed, key=lambda e: (e[0], e[1])):
        fill_only = name == POSTS_ALL
        if fill_only and not records and refs and "posts.html: no records parsed" not in warnings:
            warnings.append("posts.html: no records parsed")
        dropped += n
        for p in found:
            first = seen.get(p["mediaId"])
            if first is not None:
                if fill_only and _fill(first, p):
                    filled.add(p["mediaId"])
                loc = None if first["available"] else resolve.get(p["src"])
                if loc:  # an unavailable first occurrence takes a later export's media (other file name)
                    first.update(loc, src=p["src"], available=True)
                continue
            seen[p["mediaId"]] = p
            p["sourceHtml"] = name
            loc = resolve.get(p["src"])
            if loc:
                p.update(loc, available=True)
            else:
                p["available"] = False
            posts.append(p)
    posts.sort(key=lambda p: p["mediaId"])
    posts.sort(key=lambda p: p["takenAt"] or "", reverse=True)
    if dropped:
        warnings.insert(0, f"{dropped} media without an Instagram id were skipped")
    if filled:
        LOG.info("ig index: archive %s, %d filled from the full post list", archive_id, len(filled))
    unresolved = sum(1 for p in posts if not p["available"])
    doc = {"version": 1, "zips": [z["zipId"] for z in zips], "postCount": len(posts),
           "unresolved": unresolved, "warnings": warnings, "posts": posts}
    return doc, results, None


def _fill(first, later):
    """Field-level fill rule: set fields that are null or empty on first from later. Never overwrites."""
    changed = False
    if not first["caption"] and later["caption"]:
        first["caption"], changed = later["caption"], True
    if first["takenAt"] is None and later["takenAt"] is not None:
        first["takenAt"], changed = later["takenAt"], True
    if first["latitude"] is None and later["latitude"] is not None:  # coordinates fill as a pair
        first["latitude"], first["longitude"], changed = later["latitude"], later["longitude"], True
    return changed


def dump_index(doc):
    return json.dumps(doc, sort_keys=True, separators=(",", ":")).encode("utf-8")


def run_index(store, catalog, archive_id, clock=time.monotonic, now=time.time):
    """Index route logic: (status, body). Writes index.json only after every zip read cleanly."""
    deadline = clock() + INDEX_DEADLINE_SECONDS
    archive = catalog.get_archive(archive_id)
    if not archive:
        return 404, {"error": "archive not found"}
    zips = sorted(catalog.list_zips(archive_id), key=lambda z: (int(z.get("createdAt") or 0), z["zipId"]))
    if not zips:
        return 409, {"error": "archive has no zips"}
    doc, results, reason = build_index(store, archive_id, zips, deadline, clock)
    if reason:
        LOG.warning("ig index: archive %s not written (%s), %d zips", archive_id, reason, len(zips))
        return 503, {"written": False, "reason": reason, "zips": results}
    store.put(index_key(archive_id), dump_index(doc), "application/json")
    indexed_at = int(now())
    if not catalog.save_archive({"id": archive_id, "indexedAt": indexed_at,
                                 "postCount": doc["postCount"], "unresolved": doc["unresolved"]}):
        store.delete_many([index_key(archive_id)])  # archive deleted meanwhile: leave nothing behind
        return 404, {"error": "archive not found"}
    LOG.info("ig index: archive %s written, %d zips, %d posts, %d unresolved",
             archive_id, len(zips), doc["postCount"], doc["unresolved"])
    return 200, {"written": True, "postCount": doc["postCount"], "unresolved": doc["unresolved"],
                 "indexedAt": indexed_at, "zips": results, "warnings": doc["warnings"]}


# ---------------------------------------------------------------------------
# Archive routes (/api/admin/archives/...), shared by the Lambda and the dev server.
# Each returns (status, body). Logs carry ids and counts only (D14).
# ---------------------------------------------------------------------------

def _err(status, message):
    return status, {"error": message}


def route(store, catalog, method, rest, body, presign, now=time.time, query=None):
    """Dispatch an archive route. rest: path parts after "archives" (already unquoted).

    presign(key, size) -> {"url", "fields"} makes the upload target for one zip.
    query: the query string parameters (GET archive only).
    """
    if not isinstance(body, dict):
        return _err(400, "invalid body")
    if not rest:
        if method == "GET":
            return list_archives(catalog)
        if method == "POST":
            return create_archive(catalog, body, now)
        return _err(404, "not found")
    archive_id, tail = rest[0], rest[1:]
    if not _ID_RE.fullmatch(archive_id):
        return _err(400, "invalid archive id")
    if method == "DELETE" and not tail:
        return delete_archive(store, catalog, archive_id, body)
    if method == "POST" and tail == ["zips"]:
        return request_zip(catalog, archive_id, body, presign)
    if method == "POST" and len(tail) == 3 and tail[0] == "zips" and tail[2] == "complete":
        return complete_zip(store, catalog, archive_id, tail[1], body, now)
    if method == "POST" and tail == ["index"]:
        return run_index(store, catalog, archive_id)
    if method == "GET" and not tail:
        return list_posts(store, catalog, archive_id, query or {})
    if method == "GET" and len(tail) == 2 and tail[0] == "media":
        return preview(store, catalog, archive_id, tail[1])
    if method == "POST" and tail == ["state"]:
        return set_state(store, catalog, archive_id, body, now)
    if method == "POST" and tail == ["import"]:
        return import_posts(store, catalog, archive_id, body, now)
    return _err(404, "not found")


def _zip_fields(body):
    """(name, size) from a zip request body, or None. Booleans and floats are not sizes."""
    name, size = body.get("name"), body.get("size")
    if not isinstance(name, str) or not _ZIP_NAME_RE.fullmatch(name):
        return None
    if type(size) is not int or not 1 <= size <= MAX_ZIP_BYTES:
        return None
    return name, size


def create_archive(catalog, body, now):
    name = body.get("name")
    name = name.strip() if isinstance(name, str) else ""
    if not 1 <= len(name) <= MAX_ARCHIVE_NAME:
        return _err(400, "name must be 1 to 120 characters")
    archive_id = secrets.token_hex(16)
    catalog.create_archive({"id": archive_id, "name": name, "createdAt": int(now())})
    LOG.info("ig archive %s created", archive_id)
    return 201, {"id": archive_id, "name": name}


def list_archives(catalog):
    items = sorted(catalog.list_archives(), key=lambda a: (-int(a.get("createdAt") or 0), a["id"]))
    return 200, {"archives": [{"id": a["id"], "name": a["name"], "zipCount": len(catalog.list_zips(a["id"])),
                               "postCount": a.get("postCount"), "indexedAt": a.get("indexedAt")}
                              for a in items]}


def request_zip(catalog, archive_id, body, presign):
    fields = _zip_fields(body)
    if not fields:
        return _err(400, "invalid zip name or size")
    if not catalog.get_archive(archive_id):
        return _err(404, "archive not found")
    recorded = catalog.list_zips(archive_id)
    same = next((z for z in recorded if z["name"] == fields[0] and int(z["size"]) == fields[1]), None)
    if same:  # already added: no presign, so the browser does not upload the bytes again
        return 200, {"zipId": same["zipId"], "duplicate": True}
    # A count, not a lock: two parallel presigns can pass at 49 (accepted, spec D7).
    if len(recorded) >= MAX_ZIPS:
        return _err(409, "zip limit reached")
    zip_id = secrets.token_hex(16)
    key = zip_key(archive_id, zip_id)
    post = presign(key, fields[1])
    return 200, {"zipId": zip_id, "key": key, "url": post["url"], "fields": post["fields"]}


def complete_zip(store, catalog, archive_id, zip_id, body, now):
    """Record an uploaded zip once (R2, D13). The same file added twice is a duplicate."""
    if not _ID_RE.fullmatch(zip_id):
        return _err(400, "invalid zip id")
    fields = _zip_fields(body)
    if not fields:
        return _err(400, "invalid zip name or size")
    if not catalog.get_archive(archive_id):
        return _err(404, "archive not found")
    name, size = fields
    key = zip_key(archive_id, zip_id)
    actual = store.head(key)
    if actual is None:
        return _err(404, "zip not uploaded")
    if actual != size:
        return _err(400, "zip size mismatch")
    result = {"zipId": zip_id, "name": name, "size": size, "duplicate": False}
    recorded = catalog.list_zips(archive_id)
    if any(z["zipId"] == zip_id for z in recorded):
        return 200, result  # retried complete
    if any(z["name"] == name and int(z["size"]) == size for z in recorded):
        store.delete_many([key])  # same file added again: keep the first copy only
        LOG.info("ig archive %s: zip %s is a duplicate, deleted", archive_id, zip_id)
        return 200, dict(result, duplicate=True)
    # False means a parallel complete of this same zip recorded it first: same outcome.
    catalog.put_zip(archive_id, {"zipId": zip_id, "name": name, "size": size, "createdAt": int(now())})
    LOG.info("ig archive %s: zip %s recorded", archive_id, zip_id)
    return 200, result


def delete_archive(store, catalog, archive_id, body):
    """Delete the archive's objects, then its items. PHOTO, IGMEDIA and originals/ stay (R1)."""
    archive = catalog.get_archive(archive_id)
    if not archive:
        return _err(404, "archive not found")
    confirm = body.get("confirm")
    if not isinstance(confirm, str) or confirm != archive["name"]:
        return _err(400, "confirm must equal the archive name")
    # Objects first: if this fails, the archive is still listed and the delete can be retried.
    keys = store.list_keys(f"archives/{archive_id}/")
    store.delete_many(keys)
    catalog.delete_archive_items(archive_id)
    LOG.info("ig archive %s deleted, %d objects", archive_id, len(keys))
    return 200, {"deleted": archive_id}


# --- Listing, preview and state (R4, R5, R7) -------------------------------

def sniff(data):
    """Content type from the leading bytes (JPEG, PNG, WEBP, GIF), or None."""
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return None


def _load_index(store, catalog, archive_id):
    """(archive, doc) or (None, (status, body)) for a route that needs the index."""
    archive = catalog.get_archive(archive_id)
    if not archive:
        return None, _err(404, "archive not found")
    key = index_key(archive_id)
    size = store.head(key) if archive.get("indexedAt") else None
    if size is None:
        return None, _err(409, "archive not indexed")
    return archive, json.loads(store.read(key, 0, size))


def _derived(ledger_item, photos):
    """Derived state from a ledger item and photo_status. Not-ready photos count as imported."""
    if not ledger_item:
        return "new"
    if ledger_item.get("state") == "skipped":
        return "skipped"
    return "imported" if ledger_item.get("photoId") in photos else "removed"


def _states(catalog, media_ids):
    """{mediaId: (derived state, ledger item)} with one ledger query and one photo_status call."""
    ledger = catalog.media_states()
    mine = {m: ledger.get(m) for m in media_ids}
    photo_ids = {i["photoId"] for i in mine.values()
                 if i and i.get("state") == "imported" and i.get("photoId")}
    photos = catalog.photo_status(sorted(photo_ids)) if photo_ids else {}
    return {m: (_derived(item, photos), item) for m, item in mine.items()}


def _query_int(query, name, default, low, high):
    raw = query.get(name)
    if raw is None:
        return default
    if not isinstance(raw, str) or not _UINT_RE.fullmatch(raw) or not low <= int(raw) <= high:
        return None
    return int(raw)


def list_posts(store, catalog, archive_id, query):
    """GET /archives/<id>: one page of posts with derived state, plus exclusive counts (R4)."""
    status = query.get("status", "all")
    q = query.get("q", "")
    q = q.strip() if isinstance(q, str) else None
    offset = _query_int(query, "offset", 0, 0, 100000)
    limit = _query_int(query, "limit", 200, 1, 200)
    if status not in STATUSES or q is None or len(q) > 100 or offset is None or limit is None:
        return _err(400, "invalid query")
    archive, doc = _load_index(store, catalog, archive_id)
    if not archive:
        return doc
    states = _states(catalog, [p["mediaId"] for p in doc["posts"]])
    counts = dict.fromkeys(("new", "imported", "skipped", "removed", "unavailable"), 0)
    needle = q.casefold()
    matched = []
    for p in doc["posts"]:
        state, item = states[p["mediaId"]]
        bucket = "unavailable" if state == "new" and not p["available"] else state
        counts[bucket] += 1
        if status not in ("all", bucket):  # a filter returns exactly its count's bucket
            continue
        if needle and needle not in p["caption"].casefold():
            continue
        out = {k: p[k] for k in PUBLIC_POST_FIELDS}
        out["state"] = state
        if state == "imported":
            out["photoId"] = item["photoId"]
        matched.append(out)
    info = {"id": archive_id, "name": archive["name"], "zipCount": len(catalog.list_zips(archive_id)),
            "postCount": doc["postCount"], "indexedAt": archive["indexedAt"], "counts": counts,
            "unresolved": doc["unresolved"], "warnings": doc["warnings"]}
    return 200, {"archive": info, "total": len(matched), "offset": offset,
                 "posts": matched[offset:offset + limit]}


def _find_post(doc, media_id):
    return next((p for p in doc["posts"] if p["mediaId"] == media_id), None)


def preview(store, catalog, archive_id, media_id):
    """GET /archives/<id>/media/<mediaId>: raw image as base64, at most 4 MiB (R5)."""
    if not _MEDIA_ID_PARAM_RE.fullmatch(media_id):
        return _err(400, "invalid media id")
    archive, doc = _load_index(store, catalog, archive_id)
    if not archive:
        return doc
    post = _find_post(doc, media_id)
    if not post:
        return _err(404, "unknown post")
    if not post["available"]:
        return _err(404, "not in uploaded zips")
    if post["usize"] > PREVIEW_MAX_BYTES or post["csize"] > PREVIEW_MAX_BYTES:
        return _err(413, "too large for preview")
    try:
        data = read_entry(store, zip_key(archive_id, post["zipId"]), post, PREVIEW_MAX_BYTES, post["src"])
    except Exception as exc:  # noqa: BLE001 - store or entry error: no bytes, ids only in the log
        LOG.warning("ig preview: archive %s media %s failed (%s)", archive_id, media_id, type(exc).__name__)
        return _err(502, "media read failed")
    ctype = sniff(data)
    if not ctype:
        return _err(415, "not a supported image")
    return 200, {"contentType": ctype, "data": base64.b64encode(data).decode("ascii")}


def media_ids_from(body):
    """The validated mediaIds list (1 to 10, unique), or None."""
    ids = body.get("mediaIds")
    if (not isinstance(ids, list) or not 1 <= len(ids) <= MAX_BATCH
            or not all(isinstance(i, str) and _MEDIA_ID_PARAM_RE.fullmatch(i) for i in ids)
            or len(set(ids)) != len(ids)):
        return None
    return ids


def set_state(store, catalog, archive_id, body, now):
    """POST /archives/<id>/state: skip or unskip; never hides or drops an imported post (R7)."""
    ids, target = media_ids_from(body), body.get("state")
    if ids is None or target not in ("skipped", "new"):
        return _err(400, "mediaIds must be 1 to 10 unique ids and state skipped or new")
    archive, doc = _load_index(store, catalog, archive_id)
    if not archive:
        return doc
    known = {p["mediaId"] for p in doc["posts"]}
    states = _states(catalog, [i for i in ids if i in known])
    updated, refused = [], []
    for mid in ids:
        if mid not in known:
            refused.append({"mediaId": mid, "reason": "unknown post"})
            continue
        state = states[mid][0]
        # A removed post's photo is gone, so skipping it hides nothing; it also clears it from Removed.
        if target == "skipped" and state in ("new", "skipped", "removed"):
            catalog.put_media_state(mid, {"state": "skipped", "archiveId": archive_id, "updatedAt": int(now())})
        elif target == "new" and state == "skipped":
            catalog.delete_media_state(mid)
        elif target == "new" and state == "new":
            pass
        else:
            reason = "removed; skip or re-import" if state == "removed" else "already imported"
            refused.append({"mediaId": mid, "reason": reason})
            continue
        updated.append(mid)
    LOG.info("ig state: archive %s, %d %s, %d refused", archive_id, len(updated), target, len(refused))
    return 200, {"updated": updated, "refused": refused}


# --- Import (R6, D8, D9, D11) ----------------------------------------------

def _finite(value, bound):
    # The range check alone rejects NaN and inf, and a huge int compares without overflow.
    return type(value) in (int, float) and -bound <= value <= bound


def _import_request(catalog, body):
    """Validated {ids, tags, coords, collectionId, force}, or an error message (400)."""
    ids = media_ids_from(body)
    if ids is None:
        return "mediaIds must be 1 to 10 unique ids"
    tags = body.get("tags", [])
    if not isinstance(tags, list) or len(tags) > MAX_TAGS or not all(isinstance(t, str) for t in tags):
        return "tags must be a list of at most 25 strings"
    lat, lng = body.get("latitude"), body.get("longitude")
    coords = None
    if lat is not None or lng is not None:
        if not (_finite(lat, 90) and _finite(lng, 180)):
            return "latitude and longitude must both be given and in range"
        coords = (lat, lng)
    force = body.get("force", False)
    if type(force) is not bool:
        return "force must be true or false"
    cid = body.get("collectionId")
    if cid in (None, ""):
        cid = None
    elif not isinstance(cid, str) or not catalog.collection_exists(cid):
        return "unknown collection"
    return {"ids": ids, "tags": tags, "coords": coords, "collectionId": cid, "force": force}


def _import_one(store, catalog, archive_id, mid, post, req, now):
    """One post through the import rules (spec, Import and state rules). Returns its result."""
    def error(reason):
        return {"mediaId": mid, "status": "error", "reason": reason}

    ledger = catalog.get_media_state(mid)
    if ledger and ledger.get("state") == "skipped":
        return {"mediaId": mid, "status": "skipped"}
    if ledger and ledger.get("state") == "imported":
        old = ledger.get("photoId")
        photo = catalog.photo_status([old]).get(old) if old else None
        if photo and photo.get("ready"):
            return {"mediaId": mid, "status": "already", "photoId": old}
        if not photo and not req["force"]:
            return {"mediaId": mid, "status": "removed"}
    if not post or not post["available"]:
        return error("not in uploaded zips")
    try:
        data = read_entry(store, zip_key(archive_id, post["zipId"]), post, MAX_MEDIA_BYTES, post["src"])
    except EntryError as exc:
        return error(str(exc))
    except Exception as exc:  # noqa: BLE001 - store error: ids and type only in the log
        LOG.warning("ig import: archive %s media %s read failed (%s)", archive_id, mid, type(exc).__name__)
        return error("read failed")
    ctype = sniff(data)
    if not ctype:
        return error("not a supported image")
    photo_id, ext = hashlib.sha256(data).hexdigest(), IMAGE_EXT[ctype]
    coords = req["coords"] or (post["latitude"], post["longitude"])
    if None in coords:  # the index pairs them; never write one alone
        coords = (None, None)
    fields = {"createdAt": int(now()), "filename": f"ig-{mid}.{ext}", "ext": ext, "contentType": ctype,
              "ready": False, "description": post["caption"] or None, "collectionId": req["collectionId"],
              "latitude": coords[0], "longitude": coords[1], "takenAt": local_taken(post["takenAt"]),
              "igMediaId": mid, "source": "instagram"}
    fields = {k: v for k, v in fields.items() if v is not None}
    try:
        # Scalars are if_not_exists and tags are ADDed (D9): an existing photo keeps its values.
        photo = catalog.upsert_photo(photo_id, fields, req["tags"])
        key = f"originals/{photo_id}.{photo['ext']}"
        # Not ready (orphan or failed processing) or no original: put it; the processor runs on it.
        if not photo.get("ready") or not store.exists(key):
            store.put(key, data, ctype)
        catalog.put_media_state(mid, {"state": "imported", "photoId": photo_id, "archiveId": archive_id,
                                      "updatedAt": int(now())})  # last, so a crash before it retries safely
    except Exception as exc:  # noqa: BLE001 - catalog or store error: ids and type only in the log
        LOG.warning("ig import: archive %s media %s write failed (%s)", archive_id, mid, type(exc).__name__)
        return error("write failed")
    return {"mediaId": mid, "status": "imported", "photoId": photo_id}


def local_taken(taken):
    """Export (Pacific) wall time -> wall time in PHOTO_TZ, like EXIF. Unset or unknown zone: as written."""
    tz = os.environ.get("PHOTO_TZ", "")
    if not taken or not tz:
        return taken
    try:
        dt = datetime.datetime.fromisoformat(taken).replace(tzinfo=ZoneInfo(IG_EXPORT_TZ))
        return dt.astimezone(ZoneInfo(tz)).strftime("%Y-%m-%dT%H:%M")
    except (ValueError, KeyError, OSError) as exc:  # bad zone name or no tzdata: keep the export value
        LOG.warning("ig import: cannot convert takenAt to %s (%s)", tz, type(exc).__name__)
        return taken


def import_posts(store, catalog, archive_id, body, now, clock=time.monotonic):
    """POST /archives/<id>/import: 1 to 10 posts into the gallery (R6). 20 s budget per request."""
    deadline = clock() + IMPORT_DEADLINE_SECONDS
    req = _import_request(catalog, body)
    if isinstance(req, str):
        return _err(400, req)
    archive, doc = _load_index(store, catalog, archive_id)
    if not archive:
        return doc
    posts = {p["mediaId"]: p for p in doc["posts"]}
    results = []
    for mid in req["ids"]:
        if clock() >= deadline:
            results.append({"mediaId": mid, "status": "error", "reason": "deadline"})
            continue
        results.append(_import_one(store, catalog, archive_id, mid, posts.get(mid), req, now))
    counts = {}
    for r in results:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    LOG.info("ig import: archive %s, %d posts, %s", archive_id, len(results),
             ", ".join(f"{n} {s}" for s, n in sorted(counts.items())))
    return 200, {"results": results}
