"""Unit tests for the image processor Lambda. Run: python3 tests/test_processor.py

Lives in tests/, not in lambda/processor/, so it stays out of the deploy zip.
"""

from __future__ import annotations

import io
import os
import sys
import time
import unittest
from decimal import Decimal
from unittest.mock import MagicMock, patch

# Configure environment before importing handler
os.environ.setdefault("IMAGE_BUCKET", "test-image-bucket")
os.environ.setdefault("CATALOG_TABLE", "test-catalog-table")
os.environ.setdefault("LOG_LEVEL", "ERROR")
os.environ.setdefault("AWS_DEFAULT_REGION", "eu-west-1")
os.environ.setdefault("AWS_REGION", "eu-west-1")
# Hermetic: never read the developer's ~/.aws profiles (e.g. `aws login` provider)
os.environ["AWS_CONFIG_FILE"] = os.devnull
os.environ["AWS_SHARED_CREDENTIALS_FILE"] = os.devnull
os.environ.pop("AWS_PROFILE", None)
os.environ.setdefault("AWS_ACCESS_KEY_ID", "testing")
os.environ.setdefault("AWS_SECRET_ACCESS_KEY", "testing")

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "lambda", "processor"))

from PIL import Image, ImageDraw
import handler


class TestExtractGPS(unittest.TestCase):
    """Test EXIF GPS metadata extraction."""

    def _create_image_with_gps(self, lat: float, lon: float) -> Image.Image:
        img = Image.new("RGB", (100, 100), color=(200, 100, 50))
        exif = img.getexif()
        # GPSInfo tag ID is 34853 (0x8825)
        gps_ifd = exif.get_ifd(0x8825)

        from fractions import Fraction

        def _to_dms(deg_float: float):
            deg = int(abs(deg_float))
            min_float = (abs(deg_float) - deg) * 60.0
            minute = int(min_float)
            sec = round((min_float - minute) * 60.0, 4)
            return (Fraction(deg, 1), Fraction(minute, 1), Fraction(int(sec * 10000), 10000))

        gps_ifd[1] = "S" if lat < 0 else "N"
        gps_ifd[2] = _to_dms(lat)
        gps_ifd[3] = "W" if lon < 0 else "E"
        gps_ifd[4] = _to_dms(lon)

        out = io.BytesIO()
        img.save(out, format="JPEG", exif=exif)
        out.seek(0)
        return Image.open(out)

    def test_extract_gps_valid(self):
        # Zurich coordinates: ~47.3769 N, 8.5417 E
        img = self._create_image_with_gps(47.3769, 8.5417)
        gps = handler._extract_gps(img)
        self.assertIsNotNone(gps)
        lat, lon = gps
        self.assertAlmostEqual(lat, 47.3769, places=3)
        self.assertAlmostEqual(lon, 8.5417, places=3)

    def test_extract_gps_southern_western_hemisphere(self):
        # Buenos Aires coordinates: -34.6037 S, -58.3816 W
        img = self._create_image_with_gps(-34.6037, -58.3816)
        gps = handler._extract_gps(img)
        self.assertIsNotNone(gps)
        lat, lon = gps
        self.assertAlmostEqual(lat, -34.6037, places=3)
        self.assertAlmostEqual(lon, -58.3816, places=3)

    def test_extract_gps_none_when_missing(self):
        img = Image.new("RGB", (50, 50), color="white")
        self.assertIsNone(handler._extract_gps(img))


class TestResize(unittest.TestCase):
    """Test image resizing constraints and aspect ratio preservation."""

    def test_resize_smaller_than_max_is_not_scaled_up(self):
        img = Image.new("RGB", (300, 200), color="blue")
        resized = handler._resize(img, 400)
        self.assertEqual(resized.size, (300, 200))

    def test_resize_larger_than_max_landscape(self):
        img = Image.new("RGB", (3000, 1500), color="green")
        resized = handler._resize(img, 2048)
        self.assertEqual(resized.size, (2048, 1024))

    def test_resize_larger_than_max_portrait(self):
        img = Image.new("RGB", (1500, 3000), color="red")
        resized = handler._resize(img, 2048)
        self.assertEqual(resized.size, (1024, 2048))

    def test_resize_thumbnail(self):
        img = Image.new("RGB", (1200, 800), color="yellow")
        resized = handler._resize(img, 400)
        self.assertEqual(resized.size, (400, 267))


