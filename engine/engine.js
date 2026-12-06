// The image service, in this browser (no server). Runs in the extension's
// offscreen document (offscreen.html), so the model stays loaded while you
// browse. Same answers as server/app.py, computed differently:
//
//  - photos are embedded by SigLIP 2 base on WebGPU (downloaded once from
//    Hugging Face, ~372 MB, then cached), then mapped by a linear "adapter"
//    into the space of the service's model (SigLIP 2 so400m), where they are
//    scored exactly as the service scores them;
//  - the so400m embeddings of the built-in descriptions, the everyday
//    subjects and the learnable subjects ship precomputed (model/texts.bin);
//    descriptions you type are read by SigLIP 2 base's text half (int8,
//    ~283 MB, downloaded the first time one is needed) and mapped likewise.
//
// model/ is built by scripts/export-browser-model.sh from public data only.
// Measured against the service (1,384 Marketplace photos): interests agree
// 93.5%, block categories 99.1-99.6%; typed descriptions 89-98%.
import { env, SiglipVisionModel, SiglipTextModel, AutoTokenizer, Tensor } from "../vendor/transformers.min.js";
import { prepare, pixelData, SIZE } from "./preprocess.js";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL("vendor/");

const ALLOWED_IMAGE_HOSTS = ["fbcdn.net", "facebook.com"];
const FETCH_TIMEOUT_MS = 6000, FETCH_CONCURRENCY = 8, MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const BATCH = 16;
const MAX_PHOTOS = 20000;                   // photos remembered (~4.6 KB each)
const LOAD_WAIT_MS = 12000;                 // a request waits this long for the model, then says "loading"

export class EngineError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* ---------- shipped data (model/) ---------- */
let meta, W, Wb, T, Tb, textIndex, builtin;
async function loadShipped() {
  if (meta) return;
  const url = (p) => chrome.runtime.getURL("model/" + p);
  const [m, a, t, tx] = await Promise.all([
    fetch(url("meta.json")).then((r) => r.json()),
    fetch(url("adapter.bin")).then((r) => r.arrayBuffer()),
    fetch(url("text-adapter.bin")).then((r) => r.arrayBuffer()),
    fetch(url("texts.bin")).then((r) => r.arrayBuffer())
  ]);
  const n = m.smallDim * m.dim;
  W = new Float32Array(a, 0, n); Wb = new Float32Array(a, n * 4, m.dim);
  T = new Float32Array(t, 0, n); Tb = new Float32Array(t, n * 4, m.dim);
  builtin = new Float32Array(tx);
  textIndex = new Map(m.texts.map((s, i) => [s, i]));
  meta = m;
}

// small-model vector (normalized) -> big-model space (normalized)
function adapt(A, b, x) {
  const dim = meta.dim, y = Float32Array.from(b);
  for (let i = 0; i < x.length; i++) {
    const xi = x[i], row = i * dim;
    for (let j = 0; j < dim; j++) y[j] += xi * A[row + j];
  }
  return normalize(y);
}

function normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / s;
  return out;
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/* ---------- storage (IndexedDB, this extension only) ---------- */
let db, photos = new Map(), examples = new Map(), textCache = new Map(), storeReady;

function idb(name, version, upgrade) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(name, version);
    r.onupgradeneeded = () => upgrade(r.result);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
const tx = (store, mode, fn) => new Promise((resolve, reject) => {
  const t = db.transaction(store, mode);
  const out = fn(t.objectStore(store));
  t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
  t.onerror = () => reject(t.error);
});
const getAll = (store) => new Promise((resolve, reject) => {
  const out = new Map();
  const r = db.transaction(store).objectStore(store).openCursor();
  r.onsuccess = () => {
    const c = r.result;
    if (!c) return resolve(out);
    out.set(c.key, c.value);
    c.continue();
  };
  r.onerror = () => reject(r.error);
});

