"""Tests for scripts/link-ig-media.py with a fake table and fake S3.
Run: python3 tests/test_link_ig_media.py

Lives in tests/, not in lambda/, so it stays out of the deploy zip.
"""

from __future__ import annotations

import contextlib
import csv
import importlib.util
import io
import json
import os
import unittest
from unittest import mock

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

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location(
    "link_ig_media", os.path.join(REPO_ROOT, "scripts", "link-ig-media.py")
)
link = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(link)
backfill = link.backfill

NOW = 1_700_000_000
MID_A = "18414495061102234"   # filename key: the media id, the cdn name, the cdn prefix
MID_B = "17868021987651799"
MID_C = "17900000000000003"
MID_X = "17900000000000004"   # shares the cdn prefix of MID_A (ambiguous prefix)
POST_A = {"mediaId": MID_A, "src": "media/posts/202505/501648317_1850_4404_n_18414495061102234.webp",
          "takenAt": "2025-05-25T03:17", "latitude": 46.5, "longitude": 7.1}
POST_B = {"mediaId": MID_B, "src": "media/posts/202607/17868021987651799.jpg", "takenAt": "2026-07-11T13:04"}
POST_C = {"mediaId": MID_C, "src": "media/posts/202601/other_17900000000000003.jpg", "takenAt": "2026-01-01T10:00"}
POST_X = {"mediaId": MID_X, "src": "media/posts/202505/501648317_1850_4404_n_17900000000000004.jpg",
          "takenAt": "2025-05-26T03:17"}
POSTS = {"a1": [POST_A, POST_B, POST_C]}


def photo(sk, filename, **kw):
    return dict({"pk": "PHOTO", "sk": sk, "ext": "jpg", "filename": filename,
                 "takenAt": "2020-01-01T00:00", "createdAt": 5}, **kw)


def ledger_row(mid, state="imported", photo_id="p0", archive="a1"):
    return {"pk": "IGMEDIA", "sk": mid, "state": state, "photoId": photo_id, "archiveId": archive,
            "updatedAt": 1}


SK = {k: k * 64 for k in "abcdefgz"}


class FakeTable:
    """Paginated query; put_item and update_item enforce the script's write conditions.

    late_ledger is inserted into IGMEDIA right after the scan read it (a concurrent importer).
    """

    def __init__(self, photos, ledger=(), page_size=2, late_ledger=None, fail_update_for=()):
        self.photos = [dict(p) for p in photos]
        self.ledger = {r["sk"]: dict(r) for r in ledger}
        self.page_size = page_size
        self.late_ledger = late_ledger
        self.fail_update_for = set(fail_update_for)
        self.puts, self.updates = [], []

    def query(self, KeyConditionExpression=None, ExclusiveStartKey=None, **_):
        pk = KeyConditionExpression.get_expression()["values"][1]
        if pk == "IGMEDIA":
            items = [dict(r) for r in self.ledger.values()]
            if self.late_ledger:
                self.ledger[self.late_ledger["sk"]] = dict(self.late_ledger)
                self.late_ledger = None
            return {"Items": items}
        assert pk == "PHOTO", pk
        start = 0
        if ExclusiveStartKey:
            start = [p["sk"] for p in self.photos].index(ExclusiveStartKey["sk"]) + 1
        page = self.photos[start:start + self.page_size]
        resp = {"Items": [dict(p) for p in page]}
        if start + self.page_size < len(self.photos) and page:
            resp["LastEvaluatedKey"] = {"pk": "PHOTO", "sk": page[-1]["sk"]}
        return resp

    def put_item(self, Item, ConditionExpression):
        assert Item["pk"] == "IGMEDIA" and ConditionExpression == "attribute_not_exists(sk)"
        self.puts.append(dict(Item))
        if Item["sk"] in self.ledger:
            raise _conditional_failed()
        self.ledger[Item["sk"]] = dict(Item)

    def update_item(self, Key, UpdateExpression, ConditionExpression, ExpressionAttributeValues):
        assert Key["pk"] == "PHOTO"
        sk, v = Key["sk"], ExpressionAttributeValues
        self.updates.append((sk, dict(v)))
        if sk in self.fail_update_for:
            raise RuntimeError("ProvisionedThroughputExceededException")
        assert (UpdateExpression, ConditionExpression) == (
            "SET igMediaId = :m", "attribute_not_exists(igMediaId)"), (UpdateExpression, ConditionExpression)
        item = self.photo(sk)
        if "igMediaId" in item:
            raise _conditional_failed()
        item["igMediaId"] = v[":m"]

    def photo(self, sk):
        return next(p for p in self.photos if p["sk"] == sk)


