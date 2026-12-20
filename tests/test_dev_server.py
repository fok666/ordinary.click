"""Local dev server parity checks. Run: python3 tests/test_dev_server.py

GalleryDevHandler is driven over a fake connection (no socket): real HTTP
parsing runs over BytesIO streams, the response is parsed from written bytes.
"""

import base64
import copy
import hashlib
import importlib.util
import io
import json
import os
import sys
import threading
import unittest
import urllib.parse
from unittest import mock

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_spec = importlib.util.spec_from_file_location(
    "dev_server", os.path.join(REPO_ROOT, "scripts", "dev-server.py")
)
dev_server = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(dev_server)

H1, H2, H3 = "1" * 64, "2" * 64, "3" * 64
HA = "a" * 64
BOUNDARY = "----devtestboundary"


class _Reader(io.BytesIO):
    """Request stream that remembers how many bytes were left unread when closed."""

    unread = None

    def close(self):
        if self.unread is None:
            self.unread = len(self.getvalue()) - self.tell()
        super().close()


class FakeConnection:
    """Stands in for the client socket: reads come from request bytes."""

    def __init__(self, raw):
        self._raw = raw
        self.sent = io.BytesIO()
        self.reader = _Reader(raw)

    def makefile(self, mode="rb", *args, **kwargs):
        if "r" in mode:
            return self.reader
        return self.sent

    def sendall(self, data):
        self.sent.write(bytes(data))

    def settimeout(self, value):
        pass

    def setsockopt(self, *args):
        pass


class FakeServer:
    server_address = ("127.0.0.1", 8001)


class Response:
    def __init__(self, status, headers, body):
        self.status = status
        self.headers = headers
        self.body = body

    def json(self):
        return json.loads(self.body.decode("utf-8"))


def _parse(raw):
    if not raw or b"\r\n\r\n" not in raw:
        return Response(None, {}, b"")
    head, _, body = raw.partition(b"\r\n\r\n")
    lines = head.decode("iso-8859-1").split("\r\n")
    status = int(lines[0].split()[1])
    headers = {}
    for line in lines[1:]:
        if ":" in line:
            k, _, v = line.partition(":")
            headers[k.strip().lower()] = v.strip()
    return Response(status, headers, body)


def send(method, path, body=None, headers=None, raw_body=None, host=None, quiet=True):
    """Drive one request through GalleryDevHandler; return the parsed Response."""
    if raw_body is None and body is not None:
        raw_body = json.dumps(body).encode("utf-8")
        headers = dict({"Content-Type": "application/json"}, **(headers or {}))
    head = [f"{method} {path} HTTP/1.1"]
    if host:
        head.append(f"Host: {host}")
    for k, v in (headers or {}).items():
        head.append(f"{k}: {v}")
    if raw_body is not None:
        head.append(f"Content-Length: {len(raw_body)}")
    head.append("Connection: close")
    raw = ("\r\n".join(head) + "\r\n\r\n").encode("iso-8859-1") + (raw_body or b"")

    conn = FakeConnection(raw)

    def run():
        try:
            dev_server.GalleryDevHandler(conn, ("127.0.0.1", 50000), FakeServer())
        except Exception:  # a handler crash leaves a partial or empty response
            pass

    with mock.patch.object(dev_server.GalleryDevHandler, "log_message",
                           (lambda *a, **k: None) if quiet else dev_server.GalleryDevHandler.log_message):
        t = threading.Thread(target=run, daemon=True)
        t.start()
        t.join(5)
    resp = _parse(conn.sent.getvalue())
    resp.unread = conn.reader.unread
    return resp


def multipart(file_bytes, filename="x.jpg"):
    return (
        (
            f"--{BOUNDARY}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            "Content-Type: image/jpeg\r\n\r\n"
        ).encode("ascii")
        + file_bytes
        + f"\r\n--{BOUNDARY}--\r\n".encode("ascii")
    )


class DevServerTestCase(unittest.TestCase):
    def setUp(self):
        self._photos = copy.deepcopy(dev_server.MOCK_PHOTOS)
        self._colls = copy.deepcopy(dev_server.MOCK_COLLECTIONS)
        self.addCleanup(self._restore)

    def _restore(self):
        dev_server.MOCK_PHOTOS[:] = self._photos
        dev_server.MOCK_COLLECTIONS[:] = self._colls

    def set_photos(self, photos):
        dev_server.MOCK_PHOTOS[:] = copy.deepcopy(photos)


class ConfigAndUploadTest(DevServerTestCase):
    def test_config_uses_host_header(self):
        r = send("GET", "/api/config", host="localhost:8001")
        self.assertEqual(r.status, 200)
        data = r.json()
        self.assertIs(data["devMode"], True)
        self.assertEqual(data["cognito"]["redirectUri"], "http://localhost:8001/admin/")
        self.assertEqual(data["cognito"]["logoutUri"], "http://localhost:8001/admin/")

    def test_config_google_client_id_only_when_env_set(self):
        with mock.patch.dict(os.environ):
            os.environ.pop("GOOGLE_CLIENT_ID", None)
            self.assertNotIn("googleClientId", send("GET", "/api/config").json())
            os.environ["GOOGLE_CLIENT_ID"] = "abc"
            self.assertEqual(send("GET", "/api/config").json()["googleClientId"], "abc")

    def test_upload_presign_shape(self):
        r = send(
            "POST",
            "/api/admin/uploads",
            {"hash": HA, "filename": "sunset.jpg", "contentType": "image/jpeg"},
            host="localhost:8001",
        )
        self.assertEqual(r.status, 200)
        self.assertEqual(
            r.json(),
            {
                "id": HA,
                "key": f"originals/{HA}.jpg",
                "fields": {},
                "url": f"http://localhost:8001/api/dev/mock-upload-receiver?id={HA}",
            },
        )

    def test_upload_rejects_bad_hash_and_content_type(self):
        bad_hash = send(
            "POST",
            "/api/admin/uploads",
            {"hash": "nope", "filename": "x.jpg", "contentType": "image/jpeg"},
            host="localhost:8001",
        )
        bad_type = send(
            "POST",
            "/api/admin/uploads",
            {"hash": HA, "filename": "x.txt", "contentType": "text/plain"},
            host="localhost:8001",
        )
        self.assertEqual(bad_hash.status, 400)
        self.assertEqual(bad_hash.json(), {"error": "invalid or missing content hash"})
        self.assertEqual(bad_type.status, 400)
        self.assertEqual(bad_type.json(), {"error": "unsupported content type"})

    def test_mock_upload_receiver_accepts_binary_multipart(self):
        presign = send(
            "POST",
            "/api/admin/uploads",
            {"hash": HA, "filename": "x.jpg", "contentType": "image/jpeg"},
            host="localhost:8001",
        )
        self.assertEqual(presign.status, 200)
        r = send(
            "POST",
            f"/api/dev/mock-upload-receiver?id={HA}",
            raw_body=multipart(b"\xff\xd8\xff"),
            headers={"Content-Type": f"multipart/form-data; boundary={BOUNDARY}"},
            host="localhost:8001",
        )
        self.assertEqual(r.status, 204)
        listing = send("GET", "/api/admin/photos", host="localhost:8001")
        self.assertEqual(listing.status, 200)
        self.assertIn(HA, [p["id"] for p in listing.json()["photos"]])


