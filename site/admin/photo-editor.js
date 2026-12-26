// ordinary.click — Non-destructive photo editor (iFok preset + crop/rotate/straighten/zoom)
//
// Pure math + pixel pipeline helpers are exported for Node unit tests;
// createPhotoEditor() drives #photo-edit-modal in both upload-staging (batch)
// and existing-photo re-edit modes.

import { extractExifGps } from "./exif-gps.js";

export const MIN_CROP_SIZE = 0.05;
export const SUPPORTED_PRESETS = new Set(["ifok"]);

export const ADJUSTMENT_BOUNDS = Object.freeze({
  shadows: Object.freeze([-100, 100]),
  blacks: Object.freeze([-100, 100]),
  contrast: Object.freeze([-100, 100]),
  clarity: Object.freeze([-100, 100]),
  dehaze: Object.freeze([-100, 100]),
  vibrance: Object.freeze([-100, 100]),
  sharpness: Object.freeze([0, 150]),
  vignette: Object.freeze([-100, 100]),
});

export const ADJUSTMENT_KEYS = Object.freeze(Object.keys(ADJUSTMENT_BOUNDS));

export const NEUTRAL_ADJUSTMENTS = Object.freeze({
  shadows: 0,
  blacks: 0,
  contrast: 0,
  clarity: 0,
  dehaze: 0,
  vibrance: 0,
  sharpness: 0,
  vignette: 0,
});

export const PRESET_DEFAULTS = Object.freeze({
  ifok: Object.freeze({
    shadows: 9,
    blacks: 8,
    contrast: 17,
    clarity: 12,
    dehaze: 15,
    vibrance: 6,
    sharpness: 150,
    vignette: -23,
  }),
});

export const DEFAULT_UPLOAD_EDITS = Object.freeze({
  preset: "ifok",
  adjustments: Object.freeze({}),
  rotate90: 0,
  straighten: 0,
  crop: Object.freeze({ x: 0, y: 0, w: 1, h: 1 }),
});

export const NEUTRAL_EDITS = Object.freeze({
  preset: null,
  adjustments: Object.freeze({}),
  rotate90: 0,
  straighten: 0,
  crop: Object.freeze({ x: 0, y: 0, w: 1, h: 1 }),
});

export function effectiveAdjustments(raw = NEUTRAL_EDITS) {
  const preset = typeof raw?.preset === "string" && SUPPORTED_PRESETS.has(raw.preset.toLowerCase())
    ? raw.preset.toLowerCase()
    : null;
  const out = { ...(preset ? PRESET_DEFAULTS[preset] : NEUTRAL_ADJUSTMENTS) };
  const rawAdj = raw?.adjustments;
  if (rawAdj && typeof rawAdj === "object") {
    for (const key of ADJUSTMENT_KEYS) {
      if (key in rawAdj) {
        const n = Number(rawAdj[key]);
        if (Number.isFinite(n)) {
          const [lo, hi] = ADJUSTMENT_BOUNDS[key];
          out[key] = Math.max(lo, Math.min(hi, Math.round(n)));
        }
      }
    }
  }
  return out;
}

export function cloneEdits(raw = NEUTRAL_EDITS) {
  const c = raw?.crop || {};
  const preset = typeof raw?.preset === "string" && SUPPORTED_PRESETS.has(raw.preset.toLowerCase())
    ? raw.preset.toLowerCase()
    : null;
  const base = preset ? PRESET_DEFAULTS[preset] : NEUTRAL_ADJUSTMENTS;
  const adjustments = {};
  const rawAdj = raw?.adjustments;
  if (rawAdj && typeof rawAdj === "object") {
    for (const key of ADJUSTMENT_KEYS) {
      if (key in rawAdj) {
        const n = Number(rawAdj[key]);
        if (Number.isFinite(n)) {
          const [lo, hi] = ADJUSTMENT_BOUNDS[key];
          const clamped = Math.max(lo, Math.min(hi, Math.round(n)));
          if (clamped !== base[key]) adjustments[key] = clamped;
        }
      }
    }
  }
  return {
    preset,
    adjustments,
    rotate90: [0, 90, 180, 270].includes(((Number(raw?.rotate90) || 0) % 360 + 360) % 360)
      ? ((Number(raw?.rotate90) || 0) % 360 + 360) % 360
      : 0,
    straighten: Number.isFinite(Number(raw?.straighten))
      ? Math.round(Math.max(-45, Math.min(45, Number(raw.straighten))) * 100) / 100
      : 0,
    crop: clampCrop({
      x: Number.isFinite(Number(c.x)) ? Number(c.x) : 0,
      y: Number.isFinite(Number(c.y)) ? Number(c.y) : 0,
      w: Number.isFinite(Number(c.w)) ? Number(c.w) : 1,
      h: Number.isFinite(Number(c.h)) ? Number(c.h) : 1,
    }),
  };
}

export function clampCrop(crop) {
  const w = Math.max(MIN_CROP_SIZE, Math.min(1, Number.isFinite(crop?.w) ? crop.w : 1));
  const h = Math.max(MIN_CROP_SIZE, Math.min(1, Number.isFinite(crop?.h) ? crop.h : 1));
  const x = Math.max(0, Math.min(1 - w, Number.isFinite(crop?.x) ? crop.x : 0));
  const y = Math.max(0, Math.min(1 - h, Number.isFinite(crop?.y) ? crop.y : 0));
  return {
    x: Math.round(x * 1e5) / 1e5,
    y: Math.round(y * 1e5) / 1e5,
    w: Math.round(w * 1e5) / 1e5,
    h: Math.round(h * 1e5) / 1e5,
  };
}