class TestEncode(unittest.TestCase):
    """Test format conversion and encoding options."""

    def test_encode_jpeg_rgb(self):
        img = Image.new("RGB", (100, 100), color="red")
        data, ct = handler._encode(img, "JPEG")
        self.assertEqual(ct, "image/jpeg")
        self.assertTrue(data.startswith(b"\xff\xd8"))

    def test_encode_jpeg_from_rgba_converts_mode(self):
        img = Image.new("RGBA", (100, 100), color=(255, 0, 0, 128))
        data, ct = handler._encode(img, "JPEG")
        self.assertEqual(ct, "image/jpeg")
        # Verify decoding back results in RGB
        with Image.open(io.BytesIO(data)) as decoded:
            self.assertEqual(decoded.mode, "RGB")

    def test_encode_png(self):
        img = Image.new("RGBA", (100, 100), color=(0, 255, 0, 200))
        data, ct = handler._encode(img, "PNG")
        self.assertEqual(ct, "image/png")
        self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))

    def test_encode_webp(self):
        img = Image.new("RGB", (100, 100), color="blue")
        data, ct = handler._encode(img, "WEBP")
        self.assertEqual(ct, "image/webp")
        self.assertTrue(data.startswith(b"RIFF"))


class TestMarkReady(unittest.TestCase):
    """Test DynamoDB photo update behavior."""

    @patch.object(handler, "_ddb")
    def test_mark_ready_without_gps(self, mock_ddb):
        handler._mark_ready("test_id_1", "jpg", 1600, 1200, None)
        mock_ddb.update_item.assert_called_once()
        call_kwargs = mock_ddb.update_item.call_args.kwargs
        self.assertEqual(call_kwargs["Key"], {"pk": "PHOTO", "sk": "test_id_1"})
        self.assertIn("width = :w", call_kwargs["UpdateExpression"])
        self.assertEqual(call_kwargs["ExpressionAttributeValues"][":w"], 1600)
        self.assertEqual(call_kwargs["ExpressionAttributeValues"][":h"], 1200)
        self.assertEqual(call_kwargs["ExpressionAttributeValues"][":ext"], "jpg")
        self.assertNotIn(":lat", call_kwargs["ExpressionAttributeValues"])

    @patch.object(handler, "_ddb")
    def test_mark_ready_with_gps(self, mock_ddb):
        handler._mark_ready("test_id_2", "png", 800, 600, (47.3769123, 8.5417456))
        mock_ddb.update_item.assert_called_once()
        call_kwargs = mock_ddb.update_item.call_args.kwargs
        vals = call_kwargs["ExpressionAttributeValues"]
        self.assertEqual(vals[":lat"], Decimal("47.376912"))
        self.assertEqual(vals[":lon"], Decimal("8.541746"))

    @patch.object(handler, "_ddb")
    def test_mark_ready_with_ai_tags(self, mock_ddb):
        handler._mark_ready("test_id_3", "jpg", 1200, 800, None, ai_tags=["mountain", "lake"])
        mock_ddb.update_item.assert_called_once()
        call_kwargs = mock_ddb.update_item.call_args.kwargs
        self.assertIn("ai_tags = :aitags", call_kwargs["UpdateExpression"])
        self.assertEqual(call_kwargs["ExpressionAttributeValues"][":aitags"], {"mountain", "lake"})
        self.assertNotIn("ADD categories", call_kwargs["UpdateExpression"])

    @patch.object(handler, "REKOGNITION_AUTO_MERGE", True)
    @patch.object(handler, "_ddb")
    def test_mark_ready_with_ai_tags_auto_merge(self, mock_ddb):
        handler._mark_ready("test_id_4", "jpg", 1200, 800, None, ai_tags=["nature", "forest"])
        mock_ddb.update_item.assert_called_once()
        call_kwargs = mock_ddb.update_item.call_args.kwargs
        self.assertIn("ai_tags = :aitags", call_kwargs["UpdateExpression"])
        self.assertIn("ADD categories :aitags", call_kwargs["UpdateExpression"])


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