def _conditional_failed():
    return ClientError({"Error": {"Code": "ConditionalCheckFailedException",
                                  "Message": "The conditional request failed"}}, "PutItem")


class FakeS3:
    def __init__(self, objects):
        self.objects = objects

    def get_object(self, Bucket, Key):
        if Key not in self.objects:
            raise RuntimeError(f"NoSuchKey: {Key}")
        return {"Body": io.BytesIO(self.objects[Key])}


def run_quiet(table, posts=POSTS, **kw):
    lines = []
    stats = link.run(table, posts, now=lambda: NOW, log=lines.append, **kw)
    return stats, lines


class TestIndex(unittest.TestCase):
    def test_keys_map_to_the_post_media_id(self):
        index, ambiguous = link.build_link_index(POSTS)
        self.assertEqual(ambiguous, set())
        self.assertEqual(index[MID_A], (MID_A, "a1"))
        self.assertEqual(index["501648317_1850_4404_n_18414495061102234"], (MID_A, "a1"))
        self.assertEqual(index["501648317_1850_4404_n"], (MID_A, "a1"))
        self.assertEqual(index[MID_B], (MID_B, "a1"))

    def test_shared_prefix_is_ambiguous_not_linked(self):
        index, ambiguous = link.build_link_index({"a1": [POST_A, POST_X]})
        self.assertIn("501648317_1850_4404_n", ambiguous)
        self.assertNotIn("501648317_1850_4404_n", index)
        self.assertEqual(index[MID_A], (MID_A, "a1"))

    def test_same_post_in_two_archives_is_one_post(self):
        index, ambiguous = link.build_link_index({"a2": [POST_B], "a1": [POST_B]})
        self.assertEqual(ambiguous, set())
        self.assertEqual(index[MID_B], (MID_B, "a1"))  # first in sorted order

    def test_posts_without_a_valid_media_id_are_ignored(self):
        bad = {"mediaId": "", "src": "media/posts/x/17868021987651799.jpg", "takenAt": "2026-07-11T13:04"}
        short = {"mediaId": "12345", "src": "media/posts/x/12345.jpg", "takenAt": "2026-07-11T13:04"}
        index, _ = link.build_link_index({"a1": [bad, short]})
        self.assertEqual(index, {})


