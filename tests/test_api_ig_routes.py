"""Instagram archive route checks for the gallery API. Run: python3 tests/test_api_ig_routes.py

boto3 is mocked; the archive store and catalog ports are replaced with in-memory fakes.
Every fixture is synthetic.
"""

import base64
import io
import json
import logging
import os
import sys
import unittest
import zipfile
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
        self.calls = []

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

    def media_states(self):
        self.calls.append("media_states")
        return {k: dict(v) for k, v in self.media.items()}

    def get_media_state(self, mid):
        item = self.media.get(mid)
        return dict(item) if item else None

    def put_media_state(self, mid, item):
        self.media[mid] = dict(item)

    def delete_media_state(self, mid):
        self.media.pop(mid, None)

    def photo_status(self, ids):
        self.calls.append(("photo_status", sorted(ids)))
        return {i: {k: v for k, v in self.photos[i].items() if k in ("ready", "processingError")}
                for i in ids if i in self.photos}

    def collection_exists(self, cid):
        return cid == "abcdef12"

    def upsert_photo(self, pid, fields, categories):
        item = self.photos.setdefault(pid, {})
        for k, v in fields.items():
            item.setdefault(k, v)
        if categories:
            item.setdefault("categories", set()).update(categories)
        return {"ready": bool(item.get("ready")), "ext": item.get("ext")}


def call(method, path, body=None, claims=CLAIMS, query=None):
    resp = handler._route(method, path, {} if body is None else body, claims, query)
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
            ("GET", f"/api/admin/archives/{aid}"),
            ("GET", f"/api/admin/archives/{aid}/media/17900000000000001"),
            ("POST", f"/api/admin/archives/{aid}/state"),
            ("POST", f"/api/admin/archives/{aid}/import"),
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

    def test_presign_of_an_already_recorded_file_is_duplicate_without_upload_target(self):
        aid = self.create()
        p = self.presign(aid)
        self.store.objects[p["key"]] = b"abcd"
        self.complete(aid, p["zipId"])
        handler._s3.generate_presigned_post.reset_mock()
        status, body, _ = call("POST", f"/api/admin/archives/{aid}/zips", {"name": "a.zip", "size": 4})
        self.assertEqual((status, body), (200, {"zipId": p["zipId"], "duplicate": True}))
        handler._s3.generate_presigned_post.assert_not_called()
        self.assertIn("url", self.presign(aid, "a.zip", 5))  # same name, other size: a new zip
        self.assertIn("url", self.presign(aid, "b.zip", 4))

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


# --- Listing, preview and state (slice 4) ----------------------------------

JPEG = b"\xff\xd8\xff\xe0" + b"j" * 40
PNG = b"\x89PNG\r\n\x1a\n" + b"p" * 40
MP4 = b"\x00\x00\x00\x18ftypmp42" + b"m" * 40
M = {k: f"179000000000000{n:02d}" for k, n in [("imported", 1), ("skipped", 10), ("unavail", 11), ("new", 12),
                                                ("removed", 13), ("imp_unavail", 14), ("big", 15), ("mp4", 16),
                                                ("png", 17)]}
PHOTO_OK, PHOTO_GONE, PHOTO_PENDING = "f" * 64, "e" * 64, "d" * 64


def block(mid, caption, date):
    return (f'<div class="pam _3-95 _a6-g"><h2 class="_a6-h">{caption}</h2>'
            f'<img src="media/posts/202501/{mid}.jpg" class="_a6_o"/>'
            f'<div class="_3-94 _a6-o">{date}</div></div>')


def media(mid):
    return f"media/posts/202501/{mid}.jpg"


