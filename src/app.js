import {
  FORMATS,
  SCALE_STEPS,
  fitDimensions,
  formatBytes,
  outputName,
  resolveFormat,
  savingsPercent,
  searchQuality,
  validateFile,
  buildZip,
} from "./shrink.js";

const $ = (id) => document.getElementById(id);
const els = {
  drop: $("dropzone"),
  input: $("file-input"),
  list: $("file-list"),
  empty: $("empty-state"),
  summary: $("summary"),
  status: $("status-line"),
  shrinkAll: $("shrink-all"),
  downloadZip: $("download-zip"),
  clear: $("clear-all"),
  sample: $("sample-btn"),
  modeTarget: $("mode-target"),
  modeQuality: $("mode-quality"),
  targetWrap: $("target-wrap"),
  qualityWrap: $("quality-wrap"),
  targetKb: $("target-kb"),
  quality: $("quality"),
  qualityOut: $("quality-out"),
  format: $("format"),
  maxWidth: $("max-width"),
  bgWrap: $("bg-wrap"),
  bg: $("bg-color"),
};

let items = [];
let nextId = 1;
let busy = false;

function settings() {
  return {
    mode: els.modeTarget.checked ? "target" : "quality",
    targetBytes: Math.max(1, Number(els.targetKb.value) || 200) * 1024,
    quality: Number(els.quality.value) / 100,
    format: els.format.value,
    maxWidth: Number(els.maxWidth.value) || 0,
    background: els.bg.value,
  };
}

function say(message) {
  els.status.textContent = message;
}

async function decode(file) {
  if ("createImageBitmap" in window) {
    try {
      return await createImageBitmap(file);
    } catch {
      /* fall through to the <img> route — some formats need it */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // Keep the URL alive only until decode; the bitmap holds the pixels.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function addFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  let added = 0;
  for (const file of files) {
    const problem = validateFile(file);
    if (problem) {
      say(problem);
      continue;
    }
    try {
      const bitmap = await decode(file);
      items.push({
        id: nextId++,
        file,
        name: file.name,
        type: file.type,
        size: file.size,
        bitmap,
        width: bitmap.width,
        height: bitmap.height,
        thumb: URL.createObjectURL(file),
        status: "ready",
        result: null,
        error: null,
      });
      added += 1;
    } catch {
      say(`Could not read ${file.name} — the file may be corrupt.`);
    }
  }
  if (added) say(`${added} image${added === 1 ? "" : "s"} added. Hit “Shrink all” when ready.`);
  render();
}

function encodeAt(item, format, width, height, quality, background) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (format === "jpeg") {
    // JPEG has no transparency; without this, transparent pixels go black.
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(item.bitmap, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("encoding failed"))),
      FORMATS[format].mime,
      FORMATS[format].lossy ? quality : undefined,
    );
  });
}

async function shrink(item, opts) {
  const format = resolveFormat(opts.format, item.type);
  const fit = fitDimensions(item.width, item.height, opts.maxWidth, 0);
  const atScale = (scale) => ({
    width: Math.max(1, Math.round(fit.width * scale)),
    height: Math.max(1, Math.round(fit.height * scale)),
  });

  let blob;
  let dims = atScale(1);
  let quality = null;
  let reached = true;

  if (opts.mode === "quality" || !FORMATS[format].lossy && opts.mode !== "target") {
    quality = FORMATS[format].lossy ? opts.quality : null;
    blob = await encodeAt(item, format, dims.width, dims.height, quality ?? 0.92, opts.background);
  } else if (FORMATS[format].lossy) {
    // Target mode, lossy format: search quality first, then pixels.
    let found = null;
    for (const scale of SCALE_STEPS) {
      dims = atScale(scale);
      found = await searchQuality(
        (q) => encodeAt(item, format, dims.width, dims.height, q, opts.background),
        opts.targetBytes,
        { steps: scale === 1 ? 7 : 5 },
      );
      if (found.reached) break;
    }
    blob = found.result;
    quality = found.quality;
    reached = found.reached;
  } else {
    // Target mode, PNG: no quality knob, so walk the pixel scale down.
    reached = false;
    for (const scale of SCALE_STEPS) {
      dims = atScale(scale);
      blob = await encodeAt(item, format, dims.width, dims.height, 0.92, opts.background);
      if (blob.size <= opts.targetBytes) {
        reached = true;
        break;
      }
    }
  }

  // Some browsers quietly hand back PNG when asked for WebP. Believe the
  // blob, not the request, so the filename never lies about the contents.
  const actualFormat =
    blob.type === "image/webp" ? "webp" : blob.type === "image/jpeg" ? "jpeg" : "png";
  const note =
    actualFormat !== format
      ? `Your browser cannot write ${format.toUpperCase()}, so this came out as ${actualFormat.toUpperCase()}.`
      : !reached
        ? `Closest I could get — ${formatBytes(opts.targetBytes)} was not reachable for this image.`
        : blob.size >= item.size
          ? "Already small; re-encoding did not beat the original."
          : null;

  return {
    blob,
    format: actualFormat,
    width: dims.width,
    height: dims.height,
    quality,
    reached,
    note,
    url: URL.createObjectURL(blob),
  };
}

