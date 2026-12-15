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

    def __init__(self, items, page_size=2, fail_update_for=(), late_writes=None):
        self.order = [dict(i) for i in items]
        self.page_size = page_size
        self.fail_update_for = set(fail_update_for)
        self.late_writes = dict(late_writes or {})
        self.query_calls = 0
        self.updates = []

    def query(self, KeyConditionExpression=None, ExclusiveStartKey=None, **_):
        assert KeyConditionExpression is not None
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
        assert UpdateExpression == "SET takenAt = :t", UpdateExpression
        assert ConditionExpression == "attribute_not_exists(takenAt) OR takenAt = :empty"
        sk = Key["sk"]
        self.updates.append((sk, dict(ExpressionAttributeValues)))
        if sk in self.fail_update_for:
            raise RuntimeError("ProvisionedThroughputExceededException")
        item = next(i for i in self.order if i["sk"] == sk)
        if item.get("takenAt", "") == "" or "takenAt" not in item:
            item["takenAt"] = ExpressionAttributeValues[":t"]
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
        self.assertEqual(stats, {"scanned": 7, "already": 1, "found": 2, "missing_exif": 1,
                                 "errors": 3, "updated": 0})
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
        self.assertEqual(stats["errors"], 3)
        self.assertEqual(stats["updated"], 1)  # only G; A was already set by the other writer
        self.assertEqual(stats["already"], 2)  # C from the fixture, plus A from the race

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
        self.assertEqual(stats["errors"], 4)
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
        code, out = self._run(["--table", "t", "--bucket", "bucket-x"], table, FakeS3(objects))
        self.assertEqual(code, 0)
        self.assertEqual(table.updates, [])
        for needle in ("dry run", "scanned=7", "already=1", "found=2", "missing_exif=1", "errors=3"):
            self.assertIn(needle, out)

    def test_apply_flag_writes(self):
        items, objects = fixture()
        table = FakeTable(items)
        code, out = self._run(["--table", "t", "--bucket", "bucket-x", "--apply", "--limit", "7"],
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


if __name__ == "__main__":
    unittest.main()
