import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_UPLOAD_EDITS,
  NEUTRAL_EDITS,
  PRESET_DEFAULTS,
  NEUTRAL_ADJUSTMENTS,
  effectiveAdjustments,
  normalizeEdits,
  inscribedScale,
  cropForAspect,
  applyZoomToCrop,
  zoomFromCrop,
  buildToneLut,
  buildIfokToneLut,
  applyAdjustmentsToImageData,
  applyIfokToImageData,
  createPhotoEditor,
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

test("effectiveAdjustments and normalizeEdits handle preset overrides and standalone adjustments", () => {
  assert.deepEqual(effectiveAdjustments(NEUTRAL_EDITS), NEUTRAL_ADJUSTMENTS);
  assert.deepEqual(effectiveAdjustments(DEFAULT_UPLOAD_EDITS), PRESET_DEFAULTS.ifok);
  assert.deepEqual(
    effectiveAdjustments({ preset: "ifok", adjustments: { shadows: 40, blacks: -20 } }),
    { ...PRESET_DEFAULTS.ifok, shadows: 40, blacks: -20 },
  );

  // Matching defaults collapses to just preset
  assert.deepEqual(
    normalizeEdits({ preset: "ifok", adjustments: { ...PRESET_DEFAULTS.ifok } }),
    { preset: "ifok" },
  );
  // Only differing keys survive, clamped to bounds
  assert.deepEqual(
    normalizeEdits({ preset: "ifok", adjustments: { shadows: 150, blacks: -30, contrast: 17, sharpness: -5 } }),
    { preset: "ifok", adjustments: { shadows: 100, blacks: -30, sharpness: 0 } },
  );
  // Standalone adjustments without a preset
  assert.deepEqual(
    normalizeEdits({ preset: null, adjustments: { shadows: 25, blacks: -10, contrast: 0 } }),
    { adjustments: { shadows: 25, blacks: -10 } },
  );
});

test("buildToneLut and applyAdjustmentsToImageData respond to shadows, blacks, and vignette", () => {
  const lifted = buildToneLut({ shadows: 60, blacks: 40, contrast: 0 });
  const crushed = buildToneLut({ shadows: -60, blacks: -40, contrast: 0 });
  assert.ok(lifted[24] > 24);
  assert.ok(crushed[24] < 24);

  const w = 32;
  const h = 32;
  const makeImg = () => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 140;
      data[i + 1] = 140;
      data[i + 2] = 140;
      data[i + 3] = 255;
    }
    return { data, width: w, height: h };
  };
  const noVig = makeImg();
  applyAdjustmentsToImageData(noVig, { ...PRESET_DEFAULTS.ifok, vignette: 0 });
  const centerIdx = (16 * w + 16) * 4;
  assert.ok(Math.abs(noVig.data[0] - noVig.data[centerIdx]) <= 2);

  const lightVig = makeImg();
  applyAdjustmentsToImageData(lightVig, { ...NEUTRAL_ADJUSTMENTS, vignette: 50 });
  assert.ok(lightVig.data[0] > lightVig.data[centerIdx] + 20);
});

test("createPhotoEditor batch mode captures per-photo adjustments, tags, and description", async () => {
  function makeEl(extra = {}) {
    const listeners = new Map();
    return {
      hidden: false,
      value: "",
      textContent: "",
      innerHTML: "",
      checked: false,
      disabled: false,
      dataset: {},
      attributes: {},
      setAttribute(k, v) { this.attributes[k] = v; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of listeners.get(type) || []) fn(event);
      },
      ...extra,
    };
  }

  const adjInputs = {};
  const adjVals = {};
  for (const key of ["shadows", "blacks", "contrast", "clarity", "dehaze", "vibrance", "sharpness", "vignette"]) {
    adjInputs[key] = makeEl({ dataset: { adj: key } });
    adjVals[key] = makeEl({ dataset: { adjVal: key } });
  }

  const adjustmentsGroup = makeEl({
    querySelectorAll: (sel) => (sel === "[data-adj]" ? Object.values(adjInputs) : []),
    querySelector: (sel) => {
      const m = sel.match(/^\[data-adj-val="(.+)"\]$/);
      return m ? adjVals[m[1]] : null;
    },
  });

  const els = {
    title: makeEl(),
    error: makeEl(),
    canvas: null,
    metaSection: makeEl(),
    descInput: makeEl(),
    chipsEl: makeEl(),
    tagInput: makeEl(),
    presetToggle: makeEl(),
    adjustmentsGroup,
    beforeBtn: makeEl(),
    resetBtn: makeEl(),
    aspectGroup: null,
    rotateLeft: makeEl(),
    rotateRight: makeEl(),
    straighten: makeEl(),
    straightenVal: makeEl(),
    zoom: makeEl(),
    zoomVal: makeEl(),
    filmstrip: makeEl(),
    applyBtn: makeEl(),
  };

  let closed = false;
  const modal = { open() { closed = false; }, close() { closed = true; }, setBusy() {} };
  const editor = createPhotoEditor({ els, modal, esc: (s) => String(s) });

  const files = [
    new File([new Uint8Array([1])], "one.jpg", { type: "image/jpeg" }),
    new File([new Uint8Array([2])], "two.jpg", { type: "image/jpeg" }),
  ];

  let confirmed = null;
  await editor.openBatch(files, {
    defaultPreset: "ifok",
    initialTags: ["trip"],
    initialDescription: "Shared note",
    onConfirm: (plan) => { confirmed = plan; },
  });

  // Initial state: iFok defaults populated, metaSection visible, initial tags/desc loaded
  assert.equal(els.metaSection.hidden, false);
  assert.equal(adjInputs.shadows.value, "9");
  assert.equal(adjVals.shadows.textContent, "+9");
  assert.equal(els.descInput.value, "Shared note");
  assert.ok(els.chipsEl.innerHTML.includes("#trip"));

  // Adjust shadows & blacks on photo 1, edit description & add tag
  adjInputs.shadows.value = "35";
  adjustmentsGroup.dispatch("input", { target: { closest: () => adjInputs.shadows } });
  adjInputs.blacks.value = "-12";
  adjustmentsGroup.dispatch("input", { target: { closest: () => adjInputs.blacks } });
  assert.equal(adjVals.shadows.textContent, "+35");
  assert.equal(adjVals.blacks.textContent, "-12");

  els.descInput.value = "First photo #sunset";
  els.descInput.dispatch("input");
  els.tagInput.value = "beach";
  els.tagInput.dispatch("keydown", { key: "Enter", preventDefault() {} });

  // Switch to photo 2 via filmstrip and customize it separately
  els.filmstrip.dispatch("click", { target: { closest: () => ({ dataset: { index: "1" } }) } });
  assert.equal(els.descInput.value, "Shared note");
  assert.equal(adjInputs.shadows.value, "9");
  els.descInput.value = "Second photo";
  els.descInput.dispatch("input");
  els.tagInput.value = "mountain"; // leave uncommitted to verify apply commits it

  // Confirm upload
  await els.applyBtn.dispatch("click");
  assert.equal(closed, true);
  assert.equal(confirmed.length, 2);
  assert.deepEqual(confirmed[0].edits, { preset: "ifok", adjustments: { shadows: 35, blacks: -12 } });
  assert.deepEqual(confirmed[0].tags, ["trip", "beach"]);
  assert.equal(confirmed[0].description, "First photo #sunset");
  assert.deepEqual(confirmed[1].edits, { preset: "ifok" });
  assert.deepEqual(confirmed[1].tags, ["trip", "mountain"]);
  assert.equal(confirmed[1].description, "Second photo");
});