class IndexedBase(Base):
    """One indexed archive with a post in every derived state."""

    def setUp(self):
        super().setUp()
        html = page(SNIPPET,
                    block(M["skipped"], "Sunny #beach", "Jan 9, 2025 1:00 pm"),
                    block(M["unavail"], "Hidden", "Jan 8, 2025 1:00 pm"),
                    block(M["new"], "Mountain #Alps &amp; lakes", "Jan 7, 2025 1:00 pm"),
                    block(M["removed"], "Gone", "Jan 6, 2025 1:00 pm"),
                    block(M["imp_unavail"], "Pending", "Jan 5, 2025 1:00 pm"),
                    block(M["big"], "Big", "Jan 4, 2025 1:00 pm"),
                    block(M["mp4"], "Clip", "Jan 3, 2025 1:00 pm"),
                    block(M["png"], "Png", "Jan 2, 2025 1:00 pm"))
        self.big = b"\xff\xd8\xff\xe0" + b"b" * (5 * 1024 * 1024)
        self.aid = self.create()
        self.zid = self.upload(self.aid, make_zip([
            (HTML, html), (MEDIA, b"RIFF0000WEBPxx"), (media(M["skipped"]), JPEG), (media(M["new"]), JPEG),
            (media(M["removed"]), JPEG), (media(M["big"]), self.big), (media(M["mp4"]), MP4)]))
        self.upload(self.aid, make_zip([(media(M["png"]), PNG)], zipfile.ZIP_DEFLATED), "part2.zip")
        status, body, _ = call("POST", f"/api/admin/archives/{self.aid}/index")
        self.assertEqual(status, 200, body)
        self.catalog.media.update({
            M["skipped"]: {"state": "skipped"},
            M["removed"]: {"state": "imported", "photoId": PHOTO_GONE},
            M["imp_unavail"]: {"state": "imported", "photoId": PHOTO_PENDING},
            "17999999999999999": {"state": "skipped"},  # another archive's post
        })
        self.catalog.photos[PHOTO_PENDING] = {"ready": False}
        self.catalog.calls.clear()

    def get(self, query=None, aid=None):
        return call("GET", f"/api/admin/archives/{aid or self.aid}", query=query)


