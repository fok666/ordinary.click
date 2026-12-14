"""Instagram archive route checks for the gallery API. Run: python3 tests/test_api_ig_routes.py

boto3 is mocked; the archive store and catalog ports are replaced with in-memory fakes.
Every fixture is synthetic.
"""

import json
import logging
import os
import sys
import unittest
from unittest.mock import MagicMock

for _mod in ("boto3", "boto3.dynamodb", "boto3.dynamodb.conditions", "botocore", "botocore.config"):
    sys.modules.setdefault(_mod, MagicMock())

os.environ.setdefault("IMAGE_BUCKET", "test-bucket")
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "lambda", "api"))
sys.path.insert(0, os.path.join(REPO_ROOT, "tests"))

import handler  # noqa: E402
import ig_archive  # noqa: E402
from test_ig_archive import HTML, SNIPPET, FakeStore, make_zip, page  # noqa: E402

CLAIMS = {"email": "you@example.com"}
GIB5 = 5368709120
MEDIA = "media/posts/202505/a_b_c_n_17900000000000001.webp"


class FakeCatalog:
    """In-memory catalog port with the DynamoDB semantics the handler relies on."""

    def __init__(self):
        self.archives = {}
        self.zips = {}  # archiveId -> {zipId: item}
        self.media = {"17900000000000001": {"state": "imported", "photoId": "f" * 64}}
        self.photos = {"f" * 64: {"ready": True}}
        self.on_put_zip = None

    def get_archive(self, aid):
        item = self.archives.get(aid)
        return dict(item) if item else None

    def save_archive(self, item):
        if item["id"] not in self.archives:
            return False
        self.archives[item["id"]].update(item)
        return True

    def list_archives(self):
        return [dict(a) for a in self.archives.values()]

    def create_archive(self, item):
        self.archives[item["id"]] = dict(item)

    def delete_archive_items(self, aid):
        self.zips.pop(aid, None)
        self.archives.pop(aid, None)

    def put_zip(self, aid, item):
        hook, self.on_put_zip = self.on_put_zip, None
        if hook:
            hook()
        zips = self.zips.setdefault(aid, {})
        if item["zipId"] in zips:
            return False
        zips[item["zipId"]] = dict(item)
        return True

    def list_zips(self, aid):
        return [dict(z) for z in self.zips.get(aid, {}).values()]


def call(method, path, body=None, claims=CLAIMS):
    resp = handler._route(method, path, {} if body is None else body, claims)
    return resp["statusCode"], json.loads(resp["body"]) if resp["body"] else None, resp


class Base(unittest.TestCase):
    def setUp(self):
        self.store, self.catalog = FakeStore(), FakeCatalog()
        self._orig = handler._ig_store, handler._ig_catalog
        handler._ig_store, handler._ig_catalog = self.store, self.catalog
        handler._s3.reset_mock()
        handler._s3.generate_presigned_post.return_value = {"url": "https://s3.example/b", "fields": {"key": "k"}}

    def tearDown(self):
        handler._ig_store, handler._ig_catalog = self._orig

    def create(self, name="Trip 2025"):
        status, body, _ = call("POST", "/api/admin/archives", {"name": name})
        self.assertEqual(status, 201, body)
        return body["id"]

    def upload(self, aid, data, name="export.zip"):
        """Presign, 'upload' into the fake store, complete. Returns zipId."""
        status, body, _ = call("POST", f"/api/admin/archives/{aid}/zips", {"name": name, "size": len(data)})
        self.assertEqual(status, 200, body)
        self.store.objects[body["key"]] = data
        status, out, _ = call("POST", f"/api/admin/archives/{aid}/zips/{body['zipId']}/complete",
                              {"name": name, "size": len(data)})
        self.assertEqual(status, 200, out)
        return body["zipId"]


class AuthTest(Base):
    def test_every_archive_route_needs_claims(self):
        aid, zid = "a" * 32, "b" * 32
        for method, path in [
            ("GET", "/api/admin/archives"),
            ("POST", "/api/admin/archives"),
            ("POST", f"/api/admin/archives/{aid}/zips"),
            ("POST", f"/api/admin/archives/{aid}/zips/{zid}/complete"),
            ("POST", f"/api/admin/archives/{aid}/index"),
            ("DELETE", f"/api/admin/archives/{aid}"),
            ("POST", f"/admin/archives/{aid}/index"),
        ]:
            with self.subTest(method=method, path=path):
                status, body, _ = call(method, path, {"name": "x"}, claims=None)
                self.assertEqual((status, body), (401, {"error": "unauthorized"}))
        self.assertEqual(self.catalog.archives, {})