class PhotoListingTest(DevServerTestCase):
    def setUp(self):
        super().setUp()
        self.set_photos(
            [
                {"id": H1, "ready": True, "createdAt": 1000},
                {"id": H2, "ready": False, "createdAt": 1700},
                {
                    "id": H3,
                    "ready": False,
                    "createdAt": 1700,
                    "processingError": "cannot identify image file",
                },
            ]
        )

    def test_admin_photos_lists_all_sorted(self):
        r = send("GET", "/api/admin/photos")
        self.assertEqual(r.status, 200)
        photos = r.json()["photos"]
        self.assertEqual([p["id"] for p in photos], [H2, H3, H1])
        self.assertEqual(photos[1].get("processingError"), "cannot identify image file")

    def test_public_photos_lists_ready_only(self):
        r = send("GET", "/api/photos")
        self.assertEqual(r.status, 200)
        self.assertEqual([p["id"] for p in r.json()["photos"]], [H1])


class PhotoAndCollectionMutationTest(DevServerTestCase):
    def test_put_photo_recomputes_tags_and_keeps_ai_tags(self):
        photo = next(p for p in dev_server.MOCK_PHOTOS if p["id"] == "mock_photo_1")
        self.assertEqual(photo["ai_tags"], ["conifer", "pine", "wilderness"])
        r = send(
            "PUT",
            "/api/admin/photos/mock_photo_1",
            {"description": "Pine #sunlight", "categories": ["nature", "alpine"]},
        )
        self.assertEqual(r.status, 200)
        data = r.json()
        self.assertEqual(data["categories"], ["nature", "alpine"])
        self.assertEqual(set(data["tags"]), {"nature", "alpine", "sunlight"})
        self.assertEqual(data["ai_tags"], ["conifer", "pine", "wilderness"])

    def test_delete_collection_unlinks_member_photos(self):
        members = ["mock_photo_1", "mock_photo_2", "mock_photo_5"]
        for p in dev_server.MOCK_PHOTOS:
            if p["id"] == "mock_photo_2":
                p["collectionOrder"] = 1
            if p["id"] in members:
                self.assertEqual(p["collectionId"], "c_travel")
        r = send("DELETE", "/api/admin/collections/c_travel")
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json(), {"deleted": "c_travel"})
        for p in dev_server.MOCK_PHOTOS:
            if p["id"] in members:
                self.assertNotIn("collectionId", p)
                self.assertNotIn("collectionOrder", p)


class ReplaceRouteTest(DevServerTestCase):
    """POST /api/admin/photos/<old>/replace mirrors the API Lambda's _replace_photo."""

    OLD, NEW = "c" * 64, "d" * 64

    def setUp(self):
        super().setUp()
        self._ledger = copy.deepcopy(dev_server.MOCK_IG_MEDIA)
        self.addCleanup(lambda: (dev_server.MOCK_IG_MEDIA.clear(),
                                 dev_server.MOCK_IG_MEDIA.update(self._ledger)))
        base = {"url": "/images/x.jpg", "thumb": "/thumbs/x.jpg", "ready": True, "tags": [],
                "createdAt": 100, "updatedAt": 100}
        self.old = dict(base, id=self.OLD, categories=["alps"], description="Peak #summit",
                        collectionId="c_travel", collectionOrder=2, createdAt=50)
        self.new = dict(base, id=self.NEW, categories=["snow"], description="")
        dev_server.MOCK_PHOTOS.extend([self.old, self.new])

    def replace(self, old=None, new=None):
        return send("POST", f"/api/admin/photos/{old or self.OLD}/replace", {"newId": new or self.NEW})

    def test_replace_moves_metadata_and_deletes_old(self):
        r = self.replace()
        self.assertEqual(r.status, 200)
        body = r.json()
        self.assertEqual(body["id"], self.NEW)
        self.assertEqual(sorted(body["categories"]), ["alps", "snow"])
        self.assertEqual(body["description"], "Peak #summit")
        self.assertEqual(set(body["tags"]), {"alps", "snow", "summit"})
        self.assertEqual((body["collectionId"], body["collectionOrder"]), ("c_travel", 2))
        self.assertEqual(body["createdAt"], 50)
        ids = [p["id"] for p in send("GET", "/api/admin/photos").json()["photos"]]
        self.assertNotIn(self.OLD, ids)
        self.assertIn(self.NEW, ids)

    def test_replace_never_overwrites_the_new_photo(self):
        self.new["description"] = "Keep me"
        self.new["collectionId"] = "c_other"
        body = self.replace().json()
        self.assertEqual(body["description"], "Keep me")
        self.assertEqual(body["collectionId"], "c_other")
        self.assertNotIn("collectionOrder", body)

    def test_replace_validation_and_not_ready(self):
        self.assertEqual(self.replace(new=self.OLD).json(), {"error": "same photo"})
        self.assertEqual(self.replace(new="nope").status, 400)
        self.assertEqual(self.replace(old="e" * 64).json(), {"error": "photo not found"})
        self.assertEqual(self.replace(new="e" * 64).json(), {"error": "not ready", "retry": True})
        self.new["ready"] = False
        self.assertEqual(self.replace().json(), {"error": "not ready", "retry": True})
        self.assertIn(self.OLD, [p["id"] for p in dev_server.MOCK_PHOTOS])

    def test_replace_processing_failure_is_final(self):
        self.new.update(ready=False, processingError="cannot identify image file")
        r = self.replace()
        self.assertEqual(r.status, 409)
        self.assertEqual(r.json(), {"error": "processing failed: cannot identify image file"})
        self.assertIn(self.OLD, [p["id"] for p in dev_server.MOCK_PHOTOS])

    def test_replace_moves_collection_cover(self):
        coll = dev_server.MOCK_COLLECTIONS[0]
        coll["coverPhotoId"] = self.OLD
        self.assertEqual(self.replace().status, 200)
        self.assertEqual(coll["coverPhotoId"], self.NEW)

    def test_replace_repoints_instagram_ledger(self):
        self.old["igMediaId"] = "111"
        dev_server.MOCK_IG_MEDIA["111"] = {"state": "imported", "photoId": self.OLD,
                                           "archiveId": "a1", "updatedAt": 1}
        body = self.replace().json()
        self.assertEqual(body["igMediaId"], "111")
        row = dev_server.MOCK_IG_MEDIA["111"]
        self.assertEqual((row["state"], row["photoId"], row["archiveId"]), ("imported", self.NEW, "a1"))
        self.assertGreater(row["updatedAt"], 1)

    def test_replace_conflicts_delete_nothing(self):
        self.old["igMediaId"] = "111"
        self.new["igMediaId"] = "222"
        self.assertEqual(self.replace().json(), {"error": "instagram link conflict"})
        del self.new["igMediaId"]
        dev_server.MOCK_IG_MEDIA["111"] = {"state": "skipped", "archiveId": "a1", "updatedAt": 1}
        self.assertEqual(self.replace().json(), {"error": "instagram ledger changed"})
        self.assertEqual(dev_server.MOCK_IG_MEDIA["111"]["state"], "skipped")
        self.assertIn(self.OLD, [p["id"] for p in dev_server.MOCK_PHOTOS])


class DetectLabelsMockTest(DevServerTestCase):
    def test_labels_route_returns_mock_labels_without_storing(self):
        before = copy.deepcopy(dev_server.MOCK_PHOTOS)
        r = send("POST", "/api/admin/photos/mock_photo_1/labels", {})
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json(), {"labels": ["sky", "outdoors", "nature"]})
        self.assertEqual(dev_server.MOCK_PHOTOS, before)

    def test_labels_route_404_for_unknown_photo(self):
        self.assertEqual(send("POST", "/api/admin/photos/nope/labels", {}).status, 404)


class TakenAtParityTest(DevServerTestCase):
    def test_listing_carries_taken_at_on_mock_photos(self):
        r = send("GET", "/api/admin/photos")
        self.assertEqual(r.status, 200)
        by_id = {p["id"]: p for p in r.json()["photos"]}
        self.assertEqual(by_id["mock_photo_1"]["takenAt"], "2024-05-18T18:42")
        self.assertEqual(by_id["mock_photo_2"]["takenAt"], "2024-02-03T14:10")
        self.assertEqual(by_id["mock_photo_3"]["takenAt"], "2023-11-04T07:25")