class ListingTest(IndexedBase):
    def test_counts_are_exclusive_and_sum_to_post_count(self):
        status, body, resp = self.get()
        self.assertEqual(status, 200, body)
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        archive = body["archive"]
        self.assertEqual({k: archive[k] for k in ("id", "name", "zipCount", "postCount")},
                         {"id": self.aid, "name": "Trip 2025", "zipCount": 2, "postCount": 9})
        self.assertIsInstance(archive["indexedAt"], int)
        self.assertEqual(archive["counts"], {"new": 4, "imported": 2, "skipped": 1, "removed": 1, "unavailable": 1})
        self.assertEqual(sum(archive["counts"].values()), archive["postCount"])
        self.assertEqual((body["total"], body["offset"], len(body["posts"])), (9, 0, 9))

    def test_archive_carries_index_unresolved_and_warnings(self):
        # the UI warning line needs these after the session that ran the index (counts.unavailable
        # leaves out imported and skipped posts whose media is missing)
        archive = self.get()[1]["archive"]
        self.assertEqual((archive["unresolved"], archive["warnings"]), (2, []))

    def test_derived_states_and_post_shape(self):
        posts = {p["mediaId"]: p for p in self.get()[1]["posts"]}
        self.assertEqual({m: posts[m]["state"] for m in posts}, {
            M["imported"]: "imported", M["skipped"]: "skipped", M["unavail"]: "new", M["new"]: "new",
            M["removed"]: "removed", M["imp_unavail"]: "imported", M["big"]: "new", M["mp4"]: "new",
            M["png"]: "new"})
        self.assertEqual(posts[M["imported"]], {
            "mediaId": M["imported"], "caption": "Dawn #mist", "takenAt": "2025-05-25T03:17",
            "latitude": 46.5197, "longitude": 7.9597, "state": "imported", "photoId": PHOTO_OK, "available": True})
        self.assertEqual(posts[M["new"]]["caption"], "Mountain #Alps & lakes")
        self.assertNotIn("photoId", posts[M["new"]])
        self.assertFalse(posts[M["unavail"]]["available"])
        self.assertFalse(posts[M["imp_unavail"]]["available"])

    def test_locators_are_stripped(self):
        allowed = {"mediaId", "caption", "takenAt", "latitude", "longitude", "state", "photoId", "available"}
        _, body, resp = self.get()
        for p in body["posts"]:
            self.assertLessEqual(set(p), allowed)
        for word in ("src", "sourceHtml", "zipId", "csize", "usize", "method", "media/posts", self.zid):
            self.assertNotIn(word, resp["body"])

    def test_one_ledger_query_and_one_photo_status_call(self):
        self.get()
        self.assertEqual(self.catalog.calls, ["media_states", ("photo_status", sorted([PHOTO_OK, PHOTO_GONE, PHOTO_PENDING]))])

    def test_status_filters(self):
        counts = self.get()[1]["archive"]["counts"]
        expect = dict(counts, all=9)
        self.assertEqual(expect, {"all": 9, "new": 4, "imported": 2, "skipped": 1, "removed": 1, "unavailable": 1})
        for status, n in expect.items():
            with self.subTest(status=status):
                _, body, _ = self.get({"status": status})
                self.assertEqual((body["total"], len(body["posts"])), (n, n))
                if status not in ("all", "unavailable"):
                    self.assertEqual({p["state"] for p in body["posts"]}, {status})
        self.assertEqual([p["mediaId"] for p in self.get({"status": "unavailable"})[1]["posts"]], [M["unavail"]])

    def test_q_is_trimmed_case_insensitive_caption_substring(self):
        for q, ids in [("#alps", [M["new"]]), ("  MOUNTAIN ", [M["new"]]), ("#", [M["imported"], M["skipped"], M["new"]]),
                       ("nothing here", []), ("", None)]:
            with self.subTest(q=q):
                body = self.get({"q": q})[1]
                got = [p["mediaId"] for p in body["posts"]]
                if ids is None:
                    self.assertEqual(body["total"], 9)
                else:
                    self.assertEqual(got, ids)
                    self.assertEqual(body["total"], len(ids))
        body = self.get({"q": "#", "status": "new"})[1]
        self.assertEqual([p["mediaId"] for p in body["posts"]], [M["new"]])
        self.assertEqual(body["archive"]["counts"]["new"], 4, "counts ignore filters")

    def test_order_and_paging(self):
        everything = [p["mediaId"] for p in self.get()[1]["posts"]]
        self.assertEqual(everything[0], M["imported"])  # newest first, as in the index
        body = self.get({"offset": "2", "limit": "3"})[1]
        self.assertEqual((body["total"], body["offset"]), (9, 2))
        self.assertEqual([p["mediaId"] for p in body["posts"]], everything[2:5])
        body = self.get({"offset": "100000"})[1]
        self.assertEqual((body["total"], body["posts"]), (9, []))
        self.assertEqual(len(self.get({"limit": "200"})[1]["posts"]), 9)

    def test_query_validation(self):
        bad = [{"status": "ALL"}, {"status": "deleted"}, {"status": ""}, {"limit": "201"}, {"limit": "0"},
               {"limit": "-1"}, {"limit": "1.5"}, {"limit": "x"}, {"limit": " 5"}, {"offset": "-1"},
               {"offset": "100001"}, {"offset": "1e3"}, {"q": "x" * 101}, {"limit": "٣"}]
        for query in bad:
            with self.subTest(query=query):
                status, body, _ = self.get(query)
                self.assertEqual(status, 400, body)
                self.assertIn("error", body)
        self.assertEqual(self.get({"q": " " + "x" * 100 + " "})[0], 200)
        self.assertEqual(self.get({"unknown": "1"})[0], 200)

    def test_lambda_event_query_reaches_the_route_and_is_not_logged(self):
        records = []

        class Grab(logging.Handler):
            def emit(self, record):
                records.append(record)
        root = logging.getLogger()
        grab, old = Grab(level=logging.DEBUG), root.level
        root.addHandler(grab)
        root.setLevel(logging.DEBUG)
        try:
            event = {"rawPath": f"/api/admin/archives/{self.aid}", "rawQueryString": "status=skipped&q=beach",
                     "queryStringParameters": {"status": "skipped", "q": "beach"},
                     "requestContext": {"http": {"method": "GET"}, "requestId": "req-2",
                                        "authorizer": {"jwt": {"claims": CLAIMS}}}}
            resp = handler.handler(event, None)
        finally:
            root.removeHandler(grab)
            root.setLevel(old)
        self.assertEqual(resp["statusCode"], 200)
        self.assertEqual([p["mediaId"] for p in json.loads(resp["body"])["posts"]], [M["skipped"]])
        text = "\n".join(logging.Formatter().format(r) for r in records)
        self.assertNotIn("beach", text)
        self.assertIn("req-2", text)

    def test_lambda_event_plus_in_raw_query_is_a_space(self):
        # URLSearchParams sends "Mountain #Alps" as q=Mountain+%23Alps; HTTP API v2 queryStringParameters
        # would carry the '+' through literally, so the handler parses rawQueryString.
        event = {"rawPath": f"/api/admin/archives/{self.aid}", "rawQueryString": "status=all&q=Mountain+%23Alps",
                 "queryStringParameters": {"status": "all", "q": "Mountain+#Alps"},
                 "requestContext": {"http": {"method": "GET"}, "requestId": "req-3",
                                    "authorizer": {"jwt": {"claims": CLAIMS}}}}
        resp = handler.handler(event, None)
        self.assertEqual(resp["statusCode"], 200)
        self.assertEqual([p["mediaId"] for p in json.loads(resp["body"])["posts"]], [M["new"]])

    def test_not_indexed_unknown_and_bad_id(self):
        fresh = self.create("Fresh")
        self.assertEqual(self.get(aid=fresh)[:2], (409, {"error": "archive not indexed"}))
        self.assertEqual(self.get(aid="c" * 32)[0], 404)
        self.assertEqual(self.get(aid="C" * 32)[0], 400)