async function processItems(targets) {
  if (busy || !targets.length) return;
  busy = true;
  const opts = settings();
  const taken = new Set(items.filter((i) => i.result).map((i) => i.result.name.toLowerCase()));
  render();
  let done = 0;
  for (const item of targets) {
    item.status = "working";
    item.error = null;
    render();
    try {
      const result = await shrink(item, opts);
      if (item.result) URL.revokeObjectURL(item.result.url);
      result.name = outputName(item.name, result.format, taken);
      item.result = result;
      item.status = "done";
      done += 1;
    } catch {
      item.status = "error";
      item.error = "Shrinking failed for this one. Try a different format.";
    }
    render();
  }
  busy = false;
  say(done ? `Done — ${done} image${done === 1 ? "" : "s"} shrunk.` : "Nothing was shrunk.");
  render();
}

function totals() {
  const done = items.filter((i) => i.result);
  return {
    count: done.length,
    before: done.reduce((s, i) => s + i.size, 0),
    after: done.reduce((s, i) => s + i.result.blob.size, 0),
  };
}

function render() {
  els.empty.hidden = items.length > 0;
  els.list.innerHTML = items.map(cardHtml).join("");
  const t = totals();
  els.summary.hidden = t.count === 0;
  if (t.count) {
    els.summary.innerHTML =
      `<strong>${t.count}</strong> shrunk · ${formatBytes(t.before)} → ` +
      `<strong>${formatBytes(t.after)}</strong> · saved ${savingsPercent(t.before, t.after)}%`;
  }
  els.shrinkAll.disabled = busy || items.length === 0;
  els.downloadZip.disabled = busy || t.count === 0;
  els.clear.disabled = busy || items.length === 0;
}