class AiTagsParityTest(DevServerTestCase):
    def _photo(self, listing, pid):
        return next(p for p in listing.json()["photos"] if p["id"] == pid)

    def test_listing_carries_sorted_ai_tags_and_omits_when_absent(self):
        r = send("GET", "/api/admin/photos")
        self.assertEqual(r.status, 200)
        self.assertEqual(self._photo(r, "mock_photo_2")["ai_tags"], ["facade", "monochrome", "urban"])
        self.assertEqual(self._photo(r, "mock_photo_1")["ai_tags"], ["conifer", "pine", "wilderness"])
        self.assertNotIn("ai_tags", self._photo(r, "mock_photo_3"))

    def test_put_stores_ai_tags_sorted_and_recomputes_tags(self):
        r = send(
            "PUT",
            "/api/admin/photos/mock_photo_1",
            {"categories": ["nature", "forest", "pine"], "ai_tags": ["wilderness", "conifer"]},
        )
        self.assertEqual(r.status, 200)
        data = r.json()
        self.assertEqual(data["ai_tags"], ["conifer", "wilderness"])
        self.assertIn("pine", data["tags"])
        self.assertIn("sunlight", data["tags"])
        photo = self._photo(send("GET", "/api/admin/photos"), "mock_photo_1")
        self.assertEqual(photo["categories"], ["nature", "forest", "pine"])
        self.assertEqual(photo["ai_tags"], ["conifer", "wilderness"])

    def test_put_empty_ai_tags_removes_key(self):
        r = send(
            "PUT",
            "/api/admin/photos/mock_photo_1",
            {"categories": ["nature", "forest", "pine"], "ai_tags": []},
        )
        self.assertEqual(r.status, 200)
        self.assertNotIn("ai_tags", r.json())
        photo = self._photo(send("GET", "/api/admin/photos"), "mock_photo_1")
        self.assertNotIn("ai_tags", photo)

    def test_put_only_blank_ai_tags_removes_key(self):
        r = send(
            "PUT",
            "/api/admin/photos/mock_photo_1",
            {"categories": ["nature", "forest"], "ai_tags": ["", "   "]},
        )
        self.assertEqual(r.status, 200)
        self.assertNotIn("ai_tags", r.json())
        photo = self._photo(send("GET", "/api/admin/photos"), "mock_photo_1")
        self.assertNotIn("ai_tags", photo)

    def test_put_partially_blank_ai_tags_keeps_nonblank_sorted(self):
        r = send(
            "PUT",
            "/api/admin/photos/mock_photo_1",
            {"categories": ["nature", "forest"], "ai_tags": ["pine", "  ", "conifer", ""]},
        )
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json()["ai_tags"], ["conifer", "pine"])

    def test_put_non_string_ai_tags_entries_are_dropped(self):
        r = send(
            "PUT",
            "/api/admin/photos/mock_photo_1",
            {"categories": ["nature", "forest"], "ai_tags": ["pine", None, 5, "conifer"]},
        )
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json()["ai_tags"], ["conifer", "pine"])

    def test_put_without_ai_tags_key_leaves_them_untouched(self):
        r = send(
            "PUT",
            "/api/admin/photos/mock_photo_1",
            {"description": "New", "categories": ["nature"]},
        )
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json()["ai_tags"], ["conifer", "pine", "wilderness"])
        photo = self._photo(send("GET", "/api/admin/photos"), "mock_photo_1")
        self.assertEqual(photo["ai_tags"], ["conifer", "pine", "wilderness"])


def _photo(pid, categories, description="", ready=True):
    """A mock photo whose stored tags and effective tags start consistent."""
    tags = list(categories)
    seen = {t.casefold() for t in tags}
    for word in description.split():
        if word.startswith("#") and word[1:].casefold() not in seen:
            seen.add(word[1:].casefold())
            tags.append(word[1:])
    return {
        "id": pid,
        "categories": list(categories),
        "tags": tags,
        "description": description,
        "ready": ready,
    }


def _by_id(pid):
    return next(p for p in dev_server.MOCK_PHOTOS if p["id"] == pid)


def _catalog_tags(response):
    """Project catalog tags to name/count/hidden, hidden only when true."""
    out = []
    for t in response.json()["tags"]:
        row = {"name": t["name"], "count": t["count"]}
        if t.get("hidden"):
            row["hidden"] = True
        out.append(row)
    return out