class ArchiveCrudTest(Base):
    def test_create_trims_and_lists(self):
        status, body, resp = call("POST", "/api/admin/archives", {"name": "  Trip 2025  "})
        self.assertEqual(status, 201)
        self.assertRegex(body["id"], r"^[0-9a-f]{32}$")
        self.assertEqual(body["name"], "Trip 2025")
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        status, body2, resp = call("GET", "/api/admin/archives")
        self.assertEqual(status, 200)
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        self.assertEqual(body2, {"archives": [{"id": body["id"], "name": "Trip 2025", "zipCount": 0,
                                               "postCount": None, "indexedAt": None}]})

    def test_create_name_validation(self):
        for name in ["", "   ", "x" * 121, None, 5, ["a"]]:
            with self.subTest(name=name):
                status, body, _ = call("POST", "/api/admin/archives", {"name": name})
                self.assertEqual(status, 400)
                self.assertIn("error", body)
        self.assertEqual(call("POST", "/api/admin/archives", {"name": "x" * 120})[0], 201)

    def test_non_object_body_is_400(self):
        for body in (["name"], "name", 3):
            with self.subTest(body=body):
                self.assertEqual(call("POST", "/api/admin/archives", body)[0], 400)
        self.assertEqual(self.catalog.archives, {})

    def test_list_counts_zips_and_newest_first(self):
        old = self.create("Old")
        self.catalog.archives[old]["createdAt"] = 1
        new = self.create("New")
        self.upload(new, make_zip([(HTML, page(SNIPPET))]))
        self.catalog.archives[new].update(postCount=3, indexedAt=99)
        archives = call("GET", "/api/admin/archives")[1]["archives"]
        self.assertEqual([(a["id"], a["zipCount"], a["postCount"], a["indexedAt"]) for a in archives],
                         [(new, 1, 3, 99), (old, 0, None, None)])

    def test_invalid_archive_id_is_400(self):
        for bad in ["A" * 32, "a" * 31, "a" * 33, "g" * 32, "..", "a" * 32 + "%0a"]:
            for method, suffix in [("POST", "/zips"), ("POST", "/index"), ("DELETE", ""),
                                   ("POST", "/zips/" + "b" * 32 + "/complete")]:
                with self.subTest(bad=bad, suffix=suffix):
                    status, body, _ = call(method, f"/api/admin/archives/{bad}{suffix}",
                                           {"name": "a.zip", "size": 1, "confirm": "x"})
                    self.assertEqual(status, 400, body)

    def test_unknown_archive_is_404(self):
        aid = "c" * 32
        for method, suffix, body in [("POST", "/zips", {"name": "a.zip", "size": 1}),
                                     ("POST", "/index", {}),
                                     ("DELETE", "", {"confirm": "x"}),
                                     ("POST", "/zips/" + "b" * 32 + "/complete", {"name": "a.zip", "size": 1})]:
            with self.subTest(suffix=suffix):
                self.assertEqual(call(method, f"/api/admin/archives/{aid}{suffix}", body)[0], 404)

    def test_delete_needs_exact_name_and_keeps_photos_and_ledger(self):
        aid = self.create("Trip 2025")
        other = self.create("Other")
        zid = self.upload(aid, make_zip([(HTML, page(SNIPPET))]))
        self.store.objects[f"archives/{aid}/index.json"] = b"{}"
        self.store.objects[f"archives/{aid}/{'e' * 32}.zip"] = b"orphan from a failed upload"
        self.store.objects[f"archives/{other}/index.json"] = b"{}"
        self.store.objects["originals/" + "f" * 64 + ".jpg"] = b"img"
        before = dict(self.store.objects)
        for confirm in ["trip 2025", "Trip 2025 ", "", None, 1]:
            with self.subTest(confirm=confirm):
                status, body, _ = call("DELETE", f"/api/admin/archives/{aid}", {"confirm": confirm})
                self.assertEqual(status, 400, body)
        self.assertEqual(call("DELETE", f"/api/admin/archives/{aid}", {})[0], 400)
        self.assertEqual(self.store.objects, before)
        self.assertIn(aid, self.catalog.archives)
        self.assertIn(zid, self.catalog.zips[aid])

        status, body, _ = call("DELETE", f"/api/admin/archives/{aid}", {"confirm": "Trip 2025"})
        self.assertEqual((status, body), (200, {"deleted": aid}))
        self.assertEqual(sorted(self.store.objects),
                         sorted([f"archives/{other}/index.json", "originals/" + "f" * 64 + ".jpg"]))
        self.assertNotIn(aid, self.catalog.archives)
        self.assertNotIn(aid, self.catalog.zips)
        self.assertIn(other, self.catalog.archives)
        self.assertEqual(self.catalog.media, {"17900000000000001": {"state": "imported", "photoId": "f" * 64}})
        self.assertEqual(self.catalog.photos, {"f" * 64: {"ready": True}})


