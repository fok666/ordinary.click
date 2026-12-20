"""Admin route checks for the gallery API router. Run: python3 tests/test_api_admin.py

Lives in tests/, not in lambda/api/, so it stays out of the deploy zip.
"""

import json
import os
import re
import sys
import unittest
from decimal import Decimal
from unittest import mock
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


class AdminDetectLabelsTest(unittest.TestCase):
    """POST /api/admin/photos/<id>/labels: synchronous processor invoke, nothing stored."""

    PID = "a" * 64

    def setUp(self):
        for name in ("_ddb", "_lambda", "PROCESSOR_FUNCTION"):
            self.addCleanup(setattr, handler, name, getattr(handler, name))
        handler.PROCESSOR_FUNCTION = "ordinary-click-processor"
        self.table = FakeTable({"pk": "PHOTO", "sk": self.PID, "ready": True, "ext": "webp"})
        handler._ddb = self.table
        handler._lambda = MagicMock()
        self.respond({"labels": ["mountain", "sky"]})

    def respond(self, payload, function_error=None):
        body = MagicMock()
        body.read.return_value = json.dumps(payload).encode()
        resp = {"Payload": body}
        if function_error:
            resp["FunctionError"] = function_error
        handler._lambda.invoke.return_value = resp

    def post(self, pid=None, claims=CLAIMS):
        resp = handler._route("POST", f"/api/admin/photos/{pid or self.PID}/labels", {}, claims)
        return resp["statusCode"], json.loads(resp["body"]), resp

    def test_returns_labels_from_the_processor_for_the_thumbnail_and_stores_nothing(self):
        status, body, resp = self.post()
        self.assertEqual((status, body), (200, {"labels": ["mountain", "sky"]}))
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        kw = handler._lambda.invoke.call_args.kwargs
        self.assertEqual(kw["FunctionName"], "ordinary-click-processor")
        self.assertEqual(json.loads(kw["Payload"]), {"detectLabels": f"thumbs/{self.PID}.webp"})
        self.assertEqual(self.table.calls, [])

    def test_drops_labels_that_are_not_valid_tag_names(self):
        self.respond({"labels": ["ok", "", "-bad", 7, "x" * 65]})
        self.assertEqual(self.post()[1], {"labels": ["ok"]})

    def test_requires_auth(self):
        self.assertEqual(self.post(claims=None)[0], 401)
        handler._lambda.invoke.assert_not_called()

    def test_invalid_id_is_400(self):
        self.assertEqual(self.post(pid="nope")[0], 400)
        handler._lambda.invoke.assert_not_called()

    def test_missing_photo_is_404_and_unready_is_409(self):
        self.table.get_item = lambda Key: {}
        self.assertEqual(self.post()[0], 404)
        self.table = FakeTable({"pk": "PHOTO", "sk": self.PID})
        handler._ddb = self.table
        self.assertEqual(self.post()[0], 409)
        handler._lambda.invoke.assert_not_called()

    def test_unconfigured_is_503(self):
        handler.PROCESSOR_FUNCTION = ""
        self.assertEqual(self.post()[0], 503)

    def test_function_error_and_invoke_failure_are_502(self):
        self.respond({"errorMessage": "throttled"}, function_error="Unhandled")
        self.assertEqual(self.post()[:2], (502, {"error": "label detection failed"}))
        handler._lambda.invoke.side_effect = RuntimeError("timeout")
        self.assertEqual(self.post()[0], 502)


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
        self.query_calls = 0

    def query(self, **kw):
        self.query_calls += 1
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


