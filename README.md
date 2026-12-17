# shotshrink

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-node%20--test-brightgreen.svg)](#tests)
[![No upload](https://img.shields.io/badge/upload-none-blue.svg)](#privacy)

Batch-shrink screenshots and photos **to a target size in KB**, right in
your browser. Convert between PNG, JPEG and WebP, cap the width, and
download everything as one ZIP. Nothing is uploaded — there is no server
to upload to.

I built this because every college portal, job form and government site
I touch wants "photo under 200 KB", and the usual advice is to drag a
quality slider, export, check the size, and repeat. That is the
computer's job, not mine. So shotshrink takes the budget as the input
and searches for the best quality that fits it.

## What it does

- **Target-size mode** — set "under 200 KB" (presets included) and it
  binary-searches encoder quality per file. If quality alone cannot get
  there, it steps the pixel size down and searches again.
- **Fixed-quality mode** — the classic slider, when you would rather
  pick quality yourself.
- **Batch everything** — drop, click-pick, or paste (Ctrl+V) as many
  images as you like. Each gets a card with before/after size and
  dimensions; download individually or as one ZIP.
- **Format conversion** — keep the original, or convert to WebP (smallest),
  JPEG (works everywhere) or PNG (lossless). Transparent images flattened
  to JPEG get a background colour you choose, not black.
- **Honest fallbacks** — if a target is unreachable, you get the closest
  result plus a note saying so. If your browser cannot write WebP, the
  file says PNG and so does the UI. Filenames never lie about contents.
- **Metadata stripped** — re-encoding through canvas drops EXIF, including
  phone location tags.
- **Never upscales**, keeps aspect ratio, max-width cap optional.

Example of a typical run:

```text
sample-dashboard.png   2.4 MB · 1920×1200  →  198 KB · 1920×1200 · quality 71 · 92% smaller
sample-photo.png       2.1 MB · 1920×1200  →  196 KB · 1920×1200 · quality 68 · 91% smaller
sample-poster.png      2.3 MB · 1920×1200  →  199 KB · 1920×1200 · quality 74 · 92% smaller
```

## Run it

No build step, no dependencies. Clone and serve the folder (ES modules
need http, not `file://`):

```bash
git clone https://github.com/codewithkrrish/shotshrink.git
cd shotshrink
python3 -m http.server 8000
# open http://localhost:8000
```

Or just open `index.html` from any static host — GitHub Pages, Netlify,
your own box, all fine.

## How it works

```text
index.html       the page: tool up front, how-it-works, FAQ
src/app.js       DOM + canvas work: decode, encode, download, ZIP hand-off
src/shrink.js    pure logic: target-size search, sizing, naming, ZIP writer
src/style.css    the look (paper, pine, ember — no framework)
tests/           node --test suite for src/shrink.js
```

The split is deliberate: everything that can be wrong in an interesting
way (the quality search, collision-safe filenames, the hand-rolled
stored-ZIP writer with CRC-32) lives in `src/shrink.js` with no DOM in
sight, so it is testable in plain Node. The ZIP uses the store method on
purpose — the images inside are already compressed, so deflating them
again would buy almost nothing.

## Tests

```bash
npm test
```

12 tests covering byte formatting, aspect-fit/no-upscale, format
resolution, filename collisions, file validation, the quality search
(reachable and unreachable targets), CRC-32 against the standard check
value, and the ZIP structure.

## Privacy

Files never leave the tab. Decoding, resizing, encoding and ZIP
assembly all happen locally with the browser's canvas. Close the tab
and everything is gone.

## Limitations

- PNG has no quality knob, so target mode shrinks PNGs by reducing
  pixels. For photos, converting to WebP/JPEG almost always wins.
- Animated GIFs come out as a single still frame.
- Per-file cap is 40 MB; huge batches run one file at a time so the tab
  stays responsive.
- TODO: an AVIF output option once canvas AVIF encoding is widely
  available — today most browsers silently fall back to PNG.

## License

MIT — see [LICENSE](LICENSE).

Built by [Krrish](https://github.com/codewithkrrish) ·
[Instagram @espreesio](https://www.instagram.com/espreesio)