class _InMemoryTable:
    """Item that applies SET (with if_not_exists) from update_item."""

    def __init__(self, item):
        self.item = dict(item)

    def update_item(self, **kw):
        import re
        names = kw.get("ExpressionAttributeNames", {})
        vals = kw.get("ExpressionAttributeValues", {})
        expr = kw["UpdateExpression"]
        body = expr[len("SET "):].split(" ADD ")[0]
        for clause in _split_top_level(body):
            target, _, rhs = clause.partition(" = ")
            name = names.get(target.strip(), target.strip())
            m = re.match(r"if_not_exists\(([^,]+),\s*([^)]+)\)$", rhs.strip())
            if m:
                if name not in self.item:
                    self.item[name] = vals[m.group(2).strip()]
            else:
                self.item[name] = vals[rhs.strip()]
        return {"Attributes": dict(self.item)}


class TestMarkReadyKeepsPreUploadGps(unittest.TestCase):
    """Pre-upload GPS on the item wins over the image's EXIF GPS."""

    def test_mark_ready_keeps_existing_gps_over_exif(self):
        photo_id = "a" * 64
        table = _InMemoryTable({
            "pk": "PHOTO",
            "sk": photo_id,
            "latitude": Decimal("46.5197"),
            "longitude": Decimal("7.9597"),
        })
        exif_image = TestExtractGPS("test_extract_gps_valid")._create_image_with_gps(47.3769, 8.5417)
        gps = handler._extract_gps(exif_image)
        self.assertIsNotNone(gps)
        with patch.object(handler, "_ddb", table):
            handler._mark_ready(photo_id, "jpg", 100, 100, gps)
        self.assertIs(table.item["ready"], True)
        self.assertEqual(table.item["latitude"], Decimal("46.5197"))
        self.assertEqual(table.item["longitude"], Decimal("7.9597"))


class TestRekognition(unittest.TestCase):
    """Test AWS Rekognition auto-tagging functions."""

    def test_normalize_tag(self):
        self.assertEqual(handler._normalize_tag("Mountain Peak"), "mountain-peak")
        self.assertEqual(handler._normalize_tag("Water_Sport!"), "water_sport")
        self.assertEqual(handler._normalize_tag("  Tree-Branch  "), "tree-branch")
        self.assertEqual(handler._normalize_tag("123 Sunset"), "123-sunset")

    def test_detect_labels_when_disabled(self):
        with patch.object(handler, "REKOGNITION_ENABLED", False):
            with patch.object(handler, "_rekognition") as mock_rek:
                result = handler._detect_labels(b"fake-bytes")
                self.assertEqual(result, [])
                mock_rek.detect_labels.assert_not_called()

    def test_detect_labels_success(self):
        mock_resp = {
            "Labels": [
                {"Name": "Landscape", "Confidence": 98.5},
                {"Name": "Mountain Peak", "Confidence": 94.2},
                {"Name": "Outdoors", "Confidence": 88.0},
            ]
        }
        with patch.object(handler, "REKOGNITION_ENABLED", True):
            with patch.object(handler, "REKOGNITION_MAX_LABELS", 2):
                with patch.object(handler, "_rekognition") as mock_rek:
                    mock_rek.detect_labels.return_value = mock_resp
                    result = handler._detect_labels(b"fake-bytes")
                    mock_rek.detect_labels.assert_called_once_with(
                        Image={"Bytes": b"fake-bytes"},
                        MaxLabels=2,
                        MinConfidence=handler.REKOGNITION_MIN_CONFIDENCE,
                    )
                    self.assertEqual(result, ["landscape", "mountain-peak"])

    def test_detect_labels_exception_handled_gracefully(self):
        with patch.object(handler, "REKOGNITION_ENABLED", True):
            with patch.object(handler, "_rekognition") as mock_rek:
                mock_rek.detect_labels.side_effect = Exception("AWS API error")
                result = handler._detect_labels(b"fake-bytes")
                self.assertEqual(result, [])


