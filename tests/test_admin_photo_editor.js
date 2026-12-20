import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_UPLOAD_EDITS,
  NEUTRAL_EDITS,
  normalizeEdits,
  inscribedScale,
  cropForAspect,
  applyZoomToCrop,
  zoomFromCrop,
  buildIfokToneLut,
  applyIfokToImageData,
} from "../site/admin/photo-editor.js";

test("normalizeEdits returns null for neutral and keeps active fields", () => {
  assert.equal(normalizeEdits(null), null);
  assert.equal(normalizeEdits(NEUTRAL_EDITS), null);
  assert.deepEqual(normalizeEdits(DEFAULT_UPLOAD_EDITS), { preset: "ifok" });
  assert.deepEqual(
    normalizeEdits({
      preset: "IFOK",
      rotate90: 90,
      straighten: -12.346,
      crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 },
    }),
    {
      preset: "ifok",
      rotate90: 90,
      straighten: -12.35,
      crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 },
    },
  );
});

test("inscribedScale matches zero-corner rotated bounding formula", () => {
  assert.equal(inscribedScale(300, 200, 0), 1);
  const s = inscribedScale(300, 200, 10);
  const rad = (10 * Math.PI) / 180;
  const expected = Math.max(Math.cos(rad) + 1.5 * Math.sin(rad), Math.cos(rad) + (2 / 3) * Math.sin(rad));
  assert.ok(Math.abs(s - expected) < 1e-9);
});

test("cropForAspect fits centered target aspect ratio within bounds", () => {
  const sq = cropForAspect({ x: 0, y: 0, w: 1, h: 1 }, 1, 1200, 800);
  assert.ok(Math.abs(sq.w * 1200 - sq.h * 800) < 1);
  assert.ok(sq.x >= 0 && sq.x + sq.w <= 1);
  assert.ok(sq.y >= 0 && sq.y + sq.h <= 1);
});

test("applyZoomToCrop and zoomFromCrop round-trip smoothly", () => {
  const zoomed = applyZoomToCrop({ x: 0, y: 0, w: 1, h: 1 }, 2);
  assert.equal(zoomed.w, 0.5);
  assert.equal(zoomed.h, 0.5);
  assert.equal(zoomed.x, 0.25);
  assert.equal(zoomed.y, 0.25);
  assert.equal(zoomFromCrop(zoomed), 2);
});

test("iFok LUT and ImageData pipeline darken corners relative to center (post-crop vignette)", () => {
  const lut = buildIfokToneLut();
  assert.equal(lut.length, 256);
  // Blacks +8 lifts 0 slightly above 0
  assert.ok(lut[0] > 0 && lut[0] < 15);
  assert.equal(lut[255], 255);

  const w = 40;
  const h = 40;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 140;
    data[i + 1] = 140;
    data[i + 2] = 140;
    data[i + 3] = 255;
  }
  applyIfokToImageData({ data, width: w, height: h });
  const centerIdx = (20 * w + 20) * 4;
  const cornerIdx = 0;
  assert.ok(data[cornerIdx] < data[centerIdx] - 15);
  assert.equal(data[centerIdx + 3], 255);
});