class BulkTagParityTest(DevServerTestCase):
    def test_rename_merges_fold_variants_across_all_photos_and_updates_catalog(self):
        self.set_photos(
            [
                _photo("p1", ["ISS", "space"], "Orbit #iss", ready=True),
                _photo("p2", ["iss", "night"], "", ready=False),
                _photo("p3", ["Night"], "", ready=True),
            ]
        )
        r = send("PUT", "/api/admin/tags/iss", {"newName": "night"})
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json(), {"renamed": 2, "from": "iss", "to": "night"})
        p1, p2 = _by_id("p1"), _by_id("p2")
        self.assertIn("night", p1["categories"])
        self.assertIn("space", p1["categories"])
        self.assertNotIn("ISS", p1["categories"])
        self.assertIn("iss", p1["tags"])
        self.assertEqual(p2["categories"], ["night"])
        cat = send("GET", "/api/catalog")
        self.assertEqual(cat.status, 200)
        self.assertEqual(
            _catalog_tags(cat),
            [
                {"name": "iss", "count": 1, "hidden": True},
                {"name": "night", "count": 2},
                {"name": "space", "count": 1, "hidden": True},
            ],
        )
        self.assertEqual(cat.json()["totals"]["photos"], 2)

    def test_catalog_counts_ready_photos_only_and_unhides_first_tag(self):
        self.set_photos(
            [
                _photo("q1", ["coffee", "still-life"], "Cup #morning", ready=True),
                _photo("q2", ["draft"], "", ready=False),
            ]
        )
        r = send("GET", "/api/catalog")
        self.assertEqual(r.status, 200)
        self.assertEqual(
            _catalog_tags(r),
            [
                {"name": "coffee", "count": 1},
                {"name": "morning", "count": 1, "hidden": True},
                {"name": "still-life", "count": 1, "hidden": True},
            ],
        )
        totals = r.json()["totals"]
        self.assertEqual(totals["photos"], 1)
        self.assertEqual(totals["tags"], 3)

    def test_delete_drops_stored_tag_but_hashtag_survives_in_tags(self):
        self.set_photos([_photo("p1", ["nature", "forest"], "Trees #nature #sunlight")])
        r = send("DELETE", "/api/admin/tags/nature")
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json(), {"removed": 1, "category": "nature"})
        p1 = _by_id("p1")
        self.assertEqual(p1["categories"], ["forest"])
        self.assertEqual(p1["description"], "Trees #nature #sunlight")
        for t in ("forest", "nature", "sunlight"):
            self.assertIn(t, p1["tags"])

    def test_rename_to_same_name_is_a_noop(self):
        before = [list(p["categories"]) for p in dev_server.MOCK_PHOTOS]
        r = send("PUT", "/api/admin/tags/nature", {"newName": "nature"})
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json(), {"renamed": 0})
        self.assertEqual([list(p["categories"]) for p in dev_server.MOCK_PHOTOS], before)

    def test_rename_rejects_invalid_new_name(self):
        r = send("PUT", "/api/admin/tags/nature", {"newName": "---"})
        self.assertEqual(r.status, 400)
        self.assertEqual(r.json(), {"error": "invalid category name(s)"})
        self.assertEqual(_by_id("mock_photo_1")["categories"], ["nature", "forest"])

    def test_delete_rejects_invalid_name(self):
        r = send("DELETE", "/api/admin/tags/---")
        self.assertEqual(r.status, 400)
        self.assertEqual(r.json(), {"error": "invalid category name"})

    def test_categories_alias_rename_with_encoded_space(self):
        self.set_photos([_photo("p1", ["still life", "münchen"])])
        r = send("PUT", "/api/admin/categories/still%20life", {"newName": "tabletop"})
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json(), {"renamed": 1, "from": "still life", "to": "tabletop"})
        cats = _by_id("p1")["categories"]
        self.assertIn("münchen", cats)
        self.assertIn("tabletop", cats)
        self.assertNotIn("still life", cats)

    def test_categories_alias_delete_with_encoded_unicode(self):
        self.set_photos([_photo("p1", ["münchen"])])
        r = send("DELETE", "/api/admin/categories/m%C3%BCnchen")
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json(), {"removed": 1, "category": "münchen"})
        self.assertEqual(_by_id("p1")["categories"], [])

    def test_delete_matches_by_fold_and_recomputes_tags(self):
        self.set_photos([_photo("p1", ["München", "forest"])])
        r = send("DELETE", "/api/admin/tags/m%C3%BCnchen")
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json(), {"removed": 1, "category": "münchen"})
        p1 = _by_id("p1")
        self.assertEqual(p1["categories"], ["forest"])
        self.assertEqual(p1["tags"], ["forest"])

    def test_delete_matches_accent_only_variant(self):
        self.set_photos([_photo("p1", ["Munchen", "forest"])])
        r = send("DELETE", "/api/admin/tags/m%C3%BCnchen")
        self.assertEqual(r.json(), {"removed": 1, "category": "münchen"})
        self.assertEqual(_by_id("p1")["categories"], ["forest"])

    def test_rename_matches_accent_only_variant(self):
        self.set_photos([_photo("p1", ["Munchen"]), _photo("p2", ["forest"])])
        r = send("PUT", "/api/admin/tags/m%C3%BCnchen", {"newName": "munich"})
        self.assertEqual(r.json(), {"renamed": 1, "from": "münchen", "to": "munich"})
        self.assertEqual(_by_id("p1")["categories"], ["munich"])
        self.assertEqual(_by_id("p1")["tags"], ["munich"])
        self.assertEqual(_by_id("p2")["categories"], ["forest"])

    def test_decomposed_names_are_normalized_to_nfc(self):
        nfd = "mu\u0308nchen"
        nfc = "m\u00fcnchen"
        self.set_photos([_photo("p1", ["forest"])])
        r = send("PUT", "/api/admin/tags/forest", {"newName": nfd})
        self.assertEqual(r.json(), {"renamed": 1, "from": "forest", "to": nfc})
        self.assertEqual(_by_id("p1")["categories"], [nfc])
        r = send("DELETE", "/api/admin/tags/mu%CC%88nchen")
        self.assertEqual(r.json(), {"removed": 1, "category": nfc})
        self.assertEqual(_by_id("p1")["categories"], [])

    def test_rename_skips_photo_already_holding_exact_new_spelling(self):
        self.set_photos([_photo("p1", ["Night"]), _photo("p2", ["night"])])
        r = send("PUT", "/api/admin/tags/night", {"newName": "Night"})
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json(), {"renamed": 1, "from": "night", "to": "Night"})
        self.assertEqual(_by_id("p1")["categories"], ["Night"])
        self.assertEqual(_by_id("p2")["categories"], ["Night"])

    def test_rename_onto_description_hashtag_keeps_stored_spelling_once(self):
        self.set_photos([_photo("p1", ["x"], "#iss")])
        r = send("PUT", "/api/admin/tags/x", {"newName": "ISS"})
        self.assertEqual(r.json(), {"renamed": 1, "from": "x", "to": "ISS"})
        p1 = _by_id("p1")
        self.assertEqual(p1["categories"], ["ISS"])
        self.assertEqual(p1["tags"], ["ISS"])


class BulkTagsRouteParityTest(DevServerTestCase):
    """POST /api/admin/tags/bulk mirrors the Lambda's delete/merge route."""

    BULK = "/api/admin/tags/bulk"

    def _rejects(self, body, error):
        self.set_photos([_photo("p1", ["alps"], "", ready=True)])
        r = send("POST", self.BULK, body)
        self.assertEqual(r.status, 400)
        self.assertEqual(r.json(), {"error": error})
        self.assertEqual(_by_id("p1")["categories"], ["alps"])

    def test_bulk_delete_removes_every_named_tag_and_keeps_hashtag_in_tags(self):
        self.set_photos([_photo("p1", ["alps", "peaks"], "Hike #alps", ready=True)])
        r = send("POST", self.BULK, {"op": "delete", "names": ["alps", "peaks"]})
        self.assertEqual(r.status, 200)
        self.assertEqual(
            r.json(),
            {"op": "delete", "changed": 1, "names": ["alps", "peaks"], "done": True},
        )
        p1 = _by_id("p1")
        self.assertEqual(p1["categories"], [])
        self.assertEqual(p1["tags"], ["alps"])

    def test_bulk_merge_replaces_named_tags_with_into_across_photos(self):
        self.set_photos(
            [
                _photo("p1", ["alps", "snow"], "", ready=True),
                _photo("p2", ["Peaks"], "", ready=True),
            ]
        )
        r = send(
            "POST", self.BULK, {"op": "merge", "names": ["alps", "peaks"], "into": "mountain"}
        )
        self.assertEqual(r.status, 200)
        self.assertEqual(
            r.json(),
            {
                "op": "merge",
                "changed": 2,
                "names": ["alps", "peaks"],
                "into": "mountain",
                "done": True,
            },
        )
        self.assertEqual(sorted(_by_id("p1")["categories"]), ["mountain", "snow"])
        self.assertEqual(_by_id("p2")["categories"], ["mountain"])
        self.assertEqual(_by_id("p2")["tags"], ["mountain"])

    def test_bulk_rejects_unknown_op_and_leaves_seeded_photos_untouched(self):
        before = copy.deepcopy(dev_server.MOCK_PHOTOS)
        r = send("POST", self.BULK, {"op": "rename", "names": ["alps"]})
        self.assertEqual(r.status, 400)
        self.assertEqual(r.json(), {"error": "invalid op"})
        self.assertEqual(dev_server.MOCK_PHOTOS, before)

    def test_bulk_merge_skips_photo_whose_stored_set_would_not_change(self):
        self.set_photos(
            [
                _photo("p1", ["woods", "Nature"], "", ready=True),
                _photo("p2", ["Nature", "lake"], "", ready=True),
            ]
        )
        r = send("POST", self.BULK, {"op": "merge", "names": ["woods"], "into": "nature"})
        self.assertEqual(r.status, 200)
        self.assertEqual(
            r.json(),
            {"op": "merge", "changed": 1, "names": ["woods"], "into": "nature", "done": True},
        )
        self.assertEqual(_by_id("p1")["categories"], ["nature"])
        self.assertEqual(_by_id("p2")["categories"], ["Nature", "lake"])

    def test_bulk_merge_skips_hit_photo_already_holding_only_into_and_does_not_count_it(self):
        self.set_photos(
            [
                _photo("p1", ["ISS"], "", ready=True),
                _photo("p2", ["iss", "orbit"], "", ready=True),
            ]
        )
        r = send("POST", self.BULK, {"op": "merge", "names": ["iss"], "into": "ISS"})
        self.assertEqual(r.status, 200)
        self.assertEqual(
            r.json(),
            {"op": "merge", "changed": 1, "names": ["iss"], "into": "ISS", "done": True},
        )
        self.assertEqual(_by_id("p1")["categories"], ["ISS"])
        self.assertEqual(sorted(_by_id("p2")["categories"]), ["ISS", "orbit"])

    def test_bulk_delete_folds_names_and_first_spelling_wins(self):
        self.set_photos([_photo("p1", ["Alps", "snow"], "", ready=True)])
        r = send("POST", self.BULK, {"op": "delete", "names": ["Alps", "alps", "ALPS"]})
        self.assertEqual(r.status, 200)
        self.assertEqual(
            r.json(), {"op": "delete", "changed": 1, "names": ["Alps"], "done": True}
        )
        self.assertEqual(_by_id("p1")["categories"], ["snow"])

    def test_bulk_rejects_more_than_500_names(self):
        self.set_photos([_photo("p1", ["t0"], "", ready=True)])
        r = send("POST", self.BULK, {"op": "delete", "names": [f"t{i}" for i in range(501)]})
        self.assertEqual(r.status, 400)
        self.assertEqual(r.json(), {"error": "too many names (max 500)"})
        self.assertEqual(_by_id("p1")["categories"], ["t0"])

    def test_bulk_accepts_exactly_500_names(self):
        self.set_photos([_photo("p1", ["t0"], "", ready=True)])
        r = send("POST", self.BULK, {"op": "delete", "names": [f"t{i}" for i in range(500)]})
        self.assertEqual(r.status, 200)
        body = r.json()
        self.assertEqual((body["op"], body["changed"], body["done"]), ("delete", 1, True))
        self.assertEqual(len(body["names"]), 500)
        self.assertEqual(_by_id("p1")["categories"], [])

    def test_bulk_merge_without_into_is_rejected(self):
        self.set_photos([_photo("p1", ["t0"], "", ready=True)])
        r = send("POST", self.BULK, {"op": "merge", "names": ["t0"]})
        self.assertEqual(r.status, 400)
        self.assertEqual(r.json(), {"error": "invalid category name(s)"})
        self.assertEqual(_by_id("p1")["categories"], ["t0"])

    def test_bulk_rejects_names_that_is_not_a_list(self):
        self._rejects({"op": "delete", "names": "alps"}, "invalid category name(s)")

    def test_bulk_rejects_empty_names(self):
        self._rejects({"op": "delete", "names": []}, "invalid category name(s)")

    def test_bulk_rejects_one_invalid_name_among_valid_ones(self):
        self._rejects({"op": "delete", "names": ["alps", "---"]}, "invalid category name(s)")

    def test_bulk_merge_rejects_invalid_into(self):
        self._rejects(
            {"op": "merge", "names": ["alps"], "into": "---"}, "invalid category name(s)"
        )