class PreviewTest(IndexedBase):
    def preview(self, mid, aid=None):
        return call("GET", f"/api/admin/archives/{aid or self.aid}/media/{mid}")

    def test_returns_base64_with_sniffed_type(self):
        for mid, ctype, data in [(M["new"], "image/jpeg", JPEG), (M["png"], "image/png", PNG),
                                 (M["imported"], "image/webp", b"RIFF0000WEBPxx")]:
            with self.subTest(mid=mid):
                status, body, resp = self.preview(mid)
                self.assertEqual(status, 200, body)
                self.assertEqual(resp["headers"]["cache-control"], "no-store")
                self.assertEqual(body, {"contentType": ctype, "data": base64.b64encode(data).decode()})

    def test_status_codes(self):
        self.assertEqual(self.preview(M["unavail"])[:2], (404, {"error": "not in uploaded zips"}))
        self.assertEqual(self.preview("17999999999999999")[:2], (404, {"error": "unknown post"}))
        self.assertEqual(self.preview(M["mp4"])[:2], (415, {"error": "not a supported image"}))
        self.store.reads.clear()
        self.assertEqual(self.preview(M["big"])[:2], (413, {"error": "too large for preview"}))
        self.assertFalse([r for r in self.store.reads if r[2] > 1024 * 1024], "large entry is rejected before reading")

    def test_preview_of_imported_unavailable_is_404(self):
        self.assertEqual(self.preview(M["imp_unavail"])[:2], (404, {"error": "not in uploaded zips"}))

    def test_bad_ids_not_indexed_and_unknown_archive(self):
        for bad in ["12345", "1" * 26, "abc123456", "1790000000000001a"]:
            with self.subTest(bad=bad):
                self.assertEqual(self.preview(bad)[0], 400)
        fresh = self.create("Fresh")
        self.assertEqual(self.preview(M["new"], fresh)[:2], (409, {"error": "archive not indexed"}))
        self.assertEqual(self.preview(M["new"], "c" * 32)[0], 404)
        self.assertEqual(call("GET", f"/api/admin/archives/{self.aid}/media")[0], 404)

    def test_broken_entry_is_an_error_not_bytes(self):
        key = ig_archive.zip_key(self.aid, self.zid)
        data = bytearray(self.store.objects[key])
        off = zipfile.ZipFile(io.BytesIO(bytes(data))).getinfo(media(M["new"])).header_offset
        data[off:off + 4] = b"XXXX"  # break the local header signature
        self.store.objects[key] = bytes(data)
        status, body, _ = self.preview(M["new"])
        self.assertEqual(status, 502, body)
        self.assertNotIn("data", body)