class TestDecide(unittest.TestCase):
    def setUp(self):
        self.index, self.ambiguous = link.build_link_index(POSTS)

    def _decide(self, item, ledger=(), claimed=None):
        return link.decide(item, self.index, self.ambiguous, {r["sk"]: r for r in ledger}, claimed or {})

    def test_outcomes(self):
        self.assertEqual(self._decide(photo(SK["a"], f"{MID_A}.jpg")), ("linked", MID_A, "a1"))
        self.assertEqual(self._decide(photo(SK["a"], "501648317_1850_4404_n.webp")), ("linked", MID_A, "a1"))
        self.assertEqual(self._decide(photo(SK["a"], f"{MID_A}.jpg", igMediaId=MID_A)), ("already", "", ""))
        self.assertEqual(self._decide(photo(SK["a"], "IMG_0001.jpg")), ("unmatched", "", ""))
        self.assertEqual(self._decide(photo(SK["a"], "")), ("unmatched", "", ""))
        ambiguous = link.build_link_index({"a1": [POST_A, POST_X]})
        self.assertEqual(link.decide(photo(SK["a"], "501648317_1850_4404_n.webp"), *ambiguous,
                                     {}, {}), ("ambiguous", "", ""))

    def test_empty_media_id_attribute_counts_as_already_linked(self):
        self.assertEqual(self._decide(photo(SK["a"], f"{MID_A}.jpg", igMediaId="")), ("already", "", ""))

    def test_ledger_row_for_another_photo_is_never_overwritten(self):
        row = ledger_row(MID_A, photo_id=SK["z"])
        self.assertEqual(self._decide(photo(SK["a"], f"{MID_A}.jpg"), ledger=[row]),
                         ("claimed_ledger", MID_A, "a1"))

    def test_skipped_ledger_row_is_not_overwritten(self):
        row = ledger_row(MID_A, state="skipped", photo_id=None)
        self.assertEqual(self._decide(photo(SK["a"], f"{MID_A}.jpg"), ledger=[row])[0], "claimed_ledger")

    def test_ledger_row_pointing_at_this_photo_is_resumed(self):
        row = ledger_row(MID_A, photo_id=SK["a"])
        self.assertEqual(self._decide(photo(SK["a"], f"{MID_A}.jpg"), ledger=[row])[0], "resumed")

    def test_media_id_claimed_by_another_photo(self):
        self.assertEqual(self._decide(photo(SK["a"], f"{MID_A}.jpg"), claimed={MID_A: SK["z"]})[0],
                         "claimed_photo")
        self.assertEqual(self._decide(photo(SK["a"], f"{MID_A}.jpg"), claimed={MID_A: SK["a"]})[0], "linked")


