"""Non-destructive photo edit engine (geometry + Lightroom presets) in pure Pillow.

Applies framing (90-degree turns, straighten with zero-corner auto-inscribe,
normalized crop) and the `iFok` preset (replicated from iFok.xmp):
  Contrast +17, Shadows +9, Blacks +8, Clarity +12, Dehaze +15,
  Vibrance +6, Sharpness 150 (r=1.0), Post-Crop Vignette -23 (midpoint 50, feather 75).

Zero external dependencies beyond Pillow so the processor Lambda stays tiny.
"""

from __future__ import annotations

import math
from decimal import Decimal
from typing import Any

from PIL import Image, ImageChops, ImageFilter

SUPPORTED_PRESETS = frozenset({"ifok"})
MIN_CROP_SIZE = 0.05


def _to_float(val: Any, default: float) -> float:
    if isinstance(val, Decimal):
        return float(val)
    if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val):
        return float(val)
    return default


def inscribed_scale(width: float, height: float, degrees: float) -> float:
    """Scale factor for the largest centered W:H rectangle inscribed in a rotated WxH box."""
    rad = math.radians(abs(degrees))
    if rad < 1e-6 or width <= 0 or height <= 0:
        return 1.0
    c = math.cos(rad)
    s = math.sin(rad)
    return max(c + (width / height) * s, c + (height / width) * s)


def normalize_edits(raw: Any) -> dict[str, Any] | None:
    """Validate and normalize an edit recipe. Returns None when neutral or invalid."""
    if not isinstance(raw, dict):
        return None

    preset = raw.get("preset")
    if isinstance(preset, str):
        preset = preset.strip().lower()
    if preset not in SUPPORTED_PRESETS:
        preset = None

    raw_r90 = raw.get("rotate90", 0)
    try:
        r90 = int(raw_r90) % 360
    except (TypeError, ValueError):
        r90 = 0
    if r90 not in (0, 90, 180, 270):
        r90 = 0

    straighten = round(max(-45.0, min(45.0, _to_float(raw.get("straighten"), 0.0))), 2)
    if abs(straighten) < 0.05:
        straighten = 0.0

    crop_raw = raw.get("crop")
    x, y, w, h = 0.0, 0.0, 1.0, 1.0
    if isinstance(crop_raw, dict):
        x = max(0.0, min(1.0 - MIN_CROP_SIZE, _to_float(crop_raw.get("x"), 0.0)))
        y = max(0.0, min(1.0 - MIN_CROP_SIZE, _to_float(crop_raw.get("y"), 0.0)))
        w = max(MIN_CROP_SIZE, min(1.0 - x, _to_float(crop_raw.get("w"), 1.0)))
        h = max(MIN_CROP_SIZE, min(1.0 - y, _to_float(crop_raw.get("h"), 1.0)))
        x, y, w, h = round(x, 5), round(y, 5), round(w, 5), round(h, 5)

    has_crop = abs(x) > 1e-4 or abs(y) > 1e-4 or abs(w - 1.0) > 1e-4 or abs(h - 1.0) > 1e-4
    if preset is None and r90 == 0 and straighten == 0.0 and not has_crop:
        return None

    out: dict[str, Any] = {}
    if preset is not None:
        out["preset"] = preset
    if r90:
        out["rotate90"] = r90
    if straighten:
        out["straighten"] = straighten
    if has_crop:
        out["crop"] = {"x": x, "y": y, "w": w, "h": h}
    return out


# ---------------------------------------------------------------------------
# Geometry: rotate90 -> straighten (auto-inscribed) -> normalized crop
# ---------------------------------------------------------------------------