/** Exact parity with lambda/processor/edits.py:normalize_edits (returns null when neutral). */
export function normalizeEdits(raw) {
  if (!raw || typeof raw !== "object") return null;
  const e = cloneEdits(raw);
  const straighten = Math.abs(e.straighten) < 0.05 ? 0 : e.straighten;
  const { x, y, w, h } = e.crop;
  const hasCrop = Math.abs(x) > 1e-4 || Math.abs(y) > 1e-4 || Math.abs(w - 1) > 1e-4 || Math.abs(h - 1) > 1e-4;
  const hasAdj = Object.keys(e.adjustments).length > 0;
  if (!e.preset && !hasAdj && !e.rotate90 && !straighten && !hasCrop) return null;
  const out = {};
  if (e.preset) out.preset = e.preset;
  if (hasAdj) out.adjustments = { ...e.adjustments };
  if (e.rotate90) out.rotate90 = e.rotate90;
  if (straighten) out.straighten = straighten;
  if (hasCrop) out.crop = { x, y, w, h };
  return out;
}

/** Largest centered W:H rectangle inscribed in a rotated WxH image (zero black corners). */
export function inscribedScale(width, height, degrees) {
  const rad = (Math.abs(degrees) * Math.PI) / 180;
  if (rad < 1e-6 || width <= 0 || height <= 0) return 1;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return Math.max(c + (width / height) * s, c + (height / width) * s);
}

/** Fit a centered crop box matching target pixel aspectRatio (w/h) inside the image. */
export function cropForAspect(currentCrop, aspectRatio, imgW, imgH) {
  if (!aspectRatio || !imgW || !imgH) return clampCrop(currentCrop);
  const c = clampCrop(currentCrop);
  const cx = c.x + c.w / 2;
  const cy = c.y + c.h / 2;
  const curPxW = c.w * imgW;
  const curPxH = c.h * imgH;
  let newPxW = curPxW;
  let newPxH = curPxW / aspectRatio;
  if (newPxH > imgH) {
    newPxH = imgH;
    newPxW = newPxH * aspectRatio;
  }
  if (newPxW > imgW) {
    newPxW = imgW;
    newPxH = newPxW / aspectRatio;
  }
  if (newPxH > curPxH && curPxH * aspectRatio <= imgW) {
    newPxH = curPxH;
    newPxW = curPxH * aspectRatio;
  }
  const w = Math.max(MIN_CROP_SIZE, Math.min(1, newPxW / imgW));
  const h = Math.max(MIN_CROP_SIZE, Math.min(1, newPxH / imgH));
  return clampCrop({ x: cx - w / 2, y: cy - h / 2, w, h });
}

export function zoomFromCrop(crop) {
  const c = clampCrop(crop);
  const z = 1 / Math.max(c.w, c.h);
  return Math.max(1, Math.min(3, Math.round(z * 100) / 100));
}

export function applyZoomToCrop(crop, zoom) {
  const c = clampCrop(crop);
  const z = Math.max(1, Math.min(3, Number(zoom) || 1));
  const cx = c.x + c.w / 2;
  const cy = c.y + c.h / 2;
  const ratio = c.w / c.h;
  let w, h;
  if (c.w >= c.h) {
    w = 1 / z;
    h = w / ratio;
    if (h > 1) {
      h = 1;
      w = h * ratio;
    }
  } else {
    h = 1 / z;
    w = h * ratio;
    if (w > 1) {
      w = 1;
      h = w / ratio;
    }
  }
  return clampCrop({ x: cx - w / 2, y: cy - h / 2, w, h });
}

// ---------------------------------------------------------------------------
// Tone / color adjustments & iFok preset pixel pipeline (matches lambda/processor/edits.py)
// ---------------------------------------------------------------------------

export function buildToneLut({ blacks = 0, shadows = 0, contrast = 0 } = {}) {
  const bK = blacks * 0.003;
  const sK = shadows * 0.004;
  const cK = contrast * (0.045 / 17);
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    let t = i / 255;
    if (bK) t += bK * Math.pow(1 - t, 4);
    if (sK) t += sK * (4 * t * Math.pow(1 - t, 3));
    if (cK) t += cK * Math.sin(2 * Math.PI * (t - 0.5));
    lut[i] = Math.max(0, Math.min(255, Math.round(t * 255)));
  }
  return lut;
}

export function buildIfokToneLut() {
  return buildToneLut(PRESET_DEFAULTS.ifok);
}

const IFOK_TONE_LUT = buildIfokToneLut();

// Fast separable box blur on a single-channel Float32Array (2 passes ~ Gaussian).
function boxBlur1Ch(src, w, h, radius) {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  const runPass = (inp, out) => {
    // Horizontal
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      const win = Math.min(w, r + 1);
      for (let x = 0; x < win; x++) sum += inp[row + x];
      for (let x = 0; x < w; x++) {
        const right = x + r;
        const left = x - r - 1;
        if (x > 0) {
          if (right < w) sum += inp[row + right];
          if (left >= 0) sum -= inp[row + left];
        }
        const cnt = Math.min(w - 1, x + r) - Math.max(0, x - r) + 1;
        tmp[row + x] = sum / cnt;
      }
    }
    // Vertical
    for (let x = 0; x < w; x++) {
      let sum = 0;
      const win = Math.min(h, r + 1);
      for (let y = 0; y < win; y++) sum += tmp[y * w + x];
      for (let y = 0; y < h; y++) {
        const bot = y + r;
        const top = y - r - 1;
        if (y > 0) {
          if (bot < h) sum += tmp[bot * w + x];
          if (top >= 0) sum -= tmp[top * w + x];
        }
        const cnt = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1;
        out[y * w + x] = sum / cnt;
      }
    }
  };
  runPass(src, dst);
  return dst;
}