class ZipPresignTest(Base):
    def test_presign_exact_size_and_seven_days(self):
        aid = self.create()
        status, body, resp = call("POST", f"/api/admin/archives/{aid}/zips", {"name": "ig_2025-part1.zip", "size": 1234})
        self.assertEqual(status, 200, body)
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        self.assertRegex(body["zipId"], r"^[0-9a-f]{32}$")
        self.assertEqual(body["key"], f"archives/{aid}/{body['zipId']}.zip")
        self.assertEqual((body["url"], body["fields"]), ("https://s3.example/b", {"key": "k"}))
        kw = handler._s3.generate_presigned_post.call_args.kwargs
        self.assertEqual(kw["Key"], body["key"])
        self.assertEqual(kw["Bucket"], handler.BUCKET)
        self.assertIn(["content-length-range", 1234, 1234], kw["Conditions"])
        self.assertEqual(kw["ExpiresIn"], 604800)
        self.assertEqual(self.catalog.zips, {}, "presign records nothing")

    def test_zip_name_and_size_validation(self):
        aid = self.create()
        bad = [{"name": "a.zip", "size": 0}, {"name": "a.zip", "size": GIB5 + 1},
               {"name": "a.zip", "size": 1.0}, {"name": "a.zip", "size": 1.5}, {"name": "a.zip", "size": True},
               {"name": "a.zip", "size": "10"}, {"name": "a.zip"}, {"size": 10},
               {"name": "a.tar", "size": 10}, {"name": "../a.zip", "size": 10}, {"name": "a b.zip", "size": 10},
               {"name": ".zip", "size": 10}, {"name": "a.zip\n", "size": 10}, {"name": "x" * 121 + ".zip", "size": 10},
               {"name": 5, "size": 10}]
        for body in bad:
            with self.subTest(body=body):
                self.assertEqual(call("POST", f"/api/admin/archives/{aid}/zips", body)[0], 400)
                self.assertEqual(call("POST", f"/api/admin/archives/{aid}/zips/{'b' * 32}/complete", body)[0], 400)
        handler._s3.generate_presigned_post.assert_not_called()
        self.assertEqual(call("POST", f"/api/admin/archives/{aid}/zips", {"name": "x" * 120 + ".zip", "size": GIB5})[0], 200)

    def test_51st_zip_is_409(self):
        aid = self.create()
        self.catalog.zips[aid] = {f"{i:032x}": {"zipId": f"{i:032x}", "name": f"z{i}.zip", "size": 1, "createdAt": i}
                                  for i in range(50)}
        status, body, _ = call("POST", f"/api/admin/archives/{aid}/zips", {"name": "a.zip", "size": 1})
        self.assertEqual((status, body), (409, {"error": "zip limit reached"}))
        del self.catalog.zips[aid]["0" * 32]
        self.assertEqual(call("POST", f"/api/admin/archives/{aid}/zips", {"name": "a.zip", "size": 1})[0], 200)