function openStore() {
  storeReady ??= (async () => {
    db = await idb("mplens-engine", 1, (d) => {
      d.createObjectStore("photos");      // id -> { v: Float32Array (big space), t, title }
      d.createObjectStore("examples");    // id -> { label, title, t }
      d.createObjectStore("texts");       // description you typed -> Float32Array (big space)
    });
    photos = await getAll("photos");
    examples = await getAll("examples");
    textCache = await getAll("texts");
  })();
  return storeReady;
}

async function rememberPhotos(entries) {
  for (const [id, rec] of entries) photos.set(id, rec);
  await tx("photos", "readwrite", (s) => { for (const [id, rec] of entries) s.put(rec, id); });
  if (photos.size > MAX_PHOTOS) {
    // forget the oldest photos (never a dismissed example's)
    const old = [...photos.entries()].filter(([id]) => !examples.has(id))
      .sort((a, b) => a[1].t - b[1].t).slice(0, photos.size - MAX_PHOTOS * 0.9);
    for (const [id] of old) photos.delete(id);
    await tx("photos", "readwrite", (s) => { for (const [id] of old) s.delete(id); });
  }
}

/* ---------- models ---------- */
let vision = null, visionLoading = null, gpu = null, device = null;
let text = null, textLoading = null;
const progress = { vision: new Map(), text: new Map() };   // file -> {loaded, total}

function onProgress(which) {
  return (p) => {
    if (p.status === "progress" && p.file) progress[which].set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
    if (p.status === "done" && p.file) {
      const f = progress[which].get(p.file);
      if (f) f.loaded = f.total;
    }
  };
}
function percent(which) {
  let loaded = 0, total = 0;
  for (const f of progress[which].values()) { loaded += f.loaded; total += f.total; }
  return total ? Math.floor((100 * loaded) / total) : 0;
}

async function describeGpu() {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  const info = adapter.info || {};
  return { vendor: info.vendor || "", architecture: info.architecture || "", description: info.description || "" };
}

// forced: "" (WebGPU, the only sensible choice) or "wasm" (tests: CPU, ~1 s a photo)
function loadVision(forced) {
  if (vision) return Promise.resolve(vision);
  visionLoading ??= (async () => {
    await loadShipped();
    if (forced !== "wasm") {
      gpu = await describeGpu();
      if (!gpu) {
        throw new EngineError("no-gpu", "this browser can't use the graphics chip (WebGPU isn't available)");
      }
    }
    device = forced === "wasm" ? "wasm" : "webgpu";
    const m = await SiglipVisionModel.from_pretrained(meta.imageModel,
      { device, dtype: "fp32", progress_callback: onProgress("vision") });
    // warm-up: compiles the GPU programs
    await m({ pixel_values: new Tensor("float32", new Float32Array(3 * SIZE * SIZE), [1, 3, SIZE, SIZE]) });
    vision = m;
    return m;
  })().catch((e) => {
    visionLoading = null;
    if (e instanceof EngineError) throw e;
    throw new EngineError("error", "the image model didn't load: " + (e.message || e));
  });
  return visionLoading;
}

async function waitForVision(forced) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new EngineError("loading",
      `the image model is still loading (${percent("vision")}% of a ${modelSize()} download, only the first time)`)), LOAD_WAIT_MS);
  });
  try { return await Promise.race([loadVision(forced), late]); }
  finally { clearTimeout(timer); }
}
const modelSize = () => "372 MB";

function loadText() {
  if (text) return Promise.resolve(text);
  textLoading ??= (async () => {
    const tokenizer = await AutoTokenizer.from_pretrained(meta.imageModel);
    const model = await SiglipTextModel.from_pretrained(meta.imageModel,
      { device: "wasm", dtype: "int8", progress_callback: onProgress("text") });
    text = { tokenizer, model };
    return text;
  })().catch((e) => {
    textLoading = null;
    throw new EngineError("error", "the text model didn't load: " + (e.message || e));
  });
  return textLoading;
}

/* ---------- photos ---------- */
function allowedImageUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === "https:" &&
      ALLOWED_IMAGE_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith("." + h));
  } catch { return false; }
}

