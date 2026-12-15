"""Instagram archive parser and index checks. Run: python3 tests/test_ig_archive.py

Every fixture is synthetic and built in memory. Nothing here comes from a real export.
"""

import io
import json
import logging
import os
import struct
import sys
import unittest
from unittest import mock
import zipfile
import zlib

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "lambda", "api"))

import ig_archive  # noqa: E402

ARCHIVE = "a" * 32
ZIP1, ZIP2, ZIP3 = "1" * 32, "2" * 32, "3" * 32
HTML = "your_instagram_activity/media/posts_1.html"
ARCHIVED = "your_instagram_activity/media/archived_posts.html"

SNIPPET = """<div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder">
  <h2 class="_3-95 _a6-h _a6-i">Dawn #mist</h2>
  <div class="_3-95 _a6-p">
    <a href="media/posts/202505/a_b_c_n_17900000000000001.webp"><img src="media/posts/202505/a_b_c_n_17900000000000001.webp" class="_a6_o _3-96"/></a>
  </div>
  <table><tr><td><div class="_a6-q">Latitude</div></td><td><div><div class="_a6-q">46.5197</div></div></td></tr>
  <tr><td><div class="_a6-q">Longitude</div></td><td><div><div class="_a6-q">7.9597</div></div></td></tr></table>
  <div class="_3-94 _a6-o">May 25, 2025 3:17 am</div>
</div>"""

CAROUSEL = """<div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder">
  <h2 class="_3-95 _a6-h _a6-i"></h2>
  <div class="_3-95 _a6-p">
    <div><a href="media/posts/202604/17900000000000002.webp"><img src="media/posts/202604/17900000000000002.webp" class="_a6_o _3-96"/></a><div></div></div>
    <div><a href="media/posts/202604/17900000000000003.webp"><img src="media/posts/202604/17900000000000003.webp" class="_a6_o _3-96"/></a><div></div></div>
  </div>
  <div class="_3-94 _a6-o">Apr 24, 2026 10:34 pm</div>
</div>"""

BAD_DATE = """<div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder">
  <h2 class="_3-95 _a6-h _a6-i">Rocks &amp; roll</h2>
  <div class="_3-95 _a6-p"><img src="media/posts/17900000000000004.jpg" class="_a6_o _3-96"/></div>
  <table><tr><td><div class="_a6-q">Latitude</div></td><td><div><div class="_a6-q">95.0</div></div></td></tr>
  <tr><td><div class="_a6-q">Longitude</div></td><td><div><div class="_a6-q">7.5</div></div></td></tr></table>
  <div class="_3-94 _a6-o">Smarch 40, 2025 3:17 am</div>
</div>"""

VIDEO = """<div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder">
  <h2 class="_3-95 _a6-h _a6-i">Moving</h2>
  <div class="_3-95 _a6-p"><video src="media/posts/202505/x_17900000000000005.mp4" class="_a6_o _3-96"></video>
  <img src="media/posts/202505/x_17900000000000006.srt" class="_a6_o _3-96"/></div>
  <div class="_3-94 _a6-o">May 20, 2025 1:00 pm</div>
</div>"""


# posts.html (2026-07 export): synthetic copy of the real tag and class shape. Outer block per
# post; a table of label/value rows (Media cell with img, caption div and a per-media _a6-q
# coordinate table; Latitude, Longitude, Creation time, Caption, ...); carousel children as
# nested blocks under an h2 "Media" with their own rows (coordinates 0); an h2 "Place" block
# with Name rows; the post date in the bottom _3-94 _a6-o div.
POSTS_ALL = "your_instagram_activity/media/posts.html"
_BLK = '<div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder">'


def _row(label, value):
    return f'<tr><td class="_a6_q">{label}</td><td class="_2piu _a6_r">{value}</td></tr>'


def _media_row(src, qlat=None, qlng=None):
    q = ""
    if qlat is not None:
        q = ('<table style="table-layout: fixed;">'
             f'<tr><td colspan="2" class="_2pin _a6_q"><div class="_a6-q">Latitude</div><div><div class="_a6-q">{qlat}</div></div></td></tr>'
             f'<tr><td colspan="2" class="_2pin _a6_q"><div class="_a6-q">Longitude</div><div><div class="_a6-q">{qlng}</div></div></td></tr>'
             '<tr><td colspan="2" class="_2pin _a6_q"><div class="_a6-q">Tagged users</div><div><div class="_a6-q">'
             'someone (Tagged, 0.50, 0.50)</div></div></td></tr></table>')
    return (f'<tr><td class="_a6_q">Media</td><td class="_2piu _a6_r"><div><a target="_blank" href="{src}">'
            f'<img src="{src}" class="_a6_o _3-96" /></a><div>Media caption text</div>{q}</div></td></tr>')


def _child(src, created):
    return (f'<tr><td colspan="2" class="_a6_q"><div>{_BLK}<div class="_a6-p">{_BLK}<div class="_a6-p">'
            '<table style="table-layout: fixed;">' + _row("", "Child title") + _media_row(src)
            + _row("Published", "true")
            + f'<tr><td colspan="2" class="_a6_q">Metadata<div><div>{_BLK}<div class="_a6-p"><table style="table-layout: fixed;">'
            + _row("duration", "0") + '</table></div></div></div></div></td></tr>'
            + _row("Latitude", "0") + _row("Longitude", "0") + _row("Creation time", created)
            + _row("Update time", "Jan 1, 2020 1:00 am") + '</table></div></div></div></div></div></td></tr>')


def posts_record(src, caption=None, lat="0", lng="0", date=None, created=None, children=(),
                 qlat=None, qlng=None):
    """One outer posts.html record. children: list of (src, creationTime)."""
    rows = (_row("", "Title") + _media_row(src, qlat, qlng) + _row("Published", "true")
            + _row("Latitude", lat) + _row("Longitude", lng))
    if created is not None:
        rows += _row("Creation time", created)
    rows += _row("Update time", "Feb 2, 2021 2:00 pm")
    if caption is not None:
        rows += _row("Caption", caption)
    if children:
        rows += (f'<tr><td colspan="2" class="_a6_q"><div>{_BLK}<h2 class="_3-95 _2pim _a6-h _a6-i">Media</h2>'
                 f'<div class="_a6-p">{_BLK}<div class="_a6-p"><table style="table-layout: fixed;">'
                 + "".join(_child(s, c) for s, c in children) + '</table></div></div></div></div></div></td></tr>')
    rows += (f'<tr><td colspan="2" class="_a6_q"><div>{_BLK}<h2 class="_3-95 _2pim _a6-h _a6-i">Place</h2>'
             f'<div class="_a6-p">{_BLK}<div class="_a6-p"><table style="table-layout: fixed;">'
             + _row("Name", "Somewhere Café") + _row("", "Street 1")
             + '</table></div></div></div></div></div></td></tr>')
    bottom = f'<div class="_3-94 _a6-o">{date}</div>' if date is not None else ""
    return (f'{_BLK}<div class="_3-95 _a6-p">{_BLK}<div class="_a6-p"><table style="table-layout: fixed;">'
            f'{rows}</table></div></div></div>{bottom}</div>')


def page(*blocks):
    return "<html><body><h2>Outside header</h2>" + "".join(blocks) + "</body></html>"


def make_zip(entries, method=zipfile.ZIP_STORED):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", method) as zf:
        for name, data in entries:
            zf.writestr(name, data.encode("utf-8") if isinstance(data, str) else data)
    return buf.getvalue()


class FakeStore:
    """Dict-backed store port. Records every read as (key, start, length)."""

    def __init__(self, objects=None, clock=None, fail_keys=()):
        self.objects = dict(objects or {})
        self.reads = []
        self.puts = []
        self.clock = clock
        self.fail_keys = set(fail_keys)

    def head(self, key):
        data = self.objects.get(key)
        return None if data is None else len(data)

    def read(self, key, start, length):
        self.reads.append((key, start, length))
        if self.clock is not None:
            self.clock.t += 1
        if key in self.fail_keys:
            raise OSError("boom")
        return self.objects[key][start:start + length]

    def put(self, key, data, content_type):
        self.puts.append(key)
        self.objects[key] = data

    def exists(self, key):
        return key in self.objects

    def delete_many(self, keys):
        for k in keys:
            self.objects.pop(k, None)

    def list_keys(self, prefix):
        return sorted(k for k in self.objects if k.startswith(prefix))