class StateRouteTest(IndexedBase):
    def state(self, ids, state, aid=None):
        return call("POST", f"/api/admin/archives/{aid or self.aid}/state", {"mediaIds": ids, "state": state})

    def test_refusals_and_updates(self):
        status, body, resp = self.state([M["imported"], M["removed"], M["new"], M["skipped"], "17999999999999999"],
                                        "skipped")
        self.assertEqual(status, 200, body)
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        self.assertEqual(body["updated"], [M["removed"], M["new"], M["skipped"]])
        self.assertEqual(body["refused"], [
            {"mediaId": M["imported"], "reason": "already imported"},
            {"mediaId": "17999999999999999", "reason": "unknown post"}])
        self.assertEqual(self.catalog.media[M["new"]]["state"], "skipped")
        self.assertEqual(self.catalog.media[M["new"]]["archiveId"], self.aid)
        self.assertIsInstance(self.catalog.media[M["new"]]["updatedAt"], int)
        self.assertEqual(self.catalog.media[M["imported"]], {"state": "imported", "photoId": PHOTO_OK})
        self.assertEqual(self.catalog.media[M["removed"]]["state"], "skipped")  # photo gone: nothing hidden

    def test_removed_post_can_be_skipped_then_set_new(self):
        status, body, _ = self.state([M["removed"]], "skipped")
        self.assertEqual(body, {"updated": [M["removed"]], "refused": []})
        status, body, _ = self.state([M["removed"]], "new")
        self.assertEqual(body, {"updated": [M["removed"]], "refused": []})
        self.assertNotIn(M["removed"], self.catalog.media)

    def test_new_on_skipped_deletes_the_ledger_item(self):
        status, body, _ = self.state([M["skipped"], M["png"]], "new")
        self.assertEqual((status, body), (200, {"updated": [M["skipped"], M["png"]], "refused": []}))
        self.assertNotIn(M["skipped"], self.catalog.media)
        self.assertNotIn(M["png"], self.catalog.media)

    def test_new_on_imported_or_removed_is_refused(self):
        status, body, _ = self.state([M["imported"], M["removed"], M["imp_unavail"]], "new")
        self.assertEqual(body, {"updated": [], "refused": [
            {"mediaId": M["imported"], "reason": "already imported"},
            {"mediaId": M["removed"], "reason": "removed; skip or re-import"},
            {"mediaId": M["imp_unavail"], "reason": "already imported"}]})
        self.assertEqual(self.catalog.media[M["removed"]]["state"], "imported")
        self.assertEqual(self.catalog.media[M["imp_unavail"]]["state"], "imported")

    def test_skip_then_listing_shows_skipped(self):
        self.state([M["unavail"]], "skipped")
        counts = call("GET", f"/api/admin/archives/{self.aid}")[1]["archive"]["counts"]
        self.assertEqual(counts, {"new": 4, "imported": 2, "skipped": 2, "removed": 1, "unavailable": 0})

    def test_body_validation(self):
        ids11 = [f"1790000000000{i:04d}" for i in range(11)]
        bad = [{"mediaIds": [], "state": "skipped"}, {"mediaIds": ids11, "state": "skipped"},
               {"mediaIds": [M["new"], M["new"]], "state": "skipped"}, {"mediaIds": ["12345"], "state": "skipped"},
               {"mediaIds": [17900000000000012], "state": "skipped"}, {"mediaIds": M["new"], "state": "skipped"},
               {"mediaIds": [M["new"]], "state": "imported"}, {"mediaIds": [M["new"]], "state": "removed"},
               {"mediaIds": [M["new"]], "state": "Skipped"}, {"mediaIds": [M["new"]]}, {"state": "new"}]
        before = dict(self.catalog.media)
        for b in bad:
            with self.subTest(body=b):
                status, out, _ = call("POST", f"/api/admin/archives/{self.aid}/state", b)
                self.assertEqual(status, 400, out)
        self.assertEqual(self.catalog.media, before)
        self.assertEqual(self.state(ids11[:10], "new")[0], 200)

    def test_not_indexed_and_unknown_archive(self):
        fresh = self.create("Fresh")
        self.assertEqual(self.state([M["new"]], "skipped", fresh)[:2], (409, {"error": "archive not indexed"}))
        self.assertEqual(self.state([M["new"]], "skipped", "c" * 32)[0], 404)
        self.assertNotIn(M["new"], self.catalog.media)