class ZipCompleteTest(Base):
    def presign(self, aid, name="a.zip", size=4):
        return call("POST", f"/api/admin/archives/{aid}/zips", {"name": name, "size": size})[1]

    def complete(self, aid, zid, name="a.zip", size=4):
        return call("POST", f"/api/admin/archives/{aid}/zips/{zid}/complete", {"name": name, "size": size})

    def test_size_mismatch_is_400_and_records_nothing(self):
        aid = self.create()
        p = self.presign(aid)
        self.store.objects[p["key"]] = b"abc"
        status, body, _ = self.complete(aid, p["zipId"])
        self.assertEqual(status, 400, body)
        self.assertEqual(self.catalog.zips.get(aid, {}), {})

    def test_missing_object_is_404_and_records_nothing(self):
        aid = self.create()
        p = self.presign(aid)
        status, body, _ = self.complete(aid, p["zipId"])
        self.assertEqual(status, 404, body)
        self.assertEqual(self.catalog.zips.get(aid, {}), {})

    def test_complete_records_item(self):
        aid = self.create()
        p = self.presign(aid)
        self.store.objects[p["key"]] = b"abcd"
        status, body, resp = self.complete(aid, p["zipId"])
        self.assertEqual((status, body), (200, {"zipId": p["zipId"], "name": "a.zip", "size": 4, "duplicate": False}))
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        item = self.catalog.zips[aid][p["zipId"]]
        self.assertEqual((item["name"], item["size"]), ("a.zip", 4))
        self.assertIsInstance(item["createdAt"], int)

    def test_retried_complete_records_once_and_keeps_object(self):
        aid = self.create()
        p = self.presign(aid)
        self.store.objects[p["key"]] = b"abcd"
        first, second = self.complete(aid, p["zipId"]), self.complete(aid, p["zipId"])
        self.assertEqual(first[1]["duplicate"], False)
        self.assertEqual(second[:2], (200, {"zipId": p["zipId"], "name": "a.zip", "size": 4, "duplicate": False}))
        self.assertEqual(list(self.catalog.zips[aid]), [p["zipId"]])
        self.assertIn(p["key"], self.store.objects)

    def test_same_file_added_twice_is_duplicate_and_second_object_deleted(self):
        aid = self.create()
        p1, p2 = self.presign(aid), self.presign(aid)
        self.store.objects[p1["key"]] = self.store.objects[p2["key"]] = b"abcd"
        self.assertEqual(self.complete(aid, p1["zipId"])[1]["duplicate"], False)
        status, body, _ = self.complete(aid, p2["zipId"])
        self.assertEqual((status, body["duplicate"]), (200, True))
        self.assertEqual(list(self.catalog.zips[aid]), [p1["zipId"]])
        self.assertIn(p1["key"], self.store.objects)
        self.assertNotIn(p2["key"], self.store.objects)

    def test_parallel_complete_of_same_zip_does_not_delete_it(self):
        aid = self.create()
        p = self.presign(aid)
        self.store.objects[p["key"]] = b"abcd"
        inner = []
        self.catalog.on_put_zip = lambda: inner.append(self.complete(aid, p["zipId"]))
        status, body, _ = self.complete(aid, p["zipId"])
        self.assertEqual((status, body["duplicate"]), (200, False))
        self.assertEqual(inner[0][1]["duplicate"], False)
        self.assertEqual(list(self.catalog.zips[aid]), [p["zipId"]])
        self.assertIn(p["key"], self.store.objects)

    def test_parallel_complete_of_two_zips_records_both(self):
        aid = self.create()
        p1, p2 = self.presign(aid, "part1.zip", 4), self.presign(aid, "part2.zip", 5)
        self.store.objects[p1["key"]], self.store.objects[p2["key"]] = b"abcd", b"abcde"
        inner = []
        # put_zip for part1 runs only after part2's complete read the zip list and wrote its item.
        self.catalog.on_put_zip = lambda: inner.append(self.complete(aid, p2["zipId"], "part2.zip", 5))
        status, body, _ = self.complete(aid, p1["zipId"], "part1.zip", 4)
        self.assertEqual((status, inner[0][0]), (200, 200))
        self.assertEqual(sorted(self.catalog.zips[aid]), sorted([p1["zipId"], p2["zipId"]]))


