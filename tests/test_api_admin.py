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


class ReverseSet(set):
    """A set that always iterates in descending order, so an implementation
    that forgets to sort fails deterministically (plain set order depends on
    PYTHONHASHSEED)."""

    def __iter__(self):
        return iter(sorted(set.__iter__(self), reverse=True))


class FakeTable:
    """In-memory DynamoDB table: get_item, and update_item applying SET/REMOVE."""

    def __init__(self, item):
        self.item = dict(item)
        self.calls = []

    def get_item(self, Key):
        return {"Item": dict(self.item)}

    def update_item(self, **kw):
        import re
        self.calls.append(kw)
        expr = kw["UpdateExpression"]
        vals = kw.get("ExpressionAttributeValues", {})
        m_set = re.search(r"SET (.*?)(?: REMOVE |$)", expr)
        if m_set:
            for clause in m_set.group(1).split(", "):
                name, _, placeholder = clause.partition(" = ")
                value = vals[placeholder.strip()]
                if isinstance(value, set):
                    value = ReverseSet(value)
                self.item[name.strip()] = value
        m_rem = re.search(r"REMOVE (.*)$", expr)
        if m_rem:
            for name in m_rem.group(1).split(", "):
                self.item.pop(name.strip(), None)
        return {"Attributes": dict(self.item)}


class AdminAiTagsUpdateTest(unittest.TestCase):
    PID = "a" * 64

    def setUp(self):
        self._orig_ddb = handler._ddb
        self.addCleanup(setattr, handler, "_ddb", self._orig_ddb)

    def put(self, body, ai_tags=None, description="Pine #sunlight"):
        item = {"pk": "PHOTO", "sk": self.PID, "categories": {"nature"}, "description": description}
        if ai_tags is not None:
            item["ai_tags"] = ReverseSet(ai_tags)
        self.table = FakeTable(item)
        handler._ddb = self.table
        resp = handler._route("PUT", f"/api/admin/photos/{self.PID}", body, CLAIMS)
        self.assertEqual(resp["statusCode"], 200, resp)
        return json.loads(resp["body"])

    def test_put_stores_sorted_ai_tags_and_recomputes_tags(self):
        data = self.put(
            {"categories": ["nature", "pine"], "ai_tags": ["conifer", "wilderness"]},
            ai_tags=["conifer", "pine", "wilderness"],
        )
        self.assertEqual(data["categories"], ["nature", "pine"])
        self.assertEqual(data["tags"], ["nature", "pine", "sunlight"])
        self.assertEqual(data["ai_tags"], ["conifer", "wilderness"])
        self.assertEqual(self.table.item["categories"], {"nature", "pine"})
        self.assertEqual(self.table.item["ai_tags"], {"conifer", "wilderness"})

    def test_put_empty_ai_tags_removes_attribute(self):
        data = self.put({"categories": ["nature"], "ai_tags": []}, ai_tags=["conifer", "pine"])
        self.assertEqual(data["categories"], ["nature"])
        self.assertNotIn("ai_tags", data)
        self.assertNotIn("ai_tags", self.table.item)

    def test_put_only_blank_ai_tags_removes_attribute(self):
        data = self.put({"categories": ["nature"], "ai_tags": ["", "   "]}, ai_tags=["conifer", "pine"])
        self.assertNotIn("ai_tags", data)
        self.assertNotIn("ai_tags", self.table.item)

    def test_put_partially_blank_ai_tags_keeps_nonblank(self):
        data = self.put({"categories": ["nature"], "ai_tags": ["pine", "  "]}, ai_tags=["conifer", "pine"])
        self.assertEqual(data["ai_tags"], ["pine"])
        self.assertEqual(self.table.item["ai_tags"], {"pine"})

    def test_put_without_ai_tags_key_leaves_them_untouched(self):
        data = self.put(
            {"description": "New", "categories": ["nature", "alpine"]},
            ai_tags=["pine", "conifer"],
        )
        self.assertEqual(data["ai_tags"], ["conifer", "pine"])
        self.assertEqual(self.table.item["ai_tags"], {"conifer", "pine"})
        self.assertNotIn("ai_tags", self.table.calls[0]["UpdateExpression"])


