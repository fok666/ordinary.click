// ordinary.click — Minimal pure-JS EXIF GPS extractor (JPEG & WebP, zero dependencies).
// Reads GPSLatitude/Ref and GPSLongitude/Ref from an ArrayBuffer or File/Blob so
// photos imported from Google Photos or disk can pre-fill their geolocation in the
// import editor before upload.

function readAscii(view, offset, length) {
  if (offset < 0 || offset + length > view.byteLength) return "";
  let s = "";
  for (let i = 0; i < length; i++) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

function readRational(view, offset, littleEndian) {
  if (offset < 0 || offset + 8 > view.byteLength) return NaN;
  const num = view.getUint32(offset, littleEndian);
  const den = view.getUint32(offset + 4, littleEndian);
  return den === 0 ? NaN : num / den;
}

function readDms(view, tiffStart, entryOffset, count, littleEndian) {
  if (count < 3) return NaN;
  const valOffset = tiffStart + view.getUint32(entryOffset + 8, littleEndian);
  const d = readRational(view, valOffset, littleEndian);
  const m = readRational(view, valOffset + 8, littleEndian);
  const s = readRational(view, valOffset + 16, littleEndian);
  if (!Number.isFinite(d) || !Number.isFinite(m) || !Number.isFinite(s)) return NaN;
  return d + m / 60 + s / 3600;
}

function parseTiffGps(view, tiffStart) {
  if (tiffStart < 0 || tiffStart + 8 > view.byteLength) return null;
  const byteOrder = view.getUint16(tiffStart, false);
  let littleEndian;
  if (byteOrder === 0x4949) littleEndian = true; // "II"
  else if (byteOrder === 0x4d4d) littleEndian = false; // "MM"
  else return null;

  if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002a) return null;
  const ifd0Offset = tiffStart + view.getUint32(tiffStart + 4, littleEndian);
  if (ifd0Offset < tiffStart || ifd0Offset + 2 > view.byteLength) return null;

  // Locate GPSInfo IFD pointer (tag 0x8825) in IFD0
  const ifd0Count = view.getUint16(ifd0Offset, littleEndian);
  let gpsIfdOffset = -1;
  for (let i = 0; i < ifd0Count; i++) {
    const entry = ifd0Offset + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    if (view.getUint16(entry, littleEndian) === 0x8825) {
      gpsIfdOffset = tiffStart + view.getUint32(entry + 8, littleEndian);
      break;
    }
  }
  if (gpsIfdOffset < tiffStart || gpsIfdOffset + 2 > view.byteLength) return null;

  const gpsCount = view.getUint16(gpsIfdOffset, littleEndian);
  let latRef = "N";
  let lngRef = "E";
  let lat = NaN;
  let lng = NaN;

  for (let i = 0; i < gpsCount; i++) {
    const entry = gpsIfdOffset + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = view.getUint16(entry, littleEndian);
    const type = view.getUint16(entry + 2, littleEndian);
    const count = view.getUint32(entry + 4, littleEndian);
    if (tag === 0x0001 && type === 2) {
      latRef = readAscii(view, entry + 8, Math.min(4, count)).trim().toUpperCase() || "N";
    } else if (tag === 0x0002 && type === 5) {
      lat = readDms(view, tiffStart, entry, count, littleEndian);
    } else if (tag === 0x0003 && type === 2) {
      lngRef = readAscii(view, entry + 8, Math.min(4, count)).trim().toUpperCase() || "E";
    } else if (tag === 0x0004 && type === 5) {
      lng = readDms(view, tiffStart, entry, count, littleEndian);
    }
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (latRef === "S") lat = -lat;
  if (lngRef === "W") lng = -lng;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;

  return {
    latitude: Math.round(lat * 1e6) / 1e6,
    longitude: Math.round(lng * 1e6) / 1e6,
  };
}

/** Extract { latitude, longitude } from a JPEG or WebP ArrayBuffer, or null if absent. */
export function extractExifGpsFromBuffer(buffer) {
  if (!buffer || buffer.byteLength < 12) return null;
  const view = new DataView(buffer);

  // JPEG: starts with SOI 0xFFD8
  if (view.getUint16(0, false) === 0xffd8) {
    let offset = 2;
    while (offset + 4 <= view.byteLength) {
      if (view.getUint8(offset) !== 0xff) break;
      const marker = view.getUint8(offset + 1);
      offset += 2;
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > view.byteLength) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2 || offset + segLen > view.byteLength) break;
      if (marker === 0xe1 && segLen >= 8 && readAscii(view, offset + 2, 6) === "Exif") {
        const gps = parseTiffGps(view, offset + 8);
        if (gps) return gps;
      }
      offset += segLen;
    }
    return null;
  }

  // WebP: RIFF....WEBP with EXIF chunk
  if (readAscii(view, 0, 4) === "RIFF" && readAscii(view, 8, 4) === "WEBP") {
    let offset = 12;
    while (offset + 8 <= view.byteLength) {
      const fourcc = readAscii(view, offset, 4);
      const size = view.getUint32(offset + 4, true);
      const dataStart = offset + 8;
      if (dataStart + size > view.byteLength) break;
      if (fourcc === "EXIF") {
        const hasPrefix = size >= 6 && readAscii(view, dataStart, 6) === "Exif";
        const gps = parseTiffGps(view, hasPrefix ? dataStart + 6 : dataStart);
        if (gps) return gps;
      }
      offset = dataStart + size + (size % 2);
    }
  }

  return null;
}

/** Extract { latitude, longitude } from a File/Blob, or null on absence/error. */
export async function extractExifGps(file) {
  if (!file || typeof file.arrayBuffer !== "function") return null;
  try {
    // JPEG APP1 lives near the start; WebP EXIF chunks can appear after image data.
    const isWebp = file.type === "image/webp" || /\.webp$/i.test(file.name || "");
    const slice = !isWebp && typeof file.slice === "function" ? file.slice(0, 262144) : file;
    return extractExifGpsFromBuffer(await slice.arrayBuffer());
  } catch {
    return null;
  }
}