class LedgerAdapterTest(unittest.TestCase):
    """IGMEDIA and photo status ports over MagicMock DynamoDB."""

    def setUp(self):
        self.ddb, self.res = MagicMock(), MagicMock()
        self._orig = handler._ddb, handler._dynamodb
        handler._ddb, handler._dynamodb = self.ddb, self.res
        self.cat = handler._DdbCatalog()

    def tearDown(self):
        handler._ddb, handler._dynamodb = self._orig

    def test_media_state_items(self):
        from decimal import Decimal
        self.ddb.query.return_value = {"Items": [{"pk": "IGMEDIA", "sk": "17900000000000001", "state": "imported",
                                                  "photoId": "f" * 64, "updatedAt": Decimal(5)}]}
        self.assertEqual(self.cat.media_states(), {"17900000000000001": {"state": "imported", "photoId": "f" * 64,
                                                                         "updatedAt": 5}})
        self.ddb.get_item.return_value = {"Item": {"pk": "IGMEDIA", "sk": "17900000000000001", "state": "skipped"}}
        self.assertEqual(self.cat.get_media_state("17900000000000001"), {"state": "skipped"})
        self.assertEqual(self.ddb.get_item.call_args.kwargs["Key"], {"pk": "IGMEDIA", "sk": "17900000000000001"})
        self.ddb.get_item.return_value = {}
        self.assertIsNone(self.cat.get_media_state("17900000000000001"))
        self.cat.put_media_state("17900000000000001", {"state": "skipped", "archiveId": "a" * 32, "updatedAt": 1})
        self.assertEqual(self.ddb.put_item.call_args.kwargs["Item"], {
            "pk": "IGMEDIA", "sk": "17900000000000001", "state": "skipped", "archiveId": "a" * 32, "updatedAt": 1})
        self.cat.delete_media_state("17900000000000001")
        self.assertEqual(self.ddb.delete_item.call_args.kwargs["Key"], {"pk": "IGMEDIA", "sk": "17900000000000001"})

    def test_photo_status_batches_of_100_and_retries_unprocessed(self):
        handler_table = handler.CATALOG_TABLE
        ids = [f"{i:064x}" for i in range(150)]
        retry = {handler_table: {"Keys": [{"pk": "PHOTO", "sk": ids[0]}]}}
        self.res.batch_get_item.side_effect = [
            {"Responses": {handler_table: [{"sk": ids[1], "ready": True}]}, "UnprocessedKeys": retry},
            {"Responses": {handler_table: [{"sk": ids[0], "ready": False, "processingError": "x"}]}},
            {"Responses": {handler_table: [{"sk": ids[120], "ready": True}]}},
        ]
        out = self.cat.photo_status(ids)
        self.assertEqual(out, {ids[1]: {"ready": True}, ids[0]: {"ready": False, "processingError": "x"},
                               ids[120]: {"ready": True}})
        calls = self.res.batch_get_item.call_args_list
        self.assertEqual(len(calls[0].kwargs["RequestItems"][handler_table]["Keys"]), 100)
        self.assertEqual(calls[1].kwargs["RequestItems"], retry)
        self.assertEqual(len(calls[2].kwargs["RequestItems"][handler_table]["Keys"]), 50)
        self.assertEqual(self.cat.photo_status([]), {})
        self.assertEqual(len(calls), 3)