/**
 * Apply resolved adjustments in-place to an ImageData object (post-crop).
 * Mirrors lambda/processor/edits.py: Tone LUT, Dehaze, Clarity, Vibrance, Sharpen, Vignette.
 */
export function applyAdjustmentsToImageData(imageData, adj = PRESET_DEFAULTS.ifok) {
  const { data, width: w, height: h } = imageData;
  const n = w * h;
  if (!n) return imageData;

  const blacks = adj.blacks || 0;
  const shadows = adj.shadows || 0;
  const contrast = adj.contrast || 0;
  const dehaze = adj.dehaze || 0;
  const clarity = adj.clarity || 0;
  const vibrance = adj.vibrance || 0;
  const sharpness = adj.sharpness || 0;
  const vignette = adj.vignette || 0;

  if (!blacks && !shadows && !contrast && !dehaze && !clarity && !vibrance && !sharpness && !vignette) {
    return imageData;
  }

  const hasTone = blacks !== 0 || shadows !== 0 || contrast !== 0;
  const d = PRESET_DEFAULTS.ifok;
  const toneLut = hasTone
    ? (blacks === d.blacks && shadows === d.shadows && contrast === d.contrast ? IFOK_TONE_LUT : buildToneLut({ blacks, shadows, contrast }))
    : null;

  const needDark = dehaze !== 0;
  const needLuma = clarity !== 0 || sharpness > 0;
  const dark = needDark ? new Float32Array(n) : null;
  const luma = needLuma ? new Float32Array(n) : null;

  // 1. Tone LUT + capture dark channel and luma if needed
  if (toneLut || needDark || needLuma) {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = toneLut ? toneLut[data[p]] : data[p];
      const g = toneLut ? toneLut[data[p + 1]] : data[p + 1];
      const b = toneLut ? toneLut[data[p + 2]] : data[p + 2];
      if (toneLut) {
        data[p] = r;
        data[p + 1] = g;
        data[p + 2] = b;
      }
      if (dark) dark[i] = Math.min(r, g, b) / 255;
      if (luma) luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }

  if (!needDark && !needLuma && !vibrance && !vignette) {
    return imageData;
  }

  // 2. Dehaze, 3. Clarity, 5. Sharpen blurs (only compute what's active)
  const shortEdge = Math.min(w, h);
  const haze = needDark ? boxBlur1Ch(dark, w, h, Math.max(4, shortEdge / 40)) : null;
  const clarityBlur = clarity !== 0 ? boxBlur1Ch(luma, w, h, Math.max(6, shortEdge / 32)) : null;
  const sharpBlur = sharpness > 0 ? boxBlur1Ch(luma, w, h, 1) : null;

  const dehazeScale = Math.min(0.95, Math.abs(dehaze) * 0.012);
  const dehazeSign = dehaze > 0 ? -1 : 1;
  const clarityK = clarity > 0 ? clarity * 0.015 : clarity * 0.008;
  const sharpK = (sharpness / 150) * 0.75;
  const vibK = vibrance * 0.015;
  const vigStrength = Math.abs(vignette) / 100;

  const invX = w > 1 ? 2 / (w - 1) : 0;
  const invY = h > 1 ? 2 / (h - 1) : 0;
  const inner = 0.45;
  const span = Math.SQRT2 - inner;

  for (let y = 0; y < h; y++) {
    const v = y * invY - 1;
    const v2 = v * v;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const p = i * 4;
      let r = data[p];
      let g = data[p + 1];
      let b = data[p + 2];

      // Dehaze veil subtraction / addition
      if (haze) {
        const hVal = haze[i] * dehazeScale * dehazeSign;
        r += hVal * (255 - r);
        g += hVal * (255 - g);
        b += hVal * (255 - b);
      }

      // Clarity + Sharpen luminance delta
      if (clarityBlur || sharpBlur) {
        let detail = 0;
        if (clarityBlur) detail += clarityK * (luma[i] - clarityBlur[i]);
        if (sharpBlur) {
          const sDiff = luma[i] - sharpBlur[i];
          if (Math.abs(sDiff) > 3) detail += sharpK * sDiff;
        }
        r += detail;
        g += detail;
        b += detail;
      }

      // 4. Vibrance: boost or mute less-saturated colors gently
      if (vibrance) {
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const sat = maxC > 1 ? (maxC - minC) / maxC : 0;
        const vibBoost = Math.max(-1, vibK * (1 - sat));
        const avg = (r + g + b) / 3;
        r += (r - avg) * vibBoost;
        g += (g - avg) * vibBoost;
        b += (b - avg) * vibBoost;
      }

      // 6. Post-Crop Vignette
      if (vignette) {
        const u = x * invX - 1;
        const rad = Math.sqrt(u * u + v2);
        const t = Math.max(0, Math.min(1, (rad - inner) / span));
        const smooth = t * t * (3 - 2 * t);
        if (vignette < 0) {
          const vig = 1 - vigStrength * smooth;
          r *= vig;
          g *= vig;
          b *= vig;
        } else {
          const lift = vigStrength * smooth;
          r += (255 - r) * lift;
          g += (255 - g) * lift;
          b += (255 - b) * lift;
        }
      }

      data[p] = Math.max(0, Math.min(255, Math.round(r)));
      data[p + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[p + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  return imageData;
}

/** Apply the iFok preset in-place to an ImageData object (post-crop). */
export function applyIfokToImageData(imageData) {
  return applyAdjustmentsToImageData(imageData, PRESET_DEFAULTS.ifok);
}

// ---------------------------------------------------------------------------
// Interactive Modal Controller (#photo-edit-modal)
// ---------------------------------------------------------------------------

const ASPECT_MAP = {
  free: null,
  original: "original",
  "4:5": 4 / 5,
  "1:1": 1,
  "3:2": 3 / 2,
  "16:9": 16 / 9,
};

const MAX_PREVIEW_EDGE = 760;

export function createPhotoEditor({
  els,
  modal,
  esc,
  resolvePlace = () => null,
  onLocationOpen = () => {},
  onLocationSync = () => {},
  onLocationReset = () => {},
  extractGps = extractExifGps,
}) {
  let mode = null; // "batch" | "photo"
  let items = []; // [{ file?, photo?, name, img, objectUrl?, edits, aspect, tags?, description?, collectionId?, lat?, lng?, gpsSource?, gpsTouched? }]
  let activeIndex = 0;
  let showBefore = false;
  let callbacks = {};
  let busy = false;
  let dragState = null;
  let batchToken = 0;

  // Cached straightened preview canvas for the active item so crop/pan stays 60fps
  let cachedKey = "";
  let straightenedCanvas = null;

  const current = () => items[activeIndex] || null;

  function setError(msg) {
    if (!els.error) return;
    els.error.textContent = msg || "";
    els.error.hidden = !msg;
  }

  function revokeObjectUrls() {
    for (const it of items) {
      if (it.objectUrl) URL.revokeObjectURL(it.objectUrl);
    }
  }

  function cleanup() {
    batchToken += 1;
    revokeObjectUrls();
    items = [];
    activeIndex = 0;
    showBefore = false;
    cachedKey = "";
    straightenedCanvas = null;
    dragState = null;
    busy = false;
    onLocationReset();
    setError("");
  }

  function loadImageUrl(url, crossOrigin = false) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (crossOrigin) img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not load image preview"));
      img.src = url;
    });
  }

  // Produce a preview-sized canvas of the image after rotate90 + straighten (auto-inscribed).
  function ensureStraightened(item) {
    if (!item?.img) return null;
    const key = `${activeIndex}:${item.edits.rotate90}:${item.edits.straighten}`;
    if (key === cachedKey && straightenedCanvas) return straightenedCanvas;

    const src = item.img;
    const swap = item.edits.rotate90 === 90 || item.edits.rotate90 === 270;
    const natW = swap ? src.naturalHeight : src.naturalWidth;
    const natH = swap ? src.naturalWidth : src.naturalHeight;
    const scaleDown = Math.min(1, MAX_PREVIEW_EDGE / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * scaleDown));
    const h = Math.max(1, Math.round(natH * scaleDown));

    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    const ins = inscribedScale(w, h, item.edits.straighten);
    const totalDeg = item.edits.rotate90 + item.edits.straighten;

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate((totalDeg * Math.PI) / 180);
    ctx.scale(ins, ins);
    const drawW = swap ? h : w;
    const drawH = swap ? w : h;
    ctx.drawImage(src, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    cachedKey = key;
    straightenedCanvas = c;
    return c;
  }

  function renderCanvas() {
    const canvas = els.canvas;
    const item = current();
    if (!canvas || !item?.img) return;
    const base = ensureStraightened(item);
    if (!base) return;

    canvas.width = base.width;
    canvas.height = base.height;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, base.width, base.height);

    // Draw base image
    ctx.drawImage(base, 0, 0);

    const { x, y, w, h } = item.edits.crop;
    const rx = Math.round(x * base.width);
    const ry = Math.round(y * base.height);
    const rw = Math.max(1, Math.round(w * base.width));
    const rh = Math.max(1, Math.round(h * base.height));

    // Apply preset + custom adjustments post-crop inside the crop rectangle (unless holding Before)
    if (!showBefore) {
      const adj = effectiveAdjustments(item.edits);
      if (ADJUSTMENT_KEYS.some((k) => adj[k] !== 0)) {
        try {
          const cropData = ctx.getImageData(rx, ry, rw, rh);
          applyAdjustmentsToImageData(cropData, adj);
          ctx.putImageData(cropData, rx, ry);
        } catch {
          // Cross-origin tainted canvas fallback: keep base image visible
        }
      }
    }

    // Dim outside crop area
    ctx.save();
    ctx.fillStyle = "rgba(0, 0, 0, 0.52)";
    ctx.fillRect(0, 0, base.width, ry);
    ctx.fillRect(0, ry + rh, base.width, base.height - (ry + rh));
    ctx.fillRect(0, ry, rx, rh);
    ctx.fillRect(rx + rw, ry, base.width - (rx + rw), rh);

    // Rule-of-thirds grid + border
    ctx.strokeStyle = "rgba(255, 255, 255, 0.88)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);

    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(rx + rw / 3, ry);
    ctx.lineTo(rx + rw / 3, ry + rh);
    ctx.moveTo(rx + (2 * rw) / 3, ry);
    ctx.lineTo(rx + (2 * rw) / 3, ry + rh);
    ctx.moveTo(rx, ry + rh / 3);
    ctx.lineTo(rx + rw, ry + rh / 3);
    ctx.moveTo(rx, ry + (2 * rh) / 3);
    ctx.lineTo(rx + rw, ry + (2 * rh) / 3);
    ctx.stroke();

    // Corner handles
    const hs = 10;
    ctx.fillStyle = "#ffffff";
    for (const [cx, cy] of [
      [rx, ry],
      [rx + rw, ry],
      [rx, ry + rh],
      [rx + rw, ry + rh],
    ]) {
      ctx.fillRect(cx - hs / 2, cy - hs / 2, hs, hs);
    }
    ctx.restore();
  }

  function formatAdjVal(key, val) {
    if (key === "sharpness") return String(val);
    return val > 0 ? `+${val}` : String(val);
  }

  function renderItemChips(item) {
    if (!els.chipsEl || !item) return;
    els.chipsEl.innerHTML = [...(item.tags || [])]
      .map((t) => `<span class="chip">#${esc(t)} <button type="button" data-action="remove-edit-tag" data-tag="${esc(t)}" aria-label="Remove tag ${esc(t)}">×</button></span>`)
      .join("");
  }

  function commitActiveTag() {
    const item = current();
    const input = els.tagInput;
    if (!item || !input) return;
    const raw = input.value.trim().replace(/^#/, "");
    if (raw) {
      for (const part of raw.split(",")) {
        const tag = part.trim().replace(/^#/, "");
        if (tag) item.tags.add(tag);
      }
    }
    input.value = "";
    renderItemChips(item);
  }

  function updateLocationPlace(item) {
    if (!els.locationPlace || !item) return;
    const latStr = String(item.lat ?? "").trim();
    const lngStr = String(item.lng ?? "").trim();
    const parts = [];
    if (latStr !== "" && lngStr !== "") {
      const city = resolvePlace(latStr, lngStr);
      if (city) parts.push(`Near ${city}`);
      if (item.gpsSource === "exif") parts.push("From photo EXIF");
    }
    const text = parts.join(" · ");
    els.locationPlace.textContent = text;
    els.locationPlace.hidden = !text;
  }

  function syncControls() {
    const item = current();
    if (!item) return;
    if (els.presetToggle) els.presetToggle.checked = item.edits.preset === "ifok";
    if (els.adjustmentsGroup) {
      const adj = effectiveAdjustments(item.edits);
      for (const input of els.adjustmentsGroup.querySelectorAll("[data-adj]")) {
        const key = input.dataset.adj;
        if (!(key in adj)) continue;
        input.value = String(adj[key]);
        const valEl = els.adjustmentsGroup.querySelector(`[data-adj-val="${key}"]`);
        if (valEl) valEl.textContent = formatAdjVal(key, adj[key]);
      }
    }
    if (els.metaSection) els.metaSection.hidden = mode !== "batch";
    if (mode === "batch") {
      if (els.descInput) els.descInput.value = item.description || "";
      renderItemChips(item);
      if (els.collectionSelect) els.collectionSelect.value = item.collectionId || "";
      if (els.latInput) els.latInput.value = item.lat ?? "";
      if (els.lngInput) els.lngInput.value = item.lng ?? "";
      onLocationSync(item.lat ?? "", item.lng ?? "");
      updateLocationPlace(item);
    }
    if (els.straighten) els.straighten.value = String(item.edits.straighten);
    if (els.straightenVal) els.straightenVal.textContent = `${item.edits.straighten.toFixed(1)}°`;
    const z = zoomFromCrop(item.edits.crop);
    if (els.zoom) els.zoom.value = String(z);
    if (els.zoomVal) els.zoomVal.textContent = `${z.toFixed(2)}×`;
    if (els.beforeBtn) {
      els.beforeBtn.setAttribute("aria-pressed", String(showBefore));
      els.beforeBtn.textContent = showBefore ? "Showing Original" : "Before / After";
    }
    if (els.aspectGroup) {
      for (const btn of els.aspectGroup.querySelectorAll("[data-aspect]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.aspect === item.aspect));
      }
    }
    renderFilmstrip();
  }

  function renderFilmstrip() {
    if (!els.filmstrip) return;
    if (mode !== "batch" || items.length <= 1) {
      els.filmstrip.hidden = true;
      els.filmstrip.innerHTML = "";
      return;
    }
    els.filmstrip.hidden = false;
    els.filmstrip.innerHTML = items
      .map((it, idx) => {
        const hasGps = String(it.lat ?? "").trim() !== "" && String(it.lng ?? "").trim() !== "";
        const edited = Boolean(normalizeEdits(it.edits)) || Boolean(it.tags?.size) || Boolean(it.description?.trim()) || Boolean(it.collectionId) || hasGps;
        return `<button type="button" class="photo-edit-thumb${idx === activeIndex ? " is-active" : ""}" data-index="${idx}" title="${esc(it.name)}">
          ${it.objectUrl ? `<img src="${esc(it.objectUrl)}" alt="${esc(it.name)}" />` : `<span>${idx + 1}</span>`}
          ${edited ? `<span class="photo-edit-dot" title="Edited"></span>` : ""}
        </button>`;
      })
      .join("");
  }

  async function selectIndex(idx) {
    if (idx < 0 || idx >= items.length) return;
    if (mode === "batch" && idx !== activeIndex) commitActiveTag();
    activeIndex = idx;
    cachedKey = "";
    straightenedCanvas = null;
    showBefore = false;
    syncControls();
    const item = current();
    if (!item.img && item.objectUrl && typeof Image !== "undefined") {
      try {
        item.img = await loadImageUrl(item.objectUrl);
      } catch (err) {
        setError(err.message);
      }
    }
    if (current() === item) renderCanvas();
  }

  function activeAspectNumeric(item) {
    const val = ASPECT_MAP[item.aspect];
    if (val === "original" && straightenedCanvas) {
      return straightenedCanvas.width / straightenedCanvas.height;
    }
    return typeof val === "number" ? val : null;
  }

  // Pointer hit-testing & dragging on canvas
  function canvasPoint(e) {
    const rect = els.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    };
  }

  function hitTest(pt, crop) {
    const tol = 0.055;
    const l = Math.abs(pt.x - crop.x) < tol;
    const r = Math.abs(pt.x - (crop.x + crop.w)) < tol;
    const t = Math.abs(pt.y - crop.y) < tol;
    const b = Math.abs(pt.y - (crop.y + crop.h)) < tol;
    if (t && l) return "nw";
    if (t && r) return "ne";
    if (b && l) return "sw";
    if (b && r) return "se";
    if (pt.x >= crop.x && pt.x <= crop.x + crop.w && pt.y >= crop.y && pt.y <= crop.y + crop.h) {
      return "move";
    }
    return null;
  }

  function onPointerDown(e) {
    const item = current();
    if (!item || !els.canvas) return;
    const pt = canvasPoint(e);
    const handle = hitTest(pt, item.edits.crop);
    if (!handle) return;
    e.preventDefault();
    els.canvas.setPointerCapture?.(e.pointerId);
    dragState = { handle, startPt: pt, startCrop: { ...item.edits.crop } };
  }

  function onPointerMove(e) {
    if (!dragState) return;
    const item = current();
    if (!item || !straightenedCanvas) return;
    const pt = canvasPoint(e);
    const dx = pt.x - dragState.startPt.x;
    const dy = pt.y - dragState.startPt.y;
    const s = dragState.startCrop;
    const aspect = activeAspectNumeric(item);
    const imgW = straightenedCanvas.width;
    const imgH = straightenedCanvas.height;

    if (dragState.handle === "move") {
      item.edits.crop = clampCrop({ x: s.x + dx, y: s.y + dy, w: s.w, h: s.h });
    } else {
      let x = s.x;
      let y = s.y;
      let w = s.w;
      let h = s.h;
      if (dragState.handle.includes("e")) w = Math.max(MIN_CROP_SIZE, Math.min(1 - x, s.w + dx));
      if (dragState.handle.includes("s")) h = Math.max(MIN_CROP_SIZE, Math.min(1 - y, s.h + dy));
      if (dragState.handle.includes("w")) {
        const nx = Math.max(0, Math.min(s.x + s.w - MIN_CROP_SIZE, s.x + dx));
        w = s.x + s.w - nx;
        x = nx;
      }
      if (dragState.handle.includes("n")) {
        const ny = Math.max(0, Math.min(s.y + s.h - MIN_CROP_SIZE, s.y + dy));
        h = s.y + s.h - ny;
        y = ny;
      }
      if (aspect) {
        const desiredH = (w * imgW) / (aspect * imgH);
        if (desiredH >= MIN_CROP_SIZE && y + desiredH <= 1) {
          h = desiredH;
          if (dragState.handle.includes("n")) y = Math.max(0, s.y + s.h - h);
        } else {
          const desiredW = (h * imgH * aspect) / imgW;
          if (desiredW >= MIN_CROP_SIZE && x + desiredW <= 1) {
            w = desiredW;
            if (dragState.handle.includes("w")) x = Math.max(0, s.x + s.w - w);
          }
        }
      }
      item.edits.crop = clampCrop({ x, y, w, h });
    }
    syncControls();
    renderCanvas();
  }

  function onPointerUp(e) {
    if (!dragState) return;
    els.canvas?.releasePointerCapture?.(e.pointerId);
    dragState = null;
  }

  // Bind control events once
  els.canvas?.addEventListener("pointerdown", onPointerDown);
  els.canvas?.addEventListener("pointermove", onPointerMove);
  els.canvas?.addEventListener("pointerup", onPointerUp);
  els.canvas?.addEventListener("pointercancel", onPointerUp);

  els.presetToggle?.addEventListener("change", () => {
    const item = current();
    if (!item) return;
    item.edits.preset = els.presetToggle.checked ? "ifok" : null;
    item.edits.adjustments = {};
    showBefore = false;
    syncControls();
    renderCanvas();
  });

  els.adjustmentsGroup?.addEventListener("input", (e) => {
    const input = e.target.closest?.("[data-adj]");
    const item = current();
    if (!input || !item) return;
    const key = input.dataset.adj;
    if (!(key in ADJUSTMENT_BOUNDS)) return;
    const [lo, hi] = ADJUSTMENT_BOUNDS[key];
    const val = Math.max(lo, Math.min(hi, Math.round(Number(input.value) || 0)));
    const base = item.edits.preset ? PRESET_DEFAULTS[item.edits.preset] : NEUTRAL_ADJUSTMENTS;
    if (val === base[key]) delete item.edits.adjustments[key];
    else item.edits.adjustments[key] = val;
    if (showBefore) {
      showBefore = false;
      if (els.beforeBtn) {
        els.beforeBtn.setAttribute("aria-pressed", "false");
        els.beforeBtn.textContent = "Before / After";
      }
    }
    const valEl = els.adjustmentsGroup.querySelector(`[data-adj-val="${key}"]`);
    if (valEl) valEl.textContent = formatAdjVal(key, val);
    renderCanvas();
    renderFilmstrip();
  });

  els.adjustmentsGroup?.addEventListener("dblclick", (e) => {
    const input = e.target.closest?.("[data-adj]");
    const item = current();
    if (!input || !item) return;
    const key = input.dataset.adj;
    if (!(key in ADJUSTMENT_BOUNDS)) return;
    delete item.edits.adjustments[key];
    showBefore = false;
    syncControls();
    renderCanvas();
  });

  els.descInput?.addEventListener("input", () => {
    const item = current();
    if (!item || mode !== "batch") return;
    item.description = els.descInput.value;
    renderFilmstrip();
  });

  els.collectionSelect?.addEventListener("change", () => {
    const item = current();
    if (!item || mode !== "batch") return;
    item.collectionId = els.collectionSelect.value;
    renderFilmstrip();
  });

  function setLocation(lat, lng) {
    const item = current();
    if (!item || mode !== "batch") return;
    item.lat = lat ?? "";
    item.lng = lng ?? "";
    item.gpsSource = String(item.lat).trim() !== "" || String(item.lng).trim() !== "" ? "manual" : "";
    item.gpsTouched = true;
    updateLocationPlace(item);
    renderFilmstrip();
  }

  els.chipsEl?.addEventListener("click", (e) => {
    const btn = e.target.closest?.('[data-action="remove-edit-tag"]');
    const item = current();
    if (!btn || !item || mode !== "batch") return;
    item.tags.delete(btn.dataset.tag);
    renderItemChips(item);
    renderFilmstrip();
  });

  els.tagInput?.addEventListener("keydown", (e) => {
    if (mode !== "batch") return;
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commitActiveTag();
      renderFilmstrip();
    } else if (e.key === "Backspace" && !els.tagInput.value) {
      const item = current();
      if (!item || !item.tags.size) return;
      const last = [...item.tags].pop();
      item.tags.delete(last);
      renderItemChips(item);
      renderFilmstrip();
    }
  });

  els.tagInput?.addEventListener("blur", () => {
    if (mode !== "batch") return;
    if (els.tagInput.value.trim()) {
      commitActiveTag();
      renderFilmstrip();
    }
  });

  els.beforeBtn?.addEventListener("click", () => {
    showBefore = !showBefore;
    syncControls();
    renderCanvas();
  });

  els.rotateLeft?.addEventListener("click", () => {
    const item = current();
    if (!item) return;
    item.edits.rotate90 = (item.edits.rotate90 + 270) % 360;
    item.edits.crop = { x: 0, y: 0, w: 1, h: 1 };
    cachedKey = "";
    syncControls();
    renderCanvas();
  });

  els.rotateRight?.addEventListener("click", () => {
    const item = current();
    if (!item) return;
    item.edits.rotate90 = (item.edits.rotate90 + 90) % 360;
    item.edits.crop = { x: 0, y: 0, w: 1, h: 1 };
    cachedKey = "";
    syncControls();
    renderCanvas();
  });

  els.straighten?.addEventListener("input", () => {
    const item = current();
    if (!item) return;
    item.edits.straighten = Math.round(Number(els.straighten.value) * 10) / 10;
    cachedKey = "";
    syncControls();
    renderCanvas();
  });

  els.straighten?.addEventListener("dblclick", () => {
    const item = current();
    if (!item) return;
    item.edits.straighten = 0;
    cachedKey = "";
    syncControls();
    renderCanvas();
  });

  els.zoom?.addEventListener("input", () => {
    const item = current();
    if (!item) return;
    item.edits.crop = applyZoomToCrop(item.edits.crop, Number(els.zoom.value));
    syncControls();
    renderCanvas();
  });

  els.aspectGroup?.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-aspect]");
    const item = current();
    if (!btn || !item || !straightenedCanvas) return;
    item.aspect = btn.dataset.aspect;
    const ratio = activeAspectNumeric(item);
    if (ratio) {
      item.edits.crop = cropForAspect(item.edits.crop, ratio, straightenedCanvas.width, straightenedCanvas.height);
    }
    syncControls();
    renderCanvas();
  });

  els.resetBtn?.addEventListener("click", () => {
    const item = current();
    if (!item) return;
    item.edits = cloneEdits(NEUTRAL_EDITS);
    item.aspect = "free";
    showBefore = false;
    cachedKey = "";
    syncControls();
    renderCanvas();
  });

  els.filmstrip?.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-index]");
    if (!btn) return;
    selectIndex(Number(btn.dataset.index));
  });

  els.applyBtn?.addEventListener("click", async () => {
    if (busy) return;
    setError("");
    if (mode === "batch") {
      commitActiveTag();
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const latStr = String(it.lat ?? "").trim();
        const lngStr = String(it.lng ?? "").trim();
        if (latStr !== "" || lngStr !== "") {
          const latNum = Number(latStr);
          const lngNum = Number(lngStr);
          if (
            latStr === "" ||
            lngStr === "" ||
            !Number.isFinite(latNum) ||
            !Number.isFinite(lngNum) ||
            Math.abs(latNum) > 90 ||
            Math.abs(lngNum) > 180
          ) {
            if (i !== activeIndex) await selectIndex(i);
            setError("Enter both latitude and longitude (lat -90..90, lng -180..180), or leave both blank.");
            return;
          }
        }
      }
      const plan = items.map((it) => {
        const latStr = String(it.lat ?? "").trim();
        const lngStr = String(it.lng ?? "").trim();
        const hasGps = latStr !== "" && lngStr !== "";
        return {
          file: it.file,
          edits: normalizeEdits(it.edits),
          tags: [...(it.tags || [])],
          description: it.description || "",
          collectionId: it.collectionId || "",
          latitude: hasGps ? Number(latStr) : null,
          longitude: hasGps ? Number(lngStr) : null,
          gpsTouched: Boolean(it.gpsTouched),
        };
      });
      const cb = callbacks.onConfirm;
      modal.close();
      if (cb) await cb(plan);
      return;
    }
    if (mode === "photo") {
      const item = current();
      if (!item || !callbacks.saveEdits) return;
      busy = true;
      modal.setBusy(true);
      els.applyBtn.disabled = true;
      els.applyBtn.textContent = "Rendering…";
      try {
        const updated = await callbacks.saveEdits(item.photo.id, normalizeEdits(item.edits));
        const onSaved = callbacks.onSaved;
        modal.setBusy(false);
        busy = false;
        modal.close();
        if (onSaved) await onSaved(updated);
      } catch (err) {
        busy = false;
        modal.setBusy(false);
        els.applyBtn.disabled = false;
        els.applyBtn.textContent = "Save & Re-render";
        setError(err?.message || "Failed to save edits");
      }
    }
  });

  return {
    cleanup,
    setLocation,
    async openBatch(
      files,
      {
        defaultPreset = "ifok",
        initialTags = [],
        initialDescription = "",
        initialCollectionId = "",
        collections = [],
        initialLat = "",
        initialLng = "",
        opener,
        onConfirm,
      },
    ) {
      cleanup();
      const token = batchToken;
      mode = "batch";
      callbacks = { onConfirm };
      const initLatStr = initialLat !== "" && initialLat !== null && initialLat !== undefined ? String(initialLat) : "";
      const initLngStr = initialLng !== "" && initialLng !== null && initialLng !== undefined ? String(initialLng) : "";
      const hasInitGps = initLatStr !== "" && initLngStr !== "";
      items = files.map((file) => ({
        file,
        name: file.name,
        objectUrl: typeof URL !== "undefined" && URL.createObjectURL ? URL.createObjectURL(file) : "",
        img: null,
        edits: cloneEdits({ ...NEUTRAL_EDITS, preset: defaultPreset }),
        aspect: "free",
        tags: new Set(initialTags),
        description: initialDescription || "",
        collectionId: initialCollectionId || "",
        lat: initLatStr,
        lng: initLngStr,
        gpsSource: hasInitGps ? "upload" : "",
        gpsTouched: false,
      }));
      if (els.collectionSelect) {
        els.collectionSelect.innerHTML =
          `<option value="">(None)</option>` +
          collections.map((c) => `<option value="${esc(c.id)}">${esc(c.title)}</option>`).join("");
        els.collectionSelect.value = initialCollectionId || "";
      }
      if (els.title) els.title.textContent = files.length === 1 ? `Edit & Upload — ${files[0].name}` : `Edit & Upload (${files.length} photos)`;
      if (els.applyBtn) {
        els.applyBtn.disabled = false;
        els.applyBtn.textContent = files.length === 1 ? "Upload photo" : `Upload ${files.length} photos`;
      }
      if (els.tagInput) els.tagInput.value = "";
      onLocationOpen();
      modal.open(opener);
      await selectIndex(0);

      // Extract EXIF GPS in the background for items without pre-filled GPS (e.g. Google Photos / local camera JPEGs)
      if (!hasInitGps && typeof extractGps === "function") {
        for (const item of items) {
          extractGps(item.file)
            .then((gps) => {
              if (token !== batchToken || !gps || item.gpsTouched) return;
              if (String(item.lat ?? "").trim() !== "" || String(item.lng ?? "").trim() !== "") return;
              item.lat = Number(gps.latitude).toFixed(6);
              item.lng = Number(gps.longitude).toFixed(6);
              item.gpsSource = "exif";
              if (current() === item) {
                if (els.latInput) els.latInput.value = item.lat;
                if (els.lngInput) els.lngInput.value = item.lng;
                onLocationSync(item.lat, item.lng);
                updateLocationPlace(item);
              }
              renderFilmstrip();
            })
            .catch(() => {});
        }
      }
    },

    async openPhoto(photo, { fetchOriginal, saveEdits, opener, onSaved }) {
      cleanup();
      mode = "photo";
      callbacks = { saveEdits, onSaved };
      if (els.title) els.title.textContent = `Edit Photo — ${photo.filename || photo.id.slice(0, 12)}`;
      if (els.applyBtn) {
        els.applyBtn.disabled = true;
        els.applyBtn.textContent = "Loading original…";
      }
      modal.open(opener);
      try {
        const orig = await fetchOriginal(photo.id);
        const img = await loadImageUrl(orig.url, true);
        items = [{
          photo,
          name: photo.filename || photo.id,
          img,
          edits: cloneEdits(orig.edits || photo.edits || NEUTRAL_EDITS),
          aspect: "free",
        }];
        if (els.applyBtn) {
          els.applyBtn.disabled = false;
          els.applyBtn.textContent = "Save & Re-render";
        }
        await selectIndex(0);
      } catch (err) {
        setError(err?.message || "Failed to load original photo");
        if (els.applyBtn) {
          els.applyBtn.disabled = true;
          els.applyBtn.textContent = "Save & Re-render";
        }
      }
    },
  };
}