_COVER_KEYS = ("count", "coverPhotoId", "cover", "coverFallback")
_ABSENT = "<absent>"


def _cover_view(row):
    """Project a collection row to its cover keys; a missing key reads as <absent>."""
    return {k: row.get(k, _ABSENT) for k in _COVER_KEYS}


def _listed(response, key, coll_id):
    rows = response.json()[key]
    return next(c for c in rows if c["id"] == coll_id)


TRAVEL_SEEDED = {
    "count": 3,
    "coverPhotoId": "mock_photo_2",
    "cover": "/thumbs/mock_photo_2.jpg",
    "coverFallback": "/images/mock_photo_2.jpg",
}
WATER_SEEDED = {
    "count": 1,
    "coverPhotoId": None,
    "cover": "/thumbs/mock_photo_3.jpg",
    "coverFallback": "/images/mock_photo_3.jpg",
}
TRAVEL_FIRST_MEMBER = {
    "count": 3,
    "coverPhotoId": None,
    "cover": "/thumbs/mock_photo_1.jpg",
    "coverFallback": "/images/mock_photo_1.jpg",
}


class CollectionCoverParityTest(DevServerTestCase):
    def _travel(self):
        return next(c for c in dev_server.MOCK_COLLECTIONS if c["id"] == "c_travel")

    def test_seeded_catalog_and_collections_list_cover_and_count(self):
        for path, key in (("/api/catalog", "collections"), ("/api/collections", "collections")):
            r = send("GET", path)
            self.assertEqual(r.status, 200)
            self.assertEqual(_cover_view(_listed(r, key, "c_travel")), TRAVEL_SEEDED, path)
            self.assertEqual(_cover_view(_listed(r, key, "c_water")), WATER_SEEDED, path)

    def test_put_cover_persists_and_is_listed_everywhere(self):
        r = send(
            "PUT",
            "/api/admin/collections/c_travel",
            {"title": "Urban Exploration", "description": "City walks", "coverPhotoId": "mock_photo_5"},
        )
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json().get("coverPhotoId", _ABSENT), "mock_photo_5")
        expected = {
            "count": 3,
            "coverPhotoId": "mock_photo_5",
            "cover": "/thumbs/mock_photo_5.jpg",
            "coverFallback": "/images/mock_photo_5.jpg",
        }
        for path in ("/api/catalog", "/api/collections"):
            listing = send("GET", path)
            self.assertEqual(_cover_view(_listed(listing, "collections", "c_travel")), expected, path)
        detail = send("GET", "/api/collections/c_travel")
        self.assertEqual(detail.status, 200)
        self.assertEqual(detail.json().get("coverPhotoId", _ABSENT), "mock_photo_5")

    def test_put_null_cover_clears_to_first_member(self):
        self._travel()["coverPhotoId"] = "mock_photo_5"
        r = send("PUT", "/api/admin/collections/c_travel", {"title": "Urban Exploration", "coverPhotoId": None})
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json().get("coverPhotoId", _ABSENT), None)
        listing = send("GET", "/api/catalog")
        self.assertEqual(_cover_view(_listed(listing, "collections", "c_travel")), TRAVEL_FIRST_MEMBER)

    def test_post_collection_returns_201_with_empty_cover_view(self):
        with mock.patch.object(dev_server.time, "time", return_value=1700000000):
            r = send("POST", "/api/admin/collections", {"title": "Empty Set", "description": ""})
        self.assertEqual(r.status, 201)
        body = r.json()
        self.assertEqual(body.get("id"), "c_1700000000")
        expected = {"count": 0, "coverPhotoId": None, "cover": None, "coverFallback": None}
        self.assertEqual(_cover_view(body), expected)
        listing = send("GET", "/api/catalog")
        self.assertEqual(_cover_view(_listed(listing, "collections", "c_1700000000")), expected)

    def test_unready_cover_photo_falls_back_to_first_ready_member(self):
        self._travel()["coverPhotoId"] = "mock_photo_5"
        _by_id("mock_photo_5")["ready"] = False
        listing = send("GET", "/api/catalog")
        self.assertEqual(
            _cover_view(_listed(listing, "collections", "c_travel")),
            {
                "count": 2,
                "coverPhotoId": None,
                "cover": "/thumbs/mock_photo_1.jpg",
                "coverFallback": "/images/mock_photo_1.jpg",
            },
        )
        detail = send("GET", "/api/collections/c_travel")
        self.assertEqual(detail.status, 200)
        self.assertEqual(detail.json().get("coverPhotoId", _ABSENT), None)

    def test_put_accepts_64_hex_cover_id(self):
        photo = {
            "id": H1,
            "url": f"/images/{H1}.jpg",
            "thumb": f"/thumbs/{H1}.jpg",
            "ready": True,
            "collectionId": "c_travel",
            "categories": [],
            "tags": [],
            "description": "",
        }
        self.set_photos([photo])
        r = send("PUT", "/api/admin/collections/c_travel", {"coverPhotoId": H1})
        self.assertEqual(r.status, 200)
        body = r.json()
        self.assertEqual(body.get("coverPhotoId", _ABSENT), H1)
        self.assertEqual(body.get("cover", _ABSENT), f"/thumbs/{H1}.jpg")

    def test_put_unknown_cover_id_is_stored_as_null(self):
        r = send("PUT", "/api/admin/collections/c_travel", {"coverPhotoId": "not-a-photo"})
        self.assertEqual(r.status, 200)
        self.assertEqual(r.json().get("coverPhotoId", _ABSENT), None)
        listing = send("GET", "/api/catalog")
        self.assertEqual(_cover_view(_listed(listing, "collections", "c_travel")), TRAVEL_FIRST_MEMBER)