class ImportRouteTest(IndexedBase):
    def imp(self, body, aid=None):
        return call("POST", f"/api/admin/archives/{aid or self.aid}/import", body)

    def test_imports_and_reports_per_post(self):
        status, body, resp = self.imp({"mediaIds": [M["new"], M["skipped"], M["imported"], M["removed"],
                                                     M["unavail"], M["mp4"]], "tags": ["Alps"],
                                       "collectionId": "abcdef12"})
        self.assertEqual(status, 200, body)
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        import hashlib
        pid = hashlib.sha256(JPEG).hexdigest()
        self.assertEqual(body["results"], [
            {"mediaId": M["new"], "status": "imported", "photoId": pid},
            {"mediaId": M["skipped"], "status": "skipped"},
            {"mediaId": M["imported"], "status": "already", "photoId": PHOTO_OK},
            {"mediaId": M["removed"], "status": "removed"},
            {"mediaId": M["unavail"], "status": "error", "reason": "not in uploaded zips"},
            {"mediaId": M["mp4"], "status": "error", "reason": "not a supported image"}])
        photo = self.catalog.photos[pid]
        self.assertEqual((photo["igMediaId"], photo["source"], photo["collectionId"], photo["categories"],
                          photo["description"], photo["filename"]),
                         (M["new"], "instagram", "abcdef12", {"Alps"}, "Mountain #Alps & lakes", f"ig-{M['new']}.jpg"))
        self.assertEqual(self.store.objects[f"originals/{pid}.jpg"], JPEG)
        self.assertEqual(self.catalog.media[M["new"]]["photoId"], pid)
        listed = {p["mediaId"]: p["state"] for p in self.get()[1]["posts"]}
        self.assertEqual(listed[M["new"]], "imported")

    def test_validation_is_400_and_writes_nothing(self):
        ids11 = [f"1790000000000{i:04d}" for i in range(11)]
        new = [M["new"]]
        bad = [{}, {"mediaIds": []}, {"mediaIds": ids11}, {"mediaIds": new * 2}, {"mediaIds": ["12345"]},
               {"mediaIds": new, "latitude": 1}, {"mediaIds": new, "longitude": 1},
               {"mediaIds": new, "latitude": 91, "longitude": 1}, {"mediaIds": new, "latitude": 1, "longitude": 181},
               {"mediaIds": new, "force": "true"}, {"mediaIds": new, "tags": "a,b"},
               {"mediaIds": new, "tags": ["x"] * 26}, {"mediaIds": new, "collectionId": "deadbeef"}]
        for b in bad:
            with self.subTest(body=b):
                status, out, _ = self.imp(b)
                self.assertEqual(status, 400, out)
        self.assertFalse([k for k in self.store.objects if k.startswith("originals/")])
        self.assertNotIn(M["new"], self.catalog.media)

    def test_force_reimports_removed(self):
        status, body, _ = self.imp({"mediaIds": [M["removed"]], "force": True})
        self.assertEqual(body["results"][0]["status"], "imported", body)

    def test_not_indexed_and_unknown_archive(self):
        fresh = self.create("Fresh")
        self.assertEqual(self.imp({"mediaIds": [M["new"]]}, fresh)[:2], (409, {"error": "archive not indexed"}))
        self.assertEqual(self.imp({"mediaIds": [M["new"]]}, "c" * 32)[0], 404)

    def test_sniffed_extensions_match_upload_extensions(self):
        for ctype, ext in ig_archive.IMAGE_EXT.items():
            self.assertEqual(handler.CONTENT_TYPE_EXT[ctype], ext)
        self.assertEqual(ig_archive.MAX_MEDIA_BYTES, handler.MAX_UPLOAD_BYTES)