class IndexRouteTest(Base):
    def test_no_zips_is_409(self):
        aid = self.create()
        status, body, _ = call("POST", f"/api/admin/archives/{aid}/index")
        self.assertEqual((status, body), (409, {"error": "archive has no zips"}))

    def test_index_writes_and_updates_archive(self):
        aid = self.create()
        zid = self.upload(aid, make_zip([(HTML, page(SNIPPET)), (MEDIA, b"RIFF0000WEBPxx")]))
        status, body, resp = call("POST", f"/api/admin/archives/{aid}/index")
        self.assertEqual(status, 200, body)
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        self.assertEqual((body["written"], body["postCount"], body["unresolved"]), (True, 1, 0))
        self.assertEqual(body["zips"], [{"zipId": zid, "ok": True}])
        self.assertIn(ig_archive.index_key(aid), self.store.objects)
        listed = call("GET", "/api/admin/archives")[1]["archives"][0]
        self.assertEqual((listed["zipCount"], listed["postCount"], listed["indexedAt"]), (1, 1, body["indexedAt"]))

    def test_bad_zip_is_503_and_keeps_previous_index(self):
        aid = self.create()
        self.upload(aid, make_zip([(HTML, page(SNIPPET))]), "good.zip")
        self.assertEqual(call("POST", f"/api/admin/archives/{aid}/index")[0], 200)
        before = self.store.objects[ig_archive.index_key(aid)]
        indexed_at = self.catalog.archives[aid]["indexedAt"]
        bad = self.upload(aid, b"not a zip at all", "bad.zip")
        status, body, _ = call("POST", f"/api/admin/archives/{aid}/index")
        self.assertEqual((status, body["written"], body["reason"]), (503, False, "zip read failed"))
        self.assertIn({"zipId": bad, "ok": False, "error": "not a zip"}, body["zips"])
        self.assertEqual(self.store.objects[ig_archive.index_key(aid)], before)
        self.assertEqual(self.catalog.archives[aid]["indexedAt"], indexed_at)


class RoutingTest(Base):
    def test_unknown_archive_subroutes_are_404(self):
        aid = self.create()
        for method, suffix in [("PUT", ""), ("POST", "/nope"), ("GET", "/zips"), ("POST", "/zips/x/y/z")]:
            with self.subTest(method=method, suffix=suffix):
                self.assertEqual(call(method, f"/api/admin/archives/{aid}{suffix}")[0], 404)
        self.assertEqual(call("PUT", "/api/admin/archives")[0], 404)


class LoggingTest(Base):
    def test_archive_routes_skip_event_dump(self):
        records = []

        class Grab(logging.Handler):
            def emit(self, record):
                records.append(record)
        root = logging.getLogger()
        grab, old = Grab(level=logging.DEBUG), root.level
        root.addHandler(grab)
        root.setLevel(logging.DEBUG)
        try:
            event = {"rawPath": "/api/admin/archives", "body": json.dumps({"name": "Secret Honeymoon"}),
                     "requestContext": {"http": {"method": "POST"}, "requestId": "req-1",
                                        "authorizer": {"jwt": {"claims": CLAIMS}}}}
            resp = handler.handler(event, None)
            self.assertEqual(resp["statusCode"], 201)
            def boom():  # unhandled error whose message carries private text
                raise RuntimeError("Secret Honeymoon")
            self.catalog.list_archives = boom
            event = dict(event, body=None, requestContext=dict(event["requestContext"], http={"method": "GET"}))
            self.assertEqual(handler.handler(event, None)["statusCode"], 500)
        finally:
            root.removeHandler(grab)
            root.setLevel(old)
        self.assertFalse([r for r in records if r.exc_info], "archive routes must not log tracebacks")
        text = "\n".join(logging.Formatter().format(r) for r in records)
        self.assertNotIn("Secret", text)
        self.assertIn("req-1", text)