function cardHtml(item) {
  const r = item.result;
  const resultLine =
    item.status === "working"
      ? `<p class="meta working">Shrinking…</p>`
      : item.status === "error"
        ? `<p class="meta error">${item.error}</p>`
        : r
          ? `<p class="meta"><strong>${formatBytes(r.blob.size)}</strong> · ${r.width}×${r.height}` +
            `${r.quality ? ` · quality ${Math.round(r.quality * 100)}` : ""} · ` +
            `<span class="saved">${savingsPercent(item.size, r.blob.size)}% smaller</span></p>` +
            (r.note ? `<p class="meta note">${r.note}</p>` : "")
          : `<p class="meta">Ready when you are.</p>`;
  return `
  <li class="card" data-id="${item.id}">
    <img class="thumb" src="${item.thumb}" alt="">
    <div class="card-body">
      <p class="name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</p>
      <p class="meta">${formatBytes(item.size)} · ${item.width}×${item.height}</p>
      ${resultLine}
    </div>
    <div class="card-actions">
      ${r ? `<a class="btn small" href="${r.url}" download="${escapeHtml(r.name)}">Download</a>` : ""}
      <button class="btn small ghost" data-action="shrink" ${busy ? "disabled" : ""}>${r ? "Again" : "Shrink"}</button>
      <button class="btn small ghost" data-action="remove" ${busy ? "disabled" : ""} aria-label="Remove ${escapeHtml(item.name)}">Remove</button>
    </div>
  </li>`;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

async function downloadZip() {
  const done = items.filter((i) => i.result);
  if (!done.length) return;
  const files = [];
  for (const item of done) {
    files.push({
      name: item.result.name,
      data: new Uint8Array(await item.result.blob.arrayBuffer()),
    });
  }
  const zip = buildZip(files);
  const url = URL.createObjectURL(new Blob([zip], { type: "application/zip" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "shotshrink.zip";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  say(`ZIP ready — ${done.length} image${done.length === 1 ? "" : "s"} inside.`);
}

// Three generated "screenshots" so a first-time visitor can try the tool
// without hunting for a file. Noise makes them honestly heavy, like real
// screenshots full of detail.
async function addSamples() {
  const scenes = [
    ["sample-dashboard.png", "#173f35", "#e4572e"],
    ["sample-photo.png", "#274156", "#f2b134"],
    ["sample-poster.png", "#4a2436", "#7fb069"],
  ];
  const files = [];
  for (const [name, base, accent] of scenes) {
    const canvas = document.createElement("canvas");
    canvas.width = 1920;
    canvas.height = 1200;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 1920, 1200);
    for (let i = 0; i < 26000; i += 1) {
      ctx.fillStyle = `rgba(255,255,255,${Math.random() * 0.16})`;
      ctx.fillRect(Math.random() * 1920, Math.random() * 1200, 3, 3);
    }
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(480 + Math.random() * 900, 420, 260, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f7f3ea";
    ctx.font = "bold 120px Georgia, serif";
    ctx.fillText("shotshrink sample", 140, 1020);
    const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
    files.push(new File([blob], name, { type: "image/png" }));
  }
  await addFiles(files);
}

function syncMode() {
  const target = els.modeTarget.checked;
  els.targetWrap.hidden = !target;
  els.qualityWrap.hidden = target;
  els.bgWrap.hidden = els.format.value !== "jpeg";
}

// --- wiring ----------------------------------------------------------
els.drop.addEventListener("click", () => els.input.click());
els.drop.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); els.input.click(); }
});
els.input.addEventListener("change", () => {
  addFiles(els.input.files);
  els.input.value = "";
});
for (const event of ["dragenter", "dragover"]) {
  els.drop.addEventListener(event, (e) => { e.preventDefault(); els.drop.classList.add("over"); });
}
for (const event of ["dragleave", "drop"]) {
  els.drop.addEventListener(event, (e) => { e.preventDefault(); els.drop.classList.remove("over"); });
}
els.drop.addEventListener("drop", (e) => addFiles(e.dataTransfer.files));
document.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length) addFiles(files);
});

els.list.addEventListener("click", (e) => {
  const button = e.target.closest("button[data-action]");
  if (!button) return;
  const id = Number(button.closest(".card").dataset.id);
  const item = items.find((i) => i.id === id);
  if (!item) return;
  if (button.dataset.action === "remove") {
    URL.revokeObjectURL(item.thumb);
    if (item.result) URL.revokeObjectURL(item.result.url);
    items = items.filter((i) => i.id !== id);
    render();
  } else {
    processItems([item]);
  }
});

els.shrinkAll.addEventListener("click", () => processItems([...items]));
els.downloadZip.addEventListener("click", downloadZip);
els.clear.addEventListener("click", () => {
  for (const item of items) {
    URL.revokeObjectURL(item.thumb);
    if (item.result) URL.revokeObjectURL(item.result.url);
  }
  items = [];
  say("Cleared.");
  render();
});
els.sample.addEventListener("click", addSamples);

for (const chip of document.querySelectorAll("[data-target-kb]")) {
  chip.addEventListener("click", () => { els.targetKb.value = chip.dataset.targetKb; });
}
els.quality.addEventListener("input", () => { els.qualityOut.textContent = els.quality.value; });
for (const el of [els.modeTarget, els.modeQuality, els.format]) {
  el.addEventListener("change", syncMode);
}

syncMode();
render();