def apply_geometry(img: Image.Image, edits: dict[str, Any] | None) -> Image.Image:
    """Apply quarter-turns, straighten, and normalized crop to an oriented image."""
    norm = normalize_edits(edits)
    if not norm:
        return img

    out = img
    r90 = norm.get("rotate90", 0)
    if r90 == 90:
        out = out.transpose(Image.Transpose.ROTATE_270)
    elif r90 == 180:
        out = out.transpose(Image.Transpose.ROTATE_180)
    elif r90 == 270:
        out = out.transpose(Image.Transpose.ROTATE_90)

    straighten = norm.get("straighten", 0.0)
    if straighten:
        w, h = out.size
        scale = inscribed_scale(w, h, straighten)
        # Pillow rotate() is counter-clockwise; negate for clockwise degrees.
        rotated = out.rotate(-straighten, resample=Image.Resampling.BICUBIC, expand=True)
        rw, rh = rotated.size
        cw = max(1, int(round(w / scale)))
        ch = max(1, int(round(h / scale)))
        left = max(0, (rw - cw) // 2)
        top = max(0, (rh - ch) // 2)
        out = rotated.crop((left, top, min(rw, left + cw), min(rh, top + ch)))

    crop = norm.get("crop")
    if crop:
        w, h = out.size
        left = max(0, min(w - 1, int(round(crop["x"] * w))))
        top = max(0, min(h - 1, int(round(crop["y"] * h))))
        right = max(left + 1, min(w, int(round((crop["x"] + crop["w"]) * w))))
        bottom = max(top + 1, min(h, int(round((crop["y"] + crop["h"]) * h))))
        if (left, top, right, bottom) != (0, 0, w, h):
            out = out.crop((left, top, right, bottom))

    return out


# ---------------------------------------------------------------------------
# iFok preset (pure Pillow C ops)
# ---------------------------------------------------------------------------

def _build_ifok_tone_lut() -> list[int]:
    """256-entry 1D tone LUT: Blacks +8, Shadows +9, Contrast +17."""
    lut: list[int] = []
    for i in range(256):
        t = i / 255.0
        # Blacks +8: gentle toe lift
        t = t + 0.024 * ((1.0 - t) ** 4)
        # Shadows +9: smooth shadow-region lift
        t = t + 0.036 * (4.0 * t * ((1.0 - t) ** 3))
        # Contrast +17: smooth S-curve around 0.5
        t = t + 0.045 * math.sin(2.0 * math.pi * (t - 0.5))
        lut.append(max(0, min(255, int(round(t * 255.0)))))
    return lut


def _build_ifok_vibrance_lut() -> list[int]:
    """256-entry saturation LUT for Vibrance +6 (boosts muted tones more than saturated ones)."""
    lut: list[int] = []
    for i in range(256):
        s = i / 255.0
        s_out = s + 0.09 * s * (1.0 - s)
        lut.append(max(0, min(255, int(round(s_out * 255.0)))))
    return lut


def _build_ifok_vignette_mask(size: int = 128) -> Image.Image:
    """Post-Crop Vignette (-23, midpoint 50, feather 75, roundness 0) as an L mask."""
    buf = bytearray(size * size)
    inv = 2.0 / (size - 1)
    inner = 0.45
    span = math.sqrt(2.0) - inner
    idx = 0
    for y in range(size):
        v = y * inv - 1.0
        v2 = v * v
        for x in range(size):
            u = x * inv - 1.0
            r = math.sqrt(u * u + v2)
            t = max(0.0, min(1.0, (r - inner) / span))
            smooth = t * t * (3.0 - 2.0 * t)
            factor = 1.0 - 0.23 * smooth
            buf[idx] = max(0, min(255, int(round(factor * 255.0))))
            idx += 1
    return Image.frombytes("L", (size, size), bytes(buf))


_IFOK_TONE_LUT = _build_ifok_tone_lut()
_IFOK_TONE_LUT_RGB = _IFOK_TONE_LUT * 3
_IFOK_VIBRANCE_LUT = _build_ifok_vibrance_lut()
_IFOK_VIGNETTE_MASK = _build_ifok_vignette_mask(128)
_IFOK_DEHAZE_SCALE_LUT = [int(round(i * 0.18)) for i in range(256)]


def _apply_ifok_rgb(rgb: Image.Image, *, is_thumb: bool = False) -> Image.Image:
    w, h = rgb.size
    short_edge = min(w, h)

    # 1. Tone LUT (Blacks +8, Shadows +9, Contrast +17)
    out = rgb.point(_IFOK_TONE_LUT_RGB)

    # 2. Dehaze (+15): dark-channel atmospheric veil subtraction
    # C' = C - 0.18 * blur(min(R,G,B)) * (1 - C)
    r, g, b = out.split()
    dark = ImageChops.darker(ImageChops.darker(r, g), b)
    haze_radius = max(4.0, short_edge / 40.0)
    haze = dark.filter(ImageFilter.GaussianBlur(radius=haze_radius)).point(_IFOK_DEHAZE_SCALE_LUT)
    haze_rgb = Image.merge("RGB", (haze, haze, haze))
    veil = ImageChops.multiply(ImageChops.invert(out), haze_rgb)
    out = ImageChops.subtract(out, veil)

    # 3. Clarity (+12): large-radius local midtone contrast
    clarity_radius = max(6.0, short_edge / 32.0)
    out = out.filter(ImageFilter.UnsharpMask(radius=clarity_radius, percent=18, threshold=2))

    # 4. Vibrance (+6): selective saturation lift on muted colors
    hue, sat, val = out.convert("HSV").split()
    sat = sat.point(_IFOK_VIBRANCE_LUT)
    out = Image.merge("HSV", (hue, sat, val)).convert("RGB")

    # 5. Sharpening (LR Sharpness 150, radius 1.0 — scaled gently on thumbs)
    if is_thumb:
        out = out.filter(ImageFilter.UnsharpMask(radius=0.8, percent=55, threshold=3))
    else:
        out = out.filter(ImageFilter.UnsharpMask(radius=1.0, percent=110, threshold=3))

    # 6. Post-Crop Vignette (-23, midpoint 50, feather 75, roundness 0)
    vig = _IFOK_VIGNETTE_MASK.resize((w, h), Image.Resampling.BILINEAR)
    vig_rgb = Image.merge("RGB", (vig, vig, vig))
    out = ImageChops.multiply(out, vig_rgb)

    return out


def apply_preset(img: Image.Image, edits: dict[str, Any] | None, *, is_thumb: bool = False) -> Image.Image:
    """Apply the selected color/tone preset (post-crop)."""
    norm = normalize_edits(edits)
    if not norm or norm.get("preset") != "ifok":
        return img

    if img.mode == "RGBA":
        rgb = img.convert("RGB")
        alpha = img.getchannel("A")
        graded = _apply_ifok_rgb(rgb, is_thumb=is_thumb)
        graded.putalpha(alpha)
        return graded

    rgb = img if img.mode == "RGB" else img.convert("RGB")
    return _apply_ifok_rgb(rgb, is_thumb=is_thumb)