class TestRun(unittest.TestCase):
    def _table(self, **kw):
        photos = [photo(SK["a"], f"{MID_A}.webp"), photo(SK["b"], f"{MID_B}.jpg"),
                  photo(SK["c"], "IMG_9.jpg"), photo(SK["d"], f"{MID_B}.jpg"),
                  photo(SK["e"], f"{MID_C}.jpg", igMediaId="17999999999999999")]
        return FakeTable(photos, **kw)

    def test_dry_run_writes_nothing(self):
        table = self._table()
        stats, _ = run_quiet(table)
        self.assertEqual((stats["linked"], stats["claimed_photo"], stats["unmatched"], stats["already"]),
                         (2, 1, 1, 1))
        self.assertEqual((table.puts, table.updates), ([], []))
        self.assertEqual(table.photo(SK["a"]).get("igMediaId"), None)

    def test_apply_links_photo_and_writes_ledger(self):
        table = self._table()
        stats, _ = run_quiet(table, apply=True)
        self.assertEqual((stats["linked"], stats["lost"], stats["error"]), (2, 0, 0))
        a = table.photo(SK["a"])
        self.assertEqual(a["igMediaId"], MID_A)
        self.assertEqual(table.ledger[MID_A], {"pk": "IGMEDIA", "sk": MID_A, "state": "imported",
                                               "photoId": SK["a"], "archiveId": "a1", "updatedAt": NOW})
        # Only the link is written: source, filename, takenAt and coordinates stay as they were.
        self.assertEqual(a["filename"], f"{MID_A}.webp")
        self.assertNotIn("source", a)
        self.assertEqual(a["takenAt"], "2020-01-01T00:00")
        self.assertNotIn("latitude", a)

    def test_second_photo_for_the_same_post_is_claimed(self):
        table = self._table()
        stats, _ = run_quiet(table, apply=True)
        self.assertEqual(table.photo(SK["b"])["igMediaId"], MID_B)
        self.assertNotIn("igMediaId", table.photo(SK["d"]))
        self.assertEqual(table.ledger[MID_B]["photoId"], SK["b"])
        self.assertEqual(stats["claimed_photo"], 1)

    def test_resume_sets_only_the_photo_link(self):
        table = FakeTable([photo(SK["a"], f"{MID_A}.jpg")],
                          ledger=[ledger_row(MID_A, photo_id=SK["a"])])
        stats, _ = run_quiet(table, apply=True)
        self.assertEqual((stats["resumed"], stats["linked"], table.puts), (1, 0, []))
        self.assertEqual(table.photo(SK["a"])["igMediaId"], MID_A)
        self.assertEqual(table.ledger[MID_A]["updatedAt"], 1)

    def test_ledger_created_by_a_concurrent_importer_wins(self):
        table = FakeTable([photo(SK["a"], f"{MID_A}.jpg")],
                          late_ledger=ledger_row(MID_A, photo_id=SK["z"]))
        stats, _ = run_quiet(table, apply=True)
        self.assertEqual((stats["lost"], stats["linked"]), (1, 0))
        self.assertEqual(table.ledger[MID_A]["photoId"], SK["z"])
        self.assertNotIn("igMediaId", table.photo(SK["a"]))

    def test_failed_photo_write_is_counted_and_run_continues(self):
        table = self._table(fail_update_for=[SK["a"]])
        stats, lines = run_quiet(table, apply=True)
        self.assertEqual((stats["error"], stats["linked"]), (1, 1))
        self.assertTrue(any("link failed" in line for line in lines))
        self.assertEqual(table.photo(SK["b"])["igMediaId"], MID_B)

    def test_failed_link_then_rerun_resumes(self):
        table = FakeTable([photo(SK["a"], f"{MID_A}.jpg")], fail_update_for=[SK["a"]])
        stats, _ = run_quiet(table, apply=True)
        self.assertEqual((stats["error"], table.ledger[MID_A]["photoId"]), (1, SK["a"]))
        table.fail_update_for.clear()
        stats, _ = run_quiet(table, apply=True)
        self.assertEqual((stats["resumed"], stats["linked"], len(table.puts)), (1, 0, 1))
        self.assertEqual(table.photo(SK["a"])["igMediaId"], MID_A)

    def test_claimed_ledger_is_counted_through_run(self):
        table = FakeTable([photo(SK["a"], f"{MID_A}.jpg")],
                          ledger=[ledger_row(MID_A, photo_id=SK["z"])])
        stats, _ = run_quiet(table, apply=True)
        self.assertEqual((stats["claimed_ledger"], stats["linked"], table.updates), (1, 0, []))

    def test_pagination_scans_every_photo(self):
        table = self._table(page_size=1)
        stats, _ = run_quiet(table)
        self.assertEqual(stats["scanned"], 5)

    def test_ambiguous_and_unmatched_are_counted(self):
        table = FakeTable([photo(SK["a"], "501648317_1850_4404_n.webp"), photo(SK["b"], "nothing.jpg")])
        stats, _ = run_quiet(table, posts={"a1": [POST_A, POST_X]}, apply=True)
        self.assertEqual((stats["ambiguous"], stats["unmatched"], stats["linked"]), (1, 1, 0))
        self.assertEqual(table.puts, [])


