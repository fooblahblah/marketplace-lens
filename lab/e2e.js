// In-browser image filter, end to end (experiment): photo file -> resize exactly
// like the GPU service (Pillow bilinear) -> SigLIP 2 base on WebGPU/CPU ->
// adapter into so400m's space -> the service's own scoring, with so400m's
// description embeddings precomputed (lab/adapter/, from server/probe_e2e.py).
// Photos: lab/photos/manifest.json. ?device=webgpu|wasm&resize=pil|library&auto
import { env, SiglipVisionModel, Tensor } from "./vendor/transformers.min.js";

const MODEL = "onnx-community/siglip2-base-patch16-224-ONNX";
env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL("lab/vendor/");

const params = new URLSearchParams(location.search);
const DEVICE = params.get("device") || "webgpu";
const RESIZE = params.get("resize") || "pil";
const SIZE = 224;
const $ = (id) => document.getElementById(id);
const log = (s) => { $("log").textContent += s + "\n"; };
const results = { device: DEVICE, dtype: "fp32", resize: RESIZE, photos: [], done: false };
window.__results = results;

// ---- Pillow's bilinear resize (libImaging/Resample.c), bit for bit ----
const PRECISION_BITS = 22, ONE = 2 ** PRECISION_BITS, HALF = 2 ** (PRECISION_BITS - 1);
function coeffs(inSize, outSize) {
  const scale = inSize / outSize, filterscale = Math.max(scale, 1);
  const support = 1.0 * filterscale, ss = 1 / filterscale;
  const bounds = [], kk = [];
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale;
    let xmin = Math.trunc(center - support + 0.5); if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5); if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    const k = new Float64Array(xmax);
    let ww = 0;
    for (let x = 0; x < xmax; x++) {
      const t = Math.abs((x + xmin - center + 0.5) * ss);
      k[x] = t < 1 ? 1 - t : 0;
      ww += k[x];
    }
    // normalize, then to fixed point as normalize_coeffs_8bpc does
    const ki = new Float64Array(xmax);
    for (let x = 0; x < xmax; x++) {
      const w = ww !== 0 ? k[x] / ww : k[x];
      ki[x] = w < 0 ? Math.trunc(-0.5 + w * ONE) : Math.trunc(0.5 + w * ONE);
    }
    bounds.push([xmin, xmax]); kk.push(ki);
  }
  return { bounds, kk };
}
const clip8 = (v) => { v = Math.floor(v / ONE); return v < 0 ? 0 : v > 255 ? 255 : v; };

// rgb: Uint8 RGB (3 per pixel) -> Uint8 RGB at SIZE x SIZE; horizontal pass first
function pilResize(rgb, w, h) {
  let src = rgb, sw = w;
  if (w !== SIZE) {
    const { bounds, kk } = coeffs(w, SIZE);
    const out = new Uint8Array(SIZE * h * 3);
    for (let y = 0; y < h; y++) {
      for (let xx = 0; xx < SIZE; xx++) {
        const [xmin, n] = bounds[xx], k = kk[xx];
        let r = HALF, g = HALF, b = HALF;
        for (let x = 0; x < n; x++) {
          const p = (y * w + xmin + x) * 3;
          r += src[p] * k[x]; g += src[p + 1] * k[x]; b += src[p + 2] * k[x];
        }
        const o = (y * SIZE + xx) * 3;
        out[o] = clip8(r); out[o + 1] = clip8(g); out[o + 2] = clip8(b);
      }
    }
    src = out; sw = SIZE;
  }
  if (h !== SIZE) {
    const { bounds, kk } = coeffs(h, SIZE);
    const out = new Uint8Array(SIZE * SIZE * 3);
    for (let yy = 0; yy < SIZE; yy++) {
      const [ymin, n] = bounds[yy], k = kk[yy];
      for (let x = 0; x < sw; x++) {
        let r = HALF, g = HALF, b = HALF;
        for (let y = 0; y < n; y++) {
          const p = ((ymin + y) * sw + x) * 3;
          r += src[p] * k[y]; g += src[p + 1] * k[y]; b += src[p + 2] * k[y];
        }
        const o = (yy * SIZE + x) * 3;
        out[o] = clip8(r); out[o + 1] = clip8(g); out[o + 2] = clip8(b);
      }
    }
    src = out;
  }
  return src;
}

// decode without colour management or EXIF rotation (Pillow does neither)
async function decode(blob) {
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none", imageOrientation: "none" });
  } catch {
    bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  }
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(bmp, 0, 0);
  const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  const rgb = new Uint8Array(bmp.width * bmp.height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
  return { rgb, w: bmp.width, h: bmp.height, bmp };
}

// the browser's own canvas resize, for comparison
function libraryResize(bmp) {
  const c = new OffscreenCanvas(SIZE, SIZE);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, SIZE, SIZE);
  const rgba = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const rgb = new Uint8Array(SIZE * SIZE * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
  return rgb;
}