HB, HC, HE = "b" * 64, "c" * 64, "e" * 64
_MP_HEADERS = {"Content-Type": f"multipart/form-data; boundary={BOUNDARY}"}


class UploadMetadataParityTest(DevServerTestCase):
    """Pre-upload metadata sent with POST /api/admin/uploads lands on the photo
    when the mock upload receiver completes (mirrors production's upsert)."""

    def setUp(self):
        super().setUp()
        dev_server.PENDING_UPLOADS.clear()
        self.addCleanup(dev_server.PENDING_UPLOADS.clear)

    def presign(self, photo_hash, **fields):
        body = {"hash": photo_hash, "filename": "ridge.jpg", "contentType": "image/jpeg"}
        body.update(fields)
        r = send("POST", "/api/admin/uploads", body, host="localhost:8001")
        self.assertEqual(r.status, 200)
        return r

    def receive(self, photo_hash):
        r = send(
            "POST",
            f"/api/dev/mock-upload-receiver?id={photo_hash}",
            raw_body=multipart(b"\xff\xd8\xff"),
            headers=_MP_HEADERS,
            host="localhost:8001",
        )
        self.assertEqual(r.status, 204)
        return r

    def listed(self, photo_hash):
        r = send("GET", "/api/admin/photos", host="localhost:8001")
        self.assertEqual(r.status, 200)
        rows = [p for p in r.json()["photos"] if p["id"] == photo_hash]
        self.assertEqual(len(rows), 1)
        return rows[0]

    def seed_existing(self):
        dev_server.MOCK_PHOTOS.append({
            "id": HA,
            "url": f"/images/{HA}.jpg",
            "thumb": f"/thumbs/{HA}.jpg",
            "categories": ["nature"],
            "tags": ["nature", "mist"],
            "description": "Dawn #mist",
            "ready": True,
            "width": 1200,
            "height": 800,
            "collectionId": "c_travel",
            "latitude": 46.5197,
            "longitude": 7.9597,
            "createdAt": 1700000000,
            "updatedAt": 1700000000,
            "filename": "ridge.jpg",
        })

    def test_receiver_persists_supplied_metadata_on_new_photo(self):
        self.presign(
            HA,
            categories=["nature", "alpine"],
            collectionId="c_travel",
            description="Dawn #mist",
            latitude=46.5197,
            longitude=7.9597,
        )
        self.receive(HA)
        photo = self.listed(HA)
        self.assertEqual(photo.get("categories", _ABSENT), ["nature", "alpine"])
        self.assertTrue({"nature", "alpine", "mist"} <= set(photo.get("tags", [])))
        self.assertEqual(photo.get("collectionId", _ABSENT), "c_travel")
        self.assertEqual(photo.get("description", _ABSENT), "Dawn #mist")
        self.assertEqual(photo.get("latitude", _ABSENT), 46.5197)
        self.assertEqual(photo.get("longitude", _ABSENT), 7.9597)

    def test_uploaded_metadata_feeds_collection_geo_and_catalog(self):
        before = send("GET", "/api/catalog", host="localhost:8001").json()
        self.assertEqual(next(c for c in before["collections"] if c["id"] == "c_travel")["count"], 3)
        self.assertEqual(next(t for t in before["tags"] if t["name"] == "mist")["count"], 1)
        self.presign(
            HA,
            categories=["nature", "alpine"],
            collectionId="c_travel",
            description="Dawn #mist",
            latitude=46.5197,
            longitude=7.9597,
        )
        self.receive(HA)
        coll = send("GET", "/api/collections/c_travel", host="localhost:8001").json()
        self.assertIn(HA, [p["id"] for p in coll["images"]])
        geo = send("GET", "/api/geo", host="localhost:8001").json()
        self.assertIn(HA, [p["id"] for p in geo["images"]])
        after = send("GET", "/api/catalog", host="localhost:8001").json()
        self.assertEqual(next(c for c in after["collections"] if c["id"] == "c_travel")["count"], 4)
        self.assertEqual(next(t for t in after["tags"] if t["name"] == "mist")["count"], 2)

    def test_reupload_appends_categories_and_keeps_omitted_fields(self):
        self.seed_existing()
        self.presign(HA, categories=["winter"])
        self.receive(HA)
        photo = self.listed(HA)
        self.assertEqual(photo.get("categories", _ABSENT), ["nature", "winter"])
        self.assertTrue({"nature", "winter", "mist"} <= set(photo.get("tags", [])))
        self.assertEqual(photo.get("description", _ABSENT), "Dawn #mist")
        self.assertEqual(photo.get("collectionId", _ABSENT), "c_travel")
        self.assertEqual(photo.get("latitude", _ABSENT), 46.5197)
        self.assertEqual(photo.get("longitude", _ABSENT), 7.9597)

    def test_reupload_replaces_supplied_description_collection_and_gps(self):
        self.seed_existing()
        self.presign(
            HA,
            description="Second shoot #snow",
            collectionId="c_water",
            latitude=47.3769,
            longitude=8.5417,
        )
        self.receive(HA)
        photo = self.listed(HA)
        self.assertEqual(photo.get("categories", _ABSENT), ["nature"])
        self.assertIn("nature", photo.get("tags", []))
        self.assertIn("snow", photo.get("tags", []))
        self.assertNotIn("mist", photo.get("tags", []))
        self.assertEqual(photo.get("description", _ABSENT), "Second shoot #snow")
        self.assertEqual(photo.get("collectionId", _ABSENT), "c_water")
        self.assertEqual(photo.get("latitude", _ABSENT), 47.3769)
        self.assertEqual(photo.get("longitude", _ABSENT), 8.5417)

    def test_zero_zero_coordinates_are_kept(self):
        self.presign(HE, latitude=0, longitude=0)
        self.receive(HE)
        photo = self.listed(HE)
        self.assertEqual(photo.get("latitude", _ABSENT), 0)
        self.assertEqual(photo.get("longitude", _ABSENT), 0)
        geo = send("GET", "/api/geo", host="localhost:8001").json()
        self.assertIn(HE, [p["id"] for p in geo["images"]])

    def test_out_of_range_latitude_pair_is_dropped(self):
        self.presign(HB, latitude=95, longitude=7.9597)
        self.receive(HB)
        photo = self.listed(HB)
        self.assertNotIn("latitude", photo)
        self.assertNotIn("longitude", photo)

    def test_partial_coordinate_pair_is_dropped(self):
        self.presign(HC, latitude=46.5197)
        self.receive(HC)
        photo = self.listed(HC)
        self.assertNotIn("latitude", photo)
        self.assertNotIn("longitude", photo)

    def test_coordinate_range_bounds_are_inclusive_and_enforced(self):
        cases = [
            (90, 180, True), (-90, -180, True),
            (91, 0, False), (-91, 0, False),
            (0, 181, False), (0, -181, False),
        ]
        for i, (lat, lng, kept) in enumerate(cases):
            h = format(i + 1, "x") * 63 + "d"
            with self.subTest(lat=lat, lng=lng):
                self.presign(h, latitude=lat, longitude=lng)
                self.receive(h)
                photo = self.listed(h)
                if kept:
                    self.assertEqual(photo.get("latitude", _ABSENT), lat)
                    self.assertEqual(photo.get("longitude", _ABSENT), lng)
                else:
                    self.assertNotIn("latitude", photo)
                    self.assertNotIn("longitude", photo)

    def test_duplicate_categories_are_case_folded_on_new_photo(self):
        self.presign(HA, categories=["nature", "Nature", "nature", "alpine"])
        self.receive(HA)
        photo = self.listed(HA)
        self.assertEqual(photo.get("categories", _ABSENT), ["nature", "alpine"])

    def test_reupload_category_matching_stored_one_ignoring_case_is_not_added(self):
        self.seed_existing()
        self.presign(HA, categories=["Nature", "winter"])
        self.receive(HA)
        photo = self.listed(HA)
        self.assertEqual(photo.get("categories", _ABSENT), ["nature", "winter"])

    def test_reupload_with_invalid_pair_keeps_existing_coordinates(self):
        self.seed_existing()
        self.presign(HA, latitude=95, longitude=8.5417)
        self.receive(HA)
        photo = self.listed(HA)
        self.assertEqual(photo.get("latitude", _ABSENT), 46.5197)
        self.assertEqual(photo.get("longitude", _ABSENT), 7.9597)



