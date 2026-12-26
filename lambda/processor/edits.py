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

ADJUSTMENT_BOUNDS: dict[str, tuple[int, int]] = {
    "shadows": (-100, 100),
    "blacks": (-100, 100),
    "contrast": (-100, 100),
    "clarity": (-100, 100),
    "dehaze": (-100, 100),
    "vibrance": (-100, 100),
    "sharpness": (0, 150),
    "vignette": (-100, 100),
}

NEUTRAL_ADJUSTMENTS: dict[str, int] = {k: 0 for k in ADJUSTMENT_BOUNDS}

PRESET_DEFAULTS: dict[str, dict[str, int]] = {
    "ifok": {
        "shadows": 9,
        "blacks": 8,
        "contrast": 17,
        "clarity": 12,
        "dehaze": 15,
        "vibrance": 6,
        "sharpness": 150,
        "vignette": -23,
    },
}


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


def effective_adjustments(edits: dict[str, Any] | None) -> dict[str, int]:
    """Return resolved adjustment values (preset defaults overridden by adjustments)."""
    if not isinstance(edits, dict):
        return dict(NEUTRAL_ADJUSTMENTS)
    preset = edits.get("preset")
    if isinstance(preset, str):
        preset = preset.strip().lower()
    base = dict(PRESET_DEFAULTS[preset]) if preset in PRESET_DEFAULTS else dict(NEUTRAL_ADJUSTMENTS)
    raw_adj = edits.get("adjustments")
    if isinstance(raw_adj, dict):
        for key, (lo, hi) in ADJUSTMENT_BOUNDS.items():
            if key in raw_adj:
                val = _to_float(raw_adj.get(key), float("nan"))
                if math.isfinite(val):
                    base[key] = max(lo, min(hi, int(round(val))))
    return base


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

    base_adj = PRESET_DEFAULTS[preset] if preset in PRESET_DEFAULTS else NEUTRAL_ADJUSTMENTS
    clean_adj: dict[str, int] = {}
    raw_adj = raw.get("adjustments")
    if isinstance(raw_adj, dict):
        for key, (lo, hi) in ADJUSTMENT_BOUNDS.items():
            if key in raw_adj:
                val = _to_float(raw_adj.get(key), float("nan"))
                if math.isfinite(val):
                    clamped = max(lo, min(hi, int(round(val))))
                    if clamped != base_adj[key]:
                        clean_adj[key] = clamped

    has_crop = abs(x) > 1e-4 or abs(y) > 1e-4 or abs(w - 1.0) > 1e-4 or abs(h - 1.0) > 1e-4
    if preset is None and r90 == 0 and straighten == 0.0 and not has_crop and not clean_adj:
        return None

    out: dict[str, Any] = {}
    if preset is not None:
        out["preset"] = preset
    if clean_adj:
        out["adjustments"] = clean_adj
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
# Tone / color adjustments & iFok preset (pure Pillow C ops)
# ---------------------------------------------------------------------------

def _build_tone_lut(blacks: int, shadows: int, contrast: int) -> list[int]:
    """256-entry 1D tone LUT for Blacks, Shadows, and Contrast."""
    b_k = blacks * 0.003
    s_k = shadows * 0.004
    c_k = contrast * (0.045 / 17.0)
    lut: list[int] = []
    for i in range(256):
        t = i / 255.0
        if b_k:
            t = t + b_k * ((1.0 - t) ** 4)
        if s_k:
            t = t + s_k * (4.0 * t * ((1.0 - t) ** 3))
        if c_k:
            t = t + c_k * math.sin(2.0 * math.pi * (t - 0.5))
        lut.append(max(0, min(255, int(round(t * 255.0)))))
    return lut


def _build_ifok_tone_lut() -> list[int]:
    """256-entry 1D tone LUT: Blacks +8, Shadows +9, Contrast +17."""
    d = PRESET_DEFAULTS["ifok"]
    return _build_tone_lut(d["blacks"], d["shadows"], d["contrast"])


def _build_vibrance_lut(vibrance: int) -> list[int]:
    """256-entry saturation LUT (boosts or mutes low-saturation tones more than saturated ones)."""
    vib_k = vibrance * 0.015
    lut: list[int] = []
    for i in range(256):
        s = i / 255.0
        s_out = s + vib_k * s * (1.0 - s)
        lut.append(max(0, min(255, int(round(s_out * 255.0)))))
    return lut


def _build_vignette_smooth_grid(size: int = 128) -> list[float]:
    inv = 2.0 / (size - 1)
    inner = 0.45
    span = math.sqrt(2.0) - inner
    grid: list[float] = []
    for y in range(size):
        v = y * inv - 1.0
        v2 = v * v
        for x in range(size):
            u = x * inv - 1.0
            r = math.sqrt(u * u + v2)
            t = max(0.0, min(1.0, (r - inner) / span))
            grid.append(t * t * (3.0 - 2.0 * t))
    return grid


_VIGNETTE_GRID_SIZE = 128
_VIGNETTE_SMOOTH_GRID = _build_vignette_smooth_grid(_VIGNETTE_GRID_SIZE)


def _build_vignette_mask(vignette: int) -> Image.Image:
    """Post-Crop Vignette mask (size 128x128). For negative values: multiply factor; for positive: white blend alpha."""
    strength = abs(vignette) / 100.0
    buf = bytearray(_VIGNETTE_GRID_SIZE * _VIGNETTE_GRID_SIZE)
    if vignette < 0:
        for idx, smooth in enumerate(_VIGNETTE_SMOOTH_GRID):
            buf[idx] = max(0, min(255, int(round((1.0 - strength * smooth) * 255.0))))
    else:
        for idx, smooth in enumerate(_VIGNETTE_SMOOTH_GRID):
            buf[idx] = max(0, min(255, int(round((strength * smooth) * 255.0))))
    return Image.frombytes("L", (_VIGNETTE_GRID_SIZE, _VIGNETTE_GRID_SIZE), bytes(buf))