class TestMain(unittest.TestCase):
    def _objects(self):
        return {"archives/a1/index.json": json.dumps({"posts": POSTS["a1"]}).encode()}

    def _run(self, argv, table, s3=None):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = link.main(argv, table=table, s3=s3 or FakeS3(self._objects()))
        return code, buf.getvalue()

    def _table(self):
        return FakeTable([photo(SK["a"], f"{MID_A}.jpg"), photo(SK["b"], "IMG_1.jpg")],
                         ledger=[], page_size=10)

    def _archives(self, table):
        # IGARCHIVE items are read through the backfill loader; serve them from the fake.
        original = table.query

        def query(KeyConditionExpression=None, **kw):
            if KeyConditionExpression.get_expression()["values"][1] == "IGARCHIVE":
                return {"Items": [{"pk": "IGARCHIVE", "sk": "a1"}]}
            return original(KeyConditionExpression=KeyConditionExpression, **kw)
        table.query = query
        return table

    def test_default_is_dry_run(self):
        table = self._archives(self._table())
        code, out = self._run(["--table", "t", "--bucket", "bucket-x"], table)
        self.assertEqual(code, 0)
        self.assertIn("mode: dry run (no writes)", out)
        self.assertIn("linked=1", out)
        self.assertEqual((table.puts, table.updates), ([], []))

    def test_apply_writes(self):
        table = self._archives(self._table())
        code, out = self._run(["--table", "t", "--bucket", "bucket-x", "--apply"], table)
        self.assertEqual(code, 0)
        self.assertIn("mode: apply", out)
        self.assertEqual(table.photo(SK["a"])["igMediaId"], MID_A)

    def test_report_csv_lists_every_photo(self):
        import tempfile
        table = self._archives(self._table())
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "link.csv")
            self._run(["--table", "t", "--bucket", "bucket-x", "--report", path], table)
            with open(path, newline="") as fh:
                rows = list(csv.reader(fh))
        self.assertEqual(rows[0], ["id", "filename", "outcome", "mediaId", "archiveId"])
        self.assertEqual(sorted(r[2] for r in rows[1:]), ["linked", "unmatched"])

    def _two_archives(self, table):
        # a2 is listed in IGARCHIVE but its index.json is missing (a throttle or a failed upload).
        original = table.query

        def query(KeyConditionExpression=None, **kw):
            if KeyConditionExpression.get_expression()["values"][1] == "IGARCHIVE":
                return {"Items": [{"pk": "IGARCHIVE", "sk": "a1"}, {"pk": "IGARCHIVE", "sk": "a2"}]}
            return original(KeyConditionExpression=KeyConditionExpression, **kw)
        table.query = query
        return table

    def test_apply_refuses_when_an_archive_index_is_missing(self):
        table = self._two_archives(self._table())
        err = io.StringIO()
        with self.assertRaises(SystemExit) as ctx, contextlib.redirect_stderr(err):
            self._run(["--table", "t", "--bucket", "bucket-x", "--apply"], table)
        self.assertNotEqual(ctx.exception.code, 0)
        self.assertIn("a2", err.getvalue())
        self.assertEqual((table.puts, table.updates), ([], []))

    def test_dry_run_still_reports_when_an_archive_index_is_missing(self):
        table = self._two_archives(self._table())
        code, out = self._run(["--table", "t", "--bucket", "bucket-x"], table)
        self.assertEqual(code, 0)
        self.assertIn("warning: 1 archive index(es) could not be read (a2)", out)
        self.assertIn("linked=1", out)
        self.assertEqual((table.puts, table.updates), ([], []))

    def test_report_escapes_formula_like_filenames(self):
        import tempfile
        table = self._archives(FakeTable([photo(SK["a"], f"=HYPERLINK(1).jpg"),
                                          photo(SK["b"], "IMG_1.jpg")], page_size=10))
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "link.csv")
            self._run(["--table", "t", "--bucket", "bucket-x", "--report", path], table)
            with open(path, newline="") as fh:
                rows = list(csv.reader(fh))
        self.assertEqual(rows[1][1], "'=HYPERLINK(1).jpg")
        self.assertEqual(rows[2][1], "IMG_1.jpg")

    def test_bucket_and_table_are_required(self):
        with mock.patch.object(link, "ENV_BUCKET", ""), mock.patch.object(link, "ENV_TABLE", ""):
            for argv, missing in ((["--table", "t"], "--bucket"), (["--bucket", "b"], "--table")):
                err = io.StringIO()
                with self.assertRaises(SystemExit), contextlib.redirect_stderr(err):
                    link.main(argv, table=None, s3=FakeS3({}))
                self.assertIn(missing, err.getvalue())


if __name__ == "__main__":
    unittest.main()