# --- Instagram archives (spec admin-ig-import, slice 6: dev-server parity) ---

MID1, MID2 = "17900000000000001", "17900000000000002"
JPEG1 = b"\xff\xd8\xff\xe0" + b"one" * 40
JPEG2 = b"\xff\xd8\xff\xe0" + b"two" * 40


def _ig_block(caption, src, date="May 25, 2025 3:17 am"):
    return (
        '<div class="pam _3-95 _2ph- _a6-g uiBoxWhite noborder">'
        f'<h2 class="_3-95 _a6-h _a6-i">{caption}</h2>'
        f'<div class="_3-95 _a6-p"><a href="{src}"><img src="{src}" class="_a6_o _3-96"/></a></div>'
        '<table><tr><td><div class="_a6-q">Latitude</div></td><td><div><div class="_a6-q">46.5197</div></div></td></tr>'
        '<tr><td><div class="_a6-q">Longitude</div></td><td><div><div class="_a6-q">7.9597</div></div></td></tr></table>'
        f'<div class="_3-94 _a6-o">{date}</div></div>'
    )


def _ig_zip():
    import zipfile
    src1 = f"media/posts/202505/a_b_c_n_{MID1}.jpg"
    src2 = f"media/posts/202505/{MID2}.jpg"
    html = "<html><body>" + _ig_block("Dawn #mist", src1) + _ig_block("Dusk", src2, "May 24, 2025 9:00 pm") + "</body></html>"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as zf:
        zf.writestr("ig_export/your_instagram_activity/media/posts_1.html", html)
        zf.writestr(f"ig_export/{src1}", JPEG1)
        zf.writestr(f"ig_export/{src2}", JPEG2)
        zf.writestr("ig_export/your_instagram_activity/messages/inbox/x/photos/a.jpg", b"\xff\xd8\xffdm")
    return buf.getvalue()