class AdapterTest(unittest.TestCase):
    """The boto3-backed ports, against MagicMock clients."""

    def setUp(self):
        self.s3, self.ddb = MagicMock(), MagicMock()
        self._orig = handler._s3, handler._ddb
        handler._s3, handler._ddb = self.s3, self.ddb

    def tearDown(self):
        handler._s3, handler._ddb = self._orig

    def test_head_uses_listing_and_exact_key(self):
        store = handler._S3Store()
        self.s3.list_objects_v2.return_value = {"Contents": [{"Key": "archives/a/b.zip", "Size": 7}]}
        self.assertEqual(store.head("archives/a/b.zip"), 7)
        self.assertTrue(store.exists("archives/a/b.zip"))
        self.s3.list_objects_v2.return_value = {"Contents": [{"Key": "archives/a/b.zip.part", "Size": 7}]}
        self.assertIsNone(store.head("archives/a/b.zip"))
        self.s3.list_objects_v2.return_value = {}
        self.assertIsNone(store.head("archives/a/b.zip"))
        self.assertFalse(store.exists("archives/a/b.zip"))

    def test_read_is_an_inclusive_range(self):
        store = handler._S3Store()
        self.s3.get_object.return_value = {"Body": MagicMock(read=MagicMock(return_value=b"xyz"))}
        self.assertEqual(store.read("k", 10, 3), b"xyz")
        self.assertEqual(self.s3.get_object.call_args.kwargs["Range"], "bytes=10-12")

    def test_list_keys_pages_and_delete_many_batches(self):
        store = handler._S3Store()
        self.s3.list_objects_v2.side_effect = [
            {"Contents": [{"Key": "p/1"}], "IsTruncated": True, "NextContinuationToken": "t"},
            {"Contents": [{"Key": "p/2"}], "IsTruncated": False},
        ]
        self.assertEqual(store.list_keys("p/"), ["p/1", "p/2"])
        self.assertEqual(self.s3.list_objects_v2.call_args.kwargs["ContinuationToken"], "t")
        self.s3.delete_objects.return_value = {}
        store.delete_many([f"k{i}" for i in range(1001)])
        self.assertEqual([len(c.kwargs["Delete"]["Objects"]) for c in self.s3.delete_objects.call_args_list], [1000, 1])
        self.s3.delete_objects.return_value = {"Errors": [{"Key": "k1", "Code": "AccessDenied"}]}
        with self.assertRaises(RuntimeError):
            store.delete_many(["k1"])

    def test_put_zip_is_conditional(self):
        cat = handler._DdbCatalog()
        self.assertTrue(cat.put_zip("a" * 32, {"zipId": "b" * 32, "name": "a.zip", "size": 4, "createdAt": 1}))
        kw = self.ddb.put_item.call_args.kwargs
        self.assertEqual(kw["Item"]["pk"], "IGZIP")
        self.assertEqual(kw["Item"]["sk"], "a" * 32 + "#" + "b" * 32)
        self.assertEqual(kw["ConditionExpression"], "attribute_not_exists(sk)")
        err = Exception("conditional")
        err.response = {"Error": {"Code": "ConditionalCheckFailedException"}}
        self.ddb.put_item.side_effect = err
        self.assertFalse(cat.put_zip("a" * 32, {"zipId": "b" * 32, "name": "a.zip", "size": 4, "createdAt": 1}))
        self.ddb.put_item.side_effect = RuntimeError("throttled")
        with self.assertRaises(RuntimeError):
            cat.put_zip("a" * 32, {"zipId": "b" * 32, "name": "a.zip", "size": 4, "createdAt": 1})

    def test_save_archive_is_conditional_partial_update(self):
        cat = handler._DdbCatalog()
        self.assertTrue(cat.save_archive({"id": "a" * 32, "indexedAt": 5, "postCount": 2}))
        kw = self.ddb.update_item.call_args.kwargs
        self.assertEqual(kw["Key"], {"pk": "IGARCHIVE", "sk": "a" * 32})
        self.assertEqual(kw["ConditionExpression"], "attribute_exists(sk)")
        self.assertEqual(sorted(kw["ExpressionAttributeNames"].values()), ["indexedAt", "postCount"])
        err = Exception("gone")
        err.response = {"Error": {"Code": "ConditionalCheckFailedException"}}
        self.ddb.update_item.side_effect = err
        self.assertFalse(cat.save_archive({"id": "a" * 32, "indexedAt": 5}))

    def test_list_zips_and_get_archive_map_items(self):
        cat = handler._DdbCatalog()
        from decimal import Decimal
        self.ddb.query.return_value = {"Items": [{"pk": "IGZIP", "sk": "a" * 32 + "#" + "b" * 32, "name": "a.zip",
                                                  "size": Decimal(4), "createdAt": Decimal(9)}]}
        self.assertEqual(cat.list_zips("a" * 32), [{"zipId": "b" * 32, "name": "a.zip", "size": 4, "createdAt": 9}])
        self.ddb.get_item.return_value = {"Item": {"pk": "IGARCHIVE", "sk": "a" * 32, "name": "T",
                                                   "createdAt": Decimal(1), "postCount": Decimal(3)}}
        self.assertEqual(cat.get_archive("a" * 32), {"id": "a" * 32, "name": "T", "createdAt": 1, "postCount": 3})
        self.ddb.get_item.return_value = {}
        self.assertIsNone(cat.get_archive("a" * 32))


if __name__ == "__main__":
    unittest.main()
