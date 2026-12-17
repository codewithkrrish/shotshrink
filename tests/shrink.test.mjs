import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatBytes,
  savingsPercent,
  fitDimensions,
  resolveFormat,
  outputName,
  validateFile,
  searchQuality,
  crc32,
  buildZip,
  MAX_FILE_BYTES,
} from "../src/shrink.js";

test("formatBytes picks a sensible unit", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(812 * 1024), "812 KB");
  assert.equal(formatBytes(3.4 * 1024 * 1024), "3.4 MB");
  assert.equal(formatBytes(-5), "—");
  assert.equal(formatBytes(Number.NaN), "—");
});

test("savingsPercent is signed and sane", () => {
  assert.equal(savingsPercent(1000, 250), 75);
  assert.equal(savingsPercent(1000, 1000), 0);
  assert.equal(savingsPercent(1000, 1200), -20);
  assert.equal(savingsPercent(0, 10), 0);
});

test("fitDimensions keeps aspect and never upscales", () => {
  assert.deepEqual(fitDimensions(4000, 3000, 1600, 0), { width: 1600, height: 1200, scale: 0.4 });
  assert.deepEqual(fitDimensions(800, 600, 1600, 0).width, 800); // no upscale
  assert.deepEqual(fitDimensions(1000, 2000, 0, 500), { width: 250, height: 500, scale: 0.25 });
  assert.equal(fitDimensions(333, 222, 0, 0).width, 333); // no limits at all
  assert.throws(() => fitDimensions(0, 100, 50, 0), RangeError);
});

test("resolveFormat honours the choice, else keeps what it can", () => {
  assert.equal(resolveFormat("webp", "image/png"), "webp");
  assert.equal(resolveFormat("keep", "image/png"), "png");
  assert.equal(resolveFormat("keep", "image/jpeg"), "jpeg");
  assert.equal(resolveFormat("keep", "image/gif"), "png"); // canvas can't write gif
  assert.equal(resolveFormat("nonsense", "image/webp"), "webp");
});

test("outputName swaps the extension and dodges collisions", () => {
  const taken = new Set();
  assert.equal(outputName("Screenshot 2026.png", "jpeg", taken), "Screenshot 2026.jpg");
  assert.equal(outputName("Screenshot 2026.jpg", "jpeg", taken), "Screenshot 2026 (2).jpg");
  assert.equal(outputName("photo", "webp", taken), "photo.webp");
  assert.equal(outputName("", "png", taken), "image.png");
  assert.equal(outputName("archive.tar.png", "png", taken), "archive.tar.png");
});

test("validateFile rejects junk with a human message", () => {
  assert.equal(validateFile({ type: "image/png", size: 100, name: "a.png" }), null);
  assert.match(validateFile({ type: "application/pdf", size: 100, name: "doc.pdf" }), /not an image/);
  assert.match(validateFile({ type: "image/png", size: 0, name: "a.png" }), /empty/);
  assert.match(
    validateFile({ type: "image/png", size: MAX_FILE_BYTES + 1, name: "huge.png" }),
    /per-file limit/,
  );
  assert.match(validateFile(), /not an image/);
});

test("searchQuality finds the highest quality that fits the target", async () => {
  // Fake encoder: size grows linearly with quality, 100 KB at q=1.
  const encode = async (q) => ({ size: Math.round(q * 100_000) });
  const found = await searchQuality(encode, 50_000);
  assert.equal(found.reached, true);
  assert.ok(found.result.size <= 50_000);
  assert.ok(found.quality > 0.45, `quality ${found.quality} should be near 0.5`);
});

test("searchQuality reports honestly when the target is unreachable", async () => {
  const encode = async (q) => ({ size: 90_000 + Math.round(q * 10_000) }); // floor is 90 KB
  const found = await searchQuality(encode, 50_000);
  assert.equal(found.reached, false);
  assert.ok(found.result.size >= 90_000);
  assert.ok(found.result.size < 92_000, "should return the smallest it saw");
});

test("searchQuality rejects a nonsense target", async () => {
  await assert.rejects(() => searchQuality(async () => ({ size: 1 }), 0), RangeError);
});

test("crc32 matches the known check value", () => {
  // CRC-32 of the ASCII string "123456789" is 0xCBF43926 — the standard check.
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("buildZip produces a readable stored archive", () => {
  const zip = buildZip([
    { name: "one.jpg", data: new TextEncoder().encode("hello") },
    { name: "two words.png", data: new Uint8Array([1, 2, 3, 4]) },
  ]);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50); // local header signature

  // End-of-central-directory sits in the last 22 bytes.
  const end = zip.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  assert.equal(view.getUint16(end + 10, true), 2); // two entries

  // First file's payload follows its 30-byte header + name.
  const nameLen = view.getUint16(26, true);
  const payload = zip.slice(30 + nameLen, 30 + nameLen + 5);
  assert.equal(new TextDecoder().decode(payload), "hello");
  assert.equal(view.getUint32(14, true), crc32(new TextEncoder().encode("hello")));
});

test("buildZip of nothing is still a valid empty archive", () => {
  const zip = buildZip([]);
  assert.equal(zip.length, 22);
  assert.equal(new DataView(zip.buffer).getUint32(0, true), 0x06054b50);
});