class TestProcessOneAndHandler(unittest.TestCase):
    """Test full processing pipeline with mocked S3 and DynamoDB."""

    def _create_sample_jpeg_bytes(self) -> bytes:
        img = Image.new("RGB", (1000, 800), color="purple")
        out = io.BytesIO()
        img.save(out, format="JPEG")
        return out.getvalue()

    @patch.object(handler, "_ddb", None)
    @patch.object(handler, "_mark_ready")
    @patch.object(handler, "_s3")
    def test_process_one_success(self, mock_s3, mock_mark_ready):
        raw_bytes = self._create_sample_jpeg_bytes()
        mock_s3.get_object.return_value = {"Body": io.BytesIO(raw_bytes)}

        photo_hash = "f" * 64
        key = f"originals/{photo_hash}.jpg"
        handler._process_one(key)

        # S3 get called for original
        mock_s3.get_object.assert_called_once_with(Bucket=handler.BUCKET, Key=key)

        # S3 put called twice: once for display, once for thumb
        self.assertEqual(mock_s3.put_object.call_count, 2)
        put_keys = [call.kwargs["Key"] for call in mock_s3.put_object.call_args_list]
        self.assertIn(f"display/{photo_hash}.jpg", put_keys)
        self.assertIn(f"thumbs/{photo_hash}.jpg", put_keys)

        # mark_ready called with dimensions
        mock_mark_ready.assert_called_once()
        self.assertEqual(mock_mark_ready.call_args[0][0], photo_hash)
        self.assertEqual(mock_mark_ready.call_args[0][1], "jpg")
        self.assertEqual(mock_mark_ready.call_args[0][2], 1000)
        self.assertEqual(mock_mark_ready.call_args[0][3], 800)

    @patch.object(handler, "_process_one")
    def test_handler_event_processing(self, mock_process):
        event = {
            "Records": [
                {"s3": {"object": {"key": "originals/img1.jpg"}}},
                {"s3": {"object": {"key": "originals/img2%2Bspace.jpg"}}},
            ]
        }
        res = handler.handler(event, None)
        self.assertEqual(res["processed"], 2)
        self.assertEqual(res["failures"], [])
        self.assertEqual(mock_process.call_count, 2)
        mock_process.assert_any_call("originals/img1.jpg")
        mock_process.assert_any_call("originals/img2+space.jpg")


def _exif_jpeg_bytes(top: dict | None = None, sub: dict | None = None) -> bytes:
    """JPEG with EXIF tags in IFD0 (`top`) and the Exif sub-IFD (`sub`)."""
    img = Image.new("RGB", (40, 40), color="white")
    exif = img.getexif()
    for tag, val in (top or {}).items():
        exif[tag] = val
    ifd = exif.get_ifd(0x8769)
    for tag, val in (sub or {}).items():
        ifd[tag] = val
    out = io.BytesIO()
    img.save(out, format="JPEG", exif=exif)
    return out.getvalue()


DTO, DTD, DT = 0x9003, 0x9004, 0x0132