class FakeCatalog:
    def __init__(self, archives=None, zips=None):
        self.archives = dict(archives or {})
        self.zips = dict(zips or {})

    def get_archive(self, archive_id):
        item = self.archives.get(archive_id)
        return dict(item) if item else None

    def save_archive(self, item):
        """Conditional partial update, like the DynamoDB UpdateItem the handler uses."""
        if item["id"] not in self.archives:
            return False
        self.archives[item["id"]].update(item)
        return True

    def list_zips(self, archive_id):
        return list(self.zips.get(archive_id, []))


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


def setup(zips, store_kw=None):
    """zips: list of (zipId, bytes). Returns (store, catalog)."""
    objects = {ig_archive.zip_key(ARCHIVE, zid): data for zid, data in zips}
    store = FakeStore(objects, **(store_kw or {}))
    items = [{"zipId": zid, "name": f"z{i}.zip", "size": len(data), "createdAt": 100 + i}
             for i, (zid, data) in enumerate(zips)]
    catalog = FakeCatalog({ARCHIVE: {"id": ARCHIVE, "name": "Mine", "createdAt": 1}}, {ARCHIVE: items})
    return store, catalog


def run(store, catalog, **kw):
    return ig_archive.run_index(store, catalog, ARCHIVE, **kw)


def index_doc(store):
    return json.loads(store.objects[ig_archive.index_key(ARCHIVE)])


class RangeReaderTest(unittest.TestCase):
    def test_zipfile_reads_stored_and_deflated_through_ranges(self):
        for method in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            with self.subTest(method=method):
                data = make_zip([("a.txt", "hello " * 50), ("b/c.txt", "world")], method)
                store = FakeStore({"k": data})
                rr = ig_archive.RangeReader(store, "k", len(data))
                self.assertTrue(rr.seekable())
                self.assertTrue(rr.readable())
                with zipfile.ZipFile(rr) as zf:
                    self.assertEqual(zf.namelist(), ["a.txt", "b/c.txt"])
                    self.assertEqual(zf.read("b/c.txt"), b"world")
                self.assertTrue(store.reads)

    def test_seek_tell_and_clamped_reads(self):
        store = FakeStore({"k": b"0123456789"})
        rr = ig_archive.RangeReader(store, "k", 10)
        self.assertEqual(rr.seek(-3, 2), 7)
        self.assertEqual(rr.read(), b"789")
        self.assertEqual(rr.read(5), b"")
        rr.seek(2)
        rr.seek(3, 1)
        self.assertEqual(rr.tell(), 5)
        self.assertEqual(rr.read(100), b"56789")
        rr.seek(1)
        self.assertEqual(rr.read(-1), b"123456789")


class EntryReadTest(unittest.TestCase):
    def _loc(self, data, name):
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            i = zf.getinfo(name)
        return {"off": i.header_offset, "csize": i.compress_size, "usize": i.file_size, "method": i.compress_type}

    def test_stored_and_deflated_entries(self):
        for method in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            data = make_zip([("x", "pad"), ("media/posts/1234567.jpg", b"\xff\xd8\xff" + b"j" * 500)], method)
            store = FakeStore({"k": data})
            out = ig_archive.read_entry(store, "k", self._loc(data, "media/posts/1234567.jpg"), 1000,
                                        "media/posts/1234567.jpg")
            self.assertEqual(out, b"\xff\xd8\xff" + b"j" * 500)

    def test_deflate_bomb_is_an_error_not_a_crash(self):
        raw = b"\0" * (5 * 1024 * 1024)
        data = make_zip([("bomb.jpg", raw)], zipfile.ZIP_DEFLATED)
        store = FakeStore({"k": data})
        loc = self._loc(data, "bomb.jpg")
        # A lying usize gets past the pre-check; the decompressor limit still stops it.
        self.assertLess(loc["csize"], 10000)
        loc["usize"] = 100
        with self.assertRaises(ig_archive.EntryError):
            ig_archive.read_entry(store, "k", loc, 10000, "bomb.jpg")
        loc["usize"] = len(raw)
        with self.assertRaises(ig_archive.EntryError):
            ig_archive.read_entry(store, "k", loc, 1024, "bomb.jpg")

    def test_bad_signature_and_method(self):
        data = make_zip([("a.jpg", "abc")])
        store = FakeStore({"k": data})
        loc = self._loc(data, "a.jpg")
        with self.assertRaises(ig_archive.EntryError):
            ig_archive.read_entry(store, "k", dict(loc, off=loc["off"] + 1), 1000, "a.jpg")
        with self.assertRaises(ig_archive.EntryError):
            ig_archive.read_entry(store, "k", dict(loc, method=12), 1000, "a.jpg")

    def test_local_name_must_match_the_allowlisted_name(self):
        # A crafted central directory can point an allowlisted name at a DM's local header.
        dm, post = "messages/inbox/x/photos/x_1234567.jpg", "media/posts/x_1234567.jpg"
        data = make_zip([(dm, b"\xff\xd8\xffDM"), ("export/" + post, b"\xff\xd8\xffOK")])
        store = FakeStore({"k": data})
        self.assertEqual(ig_archive.read_entry(store, "k", self._loc(data, "export/" + post), 1000, post),
                         b"\xff\xd8\xffOK")
        dm_loc = self._loc(data, dm)
        with self.assertRaises(ig_archive.EntryError):
            ig_archive.read_entry(store, "k", dm_loc, 1000, post)
        with self.assertRaises(ig_archive.EntryError):
            ig_archive.read_entry(store, "k", dm_loc, 1000, "media/posts/" + dm)


class RulesTest(unittest.TestCase):
    def test_media_id_shapes(self):
        cases = {
            "media/posts/202505/a_b_c_n_17900000000000001.webp": "17900000000000001",
            "media/posts/17900000000000002.webp": "17900000000000002",
            "media/posts/202604/17900000000000003.JPG": "17900000000000003",
            "media/archived_posts/202001/x_n_1234567.jpeg": "1234567",
            "media/posts/202505/noid.webp": None,
            "media/posts/202505/12345.webp": None,
        }
        for path, want in cases.items():
            with self.subTest(path=path):
                self.assertEqual(ig_archive.media_id(path), want)

    def test_media_key_rule(self):
        self.assertEqual(ig_archive.media_key("export/media/posts/2025/a_1234567.webp"), "media/posts/2025/a_1234567.webp")
        self.assertEqual(ig_archive.media_key("media/archived_posts/1234567.png"), "media/archived_posts/1234567.png")
        for bad in ("messages/inbox/x/media/posts/1234567.jpg", "media/posts/../1234567.jpg",
                    "media/posts/1234567.mp4", "media/stories/1234567.jpg", "media/posts/a b.jpg"):
            with self.subTest(name=bad):
                self.assertIsNone(ig_archive.media_key(bad))

    def test_html_allowlist(self):
        self.assertIsNotNone(ig_archive.html_rank("your_instagram_activity/media/posts_1.html"))
        self.assertIsNotNone(ig_archive.html_rank("top/your_instagram_activity/media/posts_12.html"))
        self.assertIsNotNone(ig_archive.html_rank("your_instagram_activity/media/archived_posts.html"))
        self.assertLess(ig_archive.html_rank("your_instagram_activity/media/posts_2.html"),
                        ig_archive.html_rank("your_instagram_activity/media/posts_10.html"))
        self.assertLess(ig_archive.html_rank("your_instagram_activity/media/posts_10.html"),
                        ig_archive.html_rank("your_instagram_activity/media/archived_posts.html"))
        # posts.html (2026-07 export) is read last: it only fills gaps.
        self.assertLess(ig_archive.html_rank("your_instagram_activity/media/archived_posts.html"),
                        ig_archive.html_rank(POSTS_ALL))
        self.assertIsNotNone(ig_archive.html_rank("top/" + POSTS_ALL))
        for bad in ("your_instagram_activity/media/stories.html", "a/b/your_instagram_activity/media/posts_1.html",
                    "your_instagram_activity/likes/liked_posts.html", "your_instagram_activity/media/posts_123.html",
                    "your_instagram_activity/media/posts.htm", "your_instagram_activity/media/xposts.html"):
            with self.subTest(name=bad):
                self.assertIsNone(ig_archive.html_rank(bad))


