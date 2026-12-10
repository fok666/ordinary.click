"""Admin route checks for the gallery API router. Run: python3 tests/test_api_admin.py

Lives in tests/, not in lambda/api/, so it stays out of the deploy zip.
"""

import json
import os
import sys
import unittest
from unittest.mock import MagicMock

for _mod in ("boto3", "boto3.dynamodb", "boto3.dynamodb.conditions", "botocore", "botocore.config"):
    sys.modules.setdefault(_mod, MagicMock())

os.environ.setdefault("IMAGE_BUCKET", "test-bucket")
os.environ["SITE_URL"] = "https://ordinary.click"
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "lambda", "api"))

import handler  # noqa: E402

CLAIMS = {"email": "you@example.com"}

ID1, ID2, ID3 = "1" * 64, "2" * 64, "3" * 64


class AdminAuthTest(unittest.TestCase):
    def test_admin_photos_without_claims_is_401_no_store(self):
        for method, path in [
            ("GET", "/api/admin/photos"),
            ("GET", "/api//admin/photos"),
            ("GET", "/admin/photos"),
            ("HEAD", "/api/admin/photos"),
        ]:
            with self.subTest(method=method, path=path):
                resp = handler._route(method, path, {}, None)
                self.assertEqual(resp["statusCode"], 401, resp)
                self.assertEqual(json.loads(resp["body"]), {"error": "unauthorized"})
                self.assertEqual(resp["headers"]["cache-control"], "no-store")

    def test_admin_options_without_claims_stays_204(self):
        resp = handler._route("OPTIONS", "/api/admin/photos", {}, None)
        self.assertEqual(resp["statusCode"], 204, resp)


class AdminPhotosListingTest(unittest.TestCase):
    def setUp(self):
        self._orig_all_photos = handler._all_photos
        handler._all_photos = lambda: [
            {"pk": "PHOTO", "sk": ID1, "ready": True, "createdAt": 1000},
            {"pk": "PHOTO", "sk": ID3, "ready": False, "createdAt": 1700,
             "processingError": "cannot identify image file"},
            {"pk": "PHOTO", "sk": ID2, "ready": False, "createdAt": 1700},
        ]

    def tearDown(self):
        handler._all_photos = self._orig_all_photos

    def test_lists_ready_and_unready_sorted_with_processing_error(self):
        resp = handler._route("GET", "/api/admin/photos", {}, CLAIMS)
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        photos = json.loads(resp["body"])["photos"]
        self.assertEqual([p["id"] for p in photos], [ID2, ID3, ID1])
        self.assertEqual([p["ready"] for p in photos], [False, False, True])
        by_id = {p["id"]: p for p in photos}
        self.assertEqual(by_id[ID3]["processingError"], "cannot identify image file")
        self.assertNotIn("processingError", by_id[ID2])

    def test_sorts_by_created_at_descending_regardless_of_ready(self):
        # Newest item is ready, oldest is not ready; ids are in the opposite
        # order of createdAt, so only a (-createdAt, id) sort yields ID1, ID3, ID2.
        handler._all_photos = lambda: [
            {"pk": "PHOTO", "sk": ID2, "ready": False, "createdAt": 1000},
            {"pk": "PHOTO", "sk": ID3, "ready": False, "createdAt": 2000},
            {"pk": "PHOTO", "sk": ID1, "ready": True, "createdAt": 3000},
        ]
        resp = handler._route("GET", "/api/admin/photos", {}, CLAIMS)
        self.assertEqual(resp["statusCode"], 200, resp)
        photos = json.loads(resp["body"])["photos"]
        self.assertEqual([p["id"] for p in photos], [ID1, ID3, ID2])


class ConfigTest(unittest.TestCase):
    def test_config_cognito_uris_point_at_admin(self):
        resp = handler._route("GET", "/api/config", {}, None)
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(resp["headers"]["cache-control"], "public, max-age=300")
        cognito = json.loads(resp["body"])["cognito"]
        self.assertEqual(cognito["redirectUri"], "https://ordinary.click/admin/")
        self.assertEqual(cognito["logoutUri"], "https://ordinary.click/admin/")


if __name__ == "__main__":
    unittest.main()