class TestExtractTakenAt(unittest.TestCase):
    """EXIF capture time -> takenAt (YYYY-MM-DDTHH:MM, no zone)."""

    def _taken(self, top=None, sub=None):
        with Image.open(io.BytesIO(_exif_jpeg_bytes(top, sub))) as img:
            return handler._extract_taken_at(img)

    def test_prefers_date_time_original(self):
        self.assertEqual(
            self._taken(top={DT: "2019:01:01 01:01:01"},
                        sub={DTO: "2024:05:06 07:08:09", DTD: "2023:01:01 00:00:00"}),
            "2024-05-06T07:08",
        )

    def test_falls_back_to_date_time_digitized(self):
        self.assertEqual(
            self._taken(top={DT: "2019:01:01 01:01:01"}, sub={DTD: "2023:02:03 04:05:06"}),
            "2023-02-03T04:05",
        )

    def test_falls_back_to_ifd0_date_time(self):
        self.assertEqual(self._taken(top={DT: "2018:12:31 23:59:00"}), "2018-12-31T23:59")

    def test_invalid_original_falls_through_to_next_tag(self):
        self.assertEqual(
            self._taken(top={DT: "2018:12:31 23:59:00"}, sub={DTO: "0000:00:00 00:00:00"}),
            "2018-12-31T23:59",
        )

    def test_no_exif_returns_none(self):
        with Image.open(io.BytesIO(_exif_jpeg_bytes())) as img:
            self.assertIsNone(handler._extract_taken_at(img))
        self.assertIsNone(handler._extract_taken_at(Image.new("RGB", (10, 10))))

    def test_non_image_object_does_not_raise(self):
        self.assertIsNone(handler._extract_taken_at(object()))

    def test_parse_normalizes_and_tolerates_junk(self):
        p = handler._parse_exif_datetime
        self.assertEqual(p("2024:05:06 07:08:09"), "2024-05-06T07:08")
        self.assertEqual(p("2024:05:06 07:08"), "2024-05-06T07:08")
        self.assertEqual(p("2024:05:06 07:08:09\x00\x00"), "2024-05-06T07:08")
        self.assertEqual(p(" 2024:05:06 07:08:09 junk"), "2024-05-06T07:08")
        self.assertEqual(p(b"2024:05:06 07:08:09"), "2024-05-06T07:08")

    def test_parse_rejects_bad_values(self):
        p = handler._parse_exif_datetime
        for bad in (
            None, 42, "", "not a date", "0000:00:00 00:00:00", "2024:13:01 10:00:00",
            "2024:02:30 10:00:00", "2024:05:06 24:00:00", "1899:12:31 23:59:59",
            "2999:01:01 00:00:00", "2024-05-06T07:08:09",
        ):
            self.assertIsNone(p(bad), bad)

    def test_parse_allows_one_day_of_clock_skew(self):
        from datetime import datetime, timedelta
        soon = (datetime.now() + timedelta(hours=12)).strftime("%Y:%m:%d %H:%M:%S")
        self.assertIsNotNone(handler._parse_exif_datetime(soon))


class TestMarkReadyTakenAt(unittest.TestCase):
    """takenAt is written with if_not_exists so stored values win."""

    @patch.object(handler, "_ddb")
    def test_mark_ready_with_taken_at(self, mock_ddb):
        handler._mark_ready("test_id_5", "jpg", 10, 10, None, taken_at="2024-05-06T07:08")
        call_kwargs = mock_ddb.update_item.call_args.kwargs
        self.assertIn("takenAt = if_not_exists(takenAt, :taken)", call_kwargs["UpdateExpression"])
        self.assertEqual(call_kwargs["ExpressionAttributeValues"][":taken"], "2024-05-06T07:08")

    @patch.object(handler, "_ddb")
    def test_mark_ready_without_taken_at_omits_clause(self, mock_ddb):
        handler._mark_ready("test_id_6", "jpg", 10, 10, None)
        call_kwargs = mock_ddb.update_item.call_args.kwargs
        self.assertNotIn("takenAt", call_kwargs["UpdateExpression"])
        self.assertNotIn(":taken", call_kwargs["ExpressionAttributeValues"])

    def test_existing_taken_at_is_kept(self):
        table = _InMemoryTable({"pk": "PHOTO", "sk": "b" * 64, "takenAt": "2020-01-02T03:04"})
        with patch.object(handler, "_ddb", table):
            handler._mark_ready("b" * 64, "jpg", 10, 10, None, taken_at="2024-05-06T07:08")
        self.assertIs(table.item["ready"], True)
        self.assertEqual(table.item["takenAt"], "2020-01-02T03:04")

    @patch.object(handler, "_ddb", None)
    @patch.object(handler, "_mark_ready")
    @patch.object(handler, "_s3")
    def test_process_one_passes_exif_taken_at(self, mock_s3, mock_mark_ready):
        mock_s3.get_object.return_value = {
            "Body": io.BytesIO(_exif_jpeg_bytes(sub={DTO: "2021:07:08 09:10:11"}))
        }
        handler._process_one(f"originals/{'c' * 64}.jpg")
        self.assertEqual(mock_mark_ready.call_args.kwargs["taken_at"], "2021-07-08T09:10")