async function fetchPrepared(url) {
  if (!url || !allowedImageUrl(url)) return null;
  try {
    const r = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!r.ok) return null;
    const blob = await r.blob();
    if (blob.size > MAX_IMAGE_BYTES) return null;
    return await prepare(blob);
  } catch (e) {
    console.warn("mplens engine: image failed", url, e);
    return null;
  }
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await fn(list[i], i); }
  }));
  return out;
}

let gpuQueue = Promise.resolve();          // one model call at a time
function onGpu(fn) {
  const run = gpuQueue.then(fn, fn);
  gpuQueue = run.catch(() => {});
  return run;
}

const inflight = new Map();                // id -> Promise<Float32Array|null>
const stats = { photos: 0, fetchMs: 0, embedMs: 0 };

// big-space vector per item id, fetching and embedding the ones not stored
async function ensure(items, forced) {
  const out = new Map(), todo = [], waits = [];
  for (const it of items) {
    const rec = photos.get(it.id);
    if (rec) out.set(it.id, rec.v);
    else if (inflight.has(it.id)) waits.push(inflight.get(it.id).then((v) => v && out.set(it.id, v)));
    else if (!todo.some((t) => t.id === it.id)) todo.push(it);
  }
  if (todo.length) {
    const model = await waitForVision(forced);
    let resolveAll;
    const done = new Promise((r) => { resolveAll = r; });
    const results = new Map();
    for (const it of todo) inflight.set(it.id, done.then(() => results.get(it.id) || null));
    try {
      let t0 = performance.now();
      const prepared = await mapLimit(todo, FETCH_CONCURRENCY, (it) => fetchPrepared(it.image_url));
      stats.fetchMs += performance.now() - t0;
      const ok = todo.map((it, i) => [it, prepared[i]]).filter(([, p]) => p);
      const fresh = [];
      for (let i = 0; i < ok.length; i += BATCH) {
        const chunk = ok.slice(i, i + BATCH);
        t0 = performance.now();
        const { pooler_output } = await onGpu(() => model({
          pixel_values: new Tensor("float32", pixelData(chunk.map(([, p]) => p)), [chunk.length, 3, SIZE, SIZE])
        }));
        stats.embedMs += performance.now() - t0;
        const dim = pooler_output.dims[1];
        chunk.forEach(([it], k) => {
          const v = adapt(W, Wb, normalize(pooler_output.data.subarray(k * dim, (k + 1) * dim)));
          results.set(it.id, v);
          out.set(it.id, v);
          fresh.push([it.id, { v, t: Date.now(), title: (it.title || "").slice(0, 200) }]);
        });
        pooler_output.dispose?.();
      }
      stats.photos += fresh.length;
      if (fresh.length) await rememberPhotos(fresh);
    } finally {
      resolveAll();
      for (const it of todo) inflight.delete(it.id);
    }
  }
  await Promise.all(waits);
  return out;
}

/* ---------- descriptions ---------- */
async function embedTexts(list) {
  await loadShipped();
  const out = new Array(list.length), missing = [];
  list.forEach((s, i) => {
    const j = textIndex.get(s);
    if (j !== undefined) out[i] = builtin.subarray(j * meta.dim, (j + 1) * meta.dim);
    else if (textCache.has(s)) out[i] = textCache.get(s);
    else missing.push(i);
  });
  if (missing.length) {
    if (!text) {
      loadText().catch(() => {});
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new EngineError("loading",
          `the text model for your own descriptions is still loading (${percent("text")}% of a 283 MB download, only the first time)`)),
          LOAD_WAIT_MS);
      });
      try { await Promise.race([loadText(), late]); } finally { clearTimeout(timer); }
    }
    const strings = [...new Set(missing.map((i) => list[i]))];
    // SigLIP was trained on lowercased text padded to 64 tokens
    const { input_ids } = text.tokenizer(strings.map((s) => s.toLowerCase()),
      { padding: "max_length", max_length: 64, truncation: true });
    const { pooler_output } = await text.model({ input_ids });
    const dim = pooler_output.dims[1];
    const fresh = strings.map((s, k) => [s, adapt(T, Tb, normalize(pooler_output.data.subarray(k * dim, (k + 1) * dim)))]);
    for (const [s, v] of fresh) textCache.set(s, v);
    await tx("texts", "readwrite", (st) => { for (const [s, v] of fresh) st.put(v, s); });
    for (const i of missing) out[i] = textCache.get(list[i]);
  }
  return out;
}

