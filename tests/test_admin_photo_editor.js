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
import { extractExifGpsFromBuffer, extractExifGps } from "../site/admin/exif-gps.js";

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
        return Promise.all((listeners.get(type) || []).map((fn) => fn(event)));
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

// Helper: build a synthetic TIFF EXIF payload with GPS coordinates
function buildTiffGps({ latDms, latRef, lngDms, lngRef, littleEndian = true }) {
  // Layout:
  // 0..7: TIFF header (II/MM, 0x002A, offset to IFD0 = 8)
  // 8..25: IFD0 (1 entry: 0x8825 GPSInfo pointer -> offset 26)
  // 26..79: GPS IFD (4 entries: LatRef, Lat, LngRef, Lng) + 4-byte next IFD (0)
  // 80..103: Lat 3x rational (24 bytes)
  // 104..127: Lng 3x rational (24 bytes)
  const buf = new ArrayBuffer(128);
  const v = new DataView(buf);
  v.setUint16(0, littleEndian ? 0x4949 : 0x4d4d, false);
  v.setUint16(2, 0x002a, littleEndian);
  v.setUint32(4, 8, littleEndian);

  // IFD0 at 8
  v.setUint16(8, 1, littleEndian);
  v.setUint16(10, 0x8825, littleEndian);
  v.setUint16(12, 4, littleEndian); // LONG
  v.setUint32(14, 1, littleEndian);
  v.setUint32(18, 26, littleEndian);
  v.setUint32(22, 0, littleEndian);

  // GPS IFD at 26 (4 entries)
  v.setUint16(26, 4, littleEndian);
  // Entry 0: GPSLatitudeRef (0x0001, ASCII, count 2)
  v.setUint16(28, 0x0001, littleEndian);
  v.setUint16(30, 2, littleEndian);
  v.setUint32(32, 2, littleEndian);
  v.setUint8(36, latRef.charCodeAt(0));
  // Entry 1: GPSLatitude (0x0002, RATIONAL, count 3, offset 80)
  v.setUint16(40, 0x0002, littleEndian);
  v.setUint16(42, 5, littleEndian);
  v.setUint32(44, 3, littleEndian);
  v.setUint32(48, 80, littleEndian);
  // Entry 2: GPSLongitudeRef (0x0003, ASCII, count 2)
  v.setUint16(52, 0x0003, littleEndian);
  v.setUint16(54, 2, littleEndian);
  v.setUint32(56, 2, littleEndian);
  v.setUint8(60, lngRef.charCodeAt(0));
  // Entry 3: GPSLongitude (0x0004, RATIONAL, count 3, offset 104)
  v.setUint16(64, 0x0004, littleEndian);
  v.setUint16(66, 5, littleEndian);
  v.setUint32(68, 3, littleEndian);
  v.setUint32(72, 104, littleEndian);
  v.setUint32(76, 0, littleEndian);

  const writeDms = (off, dms) => {
    for (let i = 0; i < 3; i++) {
      v.setUint32(off + i * 8, dms[i][0], littleEndian);
      v.setUint32(off + i * 8 + 4, dms[i][1], littleEndian);
    }
  };
  writeDms(80, latDms);
  writeDms(104, lngDms);
  return new Uint8Array(buf);
}

function wrapJpegExif(tiffBytes) {
  const segLen = 2 + 6 + tiffBytes.length;
  const out = new Uint8Array(2 + 2 + segLen + 2);
  const v = new DataView(out.buffer);
  v.setUint16(0, 0xffd8, false); // SOI
  v.setUint16(2, 0xffe1, false); // APP1
  v.setUint16(4, segLen, false);
  out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // "Exif\0\0"
  out.set(tiffBytes, 12);
  v.setUint16(12 + tiffBytes.length, 0xffd9, false); // EOI
  return out.buffer;
}

function wrapWebpExif(tiffBytes) {
  const payload = new Uint8Array(6 + tiffBytes.length);
  payload.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 0);
  payload.set(tiffBytes, 6);
  const pad = payload.length % 2;
  const out = new Uint8Array(12 + 8 + payload.length + pad);
  const v = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  v.setUint32(4, out.length - 8, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  out.set([0x45, 0x58, 0x49, 0x46], 12); // EXIF
  v.setUint32(16, payload.length, true);
  out.set(payload, 20);
  return out.buffer;
}

