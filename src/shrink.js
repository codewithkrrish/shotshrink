// Pure logic for shotshrink. No DOM in here on purpose: the page
// (src/app.js) owns canvas/File work, this file owns the decisions,
// so the tricky parts can be tested with plain `node --test`.

export const FORMATS = {
  png: { mime: "image/png", ext: "png", lossy: false },
  jpeg: { mime: "image/jpeg", ext: "jpg", lossy: true },
  webp: { mime: "image/webp", ext: "webp", lossy: true },
};

export const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/avif"];

// Browsers get unhappy decoding truly huge bitmaps; 40 MB per file is
// already generous for a screenshot/photo shrinker.
export const MAX_FILE_BYTES = 40 * 1024 * 1024;

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i += 1) {
    value /= 1024;
    unit = units[i];
  }
  // One decimal under 100, none above — "812 KB" reads better than "812.4 KB".
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

export function savingsPercent(beforeBytes, afterBytes) {
  if (!beforeBytes || beforeBytes <= 0) return 0;
  return Math.round((1 - afterBytes / beforeBytes) * 100);
}

// Fit (w, h) inside the box, keep aspect ratio, never upscale.
// A max of 0 / null / undefined means "no limit on that side".
export function fitDimensions(width, height, maxWidth, maxHeight) {
  if (!(width > 0) || !(height > 0)) throw new RangeError("image has no size");
  let scale = 1;
  if (maxWidth > 0) scale = Math.min(scale, maxWidth / width);
  if (maxHeight > 0) scale = Math.min(scale, maxHeight / height);
  scale = Math.min(scale, 1);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  };
}

// Which format do we actually write? "keep" keeps png/jpeg/webp as-is;
// anything else (gif, bmp, avif…) lands in png, since canvas re-encoding
// those is either unsupported or lossy in a way nobody asked for.
export function resolveFormat(choice, sourceType) {
  if (choice && FORMATS[choice]) return choice;
  if (sourceType === "image/png") return "png";
  if (sourceType === "image/jpeg") return "jpeg";
  if (sourceType === "image/webp") return "webp";
  return "png";
}

// "Screenshot 2026.png" + jpeg -> "Screenshot 2026.jpg".
// Collisions get " (2)", " (3)"… instead of silently overwriting in the ZIP.
export function outputName(originalName, format, taken = new Set()) {
  const ext = FORMATS[format]?.ext ?? "png";
  const base = String(originalName || "image").replace(/\.[^.]+$/, "").trim() || "image";
  let candidate = `${base}.${ext}`;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) {
    candidate = `${base} (${n}).${ext}`;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

// Returns an error string, or null when the file is fine to try decoding.
export function validateFile({ type, size, name } = {}) {
  if (!type || !ACCEPTED_TYPES.includes(type)) {
    return `${name || "That file"} is not an image I can read (PNG, JPEG, WebP, GIF, BMP or AVIF).`;
  }
  if (!size) return `${name || "That file"} is empty.`;
  if (size > MAX_FILE_BYTES) {
    return `${name || "That file"} is ${formatBytes(size)} — over my ${formatBytes(MAX_FILE_BYTES)} per-file limit.`;
  }
  return null;
}

/**
 * Binary-search encoder quality to land at or under a target size.
 *
 * `encode(quality)` must resolve to an object with a numeric `size`
 * (a Blob works). Quality is 0.05..0.98. Returns the best result found:
 * the highest quality that fits, or — when even the lowest quality is
 * too big — the smallest result seen, with `reached: false` so the UI
 * can say so honestly instead of pretending.
 */
export async function searchQuality(encode, targetBytes, { steps = 7 } = {}) {
  if (!(targetBytes > 0)) throw new RangeError("target size must be positive");
  let lo = 0.05;
  let hi = 0.98;
  let bestFit = null; // highest quality that fits
  let smallest = null; // smallest result overall, fallback

  for (let i = 0; i < steps; i += 1) {
    const quality = (lo + hi) / 2;
    const result = await encode(quality);
    if (!smallest || result.size < smallest.result.size) smallest = { quality, result };
    if (result.size <= targetBytes) {
      if (!bestFit || quality > bestFit.quality) bestFit = { quality, result };
      lo = quality; // fits — try to spend the remaining budget on quality
    } else {
      hi = quality;
    }
  }
  if (bestFit) return { ...bestFit, reached: true };
  return { ...smallest, reached: false };
}

// When quality alone cannot reach a target (or the format is PNG, which
// has no quality knob), shrink the pixels. These are the scale steps we
// walk down, relative to the already-fitted size.
export const SCALE_STEPS = [1, 0.85, 0.7, 0.55, 0.42, 0.32, 0.24, 0.18];

// --- Minimal ZIP writer (store method, no compression) -------------
// The images are already compressed; deflating them again buys almost
// nothing, so a stored ZIP is honest and keeps this dependency-free.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Build a ZIP from [{ name, data: Uint8Array }]. Returns a Uint8Array.
 * Fixed DOS date (2026-01-01) so the same inputs give the same bytes.
 */
export function buildZip(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const crc = crc32(file.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); // local file header
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 filename flag
    local.setUint16(8, 0, true); // store
    local.setUint16(10, 0, true); // time
    local.setUint16(12, 0x5c21, true); // date: 2026-01-01
    local.setUint32(14, crc, true);
    local.setUint32(18, file.data.length, true);
    local.setUint32(22, file.data.length, true);
    local.setUint16(26, nameBytes.length, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, file.data);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); // central directory
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, 0, true);
    entry.setUint16(14, 0x5c21, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, file.data.length, true);
    entry.setUint32(24, file.data.length, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), nameBytes);

    offset += 30 + nameBytes.length + file.data.length;
  }

  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); // end of central directory
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;
  for (const chunk of [...chunks, ...central, new Uint8Array(end.buffer)]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
