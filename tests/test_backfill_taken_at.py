"""Tests for scripts/backfill-taken-at.py with a fake table and fake S3.
Run: python3 tests/test_backfill_taken_at.py

Lives in tests/, not in lambda/, so it stays out of the deploy zip.
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import os
import sys
import time
import unittest

os.environ.setdefault("IMAGE_BUCKET", "test-image-bucket")
os.environ.setdefault("CATALOG_TABLE", "test-catalog-table")
os.environ.setdefault("AWS_DEFAULT_REGION", "eu-west-1")
os.environ.setdefault("AWS_REGION", "eu-west-1")
os.environ["AWS_CONFIG_FILE"] = os.devnull
os.environ["AWS_SHARED_CREDENTIALS_FILE"] = os.devnull
os.environ.pop("AWS_PROFILE", None)
os.environ.setdefault("AWS_ACCESS_KEY_ID", "testing")
os.environ.setdefault("AWS_SECRET_ACCESS_KEY", "testing")

from botocore.exceptions import ClientError
from PIL import Image

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location(
    "backfill_taken_at", os.path.join(REPO_ROOT, "scripts", "backfill-taken-at.py")
)
backfill = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(backfill)

DTO = 0x9003


def exif_jpeg(original: str | None = None) -> bytes:
    img = Image.new("RGB", (40, 40), color="white")
    exif = img.getexif()
    if original:
        exif.get_ifd(0x8769)[DTO] = original
    out = io.BytesIO()
    img.save(out, format="JPEG", exif=exif)
    return out.getvalue()


class FakeTable:
    """Paginated query; update_item enforces the script's write condition.

    late_writes maps sk -> takenAt. That value lands in the table right after the
    scan has read the item (the item copy handed out by query() has no takenAt).
    """

    def __init__(self, items, page_size=2, fail_update_for=(), late_writes=None, archives=()):
        self.order = [dict(i) for i in items]
        self.archives = [dict(a) for a in archives]
        self.page_size = page_size
        self.fail_update_for = set(fail_update_for)
        self.late_writes = dict(late_writes or {})
        self.query_calls = 0
        self.updates = []

    def query(self, KeyConditionExpression=None, ExclusiveStartKey=None, **_):
        assert KeyConditionExpression is not None
        pk = KeyConditionExpression.get_expression()["values"][1]
        if pk == "IGARCHIVE":
            return {"Items": [dict(a) for a in self.archives]}
        assert pk == "PHOTO", pk
        self.query_calls += 1
        start = 0
        if ExclusiveStartKey:
            start = [i["sk"] for i in self.order].index(ExclusiveStartKey["sk"]) + 1
        page = self.order[start:start + self.page_size]
        resp = {"Items": [dict(i) for i in page]}
        for i in page:
            if i["sk"] in self.late_writes:
                i["takenAt"] = self.late_writes.pop(i["sk"])
        if start + self.page_size < len(self.order) and page:
            resp["LastEvaluatedKey"] = {"pk": "PHOTO", "sk": page[-1]["sk"]}
        return resp

    def update_item(self, Key, UpdateExpression, ConditionExpression, ExpressionAttributeValues):
        assert Key["pk"] == "PHOTO"
        sk, v = Key["sk"], ExpressionAttributeValues
        self.updates.append((sk, dict(v)))
        if sk in self.fail_update_for:
            raise RuntimeError("ProvisionedThroughputExceededException")
        item = next(i for i in self.order if i["sk"] == sk)
        form = (UpdateExpression, ConditionExpression)
        if form == ("SET takenAt = :t", "attribute_not_exists(takenAt) OR takenAt = :empty"):
            ok, new = item.get("takenAt", "") == "", {"takenAt": v[":t"]}
        elif form == ("SET takenAt = :t", "takenAt = :old"):
            ok, new = item.get("takenAt") == v[":old"], {"takenAt": v[":t"]}
        elif form == ("SET latitude = :lat, longitude = :lon",
                      "attribute_not_exists(latitude) AND attribute_not_exists(longitude)"):
            ok, new = "latitude" not in item and "longitude" not in item, {"latitude": v[":lat"],
                                                                           "longitude": v[":lon"]}
        else:
            raise AssertionError(form)
        if ok:
            item.update(new)
            return
        raise ClientError({"Error": {"Code": "ConditionalCheckFailedException",
                                     "Message": "The conditional request failed"}}, "UpdateItem")

    def item(self, sk):
        return next(i for i in self.order if i["sk"] == sk)


class FakeS3:
    def __init__(self, objects):
        self.objects = objects
        self.keys = []

    def get_object(self, Bucket, Key):
        assert Bucket == "bucket-x"
        self.keys.append(Key)
        if Key not in self.objects:
            raise RuntimeError(f"NoSuchKey: {Key}")
        return {"Body": io.BytesIO(self.objects[Key])}


A, B, C, D, E, F, G = ("a", "b", "c", "d", "e", "f", "9")
SK = {k: k * 64 for k in (A, B, C, D, E, F)}
SK[G] = G * 64


def fixture():
    items = [
        {"pk": "PHOTO", "sk": SK[A], "ext": "jpg"},                      # found
        {"pk": "PHOTO", "sk": SK[B], "ext": "jpg"},                      # no EXIF
        {"pk": "PHOTO", "sk": SK[C], "ext": "jpg", "takenAt": "2020-01-02T03:04"},  # already
        {"pk": "PHOTO", "sk": SK[D], "ext": "jpg"},                      # original missing
        {"pk": "PHOTO", "sk": SK[E]},                                    # no ext
        {"pk": "PHOTO", "sk": SK[F], "ext": "png"},                      # not an image
        {"pk": "PHOTO", "sk": SK[G], "ext": "jpg"},                      # found
    ]
    objects = {
        f"originals/{SK[A]}.jpg": exif_jpeg("2024:05:06 07:08:09"),
        f"originals/{SK[B]}.jpg": exif_jpeg(),
        f"originals/{SK[C]}.jpg": exif_jpeg("2001:01:01 01:01:01"),
        f"originals/{SK[F]}.png": b"definitely not an image",
        f"originals/{SK[G]}.jpg": exif_jpeg("2022:02:02 02:02:02"),
    }
    return items, objects


def stats_of(table, s3, **kw):
    lines = []
    stats = backfill.run(table, s3, "bucket-x", log=lines.append, **kw)
    return stats, lines


class TestRun(unittest.TestCase):
    def test_dry_run_counts_without_writing(self):
        items, objects = fixture()
        table, s3 = FakeTable(items), FakeS3(objects)
        stats, _ = stats_of(table, s3)
        self.assertEqual(stats, {"scanned": 7, "already": 1, "igfix": 0, "exif": 2, "instagram": 0,
                                 "filename": 0, "missing": 4, "unreadable": 3, "geo_exif": 0,
                                 "geo_instagram": 0, "geo_missing": 0, "errors": 0, "updated": 0})
        self.assertEqual(table.updates, [])
        self.assertNotIn("takenAt", table.item(SK[A]))

    def test_items_with_taken_at_are_not_fetched(self):
        items, objects = fixture()
        s3 = FakeS3(objects)
        stats_of(FakeTable(items), s3)
        self.assertNotIn(f"originals/{SK[C]}.jpg", s3.keys)
        self.assertIn(f"originals/{SK[A]}.jpg", s3.keys)

    def test_apply_writes_taken_at(self):
        items, objects = fixture()
        table = FakeTable(items)
        stats, _ = stats_of(table, FakeS3(objects), apply=True)
        self.assertEqual(stats["updated"], 2)
        self.assertEqual(sorted(sk for sk, _ in table.updates), sorted([SK[A], SK[G]]))
        self.assertEqual(table.item(SK[A])["takenAt"], "2024-05-06T07:08")
        self.assertEqual(table.item(SK[G])["takenAt"], "2022-02-02T02:02")
        self.assertEqual(table.item(SK[C])["takenAt"], "2020-01-02T03:04")

    def test_apply_does_not_overwrite_value_stored_meanwhile(self):
        items, objects = fixture()
        # The scan reads A without takenAt; another writer sets it before update_item runs.
        table = FakeTable(items, late_writes={SK[A]: "2019-09-09T09:09"})
        stats, _ = stats_of(table, FakeS3(objects), apply=True)
        self.assertEqual(table.item(SK[A])["takenAt"], "2019-09-09T09:09")
        self.assertEqual(stats["unreadable"], 3)
        self.assertEqual(stats["updated"], 1)  # only G; A was already set by the other writer
        self.assertEqual(stats["already"], 2)  # C from the fixture, plus A from the race
        self.assertEqual(stats["exif"], 1)  # A moved from exif to already: counted once

    def test_empty_stored_taken_at_is_replaced(self):
        items = [{"pk": "PHOTO", "sk": SK[A], "ext": "jpg", "takenAt": ""}]
        objects = {f"originals/{SK[A]}.jpg": exif_jpeg("2024:05:06 07:08:09")}
        table = FakeTable(items)
        stats, _ = stats_of(table, FakeS3(objects), apply=True)
        self.assertEqual(stats["updated"], 1)
        self.assertEqual(table.item(SK[A])["takenAt"], "2024-05-06T07:08")

    def test_pagination_scans_every_item(self):
        items, objects = fixture()
        table = FakeTable(items, page_size=2)
        stats, _ = stats_of(table, FakeS3(objects))
        self.assertEqual(stats["scanned"], 7)
        self.assertGreaterEqual(table.query_calls, 4)

    def test_limit_stops_scan_early(self):
        items, objects = fixture()
        stats, _ = stats_of(FakeTable(items), FakeS3(objects), limit=3)
        self.assertEqual(stats["scanned"], 3)

    def test_update_error_is_counted_and_scan_continues(self):
        items, objects = fixture()
        table = FakeTable(items, fail_update_for=[SK[A]])
        stats, lines = stats_of(table, FakeS3(objects), apply=True)
        self.assertEqual(stats["errors"], 1)
        self.assertEqual(stats["updated"], 1)
        self.assertEqual(table.item(SK[G])["takenAt"], "2022-02-02T02:02")
        self.assertTrue(any(SK[A] in line for line in lines))


class TestMain(unittest.TestCase):
    def _run(self, argv, table, s3):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = backfill.main(argv, table=table, s3=s3)
        return code, buf.getvalue()

    def test_default_is_dry_run_and_prints_summary(self):
        items, objects = fixture()
        table = FakeTable(items)
        code, out = self._run(["--table", "t", "--bucket", "bucket-x", "--no-instagram"], table,
                              FakeS3(objects))
        self.assertEqual(code, 0)
        self.assertEqual(table.updates, [])
        for needle in ("dry run", "scanned=7", "already=1", "exif=2", "missing=4", "unreadable=3",
                       "errors=0", "coverage: 3/7"):
            self.assertIn(needle, out)

    def test_apply_flag_writes(self):
        items, objects = fixture()
        table = FakeTable(items)
        code, out = self._run(["--table", "t", "--bucket", "bucket-x", "--apply", "--limit", "7",
                               "--no-instagram"],
                              table, FakeS3(objects))
        self.assertEqual(code, 0)
        self.assertEqual(len(table.updates), 2)
        self.assertIn("updated=2", out)

    def test_bucket_is_required(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            backfill.main(["--table", "t", "--bucket", ""], table=FakeTable([]), s3=FakeS3({}))

    def test_limit_must_be_positive(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            backfill.main(["--table", "t", "--bucket", "b", "--limit", "0"],
                          table=FakeTable([]), s3=FakeS3({}))


IG_POSTS = [
    {"mediaId": "18414495061102234", "takenAt": "2025-05-25T03:17",
     "src": "media/posts/202505/501648317_1850_4404_n_18414495061102234.webp"},
    {"mediaId": "17868021987651799", "takenAt": "2026-07-11T13:04",
     "src": "media/posts/202607/17868021987651799.webp"},
    {"mediaId": "1111111111111111", "takenAt": None, "src": "media/posts/x/nodate.jpg"},
    {"mediaId": "2222222222222222", "takenAt": "garbage", "src": "media/posts/x/bad.jpg"},
]


class TestIgIndex(unittest.TestCase):
    def test_keys_media_id_src_name_and_cdn_prefix(self):
        index, ambiguous = backfill.build_ig_index({"a1": IG_POSTS})
        self.assertEqual(ambiguous, 0)
        self.assertEqual(index["18414495061102234"], "2025-05-25T03:17")
        self.assertEqual(index["501648317_1850_4404_n_18414495061102234"], "2025-05-25T03:17")
        self.assertEqual(index["501648317_1850_4404_n"], "2025-05-25T03:17")
        self.assertEqual(index["17868021987651799"], "2026-07-11T13:04")

    def test_posts_without_valid_date_are_ignored(self):
        index, _ = backfill.build_ig_index({"a1": IG_POSTS})
        for key in ("1111111111111111", "nodate", "2222222222222222", "bad"):
            self.assertNotIn(key, index)

    def test_same_post_in_two_archives_agreeing_is_kept(self):
        index, ambiguous = backfill.build_ig_index({"a1": IG_POSTS[:1], "a2": IG_POSTS[:1]})
        self.assertEqual(ambiguous, 0)
        self.assertIn("18414495061102234", index)

    def test_conflicting_dates_drop_the_key(self):
        other = dict(IG_POSTS[0], takenAt="2020-01-01T00:00")
        index, ambiguous = backfill.build_ig_index({"a1": IG_POSTS[:1], "a2": [other]})
        self.assertNotIn("18414495061102234", index)
        self.assertEqual(ambiguous, 3)  # media id, src name, cdn prefix

    def test_load_reads_every_archive_index_and_survives_a_missing_one(self):
        import json
        table = FakeTable([], archives=[{"pk": "IGARCHIVE", "sk": "a1"},
                                        {"pk": "IGARCHIVE", "sk": "gone"}])
        s3 = FakeS3({"archives/a1/index.json": json.dumps({"posts": IG_POSTS}).encode()})
        lines = []
        index = backfill.load_ig_index(table, s3, "bucket-x", log=lines.append)
        self.assertEqual(index["17868021987651799"], "2026-07-11T13:04")
        self.assertTrue(any("gone" in line and "warning" in line for line in lines))
        self.assertTrue(any("1 archives, 4 posts" in line for line in lines))


class TestFilename(unittest.TestCase):
    def test_camera_names(self):
        f = backfill.taken_from_filename
        self.assertEqual(f("IMG_20260711_095532.jpg"), "2026-07-11T09:55")
        self.assertEqual(f("IMG_20260812_143724 (1).jpg"), "2026-08-12T14:37")
        self.assertEqual(f("PXL_20240101_101010123.jpg"), "2024-01-01T10:10")
        self.assertEqual(f("Screenshot_20231231-235959.png"), "2023-12-31T23:59")

    def test_invalid_dates_and_cdn_names_are_rejected(self):
        f = backfill.taken_from_filename
        self.assertIsNone(f("IMG_20261340_101010.jpg"))      # month 13
        self.assertIsNone(f("20343435_4776845029040004_2143201302043899769_n.jpg"))
        self.assertIsNone(f("17868021987651799.webp"))        # media id, not epoch ms
        self.assertIsNone(f("holiday.jpg"))
        self.assertIsNone(f(""))

    def test_epoch_millis_in_range(self):
        now = 1797000000.0
        got = backfill.taken_from_filename("1786268725406.jpg", now=now)
        self.assertEqual(got, time.strftime("%Y-%m-%dT%H:%M", time.localtime(1786268725.406)))
        self.assertIsNone(backfill.taken_from_filename("0946684799000.jpg", now=now))  # pre-2000
        self.assertIsNone(backfill.taken_from_filename("1897000000000.jpg", now=now))  # future


class TestSources(unittest.TestCase):
    def _items(self):
        return [
            # EXIF wins over a filename date and an archive match
            {"pk": "PHOTO", "sk": SK[A], "ext": "jpg", "filename": "IMG_20000101_000000.jpg"},
            # no EXIF, archive match by media id
            {"pk": "PHOTO", "sk": SK[B], "ext": "jpg", "filename": "17868021987651799.webp"},
            # original missing, archive match by cdn prefix
            {"pk": "PHOTO", "sk": SK[D], "ext": "jpg", "filename": "501648317_1850_4404_n.webp"},
            # no EXIF, no archive match, camera filename
            {"pk": "PHOTO", "sk": SK[E], "ext": "jpg", "filename": "IMG_20260711_095532.jpg"},
            # nothing at all
            {"pk": "PHOTO", "sk": SK[F], "ext": "jpg", "filename": "holiday.jpg"},
        ]

    def _objects(self):
        return {f"originals/{SK[A]}.jpg": exif_jpeg("2024:05:06 07:08:09"),
                f"originals/{SK[B]}.jpg": exif_jpeg(),
                f"originals/{SK[E]}.jpg": exif_jpeg(),
                f"originals/{SK[F]}.jpg": exif_jpeg()}

    def test_precedence_and_counts(self):
        index, _ = backfill.build_ig_index({"a1": IG_POSTS})
        table = FakeTable(self._items())
        stats, _ = stats_of(table, FakeS3(self._objects()), apply=True, ig_index=index, ig_tz="")
        self.assertEqual((stats["exif"], stats["instagram"], stats["filename"], stats["missing"]),
                         (1, 2, 1, 1))
        self.assertEqual(stats["unreadable"], 1)
        self.assertEqual(stats["updated"], 4)
        self.assertEqual(table.item(SK[A])["takenAt"], "2024-05-06T07:08")
        self.assertEqual(table.item(SK[B])["takenAt"], "2026-07-11T13:04")
        self.assertEqual(table.item(SK[D])["takenAt"], "2025-05-25T03:17")
        self.assertEqual(table.item(SK[E])["takenAt"], "2026-07-11T09:55")
        self.assertNotIn("takenAt", table.item(SK[F]))

    def test_report_csv_lists_every_examined_photo(self):
        import csv
        index, _ = backfill.build_ig_index({"a1": IG_POSTS})
        buf = io.StringIO()
        stats_of(FakeTable(self._items()), FakeS3(self._objects()), ig_index=index, ig_tz="",
                 report=csv.writer(buf))
        rows = list(csv.reader(io.StringIO(buf.getvalue())))
        self.assertEqual([r[2] for r in rows], ["exif", "instagram", "instagram", "filename", ""])
        self.assertEqual(rows[1][1:], ["17868021987651799.webp", "instagram", "2026-07-11T13:04", "", "", ""])


class TestMainSources(unittest.TestCase):
    def test_instagram_loaded_by_default_and_report_written(self):
        import json
        import tempfile
        items = [{"pk": "PHOTO", "sk": SK[B], "ext": "jpg", "filename": "17868021987651799.webp"}]
        table = FakeTable(items, archives=[{"pk": "IGARCHIVE", "sk": "a1"}])
        s3 = FakeS3({f"originals/{SK[B]}.jpg": exif_jpeg(),
                     "archives/a1/index.json": json.dumps({"posts": IG_POSTS}).encode()})
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "r.csv")
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                backfill.main(["--table", "t", "--bucket", "bucket-x", "--report", path,
                               "--ig-tz", ""], table=table, s3=s3)
            with open(path) as fh:
                report = fh.read()
        self.assertIn("instagram=1", buf.getvalue())
        self.assertIn("coverage: 1/1 = 100.0%", buf.getvalue())
        self.assertIn("id,filename,source,takenAt", report)
        self.assertIn("instagram,2026-07-11T13:04", report)
        self.assertEqual(table.updates, [])

    def test_bucket_default_comes_from_env_not_placeholder(self):
        self.assertEqual(backfill.ENV_BUCKET, os.environ.get("IMAGE_BUCKET"))
        self.assertNotEqual(backfill.ENV_BUCKET, "unused")


class TestPrecedenceAndZones(unittest.TestCase):
    def test_each_source_beats_the_next(self):
        index = {"17868021987651799": "2026-07-11T13:04", "IMG_20260711_095532": "2026-07-12T00:00"}
        items = [
            # EXIF + archive match + camera name: EXIF wins
            {"pk": "PHOTO", "sk": SK[A], "ext": "jpg", "filename": "17868021987651799.webp"},
            # archive match + camera name, no EXIF: archive wins
            {"pk": "PHOTO", "sk": SK[B], "ext": "jpg", "filename": "IMG_20260711_095532.jpg"},
        ]
        objects = {f"originals/{SK[A]}.jpg": exif_jpeg("2024:05:06 07:08:09"),
                   f"originals/{SK[B]}.jpg": exif_jpeg()}
        table = FakeTable(items)
        stats_of(table, FakeS3(objects), apply=True, ig_index=index, ig_tz="")
        self.assertEqual(table.item(SK[A])["takenAt"], "2024-05-06T07:08")
        self.assertEqual(table.item(SK[B])["takenAt"], "2026-07-12T00:00")

    def test_instagram_dates_converted_from_export_zone(self):
        old = os.environ.get("TZ")
        os.environ["TZ"] = "Europe/Berlin"
        time.tzset()
        try:
            # Pacific 16:30 on Jul 23 (PDT, UTC-7) is 01:30 on Jul 24 in Berlin (CEST, UTC+2).
            self.assertEqual(backfill.to_local("2026-07-23T16:30", "America/Los_Angeles"),
                             "2026-07-24T01:30")
            # Winter: PST UTC-8 vs CET UTC+1, 9 hours.
            self.assertEqual(backfill.to_local("2025-01-10T09:00", "America/Los_Angeles"),
                             "2025-01-10T18:00")
            self.assertEqual(backfill.to_local("2025-01-10T09:00", ""), "2025-01-10T09:00")
            index = {"17868021987651799": "2026-07-23T16:30"}
            items = [{"pk": "PHOTO", "sk": SK[B], "ext": "jpg", "filename": "17868021987651799.webp"}]
            table = FakeTable(items)
            stats_of(table, FakeS3({f"originals/{SK[B]}.jpg": exif_jpeg()}), apply=True,
                     ig_index=index)
            self.assertEqual(table.item(SK[B])["takenAt"], "2026-07-24T01:30")
        finally:
            if old is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = old
            time.tzset()

    def test_epoch_millis_uses_local_zone(self):
        old = os.environ.get("TZ")
        os.environ["TZ"] = "Europe/Berlin"
        time.tzset()
        try:
            # 1786268725406 ms = 2026-08-09 09:45:25 UTC = 11:45 CEST
            self.assertEqual(backfill.taken_from_filename("1786268725406.jpg", now=1797000000.0),
                             "2026-08-09T11:45")
        finally:
            if old is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = old
            time.tzset()

    def test_malformed_index_entries_are_skipped(self):
        index, _ = backfill.build_ig_index({"a1": [None, "x", 3, IG_POSTS[1]], "a2": None})
        self.assertEqual(index["17868021987651799"], "2026-07-11T13:04")

    def test_unknown_ig_tz_is_rejected(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            backfill.main(["--table", "t", "--bucket", "b", "--ig-tz", "Mars/Olympus"],
                          table=FakeTable([]), s3=FakeS3({}))


def gps_jpeg(lat=(46, 30, 0), lon=(7, 57, 36)) -> bytes:
    img = Image.new("RGB", (40, 40), color="white")
    exif = img.getexif()
    gps = exif.get_ifd(0x8825)
    gps.update({1: "N", 2: lat, 3: "E", 4: lon})
    out = io.BytesIO()
    img.save(out, format="JPEG", exif=exif)
    return out.getvalue()


GEO_POSTS = [
    {"mediaId": "17868021987651799", "takenAt": "2026-07-11T13:04", "latitude": 46.5197,
     "longitude": 7.9597, "src": "media/posts/202607/17868021987651799.webp"},
    {"mediaId": "18000000000000001", "takenAt": "2026-07-11T13:04", "latitude": 0, "longitude": 0,
     "src": "media/posts/202607/18000000000000001.webp"},
    {"mediaId": "18000000000000002", "takenAt": "2026-07-11T13:04", "latitude": 1.0, "longitude": 2.0,
     "src": "media/posts/202607/18000000000000002.webp"},
]


class TestGeo(unittest.TestCase):
    def test_build_ig_geo_drops_null_island_and_conflicts(self):
        other = dict(GEO_POSTS[2], latitude=3.0)
        geo, ambiguous = backfill.build_ig_geo({"a1": GEO_POSTS, "a2": [other, None]})
        self.assertEqual(geo["17868021987651799"], (46.5197, 7.9597))
        self.assertNotIn("18000000000000001", geo)  # 0,0 is no location
        self.assertNotIn("18000000000000002", geo)
        self.assertEqual(ambiguous, 1)

    def test_geo_fills_only_photos_without_coordinates(self):
        geo, _ = backfill.build_ig_geo({"a1": GEO_POSTS})
        items = [
            # dated, no geo, archive match by filename
            {"pk": "PHOTO", "sk": SK[A], "ext": "jpg", "takenAt": "2020-01-01T00:00",
             "filename": "17868021987651799.webp"},
            # EXIF GPS beats the archive
            {"pk": "PHOTO", "sk": SK[B], "ext": "jpg", "takenAt": "2020-01-01T00:00",
             "filename": "17868021987651799.webp"},
            # has coordinates: untouched, original not read
            {"pk": "PHOTO", "sk": SK[C], "ext": "jpg", "takenAt": "2020-01-01T00:00",
             "latitude": 1, "longitude": 2, "filename": "17868021987651799.webp"},
            # IG import keyed by igMediaId
            {"pk": "PHOTO", "sk": SK[D], "ext": "jpg", "takenAt": "2020-01-01T00:00",
             "igMediaId": "17868021987651799", "filename": "ig-17868021987651799.jpg"},
            # nothing to go on
            {"pk": "PHOTO", "sk": SK[E], "ext": "jpg", "takenAt": "2020-01-01T00:00", "filename": "x.jpg"},
        ]
        objects = {f"originals/{SK[A]}.jpg": exif_jpeg(), f"originals/{SK[B]}.jpg": gps_jpeg(),
                   f"originals/{SK[D]}.jpg": exif_jpeg(), f"originals/{SK[E]}.jpg": exif_jpeg()}
        table, s3 = FakeTable(items), FakeS3(objects)
        stats, _ = stats_of(table, s3, apply=True, ig_geo=geo)
        self.assertEqual((stats["geo_exif"], stats["geo_instagram"], stats["geo_missing"],
                          stats["updated"]), (1, 2, 1, 3))
        self.assertEqual(table.item(SK[A])["latitude"], backfill.Decimal("46.5197"))
        self.assertEqual(table.item(SK[B])["latitude"], backfill.Decimal("46.5"))
        self.assertEqual(table.item(SK[B])["longitude"], backfill.Decimal("7.96"))
        self.assertEqual(table.item(SK[C])["latitude"], 1)
        self.assertEqual(table.item(SK[D])["longitude"], backfill.Decimal("7.9597"))
        self.assertNotIn("latitude", table.item(SK[E]))
        self.assertNotIn(f"originals/{SK[C]}.jpg", s3.keys)
        self.assertTrue(all(i["takenAt"] == "2020-01-01T00:00" for i in table.order))

    def test_geo_off_by_default(self):
        geo_items = [{"pk": "PHOTO", "sk": SK[A], "ext": "jpg", "takenAt": "2020-01-01T00:00",
                      "filename": "17868021987651799.webp"}]
        table, s3 = FakeTable(geo_items), FakeS3({})
        stats, _ = stats_of(table, s3, apply=True)
        self.assertEqual((stats["already"], stats["updated"], s3.keys), (1, 0, []))

    def test_geo_flag_in_main(self):
        import json
        items = [{"pk": "PHOTO", "sk": SK[A], "ext": "jpg", "takenAt": "2020-01-01T00:00",
                  "filename": "17868021987651799.webp"}]
        table = FakeTable(items, archives=[{"pk": "IGARCHIVE", "sk": "a1"}])
        s3 = FakeS3({f"originals/{SK[A]}.jpg": exif_jpeg(),
                     "archives/a1/index.json": json.dumps({"posts": GEO_POSTS}).encode()})
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            backfill.main(["--table", "t", "--bucket", "bucket-x", "--geo", "--apply"], table=table, s3=s3)
        self.assertIn("geo_instagram=1", buf.getvalue())
        self.assertIn("geo filled: 1, still without: 0", buf.getvalue())
        self.assertEqual(table.item(SK[A])["latitude"], backfill.Decimal("46.5197"))

    def test_geo_write_lost_to_concurrent_writer_keeps_theirs(self):
        geo, _ = backfill.build_ig_geo({"a1": GEO_POSTS})
        items = [{"pk": "PHOTO", "sk": SK[A], "ext": "jpg", "takenAt": "2020-01-01T00:00",
                  "filename": "17868021987651799.webp"}]
        table = FakeTable(items)
        real_query = table.query

        def query(**kw):  # another writer sets coordinates right after the scan read the item
            resp = real_query(**kw)
            table.item(SK[A])["latitude"] = 9
            return resp
        table.query = query
        stats, _ = stats_of(table, FakeS3({f"originals/{SK[A]}.jpg": exif_jpeg()}), apply=True, ig_geo=geo)
        self.assertEqual((stats["updated"], stats["errors"], table.item(SK[A])["latitude"]), (0, 0, 9))
        self.assertEqual(stats["geo_instagram"], 0)  # not reported as filled


class TestIgFix(unittest.TestCase):
    MID = "17868021987651799"

    def _item(self, sk, taken, **kw):
        return dict({"pk": "PHOTO", "sk": sk, "ext": "jpg", "takenAt": taken, "source": "instagram",
                     "igMediaId": self.MID, "filename": f"ig-{self.MID}.jpg"}, **kw)

    def setUp(self):
        self.old_tz = os.environ.get("TZ")
        os.environ["TZ"] = "Europe/Berlin"
        time.tzset()

    def tearDown(self):
        if self.old_tz is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = self.old_tz
        time.tzset()

    def test_pacific_import_converted_once(self):
        index = {self.MID: "2026-07-23T16:30"}
        items = [self._item(SK[A], "2026-07-23T16:30"),                      # Pacific: fix
                 self._item(SK[B], "2026-07-24T01:30"),                      # already local
                 self._item(SK[C], "2026-07-23T16:30", source=None),         # not an import
                 self._item(SK[D], "2026-07-23T16:30", igMediaId="999999999999999")]  # no post
        table, s3 = FakeTable(items), FakeS3({})
        stats, _ = stats_of(table, s3, apply=True, ig_index=index)
        self.assertEqual((stats["igfix"], stats["already"], stats["updated"]), (1, 3, 1))
        self.assertEqual(table.item(SK[A])["takenAt"], "2026-07-24T01:30")
        self.assertEqual([i["takenAt"] for i in table.order[1:]],
                         ["2026-07-24T01:30", "2026-07-23T16:30", "2026-07-23T16:30"])
        self.assertEqual(s3.keys, [])  # no original read for a date fix
        # Rerun: the converted value no longer equals the export value.
        stats, _ = stats_of(table, s3, apply=True, ig_index=index)
        self.assertEqual((stats["igfix"], stats["updated"]), (0, 0))

    def test_no_fix_when_tz_disabled_or_dry_run(self):
        index = {self.MID: "2026-07-23T16:30"}
        table = FakeTable([self._item(SK[A], "2026-07-23T16:30")])
        stats, _ = stats_of(table, FakeS3({}), apply=True, ig_index=index, ig_tz="")
        self.assertEqual((stats["igfix"], stats["already"]), (0, 1))
        stats, _ = stats_of(table, FakeS3({}), ig_index=index)
        self.assertEqual((stats["igfix"], stats["updated"], table.updates), (1, 0, []))

    def test_fix_lost_to_concurrent_edit(self):
        index = {self.MID: "2026-07-23T16:30"}
        table = FakeTable([self._item(SK[A], "2026-07-23T16:30")],
                          late_writes={SK[A]: "2026-01-01T00:00"})
        stats, _ = stats_of(table, FakeS3({}), apply=True, ig_index=index)
        self.assertEqual((stats["updated"], stats["errors"], stats["igfix"]), (0, 0, 0))
        self.assertEqual(table.item(SK[A])["takenAt"], "2026-01-01T00:00")


if __name__ == "__main__":
    unittest.main()