class TestRekognitionThumbnailPayload(unittest.TestCase):
    """Rekognition reuses the 400px thumbnail for JPEG/PNG and converts other formats to JPEG."""

    def _encode_source(self, fmt: str, size=(1200, 800), mode="RGB") -> bytes:
        img = Image.new(mode, size, color=(80, 140, 200) if mode == "RGB" else (80, 140, 200, 200))
        if fmt == "GIF":
            img = img.convert("P")
        out = io.BytesIO()
        img.save(out, format=fmt)
        return out.getvalue()

    def _run_process(self, fmt: str, ext: str, mode="RGB", enabled=True):
        raw = self._encode_source(fmt, mode=mode)
        photo_id = "d" * 64
        with (
            patch.object(handler, "REKOGNITION_ENABLED", enabled),
            patch.object(handler, "_ddb", None),
            patch.object(handler, "_s3") as mock_s3,
            patch.object(handler, "_rekognition") as mock_rek,
            patch.object(handler, "_mark_ready") as mock_ready,
        ):
            mock_s3.get_object.return_value = {"Body": io.BytesIO(raw)}
            mock_rek.detect_labels.return_value = {"Labels": [{"Name": "Sky", "Confidence": 95.0}]}
            handler._process_one(f"originals/{photo_id}.{ext}")
            puts = {c.kwargs["Key"]: c.kwargs["Body"] for c in mock_s3.put_object.call_args_list}
            return puts, mock_rek, mock_ready

    def test_jpeg_reuses_400px_thumb_bytes_directly(self):
        puts, mock_rek, mock_ready = self._run_process("JPEG", "jpg")
        sent = mock_rek.detect_labels.call_args.kwargs["Image"]["Bytes"]
        thumb = puts[f"thumbs/{'d' * 64}.jpg"]
        display = puts[f"display/{'d' * 64}.jpg"]
        self.assertEqual(sent, thumb)
        self.assertNotEqual(sent, display)
        with Image.open(io.BytesIO(sent)) as decoded:
            self.assertEqual(decoded.format, "JPEG")
            self.assertLessEqual(max(decoded.size), handler.THUMB_MAX)
        self.assertEqual(mock_ready.call_args.kwargs["ai_tags"], ["sky"])

    def test_png_reuses_400px_thumb_bytes_directly(self):
        puts, mock_rek, _ = self._run_process("PNG", "png", mode="RGBA")
        sent = mock_rek.detect_labels.call_args.kwargs["Image"]["Bytes"]
        thumb = puts[f"thumbs/{'d' * 64}.png"]
        self.assertEqual(sent, thumb)
        self.assertTrue(sent.startswith(b"\x89PNG\r\n\x1a\n"))

    def test_webp_converts_400px_thumb_to_jpeg_for_rekognition(self):
        puts, mock_rek, mock_ready = self._run_process("WEBP", "webp")
        sent = mock_rek.detect_labels.call_args.kwargs["Image"]["Bytes"]
        thumb = puts[f"thumbs/{'d' * 64}.webp"]
        self.assertTrue(thumb.startswith(b"RIFF"))
        self.assertTrue(sent.startswith(b"\xff\xd8"))
        with Image.open(io.BytesIO(sent)) as decoded:
            self.assertEqual(decoded.format, "JPEG")
            self.assertLessEqual(max(decoded.size), handler.THUMB_MAX)
        self.assertEqual(mock_ready.call_args.kwargs["ai_tags"], ["sky"])

    def test_gif_converts_400px_thumb_to_jpeg_for_rekognition(self):
        puts, mock_rek, _ = self._run_process("GIF", "gif")
        sent = mock_rek.detect_labels.call_args.kwargs["Image"]["Bytes"]
        thumb = puts[f"thumbs/{'d' * 64}.gif"]
        self.assertTrue(thumb.startswith(b"GIF"))
        self.assertTrue(sent.startswith(b"\xff\xd8"))
        with Image.open(io.BytesIO(sent)) as decoded:
            self.assertEqual(decoded.format, "JPEG")
            self.assertEqual(decoded.mode, "RGB")
            self.assertLessEqual(max(decoded.size), handler.THUMB_MAX)

    def test_disabled_skips_rekognition_and_conversion(self):
        with patch.object(handler, "_rekognition_bytes", wraps=handler._rekognition_bytes) as spy:
            _, mock_rek, mock_ready = self._run_process("WEBP", "webp", enabled=False)
            spy.assert_not_called()
            mock_rek.detect_labels.assert_not_called()
            self.assertEqual(mock_ready.call_args.kwargs["ai_tags"], [])



