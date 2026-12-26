#!/usr/bin/env python3
"""Unit tests for non-destructive photo edit API routes in lambda/api/handler.py."""

from __future__ import annotations

import io
import json
import os
import sys
import unittest
from decimal import Decimal
from unittest.mock import MagicMock, patch

for _mod in ("boto3", "boto3.dynamodb", "boto3.dynamodb.conditions", "botocore", "botocore.config"):
    sys.modules.setdefault(_mod, MagicMock())

os.environ.setdefault("IMAGE_BUCKET", "test-images")
os.environ.setdefault("CATALOG_TABLE", "test-catalog")
os.environ.setdefault("AWS_DEFAULT_REGION", "eu-west-1")

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "lambda", "api"))
import handler  # noqa: E402

PID = "a" * 64
CLAIMS = {"sub": "admin", "email": "admin@ordinary.click"}


class TestApiPhotoEdits(unittest.TestCase):
    def test_presign_upload_stores_edits(self):
        fake_ddb = MagicMock()
        fake_s3 = MagicMock()
        fake_s3.generate_presigned_post.return_value = {"url": "https://s3/up", "fields": {}}
        with patch.object(handler, "_ddb", fake_ddb), patch.object(handler, "_s3", fake_s3):
            resp = handler._route(
                "POST",
                "/api/admin/uploads",
                {
                    "hash": PID,
                    "contentType": "image/jpeg",
                    "filename": "test.jpg",
                    "edits": {
                        "preset": "ifok",
                        "adjustments": {"shadows": 30, "blacks": -15, "contrast": 17},
                        "rotate90": 90,
                        "straighten": 3.5,
                        "crop": {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8},
                    },
                },
                CLAIMS,
            )
        self.assertEqual(resp["statusCode"], 200)
        vals = fake_ddb.update_item.call_args.kwargs["ExpressionAttributeValues"]
        self.assertIn(":edits", vals)
        self.assertEqual(vals[":edits"]["preset"], "ifok")
        self.assertEqual(vals[":edits"]["adjustments"], {"shadows": 30, "blacks": -15})
        self.assertEqual(vals[":edits"]["rotate90"], 90)
        self.assertEqual(vals[":edits"]["straighten"], Decimal("3.5"))

    def test_get_photo_original_requires_auth_and_returns_presigned_url(self):
        unauth = handler._route("GET", f"/api/admin/photos/{PID}/original", None, None)
        self.assertEqual(unauth["statusCode"], 401)

        fake_ddb = MagicMock()
        fake_ddb.get_item.return_value = {
            "Item": {
                "pk": "PHOTO",
                "sk": PID,
                "ext": "jpg",
                "width": 1600,
                "height": 1200,
                "edits": {"preset": "ifok"},
            }
        }
        fake_s3 = MagicMock()
        fake_s3.generate_presigned_url.return_value = "https://s3/signed-original"
        with patch.object(handler, "_ddb", fake_ddb), patch.object(handler, "_s3", fake_s3):
            resp = handler._route("GET", f"/api/admin/photos/{PID}/original", None, CLAIMS)
        self.assertEqual(resp["statusCode"], 200)
        body = json.loads(resp["body"])
        self.assertEqual(body["url"], "https://s3/signed-original")
        self.assertEqual(body["edits"], {"preset": "ifok"})

    def test_put_photo_edits_reprocesses_and_bumps_version(self):
        fake_ddb = MagicMock()
        fake_ddb.get_item.return_value = {
            "Item": {"pk": "PHOTO", "sk": PID, "ext": "jpg", "ready": True, "width": 1600, "height": 1200}
        }
        fake_ddb.update_item.return_value = {
            "Attributes": {
                "pk": "PHOTO",
                "sk": PID,
                "ext": "jpg",
                "ready": True,
                "width": 800,
                "height": 800,
                "editVersion": 1,
                "edits": {"preset": "ifok", "crop": {"x": Decimal("0"), "y": Decimal("0"), "w": Decimal("0.5"), "h": Decimal("0.5")}},
            }
        }
        fake_s3 = MagicMock()
        fake_lambda = MagicMock()
        fake_lambda.invoke.return_value = {
            "Payload": io.BytesIO(json.dumps({"width": 800, "height": 800, "editVersion": 1}).encode())
        }
        with (
            patch.object(handler, "_ddb", fake_ddb),
            patch.object(handler, "_s3", fake_s3),
            patch.object(handler, "_lambda", fake_lambda),
            patch.object(handler, "PROCESSOR_FUNCTION", "proc-fn"),
        ):
            resp = handler._route(
                "PUT",
                f"/api/admin/photos/{PID}/edits",
                {"edits": {"preset": "ifok", "crop": {"x": 0, "y": 0, "w": 0.5, "h": 0.5}}},
                CLAIMS,
            )

        self.assertEqual(resp["statusCode"], 200)
        body = json.loads(resp["body"])
        self.assertEqual(body["editVersion"], 1)
        self.assertTrue(body["url"].endswith(f"/images/{PID}-v1.jpg"))
        self.assertTrue(body["thumb"].endswith(f"/thumbs/{PID}-v1.jpg"))
        # Old unversioned derivatives cleaned up
        fake_s3.delete_objects.assert_called_once()
        deleted = {o["Key"] for o in fake_s3.delete_objects.call_args.kwargs["Delete"]["Objects"]}
        self.assertEqual(deleted, {f"display/{PID}.jpg", f"thumbs/{PID}.jpg"})

    def test_put_photo_edits_leaves_ddb_untouched_on_processor_error(self):
        fake_ddb = MagicMock()
        fake_ddb.get_item.return_value = {
            "Item": {"pk": "PHOTO", "sk": PID, "ext": "jpg", "ready": True}
        }
        fake_lambda = MagicMock()
        fake_lambda.invoke.return_value = {
            "FunctionError": "Unhandled",
            "Payload": io.BytesIO(b'{"errorMessage":"boom"}'),
        }
        with (
            patch.object(handler, "_ddb", fake_ddb),
            patch.object(handler, "_lambda", fake_lambda),
            patch.object(handler, "PROCESSOR_FUNCTION", "proc-fn"),
        ):
            resp = handler._route("PUT", f"/api/admin/photos/{PID}/edits", {"edits": {"preset": "ifok"}}, CLAIMS)

        self.assertEqual(resp["statusCode"], 502)
        fake_ddb.update_item.assert_not_called()


if __name__ == "__main__":
    unittest.main()