class BlockParserTest(unittest.TestCase):
    def test_snippet(self):
        posts, warnings = ig_archive.parse_posts_html(page(SNIPPET))
        self.assertEqual(warnings, 0)
        self.assertEqual(posts, [{
            "mediaId": "17900000000000001", "caption": "Dawn #mist", "takenAt": "2025-05-25T03:17",
            "latitude": 46.5197, "longitude": 7.9597, "src": "media/posts/202505/a_b_c_n_17900000000000001.webp",
        }])

    def test_carousel_empty_caption_bad_date_coords_and_entities(self):
        posts, _ = ig_archive.parse_posts_html(page(SNIPPET, CAROUSEL, BAD_DATE))
        by_id = {p["mediaId"]: p for p in posts}
        self.assertEqual(len(posts), 4)
        for mid in ("17900000000000002", "17900000000000003"):
            self.assertEqual(by_id[mid]["caption"], "")
            self.assertEqual(by_id[mid]["takenAt"], "2026-04-24T22:34")
            self.assertIsNone(by_id[mid]["latitude"])
        bad = by_id["17900000000000004"]
        self.assertEqual(bad["caption"], "Rocks & roll")
        self.assertIsNone(bad["takenAt"])
        self.assertIsNone(bad["latitude"])
        self.assertIsNone(bad["longitude"])
        # Labels are block-scoped: the snippet's coordinates did not leak into later blocks.
        self.assertEqual(by_id["17900000000000001"]["latitude"], 46.5197)

    def test_zero_coordinates_are_absent_and_media_without_id_warns(self):
        block = SNIPPET.replace("46.5197", "0").replace("7.9597", "0.0").replace(
            "</div>\n  <table>", '<img src="media/posts/noid.webp" class="_a6_o"/></div>\n  <table>', 1)
        posts, warnings = ig_archive.parse_posts_html(page(block))
        self.assertEqual(len(posts), 1)
        self.assertIsNone(posts[0]["latitude"])
        self.assertEqual(warnings, 1)

    def test_block_unclosed_at_eof_is_kept(self):
        truncated = page(SNIPPET, CAROUSEL).rsplit("</div>", 1)[0].replace("</body></html>", "")
        posts, _ = ig_archive.parse_posts_html(truncated)
        self.assertEqual(sorted(p["mediaId"] for p in posts),
                         ["17900000000000001", "17900000000000002", "17900000000000003"])

    def test_video_and_srt_not_indexed(self):
        posts, _ = ig_archive.parse_posts_html(page(VIDEO))
        self.assertEqual(posts, [])

    def test_dates(self):
        self.assertEqual(ig_archive.parse_date("Dec 01, 2024 12:05 am"), "2024-12-01T00:05")
        self.assertEqual(ig_archive.parse_date("Jul 4, 2026 12:30 PM"), "2026-07-04T12:30")
        self.assertIsNone(ig_archive.parse_date("Feb 30, 2025 1:00 am"))
        self.assertIsNone(ig_archive.parse_date("25 May 2025"))


COVER = "media/posts/202607/17900000000000101.webp"
CHILD1 = "media/posts/202607/17900000000000102.webp"
CHILD2 = "media/posts/17900000000000103.webp"


class PostsRecordParserTest(unittest.TestCase):
    """posts.html records (Slice 2): label/value rows, fields shared by every media of a record."""

    def test_single_record(self):
        rec = posts_record(COVER, caption="Lake &amp; sky #blue", lat="46.1", lng="7.2", date="Jul 4, 2026 9:15 am",
                           created="Jul 3, 2026 8:00 pm", qlat="46.1", qlng="7.2")
        posts, dropped, records, refs = ig_archive.parse_records_html(page(rec))
        self.assertEqual((dropped, records, refs), (0, 1, 1))
        self.assertEqual(posts, [{"mediaId": "17900000000000101", "caption": "Lake & sky #blue",
                                  "takenAt": "2026-07-04T09:15", "latitude": 46.1, "longitude": 7.2, "src": COVER}])

    def test_carousel_children_share_record_fields(self):
        rec = posts_record(COVER, caption="Trip", lat="45.0", lng="8.0", date="Jun 1, 2026 10:00 pm",
                           children=[(CHILD1, "May 30, 2026 1:00 am"), (CHILD2, "May 31, 2026 2:00 am")])
        posts, _, records, refs = ig_archive.parse_records_html(page(rec, SNIPPET))
        self.assertEqual((records, refs), (1, 4))  # the posts_N-style block is a ref, not a record
        self.assertEqual([p["mediaId"] for p in posts], ["17900000000000101", "17900000000000102", "17900000000000103"])
        for p in posts:
            self.assertEqual((p["caption"], p["takenAt"], p["latitude"], p["longitude"]),
                             ("Trip", "2026-06-01T22:00", 45.0, 8.0))
        text = json.dumps(posts)
        for leak in ("Media caption", "Somewhere", "Street", "Child title", "Tagged", "someone"):
            self.assertNotIn(leak, text)

    def test_date_falls_back_to_creation_time(self):
        for date in (None, "Smarch 40, 2026 1:00 am"):
            with self.subTest(date=date):
                rec = posts_record(COVER, caption="x", date=date, created="Mar 5, 2026 1:05 pm")
                posts, _, _, _ = ig_archive.parse_records_html(page(rec))
                self.assertEqual(posts[0]["takenAt"], "2026-03-05T13:05")
        posts, _, _, _ = ig_archive.parse_records_html(page(posts_record(COVER, caption="x")))
        self.assertIsNone(posts[0]["takenAt"])

    def test_coordinates(self):
        cases = [
            ({"lat": "0", "lng": "0", "qlat": "10.5", "qlng": "20.25"}, (10.5, 20.25)),  # per-media pair
            ({"lat": "95", "lng": "8"}, (None, None)),  # out of range: both null
            ({"lat": "0", "lng": "0"}, (None, None)),  # (0, 0) is absent
            ({"lat": "-33.5", "lng": "151.25", "qlat": "1", "qlng": "2"}, (-33.5, 151.25)),  # record rows first
            ({"lat": "nan", "lng": "8"}, (None, None)),
        ]
        for kw, want in cases:
            with self.subTest(kw=kw):
                posts, _, _, _ = ig_archive.parse_records_html(page(posts_record(COVER, caption="x", **kw)))
                self.assertEqual((posts[0]["latitude"], posts[0]["longitude"]), want)

    def test_record_needs_caption_or_creation_time(self):
        posts, _, records, refs = ig_archive.parse_records_html(page(posts_record(COVER, date="Jul 4, 2026 9:15 am")))
        self.assertEqual((posts, records, refs), ([], 0, 1))
        posts, _, records, _ = ig_archive.parse_records_html(page(posts_record(COVER, created="Jul 4, 2026 9:15 am")))
        self.assertEqual(records, 1)
        self.assertEqual(posts[0]["caption"], "")

    def test_unclosed_cells_close_implicitly(self):
        # td/tr end tags are optional in HTML: a new td/tr/table end closes the open sibling.
        rec = posts_record(COVER, caption="Hi", lat="1.5", lng="2.5", created="Jul 4, 2026 9:15 am")
        rec = rec.replace("</td>", "").replace("</tr>", "").replace("<td", "</td></td><td", 1)
        posts, _, records, _ = ig_archive.parse_records_html(page(rec))
        self.assertEqual(records, 1)
        self.assertEqual((posts[0]["caption"], posts[0]["latitude"], posts[0]["longitude"], posts[0]["takenAt"]),
                         ("Hi", 1.5, 2.5, "2026-07-04T09:15"))
        self.assertNotIn("Somewhere", json.dumps(posts))

    def test_media_without_id_is_dropped_and_unclosed_record_kept(self):
        rec = posts_record("media/posts/noid.webp", caption="x", children=[(CHILD1, "")])
        posts, dropped, _, _ = ig_archive.parse_records_html(page(rec).rsplit("</div>", 1)[0])
        self.assertEqual(dropped, 1)
        self.assertEqual([p["mediaId"] for p in posts], ["17900000000000102"])


FORBIDDEN_ENTRIES = [
    ("messages/inbox/x/photos/a.jpg", b"\xff\xd8\xffDM"),
    ("your_instagram_activity/likes/liked_posts.html", page(SNIPPET.replace("17900000000000001", "17900000000000091"))),
    ("your_instagram_activity/media/stories.html", page(SNIPPET.replace("17900000000000001", "17900000000000092"))),
    ("your_instagram_activity/media/reels.html", page(SNIPPET.replace("17900000000000001", "17900000000000093"))),
    ("your_instagram_activity/media/profile_photos.html", "<p>p</p>"),
    ("your_instagram_activity/media/other_content.html", "<p>o</p>"),
    ("your_instagram_activity/media/igtv_videos.html", "<p>i</p>"),
    ("your_instagram_activity/saved/saved_posts.html", "<p>s</p>"),
    ("media/stories/202505/17900000000000094.jpg", b"\xff\xd8\xffST"),
]