class PhotoAdapterTest(unittest.TestCase):
    """PHOTO upsert and collection lookup ports over MagicMock DynamoDB."""

    def setUp(self):
        self.ddb, self.s3 = MagicMock(), MagicMock()
        self._orig = handler._ddb, handler._s3
        handler._ddb, handler._s3 = self.ddb, self.s3
        self.cat = handler._DdbCatalog()

    def tearDown(self):
        handler._ddb, handler._s3 = self._orig

    def test_upsert_photo_is_if_not_exists_with_tags_added(self):
        from decimal import Decimal
        self.ddb.update_item.return_value = {"Attributes": {"ready": True, "ext": "jpg", "latitude": Decimal("1.5")}}
        fields = {"createdAt": 5, "filename": "ig-17900000000000001.jpg", "ext": "jpg", "contentType": "image/jpeg",
                  "ready": False, "description": "Dawn", "latitude": 46.5197, "longitude": 7, "igMediaId": "1"}
        out = self.cat.upsert_photo("f" * 64, fields, ["sea", "bad/tag", "SEA", "Sky"])
        self.assertEqual(out, {"ready": True, "ext": "jpg"})
        kw = self.ddb.update_item.call_args.kwargs
        self.assertEqual(kw["Key"], {"pk": "PHOTO", "sk": "f" * 64})
        self.assertEqual(kw["ReturnValues"], "ALL_NEW")
        expr, names, vals = kw["UpdateExpression"], kw["ExpressionAttributeNames"], kw["ExpressionAttributeValues"]
        sets, _, add = expr.partition(" ADD ")
        self.assertTrue(sets.startswith("SET "))
        import re
        clause = r"(#f\d+) = if_not_exists\(\1, (:v\d+)\)"
        self.assertEqual(set(re.sub(clause, "", sets[4:]).split(", ")), {""}, "only if_not_exists clauses")
        written = {names[n]: vals[v] for n, v in re.findall(clause, sets)}
        self.assertEqual(len(written), len(fields))
        self.assertEqual(written["latitude"], Decimal("46.5197"))
        self.assertEqual(written["longitude"], 7)
        self.assertEqual({k: v for k, v in written.items() if k not in ("latitude",)},
                         {k: v for k, v in fields.items() if k != "latitude"})
        self.assertEqual(add, "categories :cats")
        self.assertEqual(vals[":cats"], {"sea", "Sky"})
        self.cat.upsert_photo("f" * 64, {"ready": False}, ["bad/tag"])
        self.assertNotIn("ADD", self.ddb.update_item.call_args.kwargs["UpdateExpression"])

    def test_collection_exists(self):
        self.ddb.get_item.return_value = {"Item": {"pk": "COLLECTION", "sk": "abcdef12"}}
        self.assertTrue(self.cat.collection_exists("abcdef12"))
        self.assertEqual(self.ddb.get_item.call_args.kwargs["Key"], {"pk": "COLLECTION", "sk": "abcdef12"})
        self.ddb.get_item.return_value = {}
        self.assertFalse(self.cat.collection_exists("abcdef12"))
        self.ddb.get_item.reset_mock()
        for bad in ("ABCDEF12", " abcdef12", "abc", "../x", "g" * 8):
            self.assertFalse(self.cat.collection_exists(bad))
        self.ddb.get_item.assert_not_called()

    def test_original_put_and_exists_use_the_images_bucket(self):
        store = handler._S3Store()
        store.put("originals/" + "f" * 64 + ".jpg", b"x", "image/jpeg")
        kw = self.s3.put_object.call_args.kwargs
        self.assertEqual((kw["Bucket"], kw["Key"], kw["ContentType"]),
                         (handler.BUCKET, "originals/" + "f" * 64 + ".jpg", "image/jpeg"))


if __name__ == "__main__":
    unittest.main()