_IFOK_TONE_LUT = _build_ifok_tone_lut()
_IFOK_TONE_LUT_RGB = _IFOK_TONE_LUT * 3
_IFOK_VIBRANCE_LUT = _build_vibrance_lut(PRESET_DEFAULTS["ifok"]["vibrance"])
_IFOK_VIGNETTE_MASK = _build_vignette_mask(PRESET_DEFAULTS["ifok"]["vignette"])
_IFOK_DEHAZE_SCALE_LUT = [int(round(i * 0.18)) for i in range(256)]


def _apply_adjustments_rgb(rgb: Image.Image, adj: dict[str, int], *, is_thumb: bool = False) -> Image.Image:
    w, h = rgb.size
    short_edge = min(w, h)
    out = rgb

    # 1. Tone LUT (Blacks, Shadows, Contrast)
    blacks = adj["blacks"]
    shadows = adj["shadows"]
    contrast = adj["contrast"]
    if blacks or shadows or contrast:
        d = PRESET_DEFAULTS["ifok"]
        if blacks == d["blacks"] and shadows == d["shadows"] and contrast == d["contrast"]:
            tone_lut_rgb = _IFOK_TONE_LUT_RGB
        else:
            tone_lut_rgb = _build_tone_lut(blacks, shadows, contrast) * 3
        out = out.point(tone_lut_rgb)

    # 2. Dehaze: dark-channel atmospheric veil subtraction (positive) or veil lift (negative)
    dehaze = adj["dehaze"]
    if dehaze:
        r, g, b = out.split()
        dark = ImageChops.darker(ImageChops.darker(r, g), b)
        haze_radius = max(4.0, short_edge / 40.0)
        if dehaze == PRESET_DEFAULTS["ifok"]["dehaze"]:
            scale_lut = _IFOK_DEHAZE_SCALE_LUT
        else:
            scale = min(0.95, abs(dehaze) * 0.012)
            scale_lut = [int(round(i * scale)) for i in range(256)]
        haze = dark.filter(ImageFilter.GaussianBlur(radius=haze_radius)).point(scale_lut)
        haze_rgb = Image.merge("RGB", (haze, haze, haze))
        veil = ImageChops.multiply(ImageChops.invert(out), haze_rgb)
        out = ImageChops.subtract(out, veil) if dehaze > 0 else ImageChops.add(out, veil)

    # 3. Clarity: large-radius local midtone contrast
    clarity = adj["clarity"]
    if clarity:
        clarity_radius = max(6.0, short_edge / 32.0)
        if clarity > 0:
            pct = max(1, int(round(clarity * 1.5)))
            out = out.filter(ImageFilter.UnsharpMask(radius=clarity_radius, percent=pct, threshold=2))
        else:
            blurred = out.filter(ImageFilter.GaussianBlur(radius=clarity_radius))
            alpha = min(0.85, (-clarity) * 0.008)
            out = Image.blend(out, blurred, alpha)

    # 4. Vibrance: selective saturation lift/mute on less-saturated colors
    vibrance = adj["vibrance"]
    if vibrance:
        hue, sat, val = out.convert("HSV").split()
        vib_lut = _IFOK_VIBRANCE_LUT if vibrance == PRESET_DEFAULTS["ifok"]["vibrance"] else _build_vibrance_lut(vibrance)
        sat = sat.point(vib_lut)
        out = Image.merge("HSV", (hue, sat, val)).convert("RGB")

    # 5. Sharpening (0..150, scaled gently on thumbs)
    sharpness = adj["sharpness"]
    if sharpness > 0:
        radius = 0.8 if is_thumb else 1.0
        pct = max(1, int(round(sharpness * (55.0 / 150.0 if is_thumb else 110.0 / 150.0))))
        out = out.filter(ImageFilter.UnsharpMask(radius=radius, percent=pct, threshold=3))

    # 6. Post-Crop Vignette (-100..+100)
    vignette = adj["vignette"]
    if vignette:
        mask = _IFOK_VIGNETTE_MASK if vignette == PRESET_DEFAULTS["ifok"]["vignette"] else _build_vignette_mask(vignette)
        vig = mask.resize((w, h), Image.Resampling.BILINEAR)
        if vignette < 0:
            vig_rgb = Image.merge("RGB", (vig, vig, vig))
            out = ImageChops.multiply(out, vig_rgb)
        else:
            white = Image.new("RGB", (w, h), (255, 255, 255))
            out = Image.composite(white, out, vig)

    return out


def apply_preset(img: Image.Image, edits: dict[str, Any] | None, *, is_thumb: bool = False) -> Image.Image:
    """Apply the selected color/tone preset and custom adjustments (post-crop)."""
    norm = normalize_edits(edits)
    if not norm:
        return img
    adj = effective_adjustments(norm)
    if not any(adj.values()):
        return img

    if img.mode == "RGBA":
        rgb = img.convert("RGB")
        alpha = img.getchannel("A")
        graded = _apply_adjustments_rgb(rgb, adj, is_thumb=is_thumb)
        graded.putalpha(alpha)
        return graded

    rgb = img if img.mode == "RGB" else img.convert("RGB")
    return _apply_adjustments_rgb(rgb, adj, is_thumb=is_thumb)