// 224x224 RGB -> pixel_values [n,3,224,224], (x/255 - 0.5) / 0.5
function pixelValues(list) {
  const plane = SIZE * SIZE, data = new Float32Array(list.length * 3 * plane);
  list.forEach((rgb, n) => {
    for (let i = 0; i < plane; i++) {
      for (let c = 0; c < 3; c++) data[n * 3 * plane + c * plane + i] = (rgb[i * 3 + c] / 255 - 0.5) / 0.5;
    }
  });
  return new Tensor("float32", data, [list.length, 3, SIZE, SIZE]);
}

const normalize = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s); return v.map((x) => x / s); };
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

function adapt(W, bias, nIn, nOut, x) {
  const y = Float32Array.from(bias);
  for (let i = 0; i < nIn; i++) {
    const xi = x[i], row = i * nOut;
    for (let j = 0; j < nOut; j++) y[j] += xi * W[row + j];
  }
  return normalize(Array.from(y));
}

// the service's block_share: softmax over descriptions + everyday subjects
function share(scale, text, neutral, v) {
  const logits = text.concat(neutral).map((t) => scale * dot(t, v));
  const m = Math.max(...logits), p = logits.map((l) => Math.exp(l - m)), sum = p.reduce((a, b) => a + b, 0);
  return p.slice(0, text.length).reduce((a, b) => a + b, 0) / sum;
}

async function run() {
  const url = (p) => chrome.runtime.getURL("lab/" + p);
  const manifest = await (await fetch(url("photos/manifest.json"))).json();
  const texts = await (await fetch(url("adapter/texts.json"))).json();
  const raw = new Float32Array(await (await fetch(url("adapter/adapter.bin"))).arrayBuffer());
  const W = raw.subarray(0, texts.in * texts.out), bias = raw.subarray(texts.in * texts.out);
  log(`${manifest.length} photos; adapter fitted on ${texts.fittedOn}; ${DEVICE}/fp32, resize: ${RESIZE}`);

  let t0 = performance.now();
  const model = await SiglipVisionModel.from_pretrained(MODEL, { device: DEVICE, dtype: "fp32" });
  log(`model loaded in ${((performance.now() - t0) / 1000).toFixed(1)} s`);

  const prep = [];
  t0 = performance.now();
  for (const m of manifest) {
    const blob = await (await fetch(url("photos/" + m.file))).blob();
    const d = await decode(blob);
    prep.push(RESIZE === "pil" ? pilResize(d.rgb, d.w, d.h) : libraryResize(d.bmp));
  }
  const prepMs = (performance.now() - t0) / manifest.length;
  log(`decode + resize: ${prepMs.toFixed(1)} ms/photo`);

  await model({ pixel_values: pixelValues([prep[0]]) });                 // warm-up
  const BATCH = 8;
  let embedMs = 0;
  for (let i = 0; i < manifest.length; i += BATCH) {
    const chunk = prep.slice(i, i + BATCH);
    t0 = performance.now();
    const { pooler_output } = await model({ pixel_values: pixelValues(chunk) });
    embedMs += performance.now() - t0;
    const dim = pooler_output.dims[1];
    chunk.forEach((_, k) => {
      const m = manifest[i + k];
      const small = normalize(Array.from(pooler_output.data.slice(k * dim, (k + 1) * dim)));
      t0 = performance.now();
      const big = adapt(W, bias, texts.in, texts.out, small);
      const shares = texts.tasks.map((t) => share(texts.scale, t.text, t.neutral, big));
      results.photos.push({ ...m, small: small.map((x) => +x.toFixed(6)), shares: shares.map((s) => +s.toFixed(4)),
                            adaptMs: +(performance.now() - t0).toFixed(2) });
    });
    log(`  ${Math.min(i + BATCH, manifest.length)} / ${manifest.length}`);
  }
  results.msPerPhoto = Math.round(embedMs / manifest.length);
  results.prepMsPerPhoto = +prepMs.toFixed(1);
  results.adaptMsPerPhoto = +(results.photos.reduce((a, p) => a + p.adaptMs, 0) / results.photos.length).toFixed(2);
  log(`embed: ${results.msPerPhoto} ms/photo, adapter + scoring: ${results.adaptMsPerPhoto} ms/photo`);
  for (const p of results.photos) {
    log(`${p.file.padEnd(16)} ${texts.tasks.map((t, k) => `${t.name.split(" ")[0]} ${p.shares[k].toFixed(2)}`).join("  ")}`);
  }
  results.done = true;
}

$("run").addEventListener("click", () => run().catch((e) => { log("FAILED: " + (e.stack || e)); results.error = String(e); results.done = true; }));
if (params.has("auto")) $("run").click();