// everyday subjects to compare against, minus any meaning the same as one of
// the descriptions (similarity >= cut): see NEUTRAL_OVERLAP in server/app.py
async function neutralsFor(textVecs, custom, cut) {
  const neutral = await embedTexts(custom || meta.neutral);
  if (!textVecs) return neutral;
  const keep = neutral.filter((n) => Math.max(...textVecs.map((t) => dot(n, t))) < cut);
  return keep.length ? keep : neutral;
}

// softmax over descriptions + everyday subjects: the descriptions' share, and the best one
function blockShare(textVecs, neutral, v) {
  const logits = textVecs.concat(neutral).map((t) => meta.scale * dot(t, v));
  const m = Math.max(...logits);
  const p = logits.map((l) => Math.exp(l - m));
  const sum = p.reduce((a, b) => a + b, 0);
  let share = 0, best = 0;
  for (let i = 0; i < textVecs.length; i++) { share += p[i]; if (p[i] > p[best]) best = i; }
  return [share / sum, best];
}

const round4 = (x) => Math.round(x * 1e4) / 1e4;
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

function blockExamples() {
  const out = [];
  for (const [id, ex] of examples) {
    const rec = photos.get(id);
    if (ex.label === "block" && rec) out.push({ id, v: rec.v });
  }
  return out;
}

/* ---------- the service's operations ---------- */
async function score({ items, prompts = [], interests = [], neutral = null }, forced) {
  const t0 = performance.now();
  await loadShipped();
  await openStore();
  const vecs = await ensure(items, forced);
  const textVecs = prompts.length ? await embedTexts(prompts) : null;
  const neutralV = await neutralsFor(textVecs, neutral, meta.neutralOverlap);
  const want = interests.length ? await embedTexts(interests) : null;
  const wantNeutral = want ? await neutralsFor(want, neutral, meta.interestOverlap) : null;
  const ex = blockExamples();
  const results = items.map((it) => {
    const v = vecs.get(it.id);
    if (!v) return { id: it.id, error: "no image" };
    const r = { id: it.id };
    if (textVecs) {
      const [share, i] = blockShare(textVecs, neutralV, v);
      r.blockShare = round4(share);
      r.prompt = i;
      r.promptProb = round4(sigmoid(meta.scale * dot(textVecs[i], v) + meta.bias));
    }
    if (want) {
      const [share, i] = blockShare(want, wantNeutral, v);
      r.interestShare = round4(share);
      r.interest = i;
    }
    if (ex.length) {
      let best = -2, bestId = null;
      for (const e of ex) { const s = dot(e.v, v); if (s > best) { best = s; bestId = e.id; } }
      r.similarity = round4(best);
      r.similarTo = bestId;
    }
    return r;
  });
  return { results, ms: Math.round(performance.now() - t0), examples: ex.length };
}

async function addExamples({ items, label = "block" }, forced) {
  await openStore();
  const vecs = await ensure(items, forced);
  const stored = items.filter((it) => vecs.has(it.id));
  for (const it of stored) examples.set(it.id, { label, title: it.title || "", t: Date.now() });
  await tx("examples", "readwrite", (s) => { for (const it of stored) s.put(examples.get(it.id), it.id); });
  return { added: stored.length, missingImage: items.filter((it) => !vecs.has(it.id)).map((it) => it.id) };
}

async function removeExamples({ ids, all }) {
  await openStore();
  const gone = all ? [...examples.keys()] : (ids || []).filter((id) => examples.has(id));
  for (const id of gone) examples.delete(id);
  await tx("examples", "readwrite", (s) => { for (const id of gone) s.delete(id); });
  return { removed: gone.length };
}

