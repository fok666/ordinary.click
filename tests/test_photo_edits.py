#!/usr/bin/env python3
"""Unit tests for lambda/processor/edits.py (geometry + iFok preset)."""

from __future__ import annotations

import os
import sys
import unittest
from decimal import Decimal

from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "lambda", "processor"))
import edits  # noqa: E402


class TestNormalizeEdits(unittest.TestCase):
    def test_neutral_returns_none(self):
        self.assertIsNone(edits.normalize_edits(None))
        self.assertIsNone(edits.normalize_edits({}))
        self.assertIsNone(edits.normalize_edits({
            "preset": None,
            "rotate90": 0,
            "straighten": 0,
            "crop": {"x": 0, "y": 0, "w": 1, "h": 1},
        }))

    def test_unknown_preset_dropped(self):
        self.assertIsNone(edits.normalize_edits({"preset": "unknown"}))
        self.assertEqual(edits.normalize_edits({"preset": "IFOK"}), {"preset": "ifok"})

    def test_decimal_and_clamping(self):
        out = edits.normalize_edits({
            "preset": "ifok",
            "rotate90": Decimal("90"),
            "straighten": Decimal("60.5"),
            "crop": {"x": Decimal("-0.2"), "y": Decimal("0.1"), "w": Decimal("1.5"), "h": Decimal("0.01")},
        })
        self.assertEqual(out["preset"], "ifok")
        self.assertEqual(out["rotate90"], 90)
        self.assertEqual(out["straighten"], 45.0)
        self.assertEqual(out["crop"]["x"], 0.0)
        self.assertEqual(out["crop"]["y"], 0.1)
        self.assertEqual(out["crop"]["w"], 1.0)
        self.assertEqual(out["crop"]["h"], edits.MIN_CROP_SIZE)

    def test_invalid_rotate90_ignored(self):
        self.assertIsNone(edits.normalize_edits({"rotate90": 45}))
        self.assertEqual(edits.normalize_edits({"rotate90": -90}), {"rotate90": 270})

    def test_adjustments_normalization_and_clamping(self):
        # Matching iFok defaults collapses back to just preset
        self.assertEqual(
            edits.normalize_edits({"preset": "ifok", "adjustments": dict(edits.PRESET_DEFAULTS["ifok"])}),
            {"preset": "ifok"},
        )
        # Overrides are clamped and only differing keys are stored
        out = edits.normalize_edits({
            "preset": "ifok",
            "adjustments": {"shadows": Decimal("140"), "blacks": -35, "contrast": 17, "sharpness": -10, "unknown": 5},
        })
        self.assertEqual(
            out,
            {"preset": "ifok", "adjustments": {"shadows": 100, "blacks": -35, "sharpness": 0}},
        )
        # Standalone adjustments work without a preset
        self.assertEqual(
            edits.normalize_edits({"adjustments": {"shadows": 25, "blacks": -10, "contrast": 0}}),
            {"adjustments": {"shadows": 25, "blacks": -10}},
        )
        # All-zero adjustments without preset collapse to None
        self.assertIsNone(edits.normalize_edits({"adjustments": {"shadows": 0, "blacks": 0}}))


class TestGeometry(unittest.TestCase):
    def test_rotate90_swaps_dimensions_clockwise(self):
        img = Image.new("RGB", (100, 60), (255, 0, 0))
        # Paint top-left pixel blue so we can verify clockwise 90deg moves it to top-right.
        img.putpixel((0, 0), (0, 0, 255))
        r90 = edits.apply_geometry(img, {"rotate90": 90})
        self.assertEqual(r90.size, (60, 100))
        self.assertEqual(r90.getpixel((59, 0)), (0, 0, 255))

    def test_straighten_has_no_black_corners(self):
        img = Image.new("RGB", (300, 200), (200, 150, 100))
        out = edits.apply_geometry(img, {"straighten": 12.5})
        w, h = out.size
        self.assertGreater(w, 150)
        self.assertGreater(h, 100)
        for corner in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
            self.assertEqual(out.getpixel(corner), (200, 150, 100))

    def test_normalized_crop(self):
        img = Image.new("RGB", (200, 100), (10, 20, 30))
        out = edits.apply_geometry(img, {"crop": {"x": 0.25, "y": 0.2, "w": 0.5, "h": 0.5}})
        self.assertEqual(out.size, (100, 50))


class TestIfokPreset(unittest.TestCase):
    def test_vignette_darkens_corners_relative_to_center(self):
        img = Image.new("RGB", (200, 150), (140, 140, 140))
        out = edits.apply_preset(img, {"preset": "ifok"})
        center = out.getpixel((100, 75))[0]
        corner = out.getpixel((2, 2))[0]
        self.assertLess(corner, center - 15)

    def test_rgba_preserves_alpha(self):
        img = Image.new("RGBA", (120, 120), (120, 140, 160, 128))
        out = edits.apply_preset(img, {"preset": "ifok"})
        self.assertEqual(out.mode, "RGBA")
        self.assertEqual(out.getpixel((60, 60))[3], 128)

    def test_grayscale_converts_cleanly(self):
        img = Image.new("L", (120, 120), 120)
        out = edits.apply_preset(img, {"preset": "ifok", "is_thumb": False})
        self.assertEqual(out.mode, "RGB")

    def test_no_preset_returns_same_image(self):
        img = Image.new("RGB", (80, 80), (100, 110, 120))
        out = edits.apply_preset(img, {"rotate90": 90})
        self.assertIs(out, img)

    def test_custom_shadows_and_blacks_affect_dark_tones(self):
        dark_img = Image.new("RGB", (60, 60), (24, 24, 24))
        lifted = edits.apply_preset(dark_img, {"adjustments": {"shadows": 60, "blacks": 40}})
        crushed = edits.apply_preset(dark_img, {"adjustments": {"shadows": -60, "blacks": -40}})
        self.assertGreater(lifted.getpixel((30, 30))[0], 24)
        self.assertLess(crushed.getpixel((30, 30))[0], 24)

    def test_ifok_override_can_disable_or_invert_vignette(self):
        img = Image.new("RGB", (120, 120), (140, 140, 140))
        no_vig = edits.apply_preset(img, {"preset": "ifok", "adjustments": {"vignette": 0}})
        self.assertAlmostEqual(no_vig.getpixel((2, 2))[0], no_vig.getpixel((60, 60))[0], delta=4)
        light_vig = edits.apply_preset(img, {"preset": "ifok", "adjustments": {"vignette": 40}})
        self.assertGreater(light_vig.getpixel((2, 2))[0], light_vig.getpixel((60, 60))[0] + 15)


if __name__ == "__main__":
    unittest.main()
