"""Instagram archive parsing and indexing. Pure stdlib: no boto3, no handler import.

Zips are read through a duck-typed store port with range reads. Only allowlisted
entries are opened (posts HTML and post media); DMs, likes, saved, stories and
everything else are never read. See docs/specs/admin-ig-import.md.

Store port: head(key) -> int | None, read(key, start, length) -> bytes,
put(key, data, content_type), exists(key), delete_many(keys), list_keys(prefix).
Catalog port (used here): get_archive(id), save_archive(item), list_zips(id).
save_archive updates only the attributes in item (besides id), conditional on the archive
still existing (UpdateItem with attribute_exists(sk)), and returns False if it is gone.
"""

import datetime
import html.parser
import io
import json
import logging
import math
import re
import struct
import time
import unicodedata
import zipfile
import zlib

LOG = logging.getLogger()

MAX_HTML_BYTES = 20 * 1024 * 1024  # 20 MiB decompressed
MAX_MEDIA_BYTES = 25 * 1024 * 1024  # same as handler.MAX_UPLOAD_BYTES
INDEX_DEADLINE_SECONDS = 20
MAX_CAPTION = 2000

_HTML_RE = re.compile(r"^(?:[^/]+/)?your_instagram_activity/media/(posts_(\d{1,2})|archived_posts|posts)\.html$")
POSTS_ALL = "posts.html"  # 2026-07 export: read last, fills gaps only (spec, posts.html)
_MEDIA_RE = re.compile(r"(?:^|/)(media/(?:posts|archived_posts)/[A-Za-z0-9_./-]+\.(?:webp|jpe?g|png))$")
_MEDIA_ID_RE = re.compile(r"(?:^|_)(\d{6,25})\.(?:webp|jpe?g|png)$", re.IGNORECASE)
_COORD_RE = re.compile(r"^-?\d{1,3}(?:\.\d+)?$")
_DATE_RE = re.compile(r"^([A-Za-z]{3})[A-Za-z]* (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) ?([AaPp][Mm])$")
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


def _parse(text, rows):
    p = _BlockParser(rows)
    p.feed(text)
    p.close()
    if p.block is not None:  # truncated or unbalanced document: keep the last block
        p._close()
    return p


def parse_posts_html(text):
    """Posts from a posts_N.html or archived_posts.html document: (posts, dropped_count)."""
    p = _parse(text, False)
    return p.posts, p.dropped


def parse_records_html(text):
    """Posts from a posts.html document: (posts, dropped_count, record_count, media_ref_count)."""
    p = _parse(text, True)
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
    html_entries = []  # (rank, zip_order, zipId, key, text, basename)
    resolve = {}  # media key -> locator; first zip wins
    results = []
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
                    raw = read_entry(store, key, entry[4], MAX_HTML_BYTES, entry[6])
                    html_entries.append(entry[:4] + (raw.decode("utf-8", "replace"), entry[5]))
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
    for _rank, _order, zid, _key, text, name in sorted(html_entries, key=lambda e: (e[0], e[1])):
        if clock() > deadline:
            return None, results, "deadline"
        fill_only = name == POSTS_ALL
        if fill_only:
            found, n, records, refs = parse_records_html(text)
            if not records and refs and "posts.html: no records parsed" not in warnings:
                warnings.append("posts.html: no records parsed")
        else:
            found, n = parse_posts_html(text)
        dropped += n
        for p in found:
            first = seen.get(p["mediaId"])
            if first is not None:
                if fill_only and _fill(first, p):
                    filled.add(p["mediaId"])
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