class TestLabelsOnDemand(unittest.TestCase):
    """handler({"detectLabels": "thumbs/<id>.<ext>"}): admin "Enhance" labels for a stored thumbnail."""

    KEY = f"thumbs/{'e' * 64}.webp"

    def _invoke(self, key, raw, labels=({"Name": "Mountain Range", "Confidence": 97.0},), enabled=False):
        with (
            patch.object(handler, "REKOGNITION_ENABLED", enabled),
            patch.object(handler, "_s3") as mock_s3,
            patch.object(handler, "_rekognition") as mock_rek,
        ):
            mock_s3.get_object.return_value = {"Body": io.BytesIO(raw)}
            mock_rek.detect_labels.return_value = {"Labels": list(labels)}
            out = handler.handler({"detectLabels": key}, None)
            return out, mock_s3, mock_rek

    def _img(self, fmt):
        out = io.BytesIO()
        img = Image.new("RGB", (300, 200), (10, 120, 30))
        (img.convert("P") if fmt == "GIF" else img).save(out, format=fmt)
        return out.getvalue()

    def test_runs_even_when_upload_tagging_is_disabled_and_converts_webp(self):
        out, mock_s3, mock_rek = self._invoke(self.KEY, self._img("WEBP"))
        self.assertEqual(out, {"labels": ["mountain-range"]})
        mock_s3.get_object.assert_called_once_with(Bucket=handler.BUCKET, Key=self.KEY)
        sent = mock_rek.detect_labels.call_args.kwargs["Image"]["Bytes"]
        self.assertTrue(sent.startswith(b"\xff\xd8"))
        mock_s3.put_object.assert_not_called()

    def test_jpeg_bytes_are_sent_unchanged(self):
        raw = self._img("JPEG")
        _, _, mock_rek = self._invoke(f"thumbs/{'e' * 64}.jpg", raw)
        self.assertEqual(mock_rek.detect_labels.call_args.kwargs["Image"]["Bytes"], raw)

    def test_rejects_keys_outside_thumbs(self):
        for key in ("originals/" + "e" * 64 + ".jpg", "thumbs/../x.jpg", "thumbs/abc.jpg", "", None):
            with self.subTest(key=key), self.assertRaises(ValueError):
                self._invoke(key, b"")

    def test_rekognition_errors_propagate(self):
        with (
            patch.object(handler, "_s3") as mock_s3,
            patch.object(handler, "_rekognition") as mock_rek,
        ):
            mock_s3.get_object.return_value = {"Body": io.BytesIO(self._img("PNG"))}
            mock_rek.detect_labels.side_effect = RuntimeError("throttled")
            with self.assertRaises(RuntimeError):
                handler.handler({"detectLabels": f"thumbs/{'e' * 64}.png"}, None)


    def test_accepts_versioned_thumb_key(self):
        out, _, _ = self._invoke(f"thumbs/{'e' * 64}-v3.jpg", self._img("JPEG"))
        self.assertEqual(out, {"labels": ["mountain-range"]})