test("extractExifGps reads GPS from JPEG (little & big endian) and WebP, and ignores non-EXIF", async () => {
  // Munich: 48°8'6.36"N, 11°34'55.2"E
  const munichTiff = buildTiffGps({
    latDms: [[48, 1], [8, 1], [636, 100]],
    latRef: "N",
    lngDms: [[11, 1], [34, 1], [552, 10]],
    lngRef: "E",
    littleEndian: true,
  });
  const munich = extractExifGpsFromBuffer(wrapJpegExif(munichTiff));
  assert.ok(munich && Math.abs(munich.latitude - 48.1351) < 1e-4);
  assert.ok(munich && Math.abs(munich.longitude - 11.582) < 1e-4);

  // Buenos Aires (big-endian, S/W): 34°36'13"S, 58°22'54"W
  const baTiff = buildTiffGps({
    latDms: [[34, 1], [36, 1], [13, 1]],
    latRef: "S",
    lngDms: [[58, 1], [22, 1], [54, 1]],
    lngRef: "W",
    littleEndian: false,
  });
  const baFile = new File([wrapWebpExif(baTiff)], "ba.webp", { type: "image/webp" });
  const ba = await extractExifGps(baFile);
  assert.ok(ba && ba.latitude < -34.6 && ba.latitude > -34.61);
  assert.ok(ba && ba.longitude < -58.38 && ba.longitude > -58.39);

  // Plain bytes with no EXIF
  assert.equal(extractExifGpsFromBuffer(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).buffer), null);
});

test("createPhotoEditor batch mode auto-fills EXIF GPS, supports per-photo collection & location, and validates GPS", async () => {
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
        return Promise.all((listeners.get(type) || []).map((fn) => fn(event)));
      },
      ...extra,
    };
  }

  const els = {
    title: makeEl(),
    error: makeEl(),
    canvas: null,
    metaSection: makeEl(),
    descInput: makeEl(),
    chipsEl: makeEl(),
    tagInput: makeEl(),
    collectionSelect: makeEl(),
    latInput: makeEl(),
    lngInput: makeEl(),
    locationPlace: makeEl(),
    presetToggle: makeEl(),
    adjustmentsGroup: null,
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
  const editor = createPhotoEditor({
    els,
    modal,
    esc: (s) => String(s),
    resolvePlace: (lat) => (Number(lat) > 40 ? "Munich" : null),
    extractGps: async (f) => (f.name === "gphoto.jpg" ? { latitude: 48.1351, longitude: 11.582 } : null),
  });

  const files = [
    new File([new Uint8Array([1])], "gphoto.jpg", { type: "image/jpeg" }),
    new File([new Uint8Array([2])], "no-gps.jpg", { type: "image/jpeg" }),
  ];

  let confirmed = null;
  await editor.openBatch(files, {
    defaultPreset: "ifok",
    collections: [{ id: "c_alps", title: "Alps" }],
    onConfirm: (plan) => { confirmed = plan; },
  });

  // Let background EXIF extraction microtasks resolve
  await new Promise((r) => setImmediate(r));

  assert.equal(els.latInput.value, "48.135100");
  assert.equal(els.lngInput.value, "11.582000");
  assert.equal(els.locationPlace.textContent, "Near Munich · From photo EXIF");
  assert.equal(els.locationPlace.hidden, false);

  // Pick a collection on photo 1
  els.collectionSelect.value = "c_alps";
  els.collectionSelect.dispatch("change");

  // Switch to photo 2 and enter invalid half-GPS -> should block upload with error
  els.filmstrip.dispatch("click", { target: { closest: () => ({ dataset: { index: "1" } }) } });
  assert.equal(els.latInput.value, "");
  editor.setLocation("52.52", "");
  await els.applyBtn.dispatch("click");
  assert.equal(closed, false);
  assert.equal(confirmed, null);
  assert.match(els.error.textContent, /Enter both latitude and longitude/);

  // Fix photo 2 GPS and confirm
  editor.setLocation("52.520000", "13.405000");
  await els.applyBtn.dispatch("click");
  assert.equal(closed, true);
  assert.equal(confirmed.length, 2);
  assert.equal(confirmed[0].collectionId, "c_alps");
  assert.equal(confirmed[0].latitude, 48.1351);
  assert.equal(confirmed[0].longitude, 11.582);
  assert.equal(confirmed[0].gpsTouched, false);
  assert.equal(confirmed[1].collectionId, "");
  assert.equal(confirmed[1].latitude, 52.52);
  assert.equal(confirmed[1].longitude, 13.405);
  assert.equal(confirmed[1].gpsTouched, true);
});