class IgArchiveParityTest(DevServerTestCase):
    def setUp(self):
        super().setUp()
        import tempfile
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = tmp.name
        for name, value in (("DEV_DATA", self.data), ("MOCK_ARCHIVES", {}), ("MOCK_IG_ZIPS", {}),
                            ("MOCK_IG_MEDIA", {}), ("PENDING_ZIPS", {})):
            patcher = mock.patch.object(dev_server, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def create(self, name="Summer export"):
        r = send("POST", "/api/admin/archives", {"name": name})
        self.assertEqual(r.status, 201)
        return r.json()["id"]

    def upload(self, aid, data, name="ig_part1.zip"):
        """Presign, POST the multipart body to the receiver, complete. Returns the complete response."""
        r = send("POST", f"/api/admin/archives/{aid}/zips", {"name": name, "size": len(data)})
        self.assertEqual(r.status, 200)
        out = r.json()
        self.assertEqual(out["fields"], {})
        url = urllib.parse.urlsplit(out["url"])
        self.assertEqual(url.path, "/api/dev/archive-receiver")
        self.assertEqual(urllib.parse.parse_qs(url.query)["key"], [out["key"]])
        with mock.patch.object(dev_server.GalleryDevHandler, "_raw_body",
                               side_effect=AssertionError("receiver must stream")) as raw:
            r = send("POST", f"{url.path}?{url.query}", raw_body=multipart(data, name),
                     headers={"Content-Type": f"multipart/form-data; boundary={BOUNDARY}"})
        raw.assert_not_called()  # the receiver streams rfile to disk (spec, dev parity)
        self.assertEqual(r.status, 204)
        return send("POST", f"/api/admin/archives/{aid}/zips/{out['zipId']}/complete",
                    {"name": name, "size": len(data)}), out

    def test_end_to_end_flow(self):
        aid = self.create()
        listed = send("GET", "/api/admin/archives").json()["archives"]
        self.assertEqual([(a["id"], a["zipCount"]) for a in listed], [(aid, 0)])
        self.assertEqual(send("GET", f"/api/admin/archives/{aid}").json(), {"error": "archive not indexed"})
        self.assertEqual(send("POST", f"/api/admin/archives/{aid}/index").status, 409)

        data = _ig_zip()
        done, presign = self.upload(aid, data)
        self.assertEqual(done.status, 200)
        self.assertEqual(done.json()["duplicate"], False)
        with open(os.path.join(self.data, presign["key"]), "rb") as fh:
            self.assertEqual(fh.read(), data)
        self.assertEqual(os.listdir(os.path.join(self.data, "tmp")), [])
        again = send("POST", f"/api/admin/archives/{aid}/zips/{presign['zipId']}/complete",
                     {"name": "ig_part1.zip", "size": len(data)})
        self.assertEqual(again.json()["duplicate"], False)
        self.assertEqual(len(dev_server.MOCK_IG_ZIPS[aid]), 1)

        r = send("POST", f"/api/admin/archives/{aid}/index")
        self.assertEqual(r.status, 200, r.body)
        self.assertEqual((r.json()["postCount"], r.json()["unresolved"]), (2, 0))
        self.assertTrue(os.path.exists(os.path.join(self.data, "archives", aid, "index.json")))

        r = send("GET", f"/api/admin/archives/{aid}?status=all&limit=50")
        self.assertEqual(r.status, 200)
        self.assertIn("no-store", r.headers["cache-control"])
        out = r.json()
        self.assertEqual(out["archive"]["counts"]["new"], 2)
        post = next(p for p in out["posts"] if p["mediaId"] == MID1)
        self.assertEqual(post["caption"], "Dawn #mist")
        self.assertEqual(post["state"], "new")
        self.assertNotIn("src", post)
        self.assertEqual(send("GET", f"/api/admin/archives/{aid}?limit=201").status, 400)

        r = send("GET", f"/api/admin/archives/{aid}/media/{MID1}")
        self.assertEqual(r.status, 200)
        self.assertEqual(base64.b64decode(r.json()["data"]), JPEG1)
        self.assertEqual(send("GET", f"/api/admin/archives/{aid}/media/123456789").status, 404)

        r = send("POST", f"/api/admin/archives/{aid}/import", {"mediaIds": [MID1], "tags": ["alpine"]})
        self.assertEqual(r.status, 200)
        [res] = r.json()["results"]
        self.assertEqual(res["status"], "imported", res)
        sha = hashlib.sha256(JPEG1).hexdigest()
        self.assertEqual(res["photoId"], sha)
        photo = next(p for p in dev_server.MOCK_PHOTOS if p["id"] == sha)
        self.assertEqual(photo["description"], "Dawn #mist")
        self.assertEqual(photo["igMediaId"], MID1)
        self.assertEqual(photo["source"], "instagram")
        self.assertEqual(photo["filename"], f"ig-{MID1}.jpg")
        self.assertEqual(photo["takenAt"], "2025-05-25T03:17")
        self.assertEqual((photo["latitude"], photo["longitude"]), (46.5197, 7.9597))
        self.assertTrue(photo["ready"])  # the dev stand-in for the processor
        self.assertEqual(photo["url"], f"/images/{sha}.jpg")
        self.assertEqual(sorted(photo["tags"]), ["alpine", "mist"])
        self.assertIn(sha, [p["id"] for p in send("GET", "/api/photos").json()["photos"]])

        r = send("POST", f"/api/admin/archives/{aid}/import", {"mediaIds": [MID1], "tags": ["other"]})
        self.assertEqual(r.json()["results"], [{"mediaId": MID1, "status": "already", "photoId": sha}])
        self.assertEqual(photo["categories"], ["alpine"])

        r = send("POST", f"/api/admin/archives/{aid}/state", {"mediaIds": [MID1, MID2], "state": "skipped"})
        self.assertEqual(r.json(), {"updated": [MID2], "refused": [{"mediaId": MID1, "reason": "already imported"}]})
        r = send("GET", f"/api/admin/archives/{aid}?status=skipped")
        self.assertEqual([p["mediaId"] for p in r.json()["posts"]], [MID2])
        r = send("POST", f"/api/admin/archives/{aid}/import", {"mediaIds": [MID2]})
        self.assertEqual(r.json()["results"][0]["status"], "skipped")

        # Gallery delete makes the post "removed"; re-import needs force.
        send("DELETE", f"/api/admin/photos/{sha}")
        r = send("GET", f"/api/admin/archives/{aid}?status=removed")
        self.assertEqual([p["mediaId"] for p in r.json()["posts"]], [MID1])

        r = send("DELETE", f"/api/admin/archives/{aid}", {"confirm": "wrong"})
        self.assertEqual(r.status, 400)
        self.assertTrue(os.path.exists(os.path.join(self.data, presign["key"])))
        r = send("DELETE", f"/api/admin/archives/{aid}", {"confirm": "Summer export"})
        self.assertEqual(r.json(), {"deleted": aid})
        self.assertEqual(os.listdir(os.path.join(self.data, "archives", aid)), [])
        self.assertEqual(send("GET", "/api/admin/archives").json(), {"archives": []})
        self.assertIn(MID1, dev_server.MOCK_IG_MEDIA)  # the ledger stays (R1)

    def test_receiver_streams_without_raw_body(self):
        aid = self.create()
        data = _ig_zip()
        big = data + b"\0" * (3 * 1024 * 1024)  # more than one 1 MiB chunk
        done, presign = self.upload(aid, big, "big.zip")
        self.assertEqual(done.status, 200)
        with open(os.path.join(self.data, presign["key"]), "rb") as fh:
            self.assertEqual(fh.read(), big)
        self.assertEqual(os.listdir(os.path.join(self.data, "tmp")), [])

    def test_receiver_rejects_unknown_key_and_size_mismatch(self):
        aid = self.create()
        headers = {"Content-Type": f"multipart/form-data; boundary={BOUNDARY}"}
        for key in ("../../etc/x.zip", f"archives/{aid}/{'0' * 32}.zip"):
            r = send("POST", "/api/dev/archive-receiver?key=" + urllib.parse.quote(key, safe=""),
                     raw_body=multipart(b"PK"), headers=headers)
            self.assertEqual(r.status, 400, key)
        r = send("POST", f"/api/admin/archives/{aid}/zips", {"name": "a.zip", "size": 10})
        key = r.json()["key"]
        r = send("POST", "/api/dev/archive-receiver?key=" + urllib.parse.quote(key, safe=""),
                 raw_body=multipart(b"too short"), headers=headers)
        self.assertEqual(r.status, 400)
        self.assertFalse(os.path.exists(os.path.join(self.data, key)))

    def test_receiver_early_reject_drains_body_and_bad_length_is_400(self):
        headers = {"Content-Type": f"multipart/form-data; boundary={BOUNDARY}"}
        body = multipart(b"PK" + b"\0" * (3 * 1024 * 1024))
        r = send("POST", "/api/dev/archive-receiver?key=unknown", raw_body=body, headers=headers)
        self.assertEqual(r.status, 400)
        self.assertEqual(r.unread, 0)  # body consumed, so a browser reads the 400 instead of a reset
        r = send("POST", "/api/dev/archive-receiver?key=unknown",
                 headers=dict(headers, **{"Content-Length": "abc"}))
        self.assertEqual(r.status, 400)

    def test_store_refuses_keys_outside_dev_data(self):
        store = dev_server._ig_store
        for bad in ("../x", "archives/../../x", "", "/etc/passwd"):
            with self.assertRaises(ValueError, msg=bad):
                store._path(bad)
        with self.assertRaises(ValueError):
            store.head("../x")
        with self.assertRaises(ValueError):
            store.put("../x", b"data", "application/octet-stream")

    def test_archive_request_logs_omit_query(self):
        aid = self.create()
        lines = []
        with mock.patch("http.server.BaseHTTPRequestHandler.log_message",
                        lambda self, fmt, *args: lines.append(fmt % args)):
            send("GET", f"/api/admin/archives/{aid}?q=secret+caption&status=all", quiet=False)
            send("POST", "/api/dev/archive-receiver?key=archives%2Fsecretkey", raw_body=b"x",
                 headers={"Content-Type": "text/plain"}, quiet=False)
            send("GET", "/api/config?keep=1", quiet=False)
        text = "\n".join(lines)
        self.assertIn(f"/api/admin/archives/{aid}", text)
        self.assertNotIn("secret", text)
        self.assertIn("/api/config?keep=1", text)  # other routes keep the stock log line

    def test_archive_routes_send_no_cors_headers(self):
        aid = self.create()
        for method, path in (("GET", "/api/admin/archives"), ("GET", f"/api/admin/archives/{aid}"),
                             ("OPTIONS", f"/api/admin/archives/{aid}"),
                             ("OPTIONS", "/api/dev/archive-receiver?key=x")):
            with self.subTest(method=method, path=path):
                r = send(method, path)
                self.assertNotIn("access-control-allow-origin", r.headers)
                self.assertNotIn("access-control-allow-methods", r.headers)
        self.assertEqual(send("GET", "/api/config").headers["access-control-allow-origin"], "*")

    def test_run_binds_loopback_unless_lan(self):
        bound = []

        class Server:
            allow_reuse_address = False

            def __init__(self, address, handler):
                bound.append(address)

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def serve_forever(self):
                raise KeyboardInterrupt
        with mock.patch.object(dev_server.socketserver, "TCPServer", Server), mock.patch("builtins.print"):
            dev_server.run(8123)
            dev_server.run(8124, "")
        self.assertEqual(bound, [("127.0.0.1", 8123), ("", 8124)])

    def test_validation_and_errors_mirror_production(self):
        self.assertEqual(send("POST", "/api/admin/archives", {"name": "  "}).status, 400)
        self.assertEqual(send("GET", "/api/admin/archives/nothex").status, 400)
        self.assertEqual(send("GET", f"/api/admin/archives/{'a' * 32}").status, 404)
        aid = self.create()
        r = send("POST", f"/api/admin/archives/{aid}/zips", {"name": "a.zip", "size": True})
        self.assertEqual(r.status, 400)
        r = send("POST", f"/api/admin/archives/{aid}/zips", raw_body=b"{not json",
                 headers={"Content-Type": "application/json"})
        self.assertEqual(r.status, 400)
        self.assertEqual(send("PUT", f"/api/admin/archives/{aid}", {}).status, 404)


if __name__ == "__main__":
    unittest.main()