class IndexTest(unittest.TestCase):
    def test_privacy_by_read_log(self):
        for method in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            with self.subTest(method=method):
                data = make_zip(FORBIDDEN_ENTRIES, method)
                store, catalog = setup([(ZIP1, data)])
                status, body = run(store, catalog)
                self.assertEqual(status, 200, body)
                self.assertEqual(body["postCount"], 0)
                self.assertEqual(index_doc(store)["posts"], [])
                self._assert_reads_only_allowlisted(store, data)

    def test_reads_touch_only_allowlisted_entries_with_posts(self):
        data = make_zip(FORBIDDEN_ENTRIES + [(HTML, page(SNIPPET)),
                                          ("media/posts/202505/a_b_c_n_17900000000000001.webp", b"RIFF0000WEBP")])
        store, catalog = setup([(ZIP1, data)])
        status, body = run(store, catalog)
        self.assertEqual(status, 200, body)
        self.assertEqual(body["postCount"], 1)
        self._assert_reads_only_allowlisted(store, data, allowed={HTML})

    def _assert_reads_only_allowlisted(self, store, data, allowed=()):
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            spans = {}
            for i in zf.infolist():
                start = i.header_offset
                n, m = struct.unpack("<HH", data[start + 26:start + 30])  # local header lengths
                spans[i.filename] = (start, start + 30 + n + m + i.compress_size)
        key = ig_archive.zip_key(ARCHIVE, ZIP1)
        touched = set()
        for k, start, length in store.reads:
            self.assertEqual(k, key)
            for name, (lo, hi) in spans.items():
                if start < hi and start + length > lo:
                    touched.add(name)
        self.assertEqual(touched, set(allowed))

    def test_snippet_index_document(self):
        media = "media/posts/202505/a_b_c_n_17900000000000001.webp"
        data = make_zip([(HTML, page(SNIPPET)), (media, b"RIFF0000WEBPxx")])
        store, catalog = setup([(ZIP1, data)])
        status, body = run(store, catalog, now=lambda: 1234.5)
        self.assertEqual(status, 200)
        self.assertEqual(body, {"written": True, "postCount": 1, "unresolved": 0, "indexedAt": 1234,
                                "zips": [{"zipId": ZIP1, "ok": True}], "warnings": []})
        doc = index_doc(store)
        self.assertEqual(doc["version"], 1)
        self.assertEqual(doc["zips"], [ZIP1])
        post = doc["posts"][0]
        self.assertEqual(post["mediaId"], "17900000000000001")
        self.assertEqual(post["caption"], "Dawn #mist")
        self.assertEqual(post["sourceHtml"], "posts_1.html")
        self.assertTrue(post["available"])
        self.assertEqual(post["zipId"], ZIP1)
        loc = {k: post[k] for k in ("off", "csize", "usize", "method")}
        self.assertEqual(ig_archive.read_entry(store, ig_archive.zip_key(ARCHIVE, ZIP1), loc, 1000, post["src"]), b"RIFF0000WEBPxx")
        archive = catalog.archives[ARCHIVE]
        self.assertEqual((archive["indexedAt"], archive["postCount"], archive["unresolved"]), (1234, 1, 0))

    def test_split_export_resolves_across_zips(self):
        html = page(SNIPPET, CAROUSEL, BAD_DATE)
        part1 = make_zip([(HTML, html), ("media/posts/202505/a_b_c_n_17900000000000001.webp", b"one")])
        part2 = make_zip([("media/posts/202604/17900000000000002.webp", b"two")], zipfile.ZIP_DEFLATED)
        store, catalog = setup([(ZIP1, part1), (ZIP2, part2)])
        status, body = run(store, catalog)
        self.assertEqual(status, 200, body)
        self.assertEqual((body["postCount"], body["unresolved"]), (4, 2))
        posts = {p["mediaId"]: p for p in index_doc(store)["posts"]}
        self.assertEqual(posts["17900000000000001"]["zipId"], ZIP1)
        self.assertEqual(posts["17900000000000002"]["zipId"], ZIP2)
        self.assertEqual(posts["17900000000000002"]["method"], zipfile.ZIP_DEFLATED)
        for mid in ("17900000000000003", "17900000000000004"):
            self.assertEqual(posts[mid]["available"], False)
            for field in ("zipId", "off", "csize", "usize", "method"):
                self.assertNotIn(field, posts[mid])
        # Order: takenAt descending, nulls last, then mediaId.
        self.assertEqual([p["mediaId"] for p in index_doc(store)["posts"]],
                         ["17900000000000002", "17900000000000003", "17900000000000001", "17900000000000004"])

    def test_later_export_resolves_an_unavailable_first_occurrence(self):
        # Export 2025 (part 2 never added) then export 2026-04 in the same archive: same media id,
        # other file name. The first occurrence keeps its fields and takes the later locator.
        old_export = make_zip([(HTML, page(SNIPPET))])
        later = SNIPPET.replace("202505/a_b_c_n_17900000000000001", "202604/17900000000000001").replace(
            "Dawn #mist", "Later caption")
        new_export = make_zip([(HTML, page(later)), ("media/posts/202604/17900000000000001.webp", b"two")])
        store, catalog = setup([(ZIP1, old_export), (ZIP2, new_export)])
        status, body = run(store, catalog)
        self.assertEqual(status, 200, body)
        self.assertEqual((body["postCount"], body["unresolved"]), (1, 0))
        post = index_doc(store)["posts"][0]
        self.assertEqual((post["caption"], post["available"], post["zipId"]), ("Dawn #mist", True, ZIP2))
        self.assertEqual(post["src"], "media/posts/202604/17900000000000001.webp")
        loc = {k: post[k] for k in ("off", "csize", "usize", "method")}
        self.assertEqual(ig_archive.read_entry(store, ig_archive.zip_key(ARCHIVE, ZIP2), loc, 1000, post["src"]), b"two")

    def test_dedup_first_occurrence_wins(self):
        later = SNIPPET.replace("Dawn #mist", "Second copy").replace("46.5197", "10.0")
        data = make_zip([(ARCHIVED, page(later)), (HTML, page(SNIPPET))])
        store, catalog = setup([(ZIP1, data)])
        status, body = run(store, catalog)
        self.assertEqual(status, 200, body)
        posts = index_doc(store)["posts"]
        self.assertEqual(len(posts), 1)
        self.assertEqual(posts[0]["caption"], "Dawn #mist")
        self.assertEqual(posts[0]["sourceHtml"], "posts_1.html")
        # The same HTML name in a later zip loses to the earlier zip.
        z2 = make_zip([(HTML, page(later))])
        store, catalog = setup([(ZIP1, make_zip([(HTML, page(SNIPPET))])), (ZIP2, z2)])
        run(store, catalog)
        self.assertEqual(index_doc(store)["posts"][0]["caption"], "Dawn #mist")

    def test_first_zip_wins_for_duplicate_media_keys(self):
        media = "media/posts/202505/a_b_c_n_17900000000000001.webp"
        store, catalog = setup([(ZIP1, make_zip([(HTML, page(SNIPPET)), (media, b"a")])),
                                (ZIP2, make_zip([(media, b"b")]))])
        catalog.zips[ARCHIVE].reverse()  # list order must not matter; createdAt does
        run(store, catalog)
        self.assertEqual(index_doc(store)["posts"][0]["zipId"], ZIP1)

    def test_deterministic_bytes(self):
        data = make_zip([(HTML, page(SNIPPET, CAROUSEL, BAD_DATE)), ("media/posts/17900000000000004.jpg", b"x")])
        store, catalog = setup([(ZIP1, data)])
        run(store, catalog, now=lambda: 1)
        first = store.objects[ig_archive.index_key(ARCHIVE)]
        run(store, catalog, now=lambda: 2)
        self.assertEqual(store.objects[ig_archive.index_key(ARCHIVE)], first)
        self.assertNotIn(b"indexedAt", first)
        self.assertEqual(first, json.dumps(json.loads(first), sort_keys=True, separators=(",", ":")).encode())

    def test_bad_zip_blocks_write_and_others_still_read(self):
        good = make_zip([(HTML, page(SNIPPET))])
        for bad in (b"not a zip at all", good[:len(good) // 2]):
            with self.subTest(bad=len(bad)):
                store, catalog = setup([(ZIP1, good), (ZIP2, bad)])
                status, body = run(store, catalog)
                self.assertEqual(status, 503)
                self.assertEqual(body["written"], False)
                self.assertEqual(body["reason"], "zip read failed")
                self.assertEqual(body["zips"][0], {"zipId": ZIP1, "ok": True})
                self.assertEqual(body["zips"][1]["ok"], False)
                self.assertTrue(body["zips"][1]["error"])
                self.assertNotIn(ig_archive.index_key(ARCHIVE), store.objects)
                self.assertNotIn("indexedAt", catalog.archives[ARCHIVE])
        store, catalog = setup([(ZIP1, good)])
        self.assertEqual(run(store, catalog)[0], 200)

    def test_missing_object_and_size_mismatch(self):
        good = make_zip([(HTML, page(SNIPPET))])
        store, catalog = setup([(ZIP1, good), (ZIP2, good)])
        del store.objects[ig_archive.zip_key(ARCHIVE, ZIP1)]
        catalog.zips[ARCHIVE][1]["size"] += 1
        status, body = run(store, catalog)
        self.assertEqual(status, 503)
        self.assertEqual([z["ok"] for z in body["zips"]], [False, False])

    def test_partial_failure_keeps_previous_index(self):
        good = make_zip([(HTML, page(SNIPPET))])
        other = make_zip([(ARCHIVED, page(CAROUSEL))])
        store, catalog = setup([(ZIP1, good), (ZIP2, other)])
        self.assertEqual(run(store, catalog, now=lambda: 50)[0], 200)
        before = store.objects[ig_archive.index_key(ARCHIVE)]
        store.fail_keys = {ig_archive.zip_key(ARCHIVE, ZIP2)}
        status, body = run(store, catalog, now=lambda: 99)
        self.assertEqual(status, 503)
        self.assertEqual(body["zips"][1], {"zipId": ZIP2, "ok": False, "error": "read failed"})
        self.assertEqual(store.objects[ig_archive.index_key(ARCHIVE)], before)
        self.assertEqual(catalog.archives[ARCHIVE]["indexedAt"], 50)

    def test_html_read_failure_after_directory_is_a_zip_failure(self):
        data = make_zip([(HTML, page(SNIPPET))])
        store, catalog = setup([(ZIP1, data)])
        real = store.read

        def flaky(key, start, length):
            if start < 100:  # the local header of the first entry
                raise OSError("boom")
            return real(key, start, length)
        store.read = flaky
        status, body = run(store, catalog)
        self.assertEqual(status, 503)
        self.assertEqual(body["zips"][0]["ok"], False)

    def test_deadline_writes_nothing(self):
        zips = [(z, make_zip([(HTML, page(SNIPPET))])) for z in (ZIP1, ZIP2, ZIP3)]
        clock = Clock()
        store, catalog = setup(zips, {"clock": clock})
        real = store.read

        def slow(key, start, length):
            clock.t += 5
            return real(key, start, length)
        store.read = slow
        status, body = run(store, catalog, clock=clock)
        self.assertEqual(status, 503)
        self.assertEqual(body["reason"], "deadline")
        self.assertEqual(body["written"], False)
        self.assertNotIn(ig_archive.index_key(ARCHIVE), store.objects)

    def test_deadline_is_checked_inside_one_document(self):
        # One large document: the deadline passes while it is being parsed, not only between documents.
        blocks = [SNIPPET.replace("17900000000000001", str(17900000000000100 + i)) for i in range(60)]
        store, catalog = setup([(ZIP1, make_zip([(HTML, page(*blocks))]))])
        calls = []

        def ticking():
            calls.append(1)
            return float(len(calls))  # one second per clock read
        old = ig_archive.PARSE_CHUNK_CHARS
        ig_archive.PARSE_CHUNK_CHARS = 1000
        try:
            status, body = run(store, catalog, clock=ticking)
        finally:
            ig_archive.PARSE_CHUNK_CHARS = old
        self.assertEqual((status, body["reason"]), (503, "deadline"))
        self.assertNotIn(ig_archive.index_key(ARCHIVE), store.objects)
        status, _ = run(store, catalog, clock=Clock())  # same archive, normal chunks: indexes
        self.assertEqual(status, 200)

    def test_parse_in_chunks_matches_one_feed(self):
        html = page(SNIPPET, CAROUSEL, BAD_DATE)
        whole = ig_archive.parse_posts_html(html)
        old = ig_archive.PARSE_CHUNK_CHARS
        ig_archive.PARSE_CHUNK_CHARS = 7
        try:
            self.assertEqual(ig_archive.parse_posts_html(html, lambda: None), whole)
        finally:
            ig_archive.PARSE_CHUNK_CHARS = old

    def test_html_over_cap_is_rejected_before_reading(self):
        data = make_zip([(HTML, page(SNIPPET))])
        store, catalog = setup([(ZIP1, data)])
        old = ig_archive.MAX_HTML_BYTES
        ig_archive.MAX_HTML_BYTES = 10
        try:
            status, body = run(store, catalog)
        finally:
            ig_archive.MAX_HTML_BYTES = old
        self.assertEqual(status, 503)
        self.assertEqual(body["zips"][0]["error"], "html too large")

    def test_archive_update_is_partial_and_keeps_concurrent_changes(self):
        store, catalog = setup([(ZIP1, make_zip([(HTML, page(SNIPPET))]))])
        real_put = store.put

        def put(key, data, content_type):
            catalog.archives[ARCHIVE]["name"] = "Renamed meanwhile"
            real_put(key, data, content_type)
        store.put = put
        self.assertEqual(run(store, catalog, now=lambda: 7)[0], 200)
        self.assertEqual(catalog.archives[ARCHIVE]["name"], "Renamed meanwhile")
        self.assertEqual(catalog.archives[ARCHIVE]["indexedAt"], 7)

    def test_archive_deleted_during_index_is_not_resurrected(self):
        store, catalog = setup([(ZIP1, make_zip([(HTML, page(SNIPPET))]))])
        real_put = store.put

        def put(key, data, content_type):
            del catalog.archives[ARCHIVE]  # DELETE archive lands between get_archive and the update
            real_put(key, data, content_type)
        store.put = put
        status, body = run(store, catalog)
        self.assertEqual((status, body), (404, {"error": "archive not found"}))
        self.assertNotIn(ARCHIVE, catalog.archives)
        self.assertNotIn(ig_archive.index_key(ARCHIVE), store.objects)

    def test_unknown_archive_and_no_zips(self):
        store, catalog = setup([])
        self.assertEqual(run(store, catalog)[0], 409)
        self.assertEqual(run(store, catalog)[1], {"error": "archive has no zips"})
        self.assertEqual(ig_archive.run_index(store, catalog, "b" * 32)[0], 404)

    def test_media_without_id_is_a_count_warning(self):
        block = SNIPPET.replace("a_b_c_n_17900000000000001", "noid")
        store, catalog = setup([(ZIP1, make_zip([(HTML, page(block))]))])
        status, body = run(store, catalog)
        self.assertEqual(status, 200)
        self.assertEqual(body["postCount"], 0)
        self.assertEqual(body["warnings"], ["1 media without an Instagram id were skipped"])

    def test_logging_has_no_caption_path_or_coordinate(self):
        data = make_zip([(HTML, page(SNIPPET)), ("media/posts/202505/a_b_c_n_17900000000000001.webp", b"x")])
        store, catalog = setup([(ZIP1, data), (ZIP2, b"broken")])
        records = []

        class Grab(logging.Handler):
            def emit(self, record):
                records.append(record.getMessage())
        root = logging.getLogger()
        grab, old = Grab(level=logging.DEBUG), root.level
        root.addHandler(grab)
        root.setLevel(logging.DEBUG)
        try:
            run(store, catalog)
            catalog.zips[ARCHIVE].pop()
            run(store, catalog)
        finally:
            root.removeHandler(grab)
            root.setLevel(old)
        self.assertTrue(records)
        text = "\n".join(records)
        for secret in ("Dawn", "mist", "media/", "46.5197", "7.9597", ".html", ".webp"):
            self.assertNotIn(secret, text)


class PostsHtmlIndexTest(unittest.TestCase):
    """Field-level fill rule: posts.html is read last, fills only null or empty fields, adds new ids whole."""

    def test_fill_rule_and_new_ids(self):
        empty = CAROUSEL  # ids 2 and 3: empty caption, no coordinates, dated
        full = posts_record("media/posts/202604/17900000000000002.webp", caption="Filled #later", lat="40.25",
                            lng="9.5", date="Jan 1, 2026 1:00 am",
                            children=[("media/posts/202604/17900000000000003.webp", "Jan 1, 2026 1:00 am")])
        other = posts_record("media/posts/202505/17900000000000001.webp", caption="Other", lat="1.5", lng="2.5",
                             date="Jan 2, 2026 1:00 am")
        undated = posts_record("media/posts/17900000000000004.jpg", caption="Other too", lat="0", lng="0",
                               date="Feb 3, 2026 4:05 pm")
        new = posts_record(COVER, caption="Brand new", lat="47.0", lng="8.5", date="Jul 4, 2026 9:15 am")
        posts_all = page(full, other, undated, new)
        # posts.html sits in the earlier zip and first in its zip: it is still read last.
        z1 = make_zip([(POSTS_ALL, posts_all), (COVER, b"cover")])
        z2 = make_zip([(HTML, page(SNIPPET, empty, BAD_DATE))])
        store, catalog = setup([(ZIP1, z1), (ZIP2, z2)])
        records = []

        class Grab(logging.Handler):
            def emit(self, record):
                records.append(record.getMessage())
        root = logging.getLogger()
        grab, old = Grab(level=logging.DEBUG), root.level
        root.addHandler(grab)
        root.setLevel(logging.DEBUG)
        try:
            status, body = run(store, catalog)
        finally:
            root.removeHandler(grab)
            root.setLevel(old)
        self.assertEqual(status, 200, body)
        self.assertEqual(body["warnings"], [])
        posts = {p["mediaId"]: p for p in index_doc(store)["posts"]}
        self.assertEqual(len(posts), 5)
        # Non-null posts_N values are never changed.
        one = posts["17900000000000001"]
        self.assertEqual((one["caption"], one["takenAt"], one["latitude"], one["longitude"], one["sourceHtml"]),
                         ("Dawn #mist", "2025-05-25T03:17", 46.5197, 7.9597, "posts_1.html"))
        # Empty caption and null coordinates are filled; the dated takenAt is kept.
        for mid in ("17900000000000002", "17900000000000003"):
            p = posts[mid]
            self.assertEqual((p["caption"], p["takenAt"], p["latitude"], p["longitude"], p["sourceHtml"]),
                             ("Filled #later", "2026-04-24T22:34", 40.25, 9.5, "posts_1.html"))
        # Null takenAt is filled; the caption stays; (0, 0) in posts.html fills nothing.
        four = posts["17900000000000004"]
        self.assertEqual((four["caption"], four["takenAt"], four["latitude"]),
                         ("Rocks & roll", "2026-02-03T16:05", None))
        # An id only in posts.html is added whole and resolves like any other post.
        cover = posts["17900000000000101"]
        self.assertEqual((cover["caption"], cover["takenAt"], cover["latitude"], cover["longitude"]),
                         ("Brand new", "2026-07-04T09:15", 47.0, 8.5))
        self.assertEqual((cover["sourceHtml"], cover["available"], cover["zipId"]), ("posts.html", True, ZIP1))
        self.assertEqual((body["postCount"], body["unresolved"]), (5, 4))
        # The fill count is logged (counts only, no content).
        self.assertTrue(any("3 filled" in r for r in records), records)
        text = "\n".join(records)
        for secret in ("Filled", "later", "Brand", "media/", "40.25", "47.0", ".html"):
            self.assertNotIn(secret, text)

    def test_no_records_with_media_refs_warns_and_continues(self):
        stray = posts_record(COVER, date="Jul 4, 2026 9:15 am")  # no Caption, no Creation time
        z = make_zip([(HTML, page(SNIPPET)), (POSTS_ALL, page(stray))])
        store, catalog = setup([(ZIP1, z)])
        status, body = run(store, catalog)
        self.assertEqual(status, 200, body)
        self.assertEqual(body["postCount"], 1)
        self.assertEqual(body["warnings"], ["posts.html: no records parsed"])
        # No media refs at all: no warning.
        store, catalog = setup([(ZIP1, make_zip([(HTML, page(SNIPPET)), (POSTS_ALL, page())]))])
        self.assertEqual(run(store, catalog)[1]["warnings"], [])

    def test_posts_html_alone_indexes(self):
        rec = posts_record(COVER, caption="Solo", date="Jul 4, 2026 9:15 am", children=[(CHILD1, "")])
        store, catalog = setup([(ZIP1, make_zip([("export/" + POSTS_ALL, page(rec)), (CHILD1, b"c")]))])
        status, body = run(store, catalog)
        self.assertEqual(status, 200, body)
        self.assertEqual((body["postCount"], body["unresolved"]), (2, 1))
        self.assertEqual({p["sourceHtml"] for p in index_doc(store)["posts"]}, {"posts.html"})


# --- Import (slice 5) -------------------------------------------------------

WEBP = b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"w" * 64
JPEG_A = b"\xff\xd8\xff\xe0" + b"a" * 64
JPEG_B = b"\xff\xd8\xff\xe0" + b"b" * 64
MP4 = b"\x00\x00\x00\x18ftypmp42" + b"m" * 64
ARCHIVE_B = "b" * 32
ID1 = "17900000000000001"  # SNIPPET: "Dawn #mist", 46.5197 / 7.9597, 2025-05-25T03:17


def sha(data):
    import hashlib
    return hashlib.sha256(data).hexdigest()


def import_block(mid, caption, path, date="Jan 9, 2025 1:00 pm"):
    return (f'<div class="pam _3-95 _a6-g"><h2 class="_a6-h">{caption}</h2>'
            f'<img src="{path}" class="_a6_o"/><div class="_3-94 _a6-o">{date}</div></div>')


class ImportCatalog(FakeCatalog):
    """Fake catalog with the ledger, PHOTO upsert (if_not_exists + ADD) and collections."""

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.media, self.photos, self.collections = {}, {}, {"c0ffee00"}
        self.upserts = []

    def get_media_state(self, mid):
        item = self.media.get(mid)
        return dict(item) if item else None

    def media_states(self):
        return {k: dict(v) for k, v in self.media.items()}

    def put_media_state(self, mid, item):
        self.media[mid] = dict(item)

    def delete_media_state(self, mid):
        self.media.pop(mid, None)

    def photo_status(self, ids):
        return {i: {k: v for k, v in self.photos[i].items() if k in ("ready", "processingError")}
                for i in ids if i in self.photos}

    def collection_exists(self, cid):
        return cid in self.collections

    def upsert_photo(self, pid, fields, categories):
        self.upserts.append(pid)
        item = self.photos.setdefault(pid, {})
        for k, v in fields.items():
            item.setdefault(k, v)
        if categories:
            item.setdefault("categories", set()).update(categories)
        return {"ready": bool(item.get("ready")), "ext": item.get("ext")}


class FailingPutStore(FakeStore):
    """put raises for originals/ keys while fail_puts is set (orphan PHOTO scenario)."""

    fail_puts = False

    def put(self, key, data, content_type):
        if self.fail_puts and key.startswith("originals/"):
            raise OSError("put failed")
        super().put(key, data, content_type)
        self.types = getattr(self, "types", {})
        self.types[key] = content_type


class ImportTest(unittest.TestCase):
    def setUp(self):
        html = page(SNIPPET,
                    import_block("17900000000000020", "Lake #blue", "media/posts/202501/17900000000000020.jpg"),
                    import_block("17900000000000021", "Clip", "media/posts/202501/17900000000000021.jpg"),
                    import_block("17900000000000022", "Missing", "media/posts/202501/17900000000000022.jpg"),
                    import_block("17900000000000023", "Twin", "media/posts/202501/17900000000000023.jpg"))
        z = make_zip([(HTML, html), ("media/posts/202505/a_b_c_n_17900000000000001.webp", WEBP),
                      ("media/posts/202501/17900000000000020.jpg", JPEG_A),
                      ("media/posts/202501/17900000000000021.jpg", MP4),
                      ("media/posts/202501/17900000000000023.jpg", JPEG_A)])
        self.store = FailingPutStore({ig_archive.zip_key(ARCHIVE, ZIP1): z})
        self.catalog = ImportCatalog({ARCHIVE: {"id": ARCHIVE, "name": "Mine", "createdAt": 1}},
                                     {ARCHIVE: [{"zipId": ZIP1, "name": "z.zip", "size": len(z), "createdAt": 1}]})
        self.assertEqual(ig_archive.run_index(self.store, self.catalog, ARCHIVE)[0], 200)
        self.store.puts.clear()

    def imp(self, ids, archive=ARCHIVE, clock=None, **extra):
        body = dict({"mediaIds": ids}, **extra)
        kw = {"clock": clock} if clock else {}
        return ig_archive.import_posts(self.store, self.catalog, archive, body, lambda: 1000, **kw)

    def statuses(self, out):
        return [(r["mediaId"], r["status"], r.get("reason")) for r in out[1]["results"]]

    def originals(self):
        return sorted(k for k in self.store.objects if k.startswith("originals/"))

    def test_new_post_creates_photo_original_and_ledger(self):
        status, body = self.imp([ID1], tags=["sea", "Sky"])
        self.assertEqual(status, 200, body)
        pid = sha(WEBP)
        self.assertEqual(body, {"results": [{"mediaId": ID1, "status": "imported", "photoId": pid}]})
        self.assertEqual(self.catalog.photos[pid], {
            "createdAt": 1000, "filename": f"ig-{ID1}.webp", "ext": "webp", "contentType": "image/webp",
            "ready": False, "description": "Dawn #mist", "latitude": 46.5197, "longitude": 7.9597,
            "takenAt": "2025-05-25T03:17", "igMediaId": ID1, "source": "instagram", "categories": {"sea", "Sky"}})
        self.assertEqual(self.store.objects[f"originals/{pid}.webp"], WEBP)
        self.assertEqual(self.store.types[f"originals/{pid}.webp"], "image/webp")
        self.assertEqual(self.catalog.media[ID1], {"state": "imported", "photoId": pid, "archiveId": ARCHIVE,
                                                   "updatedAt": 1000})
        # Only the photo original is written: no archive object changes.
        self.assertEqual(self.store.puts, [f"originals/{pid}.webp"])

    def test_request_coordinates_and_collection_win_empty_caption_not_written(self):
        self.catalog.collections.add("abcdef12")
        mid = "17900000000000020"
        status, body = self.imp([mid], latitude=-33.5, longitude=151, collectionId="abcdef12")
        self.assertEqual(self.statuses((status, body)), [(mid, "imported", None)])
        photo = self.catalog.photos[sha(JPEG_A)]
        self.assertEqual((photo["latitude"], photo["longitude"], photo["collectionId"]), (-33.5, 151, "abcdef12"))
        self.assertEqual((photo["ext"], photo["contentType"], photo["filename"]), ("jpg", "image/jpeg", f"ig-{mid}.jpg"))
        self.assertNotIn("categories", photo)
        # A post with an empty caption and no date/coordinates writes no such fields.
        doc = index_doc(self.store)
        for p in doc["posts"]:
            if p["mediaId"] == "17900000000000023":
                p.update(caption="", takenAt=None, latitude=None, longitude=None)
        self.store.objects[ig_archive.index_key(ARCHIVE)] = ig_archive.dump_index(doc)
        self.catalog.photos.clear()
        self.imp(["17900000000000023"])
        self.assertFalse({"description", "takenAt", "latitude", "longitude", "collectionId"}
                         & set(self.catalog.photos[sha(JPEG_A)]))

    def test_skipped_already_and_removed(self):
        pid = sha(WEBP)
        self.catalog.media[ID1] = {"state": "skipped"}
        self.assertEqual(self.statuses(self.imp([ID1])), [(ID1, "skipped", None)])
        self.catalog.media[ID1] = {"state": "imported", "photoId": pid}
        self.catalog.photos[pid] = {"ready": True}
        self.assertEqual(self.imp([ID1])[1], {"results": [{"mediaId": ID1, "status": "already", "photoId": pid}]})
        self.assertEqual((self.catalog.upserts, self.originals()), ([], []))
        del self.catalog.photos[pid]  # deleted in the gallery
        self.assertEqual(self.statuses(self.imp([ID1])), [(ID1, "removed", None)])
        self.assertEqual((self.catalog.upserts, self.originals()), ([], []))
        self.assertEqual(self.statuses(self.imp([ID1], force=True)), [(ID1, "imported", None)])
        self.assertEqual(self.originals(), [f"originals/{pid}.webp"])
        self.assertEqual(self.catalog.media[ID1]["state"], "imported")
        # force does not override a skip.
        self.catalog.media[ID1] = {"state": "skipped"}
        self.assertEqual(self.statuses(self.imp([ID1], force=True)), [(ID1, "skipped", None)])

    def test_photo_tz_converts_pacific_export_time(self):
        with mock.patch.dict(os.environ, {"PHOTO_TZ": "Europe/Berlin"}):
            self.assertEqual(self.imp([ID1])[0], 200)
            self.assertEqual(self.catalog.photos[sha(WEBP)]["takenAt"], "2025-05-25T12:17")  # PDT -> CEST
            self.assertEqual(ig_archive.local_taken("2025-01-10T20:30"), "2025-01-11T05:30")  # PST -> CET
            self.assertIsNone(ig_archive.local_taken(None))
        with mock.patch.dict(os.environ, {"PHOTO_TZ": "Mars/Base"}):
            self.assertEqual(ig_archive.local_taken("2025-01-10T20:30"), "2025-01-10T20:30")
        with mock.patch.dict(os.environ, {"PHOTO_TZ": ""}):
            self.assertEqual(ig_archive.local_taken("2025-01-10T20:30"), "2025-01-10T20:30")

    def test_reimport_keeps_curated_scalars_and_merges_tags(self):
        pid = sha(WEBP)
        self.imp([ID1], tags=["sea"])
        curated = {"description": "My own words", "collectionId": "c0ffee00", "latitude": 1.5, "longitude": 2.5,
                   "takenAt": "2001-01-01T00:00", "filename": "mine.webp"}
        self.catalog.photos[pid].update(curated, ready=True)
        del self.catalog.photos[pid]["ready"]  # pretend processing still pending
        self.catalog.media.pop(ID1)  # e.g. a ledger row lost: the post looks new again
        self.catalog.collections.add("abcdef12")
        status, body = self.imp([ID1], tags=["sky"], latitude=10, longitude=20, collectionId="abcdef12")
        self.assertEqual(self.statuses((status, body)), [(ID1, "imported", None)])
        photo = self.catalog.photos[pid]
        for k, v in curated.items():
            self.assertEqual(photo[k], v, k)
        self.assertEqual(photo["categories"], {"sea", "sky"})

    def test_existing_photo_with_description_keeps_it_while_tags_merge(self):
        pid = sha(WEBP)
        self.catalog.photos[pid] = {"description": "Gallery text", "categories": {"old"}, "ready": True,
                                    "ext": "webp"}
        self.store.objects[f"originals/{pid}.webp"] = WEBP
        self.assertEqual(self.statuses(self.imp([ID1], tags=["new"])), [(ID1, "imported", None)])
        self.assertEqual(self.catalog.photos[pid]["description"], "Gallery text")
        self.assertEqual(self.catalog.photos[pid]["categories"], {"old", "new"})
        self.assertEqual(self.store.puts, [], "ready photo with its original is not re-put")
        self.assertEqual(self.catalog.media[ID1]["photoId"], pid)

    def test_non_image_unavailable_and_unknown_are_errors(self):
        out = self.imp(["17900000000000021", "17900000000000022", "17999999999999999"])
        self.assertEqual(self.statuses(out), [("17900000000000021", "error", "not a supported image"),
                                              ("17900000000000022", "error", "not in uploaded zips"),
                                              ("17999999999999999", "error", "not in uploaded zips")])
        self.assertEqual((self.catalog.photos, self.catalog.media, self.originals()), ({}, {}, []))

    def test_entry_over_the_media_limit_is_rejected_before_reading(self):
        old = ig_archive.MAX_MEDIA_BYTES
        ig_archive.MAX_MEDIA_BYTES = 10
        try:
            self.store.reads.clear()
            out = self.imp([ID1])
        finally:
            ig_archive.MAX_MEDIA_BYTES = old
        self.assertEqual(self.statuses(out), [(ID1, "error", "too large")])
        self.assertEqual([r for r in self.store.reads if r[0].endswith(".zip")], [])
        self.assertEqual(self.catalog.photos, {})

    def test_processor_failed_photo_is_reput_then_already(self):
        pid = sha(WEBP)
        self.imp([ID1])
        self.catalog.photos[pid].update(ready=False, processingError="cannot identify image")
        self.store.puts.clear()
        self.assertEqual(self.statuses(self.imp([ID1])), [(ID1, "imported", None)])
        self.assertEqual(self.store.puts, [f"originals/{pid}.webp"])
        self.catalog.photos[pid]["ready"] = True
        self.store.puts.clear()
        self.assertEqual(self.statuses(self.imp([ID1])), [(ID1, "already", None)])
        self.assertEqual(self.store.puts, [])

    def test_orphan_photo_is_repaired_on_next_import(self):
        pid = sha(WEBP)
        self.store.fail_puts = True
        self.assertEqual(self.statuses(self.imp([ID1])), [(ID1, "error", "write failed")])
        self.assertIn(pid, self.catalog.photos)  # upsert ran, the original did not land
        self.assertNotIn(ID1, self.catalog.media)  # ledger is written last
        self.store.fail_puts = False
        self.assertEqual(self.statuses(self.imp([ID1])), [(ID1, "imported", None)])
        self.assertEqual(self.originals(), [f"originals/{pid}.webp"])
        self.assertEqual(self.catalog.media[ID1]["photoId"], pid)

    def test_ready_photo_without_original_is_reput(self):
        pid = sha(WEBP)
        self.catalog.photos[pid] = {"ready": True, "ext": "webp"}
        self.assertEqual(self.statuses(self.imp([ID1])), [(ID1, "imported", None)])
        self.assertEqual(self.originals(), [f"originals/{pid}.webp"])

    def test_dedup_across_archives_and_exports(self):
        # Archive A is the 2025 export (a_b_c_n_<id>.webp); archive B the 2026 one (<id>.jpg, other bytes).
        self.imp([ID1])
        pid = sha(WEBP)
        self.catalog.photos[pid]["ready"] = True
        zb = make_zip([(HTML, page(import_block(ID1, "Dawn again", f"media/posts/202604/{ID1}.jpg"))),
                       (f"media/posts/202604/{ID1}.jpg", JPEG_B)])
        self.store.objects[ig_archive.zip_key(ARCHIVE_B, ZIP2)] = zb
        self.catalog.archives[ARCHIVE_B] = {"id": ARCHIVE_B, "name": "B", "createdAt": 2}
        self.catalog.zips[ARCHIVE_B] = [{"zipId": ZIP2, "name": "b.zip", "size": len(zb), "createdAt": 2}]
        self.assertEqual(ig_archive.run_index(self.store, self.catalog, ARCHIVE_B)[0], 200)
        listed = ig_archive.list_posts(self.store, self.catalog, ARCHIVE_B, {})[1]["posts"]
        self.assertEqual([(p["mediaId"], p["state"], p.get("photoId")) for p in listed], [(ID1, "imported", pid)])
        self.assertEqual(self.imp([ID1], archive=ARCHIVE_B)[1],
                         {"results": [{"mediaId": ID1, "status": "already", "photoId": pid}]})
        self.assertEqual(list(self.catalog.photos), [pid], "one PHOTO")

    def test_hack_created_photo_gets_a_second_photo(self):
        hack_id = sha(b"hack bytes")
        hack = {"filename": "IMG_1.jpg", "description": "Old hack", "ready": True, "ext": "jpg"}
        self.catalog.photos[hack_id] = dict(hack)
        self.assertEqual(self.statuses(self.imp([ID1])), [(ID1, "imported", None)])
        self.assertEqual(self.catalog.photos[hack_id], hack)
        self.assertEqual(self.catalog.photos[sha(WEBP)]["igMediaId"], ID1)
        self.assertEqual(len(self.catalog.photos), 2)

    def test_identical_bytes_two_media_ids_one_photo(self):
        pid = sha(JPEG_A)
        self.imp(["17900000000000020"], tags=["first"])
        self.imp(["17900000000000023"], tags=["second"])
        self.assertEqual(list(self.catalog.photos), [pid])
        photo = self.catalog.photos[pid]
        self.assertEqual((photo["description"], photo["igMediaId"]), ("Lake #blue", "17900000000000020"))
        self.assertEqual(photo["categories"], {"first", "second"})
        self.assertEqual(self.catalog.media["17900000000000023"]["photoId"], pid)

    def test_deadline_returns_remaining_ids_as_errors(self):
        clock = Clock()
        orig = self.store.read

        def slow_read(key, start, length):
            clock.t += 15
            return orig(key, start, length)
        self.store.read = slow_read
        out = self.imp([ID1, "17900000000000020", "17900000000000023"], clock=clock)
        self.assertEqual(self.statuses(out), [(ID1, "imported", None),
                                              ("17900000000000020", "error", "deadline"),
                                              ("17900000000000023", "error", "deadline")])
        self.assertEqual(list(self.catalog.media), [ID1])
        self.assertEqual(len(self.catalog.photos), 1)

    def test_validation(self):
        bad = [{"mediaIds": []}, {"mediaIds": [ID1] * 2}, {"mediaIds": [f"1790000000000{i:04d}" for i in range(11)]},
               {"mediaIds": [ID1], "tags": "sea"}, {"mediaIds": [ID1], "tags": ["a"] * 26},
               {"mediaIds": [ID1], "tags": [5]}, {"mediaIds": [ID1], "latitude": 1},
               {"mediaIds": [ID1], "longitude": 1}, {"mediaIds": [ID1], "latitude": 91, "longitude": 1},
               {"mediaIds": [ID1], "latitude": 1, "longitude": 181},
               {"mediaIds": [ID1], "latitude": True, "longitude": 1},
               {"mediaIds": [ID1], "latitude": "1", "longitude": "1"},
               {"mediaIds": [ID1], "latitude": float("nan"), "longitude": 1},
               {"mediaIds": [ID1], "latitude": 1, "longitude": float("inf")},
               {"mediaIds": [ID1], "latitude": 10**400, "longitude": 1},
               {"mediaIds": [ID1], "force": "true"}, {"mediaIds": [ID1], "force": 1},
               {"mediaIds": [ID1], "collectionId": "deadbeef"}, {"mediaIds": [ID1], "collectionId": 5}]
        for b in bad:
            with self.subTest(body=b):
                status, out = ig_archive.import_posts(self.store, self.catalog, ARCHIVE, b, lambda: 1)
                self.assertEqual(status, 400, out)
                self.assertIn("error", out)
        self.assertEqual((self.catalog.photos, self.catalog.media, self.originals()), ({}, {}, []))
        ok = {"mediaIds": [ID1], "latitude": 0, "longitude": 0, "force": False, "collectionId": None, "tags": []}
        self.assertEqual(ig_archive.import_posts(self.store, self.catalog, ARCHIVE, ok, lambda: 1)[0], 200)
        self.assertEqual((self.catalog.photos[sha(WEBP)]["latitude"], self.catalog.photos[sha(WEBP)]["longitude"]),
                         (0, 0))

    def test_not_indexed_and_unknown_archive(self):
        self.catalog.archives["c" * 32] = {"id": "c" * 32, "name": "Fresh", "createdAt": 3}
        self.assertEqual(self.imp([ID1], archive="c" * 32), (409, {"error": "archive not indexed"}))
        self.assertEqual(self.imp([ID1], archive="d" * 32)[0], 404)

    def test_route_dispatches_import(self):
        status, body = ig_archive.route(self.store, self.catalog, "POST", [ARCHIVE, "import"],
                                        {"mediaIds": [ID1]}, None)
        self.assertEqual((status, body["results"][0]["status"]), (200, "imported"))

    def test_writes_only_originals_and_logs_no_private_text(self):
        records = []

        class Grab(logging.Handler):
            def emit(self, record):
                records.append(record.getMessage())
        root = logging.getLogger()
        grab, old = Grab(level=logging.DEBUG), root.level
        root.addHandler(grab)
        root.setLevel(logging.DEBUG)
        try:
            self.imp([ID1, "17900000000000021", "17900000000000022"], tags=["secrettag"])
            self.store.fail_puts = True
            self.imp(["17900000000000020"], tags=["secrettag"])
        finally:
            root.removeHandler(grab)
            root.setLevel(old)
        self.assertTrue(records)
        text = "\n".join(records)
        for secret in ("Dawn", "mist", "Lake", "secrettag", "media/", "46.5197", "7.9597", ".webp", ".jpg",
                       "originals/"):
            self.assertNotIn(secret, text)
        # Import never writes under archives/: the processor (originals/ prefix) sees every photo write.
        self.assertFalse([k for k in self.store.puts if not k.startswith("originals/")])


class SniffTest(unittest.TestCase):
    def test_supported_and_rejected_types(self):
        for data, ctype in [(b"\xff\xd8\xff\xe0rest", "image/jpeg"), (b"\x89PNG\r\n\x1a\nrest", "image/png"),
                            (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "image/webp"), (b"GIF87a..", "image/gif"),
                            (b"GIF89a..", "image/gif")]:
            self.assertEqual(ig_archive.sniff(data), ctype)
        for data in [b"", b"\xff\xd8", b"\x00\x00\x00\x18ftypmp42", b"\x00\x00\x00\x18ftypheic",
                     b"\x00\x00\x00\x1cftypavif", b"<html>", b"RIFF\x00\x00\x00\x00WAVEfmt ", b"GIF90a"]:
            self.assertIsNone(ig_archive.sniff(data), data)


if __name__ == "__main__":
    unittest.main()