class AdminBulkTagsRouteTest(unittest.TestCase):
    """POST /api/admin/tags/bulk: delete or merge many stored tags in one scan."""

    def setUp(self):
        self._orig_ddb = handler._ddb
        self.addCleanup(setattr, handler, "_ddb", self._orig_ddb)

    def use(self, *items):
        self.table = MultiItemFakeTable([{"pk": "PHOTO", **i} for i in items])
        handler._ddb = self.table

    def bulk(self, body, claims=CLAIMS):
        return handler._route("POST", "/api/admin/tags/bulk", body, claims)

    def assert_ok(self, resp, expected):
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        self.assertEqual(json.loads(resp["body"]), expected)

    def assert_400(self, resp, message):
        self.assertEqual(resp["statusCode"], 400, resp)
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        self.assertEqual(json.loads(resp["body"]), {"error": message})
        self.assertEqual(self.table.update_calls, [])

    def updated_ids(self):
        return [c["Key"]["sk"] for c in self.table.update_calls]

    # --- delete ---

    def test_delete_removes_fold_matches_from_every_photo_in_one_query(self):
        self.use(
            {"sk": "p1", "categories": {"alps", "peaks", "water"}, "description": "Hike #alps", "ready": True},
            {"sk": "p2", "categories": {"Alps"}, "ready": False},
            {"sk": "p3", "categories": {"urban"}, "ready": True},
        )
        resp = self.bulk({"op": "delete", "names": ["alps", "peaks"]})
        self.assert_ok(resp, {"op": "delete", "changed": 2, "names": ["alps", "peaks"], "done": True})
        items = self.table.items
        self.assertEqual(items["p1"]["categories"], {"water"})
        self.assertEqual(items["p1"]["description"], "Hike #alps")
        self.assertNotIn("categories", items["p2"])
        self.assertEqual(sorted(self.updated_ids()), ["p1", "p2"])
        self.assertNotIn("p3", self.updated_ids())
        self.assertEqual({c["UpdateExpression"] for c in self.table.update_calls},
                         {"DELETE categories :hits"})
        self.assertEqual(self.table.query_calls, 1)

    def test_delete_again_is_idempotent_and_writes_nothing(self):
        self.use(
            {"sk": "p1", "categories": {"water"}, "description": "Hike #alps", "ready": True},
            {"sk": "p2", "ready": False},
            {"sk": "p3", "categories": {"urban"}, "ready": True},
        )
        resp = self.bulk({"op": "delete", "names": ["alps", "peaks"]})
        self.assert_ok(resp, {"op": "delete", "changed": 0, "names": ["alps", "peaks"], "done": True})
        self.assertEqual(self.table.update_calls, [])

    def test_delete_collapses_fold_duplicate_names_to_the_first_spelling(self):
        self.use({"sk": "p1", "categories": {"Alps", "snow"}, "ready": True})
        resp = self.bulk({"op": "delete", "names": ["Alps", "alps", "ALPS"]})
        self.assert_ok(resp, {"op": "delete", "changed": 1, "names": ["Alps"], "done": True})
        self.assertEqual(self.table.items["p1"]["categories"], {"snow"})

    # --- merge ---

    def test_merge_replaces_fold_matches_with_into_in_one_set_per_photo(self):
        self.use(
            {"sk": "p1", "categories": {"alps", "peaks", "snow"}, "ready": True},
            {"sk": "p2", "categories": {"Peaks"}, "ready": False},
            {"sk": "p3", "categories": {"mountain"}, "ready": True},
        )
        resp = self.bulk({"op": "merge", "names": ["alps", "peaks"], "into": "mountain"})
        self.assert_ok(resp, {"op": "merge", "changed": 2, "names": ["alps", "peaks"],
                              "into": "mountain", "done": True})
        items = self.table.items
        self.assertEqual(items["p1"]["categories"], {"mountain", "snow"})
        self.assertEqual(items["p2"]["categories"], {"mountain"})
        self.assertEqual(items["p3"]["categories"], {"mountain"})
        self.assertEqual(sorted(self.updated_ids()), ["p1", "p2"])
        self.assertEqual({c["UpdateExpression"] for c in self.table.update_calls},
                         {"SET categories = :cats"})
        self.assertEqual(self.table.query_calls, 1)

    def test_merge_into_a_spelling_replaces_the_other_spellings_of_into(self):
        self.use(
            {"sk": "p1", "categories": {"ISS", "iss", "space"}},
            {"sk": "p2", "categories": {"ISS"}},
        )
        resp = self.bulk({"op": "merge", "names": ["iss"], "into": "ISS"})
        self.assert_ok(resp, {"op": "merge", "changed": 1, "names": ["iss"], "into": "ISS", "done": True})
        self.assertEqual(self.table.items["p1"]["categories"], {"ISS", "space"})
        self.assertEqual(self.updated_ids(), ["p1"])

    def test_merge_adopts_the_into_spelling_given_in_the_request(self):
        self.use(
            {"sk": "p1", "categories": {"woods", "Nature"}},
            {"sk": "p2", "categories": {"Nature", "lake"}},
        )
        resp = self.bulk({"op": "merge", "names": ["woods"], "into": "nature"})
        self.assert_ok(resp, {"op": "merge", "changed": 1, "names": ["woods"], "into": "nature", "done": True})
        self.assertEqual(self.table.items["p1"]["categories"], {"nature"})
        self.assertEqual(self.updated_ids(), ["p1"])

    def test_merge_again_is_idempotent_and_writes_nothing(self):
        self.use(
            {"sk": "p1", "categories": {"mountain", "snow"}, "ready": True},
            {"sk": "p2", "categories": {"mountain"}, "ready": False},
            {"sk": "p3", "categories": {"mountain"}, "ready": True},
        )
        resp = self.bulk({"op": "merge", "names": ["alps", "peaks"], "into": "mountain"})
        self.assert_ok(resp, {"op": "merge", "changed": 0, "names": ["alps", "peaks"],
                              "into": "mountain", "done": True})
        self.assertEqual(self.table.update_calls, [])

    def test_merge_trims_names_and_into_before_echoing_and_writing(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        resp = self.bulk({"op": "merge", "names": [" alps "], "into": "  Mountain "})
        self.assert_ok(resp, {"op": "merge", "changed": 1, "names": ["alps"],
                              "into": "Mountain", "done": True})
        self.assertEqual(self.table.items["p1"]["categories"], {"Mountain"})

    # --- validation ---

    def test_unknown_op_is_400_invalid_op(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        self.assert_400(self.bulk({"op": "rename", "names": ["alps"]}), "invalid op")

    def test_non_object_body_is_400_invalid_op(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        self.assert_400(self.bulk(["alps"]), "invalid op")

    def test_names_that_is_not_a_list_is_400(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        self.assert_400(self.bulk({"op": "delete", "names": "alps"}), "invalid category name(s)")

    def test_one_invalid_name_rejects_the_whole_request(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        self.assert_400(self.bulk({"op": "delete", "names": ["alps", "---"]}),
                        "invalid category name(s)")
        self.assertEqual(self.table.items["p1"]["categories"], {"alps"})

    def test_empty_names_is_400(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        self.assert_400(self.bulk({"op": "delete", "names": []}), "invalid category name(s)")

    def test_merge_without_into_is_400(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        self.assert_400(self.bulk({"op": "merge", "names": ["alps"]}), "invalid category name(s)")

    def test_more_than_500_names_is_400_too_many(self):
        self.use({"sk": "p1", "categories": {"t0"}})
        names = [f"t{i}" for i in range(501)]
        self.assert_400(self.bulk({"op": "delete", "names": names}), "too many names (max 500)")
        self.assertEqual(self.table.items["p1"]["categories"], {"t0"})

    def test_exactly_500_names_is_accepted(self):
        self.use({"sk": "p1", "categories": {"t0", "t499", "keep"}})
        names = [f"t{i}" for i in range(500)]
        resp = self.bulk({"op": "delete", "names": names})
        self.assert_ok(resp, {"op": "delete", "changed": 1, "names": names, "done": True})
        self.assertEqual(self.table.items["p1"]["categories"], {"keep"})

    def test_names_with_a_non_string_element_is_400(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        for names in ([1], [None], ["alps", 1], [["alps"]]):
            with self.subTest(names=names):
                self.assert_400(self.bulk({"op": "delete", "names": names}),
                                "invalid category name(s)")
        self.assertEqual(self.table.items["p1"]["categories"], {"alps"})

    def test_merge_with_non_string_into_is_400(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        for into in (1, None, ["x"]):
            with self.subTest(into=into):
                self.assert_400(self.bulk({"op": "merge", "names": ["alps"], "into": into}),
                                "invalid category name(s)")

    # --- routing and auth ---

    def test_bulk_without_claims_is_401_and_writes_nothing(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        resp = self.bulk({"op": "delete", "names": ["alps"]}, claims=None)
        self.assertEqual(resp["statusCode"], 401, resp)
        self.assertEqual(json.loads(resp["body"]), {"error": "unauthorized"})
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        self.assertEqual(self.table.update_calls, [])

    def test_put_on_tags_bulk_still_renames_the_tag_named_bulk(self):
        self.use({"sk": "p1", "categories": {"bulk"}})
        resp = handler._route("PUT", "/api/admin/tags/bulk", {"newName": "batch"}, CLAIMS)
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(json.loads(resp["body"]), {"renamed": 1, "from": "bulk", "to": "batch"})
        self.assertEqual(self.table.items["p1"]["categories"], {"batch"})

    def test_categories_bulk_has_no_alias(self):
        self.use({"sk": "p1", "categories": {"alps"}})
        resp = handler._route("POST", "/api/admin/categories/bulk",
                              {"op": "delete", "names": ["alps"]}, CLAIMS)
        self.assertEqual(resp["statusCode"], 404, resp)
        self.assertEqual(json.loads(resp["body"]), {"error": "not found"})
        self.assertEqual(self.table.update_calls, [])

    # --- time budget ---

    def _stub_clock_after_first_update(self):
        """monotonic reads 100.0 until the first update call returns, 120.0 after."""
        state = {"late": False}
        real_update = self.table.update_item

        def update_item(**kw):
            try:
                return real_update(**kw)
            finally:
                state["late"] = True

        self.table.update_item = update_item
        patcher = mock.patch.object(handler.time, "monotonic",
                                    side_effect=lambda: 120.0 if state["late"] else 100.0)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _stop_at_budget(self):
        self.use(
            {"sk": "p1", "categories": {"alps"}, "ready": True},
            {"sk": "p2", "categories": {"alps"}, "ready": True},
        )
        self._stub_clock_after_first_update()
        resp = self.bulk({"op": "delete", "names": ["alps"]})
        self.assert_ok(resp, {"op": "delete", "changed": 1, "names": ["alps"], "done": False})
        self.assertEqual(len(self.table.update_calls), 1)
        remaining = [k for k in ("p1", "p2") if self.table.items[k].get("categories") == {"alps"}]
        self.assertEqual(len(remaining), 1)

    def test_writes_stop_after_20_seconds_and_report_done_false(self):
        self._stop_at_budget()

    def test_budget_crossed_with_nothing_left_to_change_is_done_true(self):
        # p2 holds no named tag: reaching it past the budget must not report done false
        self.use(
            {"sk": "p1", "categories": {"alps"}, "ready": True},
            {"sk": "p2", "categories": {"urban"}, "ready": True},
        )
        self._stub_clock_after_first_update()
        resp = self.bulk({"op": "delete", "names": ["alps"]})
        self.assert_ok(resp, {"op": "delete", "changed": 1, "names": ["alps"], "done": True})
        self.assertEqual(self.updated_ids(), ["p1"])

    def test_merge_budget_crossed_with_only_unchanged_photos_left_is_done_true(self):
        # p2 already holds exactly the merged set: skipped, so nothing is left to write
        self.use(
            {"sk": "p1", "categories": {"iss", "space"}, "ready": True},
            {"sk": "p2", "categories": {"ISS"}, "ready": True},
        )
        self._stub_clock_after_first_update()
        resp = self.bulk({"op": "merge", "names": ["iss"], "into": "ISS"})
        self.assert_ok(resp, {"op": "merge", "changed": 1, "names": ["iss"],
                              "into": "ISS", "done": True})
        self.assertEqual(self.updated_ids(), ["p1"])

    def test_resend_after_budget_stop_finishes_the_remaining_photos(self):
        # state left by a budget-stopped request: p1 already cleaned, p2 still tagged
        self.use(
            {"sk": "p1", "ready": True},
            {"sk": "p2", "categories": {"alps"}, "ready": True},
        )
        patcher = mock.patch.object(handler.time, "monotonic", return_value=100.0)
        patcher.start()
        self.addCleanup(patcher.stop)
        resp = self.bulk({"op": "delete", "names": ["alps"]})
        self.assert_ok(resp, {"op": "delete", "changed": 1, "names": ["alps"], "done": True})
        self.assertEqual(len(self.table.update_calls), 1)
        self.assertNotIn("categories", self.table.items["p1"])
        self.assertNotIn("categories", self.table.items["p2"])


class CollectionCoverTest(unittest.TestCase):
    CID = "aabbccdd"
    A, B, C = "a" * 64, "b" * 64, "c" * 64

    def setUp(self):
        self._orig = (handler._all_photos, handler._all_collections, handler._ddb, handler.IMAGE_HOST)
        self.addCleanup(self._restore)
        handler.IMAGE_HOST = ""
        handler._all_photos = lambda: []
        handler._all_collections = lambda: []

    def _restore(self):
        handler._all_photos, handler._all_collections, handler._ddb, handler.IMAGE_HOST = self._orig

    def given(self, photos, cover=None, title="Summer Alps"):
        coll = {"pk": "COLLECTION", "sk": self.CID, "title": title}
        if cover:
            coll["coverPhotoId"] = cover
        items = [{"pk": "PHOTO", "sk": pid, "ready": ready, "ext": ext,
                  "collectionId": self.CID, "collectionOrder": order}
                 for pid, ready, ext, order in photos]
        handler._all_photos = lambda: items
        handler._all_collections = lambda: [coll]
        self.table = FakeTable(coll)
        handler._ddb = self.table

    def get(self, path):
        resp = handler._route("GET", path, {}, None)
        self.assertEqual(resp["statusCode"], 200, resp)
        return resp, json.loads(resp["body"])

    def entry(self, path):
        _, body = self.get(path)
        return next(c for c in body["collections"] if c["id"] == self.CID)

    def test_chosen_ready_cover_is_reported_in_catalog_and_collections(self):
        self.given([(self.A, True, "jpg", 0), (self.B, True, "png", 1)], cover=self.B)
        for path in ("/api/catalog", "/api/collections"):
            with self.subTest(path=path):
                e = self.entry(path)
                self.assertEqual(e["coverPhotoId"], self.B)
                self.assertEqual(e["cover"], f"/thumbs/{self.B}.png")
                self.assertEqual(e["coverFallback"], f"/images/{self.B}.png")
                self.assertEqual(e["count"], 2)

    def test_unset_cover_reports_null_and_falls_back_to_first_ready(self):
        self.given([(self.A, True, "jpg", 0)])
        e = self.entry("/api/collections")
        self.assertIsNone(e["coverPhotoId"])
        self.assertEqual(e["cover"], f"/thumbs/{self.A}.jpg")
        self.assertEqual(e["coverFallback"], f"/images/{self.A}.jpg")

    def test_fallback_is_lowest_collection_order_ready_member(self):
        # B sorts after A by id but has the lower collectionOrder; the stored cover is stale.
        self.given([(self.A, True, "jpg", 1), (self.B, True, "png", 0)], cover=self.C)
        for path in ("/api/catalog", "/api/collections"):
            with self.subTest(path=path):
                e = self.entry(path)
                self.assertIsNone(e["coverPhotoId"])
                self.assertEqual(e["cover"], f"/thumbs/{self.B}.png")
                self.assertEqual(e["coverFallback"], f"/images/{self.B}.png")
                self.assertEqual(e["count"], 2)

    def test_no_ready_members_reports_null_cover(self):
        for photos in ([], [(self.C, False, "jpg", 0)]):
            with self.subTest(members=len(photos)):
                self.given(photos, cover=self.C)
                for path in ("/api/catalog", "/api/collections"):
                    e = self.entry(path)
                    self.assertIsNone(e["coverPhotoId"])
                    self.assertIsNone(e["cover"])
                    self.assertIsNone(e["coverFallback"])
                    self.assertEqual(e["count"], 0)

    def test_not_ready_cover_is_ignored_in_catalog(self):
        self.given([(self.C, False, "jpg", 0), (self.A, True, "jpg", 1)], cover=self.C)
        e = self.entry("/api/catalog")
        self.assertIsNone(e["coverPhotoId"])
        self.assertEqual(e["cover"], f"/thumbs/{self.A}.jpg")
        self.assertEqual(e["coverFallback"], f"/images/{self.A}.jpg")
        self.assertEqual(e["count"], 1)
        self.assertNotIn(self.C, json.dumps(e))

    def test_detail_reports_chosen_ready_cover(self):
        self.given([(self.B, True, "png", 0)], cover=self.B)
        resp, body = self.get(f"/api/collections/{self.CID}")
        self.assertEqual(resp["headers"]["cache-control"], "public, max-age=60")
        self.assertEqual(body["id"], self.CID)
        self.assertEqual(body["title"], "Summer Alps")
        self.assertIsNone(body["description"])
        self.assertEqual(body["coverPhotoId"], self.B)
        self.assertIn(self.B, [i["id"] for i in body["images"]])

    def test_detail_not_ready_cover_is_null(self):
        self.given([(self.C, False, "jpg", 0)], cover=self.C)
        _, body = self.get(f"/api/collections/{self.CID}")
        self.assertIsNone(body["coverPhotoId"])

    def test_detail_stale_cover_is_null(self):
        self.given([(self.A, True, "jpg", 0)], cover=self.C)
        _, body = self.get(f"/api/collections/{self.CID}")
        self.assertIsNone(body["coverPhotoId"])

    def put(self, body, claims=CLAIMS, cover=None):
        self.given([], cover=cover)
        resp = handler._route("PUT", f"/api/admin/collections/{self.CID}", body, claims)
        return resp

    def test_put_valid_cover_persists_and_is_returned(self):
        resp = self.put({"title": "Summer Alps", "description": "Ridge hikes", "coverPhotoId": self.B})
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(self.table.item["coverPhotoId"], self.B)
        self.assertEqual(json.loads(resp["body"]), {
            "id": self.CID, "title": "Summer Alps", "description": "Ridge hikes",
            "coverPhotoId": self.B})

    def test_put_null_cover_clears_it(self):
        resp = self.put({"title": "Summer Alps", "description": "Ridge hikes", "coverPhotoId": None},
                        cover=self.B)
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertNotIn("coverPhotoId", self.table.item)
        self.assertEqual(json.loads(resp["body"]), {
            "id": self.CID, "title": "Summer Alps", "description": "Ridge hikes",
            "coverPhotoId": None})

    def test_put_empty_or_invalid_cover_clears_it(self):
        for value in ("", "not-a-hash"):
            with self.subTest(value=value):
                resp = self.put({"coverPhotoId": value}, cover=self.B)
                self.assertEqual(resp["statusCode"], 200, resp)
                self.assertIsNone(json.loads(resp["body"])["coverPhotoId"])
                self.assertNotIn("coverPhotoId", self.table.item)

    def test_put_without_claims_is_401_and_writes_nothing(self):
        resp = self.put({"coverPhotoId": self.B}, claims=None)
        self.assertEqual(resp["statusCode"], 401, resp)
        self.assertEqual(json.loads(resp["body"]), {"error": "unauthorized"})
        self.assertEqual(resp["headers"]["cache-control"], "no-store")
        self.assertEqual(self.table.calls, [])


def _split_top_level(text):
    """Split on commas that sit outside parentheses."""
    parts, depth, cur = [], 0, ""
    for ch in text:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            parts.append(cur.strip())
            cur = ""
        else:
            cur += ch
    if cur.strip():
        parts.append(cur.strip())
    return parts


class UploadFakeTable:
    """In-memory DynamoDB item: update_item applies SET (with if_not_exists)
    and ADD (set union), resolving ExpressionAttributeNames."""

    def __init__(self, item=None):
        self.item = dict(item or {})
        self.calls = []

    def update_item(self, **kw):
        self.calls.append(kw)
        expr = kw["UpdateExpression"]
        names = kw.get("ExpressionAttributeNames", {})
        vals = kw.get("ExpressionAttributeValues", {})

        def attr(token):
            token = token.strip()
            return names.get(token, token)

        m_add = re.search(r"\bADD (.*)$", expr)
        set_part = expr[len("SET "):] if expr.startswith("SET ") else ""
        if m_add:
            set_part = set_part[: set_part.index(" ADD ")] if " ADD " in set_part else set_part
        for clause in _split_top_level(set_part):
            target, _, rhs = clause.partition(" = ")
            name = attr(target)
            m = re.match(r"if_not_exists\(([^,]+),\s*([^)]+)\)$", rhs.strip())
            if m:
                if name not in self.item:
                    self.item[name] = vals[m.group(2).strip()]
            else:
                self.item[name] = vals[rhs.strip()]
        if m_add:
            for clause in _split_top_level(m_add.group(1)):
                target, _, placeholder = clause.partition(" ")
                name = attr(target)
                self.item[name] = set(self.item.get(name) or set()) | set(vals[placeholder.strip()])
        return {"Attributes": dict(self.item)}


H_UP = "a" * 64
CID1 = "0123456789abcdef0123456789abcdef"
CID2 = "fedcba9876543210fedcba9876543210"


class UploadMetadataTest(unittest.TestCase):
    """Characterization: POST /api/admin/uploads persists supplied metadata
    and re-uploads merge/replace it (the rules the dev server mirrors)."""

    def setUp(self):
        self._orig = (handler._ddb, handler._s3)
        self.addCleanup(self._restore)
        self.table = UploadFakeTable()
        handler._ddb = self.table
        handler._s3 = MagicMock()
        handler._s3.generate_presigned_post.return_value = {
            "url": "https://test-bucket.s3.amazonaws.com/",
            "fields": {"key": f"originals/{H_UP}.jpg"},
        }

    def _restore(self):
        handler._ddb, handler._s3 = self._orig

    def upload(self, **fields):
        body = {"hash": H_UP, "contentType": "image/jpeg"}
        body.update(fields)
        return handler._route("POST", "/api/admin/uploads", body, CLAIMS)

    def stored(self):
        return {
            "description": "Dawn #mist",
            "collectionId": CID1,
            "latitude": Decimal("46.5197"),
            "longitude": Decimal("7.9597"),
            "categories": {"nature"},
        }

    def test_persists_supplied_metadata_and_keeps_response_shape(self):
        resp = self.upload(
            filename="dawn.jpg",
            categories=["nature", "Nature", "alpine"],
            collectionId=CID1,
            description="Dawn #mist",
            latitude=46.5197,
            longitude=7.9597,
        )
        self.assertEqual(resp["statusCode"], 200, resp)
        body = json.loads(resp["body"])
        self.assertEqual(set(body), {"url", "fields", "key", "id"})
        self.assertEqual(body["id"], H_UP)
        item = self.table.item
        self.assertEqual(item["categories"], {"nature", "alpine"})
        self.assertEqual(item["collectionId"], CID1)
        self.assertEqual(item["description"], "Dawn #mist")
        self.assertEqual(item["latitude"], Decimal("46.5197"))
        self.assertEqual(item["longitude"], Decimal("7.9597"))

    def test_reupload_merges_categories_and_keeps_omitted_fields(self):
        self.table.item = self.stored()
        resp = self.upload(categories=["winter"])
        self.assertEqual(resp["statusCode"], 200, resp)
        item = self.table.item
        self.assertEqual(item["categories"], {"nature", "winter"})
        self.assertEqual(item["description"], "Dawn #mist")
        self.assertEqual(item["collectionId"], CID1)
        self.assertEqual(item["latitude"], Decimal("46.5197"))
        self.assertEqual(item["longitude"], Decimal("7.9597"))

    def test_reupload_replaces_supplied_description_collection_and_gps(self):
        self.table.item = self.stored()
        resp = self.upload(
            categories=["winter"],
            description="Second shoot",
            collectionId=CID2,
            latitude=47.3769,
            longitude=8.5417,
        )
        self.assertEqual(resp["statusCode"], 200, resp)
        item = self.table.item
        self.assertEqual(item["categories"], {"nature", "winter"})
        self.assertEqual(item["description"], "Second shoot")
        self.assertEqual(item["collectionId"], CID2)
        self.assertEqual(item["latitude"], Decimal("47.3769"))
        self.assertEqual(item["longitude"], Decimal("8.5417"))

    def test_zero_zero_coordinates_are_stored(self):
        resp = self.upload(latitude=0, longitude=0)
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(self.table.item["latitude"], Decimal("0"))
        self.assertEqual(self.table.item["longitude"], Decimal("0"))

    def test_out_of_range_latitude_pair_is_dropped(self):
        resp = self.upload(latitude=95, longitude=7.9597)
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertNotIn("latitude", self.table.item)
        self.assertNotIn("longitude", self.table.item)


class ReplaceMergeTest(unittest.TestCase):
    OLD = {"sk": ID1, "categories": {"alps", "hike"}, "description": "Ridge #summer",
           "collectionId": "aabbccdd", "collectionOrder": 3, "igMediaId": "1789",
           "latitude": Decimal("46.5"), "longitude": Decimal("7.9"),
           "takenAt": "2019-07-01T10:00", "createdAt": 1000, "source": "instagram",
           "filename": "ig-1789.jpg", "ai_tags": {"rock"}}

    def test_fills_gaps_on_a_fresh_upload(self):
        new = {"sk": ID2, "createdAt": 5000, "categories": set()}
        got = handler._replace_merge(self.OLD, new)
        self.assertEqual(got, {"categories": {"alps", "hike"}, "description": "Ridge #summer",
                               "collectionId": "aabbccdd", "collectionOrder": 3, "igMediaId": "1789",
                               "latitude": Decimal("46.5"), "longitude": Decimal("7.9"),
                               "takenAt": "2019-07-01T10:00", "createdAt": 1000})

    def test_new_values_win_and_exif_date_and_place_are_kept(self):
        new = {"sk": ID2, "description": "Mine", "collectionId": "11223344", "collectionOrder": 0,
               "latitude": Decimal("1"), "longitude": Decimal("2"), "takenAt": "2019-07-01T09:58",
               "createdAt": 500, "categories": {"lake"}}
        got = handler._replace_merge(self.OLD, new)
        self.assertEqual(got, {"categories": {"lake", "alps", "hike"}, "igMediaId": "1789"})

    def test_empty_old_values_never_blank_new_ones(self):
        got = handler._replace_merge({"sk": ID1, "description": ""}, {"sk": ID2, "description": "Keep"})
        self.assertEqual(got, {})

    def test_conflicting_instagram_links_raise(self):
        with self.assertRaises(ValueError):
            handler._replace_merge(self.OLD, {"sk": ID2, "igMediaId": "9999"})

    def test_idempotent_after_applying(self):
        new = {"sk": ID2, "createdAt": 5000}
        merged = {**new, **handler._replace_merge(self.OLD, new)}
        self.assertEqual(handler._replace_merge(self.OLD, merged), {})


class ReplaceRouteTest(unittest.TestCase):
    """POST /api/admin/photos/<oldId>/replace: gap-fill merge, then delete the old photo."""

    PATH = f"/api/admin/photos/{ID1}/replace"
    OLD = {"pk": "PHOTO", "sk": ID1, "ext": "jpg", "ready": True, "igMediaId": "1789",
           "categories": {"alps"}, "description": "Ridge", "createdAt": 1000}
    NEW = {"pk": "PHOTO", "sk": ID2, "ext": "jpg", "ready": True, "categories": set(), "createdAt": 5000}

    def setUp(self):
        self._orig = (handler._ddb, handler._s3, handler._all_collections)
        self.addCleanup(self._restore)
        self.items = {ID1: dict(self.OLD), ID2: dict(self.NEW)}
        self.collections = [{"pk": "COLLECTION", "sk": "aabbccdd", "coverPhotoId": ID1},
                            {"pk": "COLLECTION", "sk": "11223344", "coverPhotoId": ID3}]
        self.ledger = {}
        self.ddb = MagicMock()
        self.ddb.get_item.side_effect = lambda Key, **kw: (
            {"Item": self.items[Key["sk"]]} if Key["pk"] == "PHOTO" and Key["sk"] in self.items
            else {"Item": self.ledger[Key["sk"]]} if Key["pk"] == "IGMEDIA" and Key["sk"] in self.ledger
            else {})
        self.s3 = MagicMock()
        self.parent = MagicMock()
        self.parent.attach_mock(self.ddb, "ddb")
        self.parent.attach_mock(self.s3, "s3")
        handler._ddb, handler._s3 = self.ddb, self.s3
        handler._all_collections = lambda: self.collections

    def _restore(self):
        handler._ddb, handler._s3, handler._all_collections = self._orig

    def replace(self, body, claims=CLAIMS):
        return handler._route("POST", self.PATH, body, claims)

    def assert_nothing_written(self):
        self.ddb.update_item.assert_not_called()
        self.ddb.delete_item.assert_not_called()
        self.s3.delete_objects.assert_not_called()

    def test_requires_claims(self):
        resp = self.replace({"newId": ID2}, claims=None)
        self.assertEqual(resp["statusCode"], 401, resp)
        self.assert_nothing_written()

    def test_bad_ids_and_same_photo(self):
        for new_id, error in (("x", "invalid photo id"), (ID1, "same photo")):
            with self.subTest(new_id=new_id):
                resp = self.replace({"newId": new_id})
                self.assertEqual(resp["statusCode"], 400, resp)
                self.assertEqual(json.loads(resp["body"])["error"], error)
        self.s3.delete_objects.assert_not_called()
        self.ddb.delete_item.assert_not_called()

    def test_missing_old_is_404_and_missing_new_is_retryable(self):
        del self.items[ID1]
        resp = self.replace({"newId": ID2})
        self.assertEqual(resp["statusCode"], 404, resp)
        self.assertEqual(json.loads(resp["body"])["error"], "photo not found")
        self.items[ID1] = dict(self.OLD)
        del self.items[ID2]
        resp = self.replace({"newId": ID2})
        self.assertEqual(resp["statusCode"], 409, resp)
        self.assertEqual(json.loads(resp["body"]), {"error": "not ready", "retry": True})
        self.assert_nothing_written()

    def test_new_not_ready_is_retryable_and_writes_nothing(self):
        self.items[ID2]["ready"] = False
        resp = self.replace({"newId": ID2})
        self.assertEqual(resp["statusCode"], 409, resp)
        self.assertTrue(json.loads(resp["body"])["retry"])
        self.assert_nothing_written()

    def assert_ledger_call(self, call):
        """Ledger write: a missing row becomes a full imported row; only imported old/new rows re-point."""
        self.assertEqual(call["Key"], {"pk": "IGMEDIA", "sk": "1789"})
        self.assertEqual(call["UpdateExpression"], "SET #s = :imported, photoId = :new, updatedAt = :now")
        self.assertEqual(call["ConditionExpression"],
                         "attribute_not_exists(sk) OR (#s = :imported AND photoId IN (:old, :new))")
        self.assertEqual(call["ExpressionAttributeNames"], {"#s": "state"})
        vals = dict(call["ExpressionAttributeValues"])
        self.assertIsInstance(vals.pop(":now"), int)
        self.assertEqual(vals, {":imported": "imported", ":new": ID2, ":old": ID1})

    def test_absent_ledger_row_is_created_as_imported(self):
        # MagicMock does not evaluate conditions: an absent row passes `attribute_not_exists(sk)`,
        # so the update must carry state, photoId and updatedAt to upsert a complete row.
        resp = self.replace({"newId": ID2})
        self.assertEqual(resp["statusCode"], 200, resp)
        ledger = [c.kwargs for c in self.ddb.update_item.call_args_list if c.kwargs["Key"]["pk"] == "IGMEDIA"]
        self.assertEqual(len(ledger), 1)
        self.assert_ledger_call(ledger[0])
        self.ddb.delete_item.assert_called_once()

    def test_happy_path_moves_cover_ledger_and_deletes_old(self):
        resp = self.replace({"newId": ID2})
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(json.loads(resp["body"])["id"], ID2)

        calls = self.ddb.update_item.call_args_list
        self.assertEqual(len(calls), 3, calls)
        new_call, cover_call, ledger_call = (c.kwargs for c in calls)

        self.assertEqual(new_call["Key"], {"pk": "PHOTO", "sk": ID2})
        names, vals = new_call["ExpressionAttributeNames"], new_call["ExpressionAttributeValues"]
        set_by_attr = {names[n]: vals[v] for n, v in re.findall(r"(#\w+) = (:\w+)", new_call["UpdateExpression"])}
        self.assertEqual(set_by_attr, {"igMediaId": "1789", "description": "Ridge",
                                       "categories": {"alps"}, "createdAt": 1000})

        self.assertEqual(cover_call["Key"], {"pk": "COLLECTION", "sk": "aabbccdd"})
        self.assertEqual(cover_call["ExpressionAttributeValues"], {":new": ID2})
        self.assertIn("coverPhotoId", cover_call["UpdateExpression"])

        self.assertEqual(ledger_call["Key"], {"pk": "IGMEDIA", "sk": "1789"})
        self.assert_ledger_call(ledger_call)

        keys = [o["Key"] for o in self.s3.delete_objects.call_args.kwargs["Delete"]["Objects"]]
        # _delete_photo dedups its keys through a set (versioned derivatives), so order is not fixed.
        self.assertEqual(sorted(keys), sorted([f"originals/{ID1}.jpg", f"display/{ID1}.jpg", f"thumbs/{ID1}.jpg"]))
        self.assertEqual(self.ddb.delete_item.call_args.kwargs["Key"], {"pk": "PHOTO", "sk": ID1})
        self.assertEqual(new_call["ConditionExpression"], "attribute_exists(sk)")
        writes = [(c[0], c.kwargs.get("Key", {}).get("pk")) for c in self.parent.mock_calls
                  if c[0] in ("ddb.update_item", "ddb.delete_item", "s3.delete_objects")]
        self.assertEqual(writes, [("ddb.update_item", "PHOTO"), ("ddb.update_item", "COLLECTION"),
                                  ("ddb.update_item", "IGMEDIA"), ("s3.delete_objects", None),
                                  ("ddb.delete_item", "PHOTO")])

    def test_new_item_vanishing_mid_replace_is_retryable(self):
        class Conditional(Exception):
            response = {"Error": {"Code": "ConditionalCheckFailedException"}}

        def update(**kw):
            if kw["Key"]["pk"] == "PHOTO":
                raise Conditional()
        self.ddb.update_item.side_effect = update
        resp = self.replace({"newId": ID2})
        self.assertEqual(resp["statusCode"], 409, resp)
        self.assertEqual(json.loads(resp["body"]), {"error": "not ready", "retry": True})
        self.assertEqual(self.ddb.update_item.call_count, 1)
        self.ddb.delete_item.assert_not_called()
        self.s3.delete_objects.assert_not_called()

    def test_processing_failure_is_final_and_writes_nothing(self):
        self.items[ID2].update(ready=False, processingError="cannot identify image file")
        resp = self.replace({"newId": ID2})
        self.assertEqual(resp["statusCode"], 409, resp)
        self.assertEqual(json.loads(resp["body"]),
                         {"error": "processing failed: cannot identify image file"})
        self.assert_nothing_written()

    def test_ledger_precheck_refuses_before_any_write(self):
        for row in ({"pk": "IGMEDIA", "sk": "1789", "state": "skipped"},
                    {"pk": "IGMEDIA", "sk": "1789", "state": "imported", "photoId": ID3}):
            with self.subTest(row=row):
                self.ledger["1789"] = row
                resp = self.replace({"newId": ID2})
                self.assertEqual(resp["statusCode"], 409, resp)
                self.assertEqual(json.loads(resp["body"]), {"error": "instagram ledger changed"})
                self.assert_nothing_written()

    def test_ledger_precheck_allows_imported_row_for_old_or_new(self):
        for pid in (ID1, ID2):
            with self.subTest(photoId=pid):
                self.ddb.reset_mock()
                self.s3.reset_mock()
                self.items = {ID1: dict(self.OLD), ID2: dict(self.NEW)}
                self.ledger["1789"] = {"pk": "IGMEDIA", "sk": "1789", "state": "imported", "photoId": pid}
                resp = self.replace({"newId": ID2})
                self.assertEqual(resp["statusCode"], 200, resp)
                self.ddb.delete_item.assert_called_once()

    def test_ledger_changed_keeps_old(self):
        class Conditional(Exception):
            response = {"Error": {"Code": "ConditionalCheckFailedException"}}

        def update(**kw):
            if kw["Key"]["pk"] == "IGMEDIA":
                raise Conditional()
        self.ddb.update_item.side_effect = update
        resp = self.replace({"newId": ID2})
        self.assertEqual(resp["statusCode"], 409, resp)
        self.assertEqual(json.loads(resp["body"])["error"], "instagram ledger changed")
        self.ddb.delete_item.assert_not_called()
        self.s3.delete_objects.assert_not_called()

    def test_conflicting_links_write_nothing(self):
        self.items[ID2]["igMediaId"] = "9999"
        resp = self.replace({"newId": ID2})
        self.assertEqual(resp["statusCode"], 409, resp)
        self.assertEqual(json.loads(resp["body"])["error"], "instagram link conflict")
        self.assert_nothing_written()


class ConfigTest(unittest.TestCase):
    def test_config_cognito_uris_point_at_admin(self):
        resp = handler._route("GET", "/api/config", {}, None)
        self.assertEqual(resp["statusCode"], 200, resp)
        self.assertEqual(resp["headers"]["cache-control"], "public, max-age=300")
        cognito = json.loads(resp["body"])["cognito"]
        self.assertEqual(cognito["redirectUri"], "https://ordinary.click/admin/")
        self.assertEqual(cognito["logoutUri"], "https://ordinary.click/admin/")

    def test_google_client_id_only_when_set(self):
        saved = handler.GOOGLE_CLIENT_ID
        try:
            handler.GOOGLE_CLIENT_ID = ""
            body = json.loads(handler._route("GET", "/api/config", {}, None)["body"])
            self.assertNotIn("googleClientId", body)
            handler.GOOGLE_CLIENT_ID = "abc.apps.googleusercontent.com"
            body = json.loads(handler._route("GET", "/api/config", {}, None)["body"])
            self.assertEqual(body["googleClientId"], "abc.apps.googleusercontent.com")
        finally:
            handler.GOOGLE_CLIENT_ID = saved


if __name__ == "__main__":
    unittest.main()
