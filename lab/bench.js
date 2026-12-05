// In-browser image model speed test (experiment). Times SigLIP 2 base's image
// half in a few variants, on WebGPU and on the CPU (WebAssembly), and embeds a
// fixed generated image so its output can be compared with the PyTorch model
// on the GPU box (server/ compare: same pattern, see testPattern()).
import { env, AutoProcessor, SiglipVisionModel, RawImage } from "./vendor/transformers.min.js";

const MODEL = "onnx-community/siglip2-base-patch16-224-ONNX";
env.allowLocalModels = false;
env.useBrowserCache = true;                     // model files cached after the first download
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL("lab/vendor/");

const ALL_VARIANTS = [
  { device: "webgpu", dtype: "fp32" },
  { device: "webgpu", dtype: "fp16" },
  { device: "webgpu", dtype: "q4f16" },
  { device: "wasm", dtype: "fp32" }
];
// real photos (Wikimedia Commons thumbnails), compared with PyTorch on the GPU box
const PHOTOS = {
  dog: "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/bd/Golden_Retriever_Dukedestiny01_drvd.jpg/500px-Golden_Retriever_Dukedestiny01_drvd.jpg",
  bicycle: "https://thumb.wikimedia.org/wikipedia/commons/thumb/4/41/Left_side_of_Flying_Pigeon.jpg/500px-Left_side_of_Flying_Pigeon.jpg"
};
// ?variants=wasm:q8,webgpu:fp16 runs a subset; ?auto runs on load
const params = new URLSearchParams(location.search);
const VARIANTS = params.get("variants")
  ? params.get("variants").split(",").map((v) => { const [device, dtype] = v.split(":"); return { device, dtype }; })
  : ALL_VARIANTS;

const $ = (id) => document.getElementById(id);
const results = { model: MODEL, env: {}, variants: [], done: false };
window.__results = results;                     // read by test/bench-headless.mjs
function log(line) { $("log").textContent += line + "\n"; }

// a deterministic 224x224 image, reproducible in Python for comparison
function testPattern(seed = 0) {
  const w = 224, h = 224, data = new Uint8ClampedArray(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      data[i] = (x * 7 + y * 3 + seed * 31) % 256;
      data[i + 1] = (x * x + y + seed * 17) % 256;
      data[i + 2] = (x * y + seed * 13) % 256;
    }
  }
  return new RawImage(data, w, h, 3);
}

const normalize = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function describeEnv() {
  results.env.userAgent = navigator.userAgent;
  results.env.cpuThreads = navigator.hardwareConcurrency;
  results.env.crossOriginIsolated = self.crossOriginIsolated;
  if (navigator.gpu) {
    const adapter = await navigator.gpu.requestAdapter();
    const info = adapter && (adapter.info || (await adapter.requestAdapterInfo?.()));
    results.env.webgpu = info ? { vendor: info.vendor, architecture: info.architecture, device: info.device,
                                  description: info.description, f16: adapter.features.has("shader-f16") }
                              : "no adapter";
  } else {
    results.env.webgpu = "not available";
  }
  log(`WebGPU: ${JSON.stringify(results.env.webgpu)}`);
  log(`CPU threads: ${results.env.cpuThreads}, cross-origin isolated: ${results.env.crossOriginIsolated}\n`);
}

async function runVariant(processor, { device, dtype }) {
  const r = { device, dtype };
  log(`== ${device} / ${dtype}`);
  try {
    let t0 = performance.now();
    const model = await SiglipVisionModel.from_pretrained(MODEL, { device, dtype });
    r.loadMs = Math.round(performance.now() - t0);
    log(`   loaded in ${(r.loadMs / 1000).toFixed(1)} s (includes the download the first time)`);

    const embed = async (images) => {
      const inputs = await processor(images);
      const { pooler_output } = await model(inputs);
      return pooler_output;
    };
    await embed([testPattern(1)]);                // warm-up (shader compilation etc.)
    r.batches = {};
    for (const n of [1, 4, 8]) {
      const imgs = Array.from({ length: n }, (_, k) => testPattern(k + 2));
      const times = [];
      for (let rep = 0; rep < 3; rep++) {
        t0 = performance.now();
        await embed(imgs);
        times.push(performance.now() - t0);
      }
      r.batches[n] = Math.round(median(times));
      log(`   batch of ${n}: ${r.batches[n]} ms (${Math.round(r.batches[n] / n)} ms per image)`);
    }
    const out = await embed([testPattern(0)]);
    r.pattern0 = normalize(Array.from(out.data)).map((x) => +x.toFixed(5));
    r.photos = {};
    for (const [name, url] of Object.entries(PHOTOS)) {
      try {
        const o = await embed([await RawImage.fromURL(url)]);
        r.photos[name] = normalize(Array.from(o.data)).map((x) => +x.toFixed(5));
      } catch (e) {
        log(`   photo ${name}: ${e.message || e}`);
      }
    }
    await model.dispose?.();
  } catch (e) {
    r.error = String(e && e.message || e);
    log(`   failed: ${r.error}`);
  }
  results.variants.push(r);
}

$("run").addEventListener("click", async () => {
  $("run").disabled = true;
  $("log").textContent = "";
  results.variants = [];
  await describeEnv();
  const processor = await AutoProcessor.from_pretrained(MODEL);
  for (const v of VARIANTS) await runVariant(processor, v);
  results.done = true;
  log("\nDone. Use “Copy results” and paste them back.");
  $("copy").disabled = false;
  $("run").disabled = false;
});

$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText(JSON.stringify(results));
  $("copy").textContent = "Copied";
});

if (params.has("auto")) $("run").click();
