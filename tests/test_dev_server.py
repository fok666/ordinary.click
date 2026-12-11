"""Local dev server parity checks. Run: python3 tests/test_dev_server.py

GalleryDevHandler is driven over a fake connection (no socket): real HTTP
parsing runs over BytesIO streams, the response is parsed from written bytes.
"""

import copy
import importlib.util
import io
import json
import os
import sys
import threading
import unittest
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


class FakeConnection:
    """Stands in for the client socket: reads come from request bytes."""

    def __init__(self, raw):
        self._raw = raw
        self.sent = io.BytesIO()

    def makefile(self, mode="rb", *args, **kwargs):
        if "r" in mode:
            return io.BytesIO(self._raw)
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


def send(method, path, body=None, headers=None, raw_body=None, host=None):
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

    with mock.patch.object(dev_server.GalleryDevHandler, "log_message", lambda *a, **k: None):
        t = threading.Thread(target=run, daemon=True)
        t.start()
        t.join(5)
    return _parse(conn.sent.getvalue())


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


if __name__ == "__main__":
    unittest.main()