// categories learned from dismissals: see compute_learned in server/app.py
async function learned({ prompts = [], interests = [], threshold = 0.5 }) {
  await loadShipped();
  await openStore();
  const ids = [...photos.keys()];
  if (!ids.length) return { learned: [], photos: 0, examples: 0 };
  const X = ids.map((id) => photos.get(id).v);
  const blockIds = new Set(blockExamples().map((e) => e.id));
  const dismissed = ids.map((id) => blockIds.has(id));
  const hidden = new Array(ids.length).fill(false);
  if (prompts.length) {
    const t = await embedTexts(prompts), n = await neutralsFor(t, null, meta.neutralOverlap);
    X.forEach((v, i) => { if (blockShare(t, n, v)[0] >= threshold) hidden[i] = true; });
  }
  if (interests.length) {
    const t = await embedTexts(interests), n = await neutralsFor(t, null, meta.interestOverlap);
    X.forEach((v, i) => { if (blockShare(t, n, v)[0] < threshold) hidden[i] = true; });
  }
  const kept = ids.map((_, i) => !dismissed[i] && !hidden[i]);
  const subjects = meta.subjects.flatMap(([g, ss]) => ss.map((s) => [g, s]));
  const V = await embedTexts(subjects.map(([, s]) => "a photo of " + s));
  const label = X.map((v) => {
    let best = 0, bs = -2;
    V.forEach((t, j) => { const s = dot(t, v); if (s > bs) { bs = s; best = j; } });
    return best;
  });
  const evidence = (mask) => {
    let d = 0, k = 0;
    mask.forEach((m, i) => { if (m) { if (dismissed[i]) d++; if (kept[i]) k++; } });
    return [d, k, d >= meta.learnMinDismissed && d / Math.max(1, d + k) >= meta.learnMinShare];
  };
  const out = [];
  let start = 0;
  for (const [g, ss] of meta.subjects) {
    const idx = ss.map((_, k) => start + k);
    start += ss.length;
    if (g) {
      const [d, k, ok] = evidence(label.map((l) => idx.includes(l)));
      if (ok) {
        out.push({ key: "group:" + g, label: g, dismissed: d, kept: k, prompts: ss.map((s) => "a photo of " + s) });
        continue;
      }
    }
    for (const i of idx) {
      const [d, k, ok] = evidence(label.map((l) => l === i));
      if (ok) {
        const s = subjects[i][1];
        out.push({ key: "subject:" + s, label: s, dismissed: d, kept: k, prompts: ["a photo of " + s] });
      }
    }
  }
  return { learned: out, photos: ids.length, examples: dismissed.filter(Boolean).length };
}

// load: start loading the image model (the popup's Test button) without waiting
async function health({ load = false } = {}, forced) {
  await loadShipped();
  await openStore();
  if (load && !vision) loadVision(forced).catch(() => {});
  let state = vision ? "ready" : visionLoading ? "loading" : "idle";
  let problem = null;
  if (visionLoading && !vision) {
    // surface an early failure (no WebGPU) instead of "loading" forever
    await Promise.race([visionLoading.catch((e) => { problem = e; }), new Promise((r) => setTimeout(r, 50))]);
    if (problem) state = "failed";
  }
  if (!gpu && forced !== "wasm" && state === "idle") {
    gpu = await describeGpu();
    if (!gpu) problem = new EngineError("no-gpu", "this browser can't use the graphics chip (WebGPU isn't available)");
  }
  return {
    ok: !problem, state, error: problem ? problem.message : undefined, code: problem ? problem.code : undefined,
    progress: percent("vision"), textModel: text ? "ready" : textLoading ? `loading ${percent("text")}%` : "not needed yet",
    model: "SigLIP 2 base + adapter (in this browser)",
    device: device === "wasm" ? "cpu (wasm)" : gpu ? `webgpu · ${[gpu.vendor, gpu.architecture].filter(Boolean).join(" ")}` : "no webgpu",
    cached: photos.size, examples: examples.size, usableExamples: blockExamples().length,
    stats: { photos: stats.photos, fetchMsPerPhoto: stats.photos ? Math.round(stats.fetchMs / stats.photos) : null,
             embedMsPerPhoto: stats.photos ? Math.round(stats.embedMs / stats.photos) : null }
  };
}

export const operations = { score, addExamples, removeExamples, learned, health };