class AdminAiTagsListingTest(unittest.TestCase):
    def setUp(self):
        self._orig_all_photos = handler._all_photos
        self.addCleanup(setattr, handler, "_all_photos", self._orig_all_photos)

    def test_listing_sorts_ai_tags_and_omits_absent_or_empty(self):
        a, b, c = "1" * 64, "2" * 64, "3" * 64
        handler._all_photos = lambda: [
            {"pk": "PHOTO", "sk": a, "ready": True, "createdAt": 3000, "ai_tags": ReverseSet({"pine", "conifer"})},
            {"pk": "PHOTO", "sk": b, "ready": True, "createdAt": 2000},
            {"pk": "PHOTO", "sk": c, "ready": True, "createdAt": 1000, "ai_tags": set()},
        ]
        resp = handler._route("GET", "/api/admin/photos", {}, CLAIMS)
        self.assertEqual(resp["statusCode"], 200, resp)
        by_id = {p["id"]: p for p in json.loads(resp["body"])["photos"]}
        self.assertEqual(by_id[a]["ai_tags"], ["conifer", "pine"])
        self.assertNotIn("ai_tags", by_id[b])
        self.assertNotIn("ai_tags", by_id[c])


class MultiItemFakeTable:
    """In-memory multi-item DynamoDB table for the bulk tag routes.

    query returns every PHOTO item (the Key condition is ignored). update_item
    applies SET x = :v, REMOVE x, ADD x :v and DELETE x :v with DynamoDB set
    semantics (an emptied set drops the attribute) and raises AssertionError
    with DynamoDB's message when one UpdateExpression targets the same
    document path in more than one clause.
    """

    def __init__(self, items):
        self.items = {i["sk"]: {k: (set(v) if isinstance(v, set) else v) for k, v in i.items()}
                      for i in items}
        self.update_calls = []

    def query(self, **kw):
        return {"Items": [{k: (set(v) if isinstance(v, set) else v) for k, v in i.items()}
                          for i in self.items.values()]}

    def update_item(self, **kw):
        import re
        self.update_calls.append(kw)
        expr = kw["UpdateExpression"]
        vals = kw.get("ExpressionAttributeValues", {})
        parts = re.split(r"\b(SET|REMOVE|ADD|DELETE)\b", expr)
        clauses = [(parts[i], parts[i + 1].strip()) for i in range(1, len(parts) - 1, 2)]
        seen = []
        for action, body in clauses:
            for piece in body.split(","):
                piece = piece.strip()
                if piece:
                    seen.append(piece.split()[0])
        if len(seen) != len(set(seen)):
            raise AssertionError(
                "ValidationException: Two document paths overlap with each other: " + expr)
        item = self.items[kw["Key"]["sk"]]
        for action, body in clauses:
            for piece in [x.strip() for x in body.split(",") if x.strip()]:
                if action == "SET":
                    name, _, ph = piece.partition(" = ")
                    value = vals[ph.strip()]
                    item[name.strip()] = set(value) if isinstance(value, set) else value
                elif action == "REMOVE":
                    item.pop(piece, None)
                else:
                    name, ph = piece.split()
                    cur = set(item.get(name, set()))
                    cur = cur | vals[ph] if action == "ADD" else cur - vals[ph]
                    if cur:
                        item[name] = cur
                    else:
                        item.pop(name, None)
        return {"Attributes": dict(item)}