class TestPhotoEditsProcessing(unittest.TestCase):
    """Processor applies stored edits on upload and on synchronous reprocess."""

    PID = "f" * 64

    def _jpeg(self, size=(200, 100), color=(140, 140, 140)):
        buf = io.BytesIO()
        Image.new("RGB", size, color).save(buf, format="JPEG")
        return buf.getvalue()

    def test_upload_applies_stored_edits_and_records_cropped_size(self):
        raw = self._jpeg((200, 100))
        puts = {}
        fake_ddb = MagicMock()
        fake_ddb.get_item.return_value = {
            "Item": {
                "pk": "PHOTO",
                "sk": self.PID,
                "edits": {"preset": "ifok", "rotate90": 90, "crop": {"x": 0.0, "y": 0.0, "w": 1.0, "h": 0.5}},
            }
        }
        with (
            patch.object(handler, "_ddb", fake_ddb),
            patch.object(handler, "_s3") as mock_s3,
            patch.object(handler, "_mark_ready") as mock_ready,
            patch.object(handler, "REKOGNITION_ENABLED", False),
        ):
            mock_s3.get_object.return_value = {"Body": io.BytesIO(raw)}
            mock_s3.put_object.side_effect = lambda **kw: puts.__setitem__(kw["Key"], kw["Body"])
            handler._process_one(f"originals/{self.PID}.jpg")

        self.assertIn(f"display/{self.PID}.jpg", puts)
        self.assertIn(f"thumbs/{self.PID}.jpg", puts)
        # 200x100 rotated 90 -> 100x200, then crop h=0.5 -> 100x100
        self.assertEqual(mock_ready.call_args.args[2:4], (100, 100))

    def test_reprocess_writes_versioned_derivatives_and_skips_rekognition(self):
        raw = self._jpeg((300, 200))
        puts = {}
        with (
            patch.object(handler, "_s3") as mock_s3,
            patch.object(handler, "_mark_ready") as mock_ready,
            patch.object(handler, "_rekognition") as mock_rek,
            patch.object(handler, "REKOGNITION_ENABLED", True),
        ):
            mock_s3.get_object.return_value = {"Body": io.BytesIO(raw)}
            mock_s3.put_object.side_effect = lambda **kw: puts.__setitem__(kw["Key"], kw["Body"])
            out = handler.handler({
                "reprocess": {
                    "photoId": self.PID,
                    "ext": "jpg",
                    "editVersion": 2,
                    "edits": {"preset": "ifok", "crop": {"x": 0.1, "y": 0.1, "w": 0.5, "h": 0.5}},
                }
            }, None)

        self.assertEqual(out["width"], 150)
        self.assertEqual(out["height"], 100)
        self.assertEqual(out["editVersion"], 2)
        self.assertIn(f"display/{self.PID}-v2.jpg", puts)
        self.assertIn(f"thumbs/{self.PID}-v2.jpg", puts)
        mock_rek.detect_labels.assert_not_called()
        mock_ready.assert_called_once()

    def test_reprocess_rejects_invalid_payload(self):
        for spec in (None, {}, {"photoId": "bad", "ext": "jpg"}, {"photoId": self.PID, "ext": "../x"}):
            with self.subTest(spec=spec), self.assertRaises(ValueError):
                handler.handler({"reprocess": spec}, None)


if __name__ == "__main__":
    unittest.main()