class AdminBulkTagsTest(unittest.TestCase):
    def setUp(self):
        self._orig_ddb = handler._ddb
        self.addCleanup(setattr, handler, "_ddb", self._orig_ddb)

    def use(self, *items):
        self.table = MultiItemFakeTable([{"pk": "PHOTO", **i} for i in items])
        handler._ddb = self.table

    def call(self, method, path, body=None, claims=CLAIMS):
        resp = handler._route(method, path, body or {}, claims)
        return resp

    def test_tag_routes_without_claims_are_401_and_write_nothing(self):
        self.use({"sk": "p1", "categories": {"nature"}})
        for method, body in [("DELETE", {}), ("PUT", {"newName": "x"})]:
            with self.subTest(method=method):
                resp = self.call(method, "/api//admin/tags/nature", body, claims=None)
                self.assertEqual(resp["statusCode"], 401, resp)
                self.assertEqual(json.loads(resp["body"]), {"error": "unauthorized"})
                self.assertEqual(resp["headers"]["cache-control"], "no-store")
        self.assertEqual(self.table.update_calls, [])

    def test_rename_moves_every_fold_variant_across_ready_and_unready_photos(self):
        self.use(
            {"sk": "p1", "categories": {"iss", "space"}, "description": "Orbit #iss", "ready": True},
            {"sk": "p2", "categories": {"ISS", "night"}, "ready": False},
            {"sk": "p3", "categories": {"urban"}, "ready": True},
        )
        resp = self.call("PUT", "/api/admin/tags/iss", {"newName": "night"})
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(json.loads(resp["body"]), {"renamed": 2, "from": "iss", "to": "night"})
        items = self.table.items
        self.assertEqual(items["p1"]["categories"], {"night", "space"})
        self.assertEqual(items["p1"]["description"], "Orbit #iss")
        self.assertEqual(items["p2"]["categories"], {"night"})
        self.assertEqual(items["p3"]["categories"], {"urban"})
        self.assertNotIn("p3", [c["Key"]["sk"] for c in self.table.update_calls])

    def test_rename_to_case_variant_already_stored_dedupes(self):
        self.use({"sk": "p1", "categories": {"ISS", "iss"}, "ready": True})
        resp = self.call("PUT", "/api/admin/tags/iss", {"newName": "ISS"})
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(json.loads(resp["body"]), {"renamed": 1, "from": "iss", "to": "ISS"})
        self.assertEqual(self.table.items["p1"]["categories"], {"ISS"})

    def test_rename_skips_photo_whose_only_variant_is_already_the_target(self):
        self.use(
            {"sk": "p1", "categories": {"ISS"}, "ready": True},
            {"sk": "p2", "categories": {"iss", "space"}, "ready": True},
        )
        resp = self.call("PUT", "/api/admin/tags/iss", {"newName": "ISS"})
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(json.loads(resp["body"]), {"renamed": 1, "from": "iss", "to": "ISS"})
        self.assertEqual([c["Key"]["sk"] for c in self.table.update_calls], ["p2"])
        self.assertEqual(self.table.items["p1"]["categories"], {"ISS"})
        self.assertEqual(self.table.items["p2"]["categories"], {"ISS", "space"})

    def test_rename_via_categories_alias_decodes_percent_encoded_name(self):
        self.use({"sk": "p1", "categories": {"still life", "münchen"}, "ready": True})
        resp = self.call("PUT", "/api/admin/categories/still%20life", {"newName": "tabletop"})
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(json.loads(resp["body"]),
                         {"renamed": 1, "from": "still life", "to": "tabletop"})
        self.assertEqual(self.table.items["p1"]["categories"], {"münchen", "tabletop"})

    def test_delete_removes_tag_and_attribute_when_emptied_keeping_description(self):
        self.use({"sk": "p1", "categories": {"nature"}, "description": "Trees #nature", "ready": True})
        resp = self.call("DELETE", "/api/admin/tags/nature")
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(json.loads(resp["body"]), {"removed": 1, "category": "nature"})
        self.assertNotIn("categories", self.table.items["p1"])
        self.assertEqual(self.table.items["p1"]["description"], "Trees #nature")

    def test_delete_via_categories_alias_is_fold_insensitive(self):
        self.use(
            {"sk": "p1", "categories": {"München", "forest"}, "ready": True},
            {"sk": "p2", "categories": {"urban"}, "ready": True},
        )
        resp = self.call("DELETE", "/api/admin/categories/m%C3%BCnchen")
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(json.loads(resp["body"]), {"removed": 1, "category": "münchen"})
        self.assertEqual(self.table.items["p1"]["categories"], {"forest"})
        self.assertEqual(self.table.items["p2"]["categories"], {"urban"})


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
