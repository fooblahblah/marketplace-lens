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
//    descriptions you type and listing titles are read by SigLIP 2 base's
//    text half (fp32 on WebGPU, 1.1 GB, downloaded the first time one is
//    needed; int8 on the CPU when the engine runs there) and mapped likewise.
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
const FETCH_TIMEOUT_MS = 6000, MAX_IMAGE_BYTES = 8 * 1024 * 1024;
// photos go to the graphics chip in batches of this many, each as soon as its
// photos are ready (smaller batches: the first cards are decided sooner)
const BATCH = 8;
// photos are fetched and prepared (decode + resize, ~15 ms each) by workers,
// first come first served, so the cards Facebook added first (on screen) go first
const PREP_WORKERS = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
const PREP_PER_WORKER = 3;              // in flight per worker: fetches overlap, preparing doesn't
const MAX_PHOTOS = 20000;                   // photos remembered (~4.6 KB each)
const LOAD_WAIT_MS = 12000;                 // a request waits this long for the model, then says "loading"

// restart: this page can't use the graphics chip any more (a failed load
// leaves ONNX Runtime's WebGPU device destroyed, and a retry here fails or
// hangs): the background closes the page, and the next request starts a fresh one
export class EngineError extends Error {
  constructor(code, message, restart = false) { super(message); this.code = code; this.restart = restart; }
}

// The graphics chip running out of memory (other programs using it: games,
// local AI models) isn't reported to ONNX Runtime: its buffer silently
// becomes invalid and the run fails later with "[Invalid Buffer] is invalid
// due to a previous error". The out-of-memory error itself only reaches the
// device's "uncapturederror" event, so listen there on every device created.
let gpuOutOfMemoryAt = 0;
if (self.GPUAdapter) {
  const requestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (...args) {
    const dev = await requestDevice.apply(this, args);
    dev.addEventListener("uncapturederror", (e) => {
      if (e.error instanceof GPUOutOfMemoryError) gpuOutOfMemoryAt = performance.now();
    });
    return dev;
  };
}
const NO_GPU_MEMORY = "the graphics chip is out of memory (other programs are using it)";
// e: a failed model call; the out-of-memory event may arrive just after it
async function outOfGpuMemory(e, since) {
  if (/out[_ ]of[_ ](device[_ ])?memory/i.test(String(e && e.message))) return true;
  if (!/invalid due to a previous error/i.test(String(e && e.message))) return false;
  await new Promise((r) => setTimeout(r, 100));
  return gpuOutOfMemoryAt >= since;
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
let vision = null, visionLoading = null, visionFailed = null, gpu = null, device = null;
let text = null, textLoading = null, textFailed = null;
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
// download progress of a model: its big files only (the tokenizer's small
// files finished first and showed "100%" before the model itself started)
function percent(which) {
  let loaded = 0, total = 0;
  for (const f of progress[which].values()) if (f.total >= 5e6) { loaded += f.loaded; total += f.total; }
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
  if (visionFailed) return Promise.reject(visionFailed);
  let since = 0;
  visionLoading ??= (async () => {
    await loadShipped();
    if (forced !== "wasm") {
      gpu = await describeGpu();
      if (!gpu) {
        throw new EngineError("no-gpu", "this browser can't use the graphics chip (WebGPU isn't available)");
      }
    }
    device = forced === "wasm" ? "wasm" : "webgpu";
    since = performance.now();
    const m = await SiglipVisionModel.from_pretrained(meta.imageModel,
      { device, dtype: "fp32", progress_callback: onProgress("vision") });
    // warm-up: compiles the GPU programs
    await m({ pixel_values: new Tensor("float32", new Float32Array(3 * SIZE * SIZE), [1, 3, SIZE, SIZE]) });
    vision = m;
    return m;
  })().catch(async (e) => {
    visionLoading = null;
    if (e instanceof EngineError) throw e;
    const restart = device === "webgpu";
    const err = await outOfGpuMemory(e, since)
      ? new EngineError("no-gpu-memory", "the image model didn't load: " + NO_GPU_MEMORY, restart)
      : new EngineError("error", "the image model didn't load: " + (e.message || e), restart);
    if (restart) visionFailed = err;      // until the background restarts this page
    throw err;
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

// Which text model: the int8 one on the CPU (283 MB, ~150-200 ms a title:
// ONNX Runtime's WebGPU backend lacks most 8-bit operations), or, with
// storage.local engineText "gpu", the fp32 one on WebGPU (1.1 GB; ~11 ms a
// title, and far better on listing titles: on 140 labelled titles it knew
// "Husqvarna tc250" 0.95 vs 0.04). int8 is the default because
// model/text-adapter.bin was fitted on what the int8 model computes: with
// fp32 through it (Dec 22 2026), interests typed by the owner scored ~0
// against every photo, bikes included, and the feed came up empty. fp32
// needs an adapter refitted on its output first. Takes effect when the
// model first loads.
let textChoice = "int8";
export function setTextModel(c, device) {
  const want = c === "gpu" && device !== "wasm" ? "gpu" : "int8";
  if (!text && !textLoading) textChoice = want;
}
// typed descriptions' vectors are kept per text model: one model's vectors
// mustn't be reused by the other (they're kept in the database)
const textKey = (s) => (textChoice === "gpu" ? "f32|" : "i8|") + s;
const TEXT_MB = () => (textChoice === "gpu" ? "1.1 GB" : "283 MB");
function loadText() {
  if (text) return Promise.resolve(text);
  textLoading ??= (async () => {
    const tokenizer = await AutoTokenizer.from_pretrained(meta.imageModel);
    const model = await SiglipTextModel.from_pretrained(meta.imageModel,
      textChoice === "gpu" ? { device: "webgpu", dtype: "fp32", progress_callback: onProgress("text") }
                           : { device: "wasm", dtype: "int8", progress_callback: onProgress("text") });
    text = { tokenizer, model };
    textFailed = null;
    return text;
  })().catch((e) => {
    textLoading = null;
    textFailed = String((e && e.message) || e);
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

// url -> 224x224 RGB or null, through the worker pool (on this thread if
// workers can't start)
let pool = null;
function prepPool() {
  if (pool) return pool;
  const workers = [], queue = [], pending = new Map();
  let seq = 0, broken = false;
  const fallback = () => {
    broken = true;
    for (const [, t] of pending) fetchPrepared(t.url).then(t.resolve);
    pending.clear();
    for (const t of queue.splice(0)) fetchPrepared(t.url).then(t.resolve);
  };
  const pump = () => {
    while (queue.length && workers.length && !broken) {
      const w = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
      if (w.busy >= PREP_PER_WORKER) return;
      const t = queue.shift();
      if (gone(t.doc)) { t.resolve(null); continue; }
      w.busy++;
      pending.set(t.id, t);
      w.postMessage({ id: t.id, url: t.url });
    }
  };
  try {
    for (let i = 0; i < PREP_WORKERS; i++) {
      const w = new Worker(new URL("./prep-worker.js", import.meta.url), { type: "module" });
      w.busy = 0;
      w.onmessage = ({ data }) => {
        w.busy--;
        const t = pending.get(data.id);
        pending.delete(data.id);
        if (data.error) console.warn("mplens engine: image failed", t && t.url, data.error);
        if (t) t.resolve(data.rgb || null);
        pump();
      };
      w.onerror = (e) => { console.warn("mplens engine: photo worker failed", e.message); fallback(); };
      workers.push(w);
    }
  } catch (e) {
    broken = true;
  }
  pool = {
    waiting: () => queue.length + pending.size,
    prep(url, doc) {
      if (broken) return fetchPrepared(url);
      return new Promise((resolve) => { queue.push({ id: ++seq, url, doc, resolve }); pump(); });
    }
  };
  return pool;
}

let gpuQueue = Promise.resolve();          // one model call at a time
let gpuWaiting = 0;
function onGpu(fn) {
  gpuWaiting++;
  const run = gpuQueue.then(fn, fn).finally(() => { gpuWaiting--; });
  gpuQueue = run.catch(() => {});
  return run;
}

const inflight = new Map();                // id -> { p: Promise<Float32Array|null>, doc }

// A reloaded (or navigated) tab's old page no longer wants its photos: when a
// tab's new page first asks, the old page's queued photos are dropped, so the
// new page's first rows aren't stuck behind them (measured: 5.4 s instead of
// 1 s after reloading a page that had just loaded its listings).
const latestDoc = new Map();               // tab id -> the page (document id) it shows
const goneDocs = new Set();
const gone = (doc) => !!doc && goneDocs.has(doc);
function notePage(from) {
  if (!from || from.tab == null || !from.doc) return null;
  const prev = latestDoc.get(from.tab);
  if (prev && prev !== from.doc) goneDocs.add(prev);
  goneDocs.delete(from.doc);               // back/forward can bring a page back
  latestDoc.set(from.tab, from.doc);
  return from.doc;
}
const stats = { photos: 0, gpuMs: 0, waitMs: 0 };   // waitMs: from request to verdict-ready, per photo

// big-space vector per item id, fetching and embedding the ones not stored
async function ensure(items, forced, doc = null) {
  const out = new Map(), todo = [], waits = [];
  for (const it of items) {
    const rec = photos.get(it.id), fl = inflight.get(it.id);
    if (rec) out.set(it.id, rec.v);
    else if (fl && !gone(fl.doc)) waits.push(fl.p.then((v) => v && out.set(it.id, v)));
    else if (!todo.some((t) => t.id === it.id)) todo.push(it);
  }
  if (todo.length) {
    // photos are fetched and prepared while the model is still loading
    const modelReady = waitForVision(forced);
    modelReady.catch(() => {});
    // a request for a photo already on its way waits for it, and fails the
    // same way (e.g. "loading") rather than as "no image"
    let settle;
    const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    const results = new Map();
    const mine = new Map();
    for (const it of todo) {
      const p = done.then(() => results.get(it.id) || null);
      p.catch(() => {});
      mine.set(it.id, { p, doc });
      inflight.set(it.id, mine.get(it.id));
    }
    try {
      const t0 = performance.now();
      const fresh = [];
      // each batch: prepare its photos, then (in turn) the graphics chip; the
      // next batch's photos are prepared meanwhile
      const batches = [];
      for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH));
      await Promise.all(batches.map(async (batch) => {
        const prepared = await Promise.all(batch.map((it) => (allowedImageUrl(it.image_url) ? prepPool().prep(it.image_url, doc) : null)));
        const ok = batch.map((it, i) => [it, prepared[i]]).filter(([, p]) => p);
        if (!ok.length || gone(doc)) return;
        const model = await modelReady;
        const embedded = await onGpu(async () => {
          if (gone(doc)) return null;      // the page was reloaded while this waited
          const g0 = performance.now();
          let out;
          try {
            out = await model({
              pixel_values: new Tensor("float32", pixelData(ok.map(([, p]) => p)), [ok.length, 3, SIZE, SIZE])
            });
          } catch (e) {
            if (await outOfGpuMemory(e, g0)) {
              visionFailed = new EngineError("no-gpu-memory", NO_GPU_MEMORY, true);
              vision = null;
              throw visionFailed;
            }
            throw e;
          }
          stats.gpuMs += performance.now() - g0;
          return out;
        });
        if (!embedded) return;
        const { pooler_output } = embedded;
        const dim = pooler_output.dims[1];
        ok.forEach(([it], k) => {
          const v = adapt(W, Wb, normalize(pooler_output.data.subarray(k * dim, (k + 1) * dim)));
          results.set(it.id, v);
          out.set(it.id, v);
          fresh.push([it.id, { v, t: Date.now(), title: (it.title || "").slice(0, 200) }]);
        });
        pooler_output.dispose?.();
      }));
      if (gone(doc)) throw new EngineError("gone", "the page was reloaded");
      await modelReady;                     // say "loading" even if no photo could be fetched
      stats.photos += fresh.length;
      stats.waitMs += (performance.now() - t0) * fresh.length;
      if (fresh.length) await rememberPhotos(fresh);
      settle.resolve();
    } catch (e) {
      settle.reject(e);
      throw e;
    } finally {
      for (const it of todo) if (inflight.get(it.id) === mine.get(it.id)) inflight.delete(it.id);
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
    else if (textCache.has(textKey(s))) out[i] = textCache.get(textKey(s));
    else missing.push(i);
  });
  if (missing.length) {
    if (!text) {
      loadText().catch(() => {});
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new EngineError("loading",
          `the text model is still loading (${percent("text")}% of a ${TEXT_MB()} download, only the first time)`)),
          LOAD_WAIT_MS);
      });
      try { await Promise.race([loadText(), late]); } finally { clearTimeout(timer); }
    }
    const strings = [...new Set(missing.map((i) => list[i]))];
    // SigLIP was trained on lowercased text padded to 64 tokens
    const { input_ids } = text.tokenizer(strings.map((s) => s.toLowerCase()),
      { padding: "max_length", max_length: 64, truncation: true });
    const { pooler_output } = await runText(input_ids);
    const dim = pooler_output.dims[1];
    const fresh = strings.map((s, k) => [s, adapt(T, Tb, normalize(pooler_output.data.subarray(k * dim, (k + 1) * dim)))]);
    for (const [s, v] of fresh) textCache.set(textKey(s), v);
    await tx("texts", "readwrite", (st) => { for (const [s, v] of fresh) st.put(v, textKey(s)); });
    for (const i of missing) out[i] = textCache.get(textKey(list[i]));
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

// what interests compete with: the everyday subjects not meaning the same as
// one of them, plus your "not these" lines. Without those, nothing is left
// close to a street motorcycle once "a motorcycle or dirt bike" is dropped
// for overlapping a dirt bike interest, so street bikes passed as dirt bikes
// (Dec 22 2026, Commons photos: 8-9 of 9 shown with any wording; with "not
// these" street / cruiser / sport motorcycle, scooter, adventure motorcycle:
// 0 of 9, and dirt bikes 9/10, mountain bikes 8/10, parts 9/10 still shown).
async function interestRivals(want, avoid, custom) {
  const rivals = await neutralsFor(want, custom, meta.interestOverlap);
  return avoid.length ? rivals.concat(await embedTexts(avoid)) : rivals;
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

/* ---------- listing titles ----------
 * A title is read by the same small text model as typed descriptions and
 * scored like a photo: the share of its match that goes to your interests
 * rather than to everyday subjects. Titles are kept in memory only (a
 * bounded cache: every listing has one), never in the database. */
const titleCache = new Map();
const TITLE_CACHE_MAX = 5000;
// the text model on the GPU takes its turn with the photo model
function runText(input_ids) {
  return textChoice === "gpu" ? onGpu(() => text.model({ input_ids })) : text.model({ input_ids });
}
// wait (up to LOAD_WAIT_MS) for the text model, then say "loading"
async function textReady() {
  if (text) return;
  loadText().catch(() => {});
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new EngineError("loading",
      `the text model is still loading (${percent("text")}% of a ${TEXT_MB()} download, only the first time)`)), LOAD_WAIT_MS);
  });
  try { await Promise.race([loadText(), late]); } finally { clearTimeout(timer); }
}
async function embedTitles(list) {
  const out = new Array(list.length), missing = [];
  list.forEach((s, i) => { const v = titleCache.get(s); if (v) out[i] = v; else missing.push(i); });
  if (missing.length) {
    await textReady();
    const strings = [...new Set(missing.map((i) => list[i]))];
    const { input_ids } = text.tokenizer(strings.map((s) => s.toLowerCase()),
      { padding: "max_length", max_length: 64, truncation: true });
    const { pooler_output } = await runText(input_ids);
    const dim = pooler_output.dims[1];
    strings.forEach((s, k) => titleCache.set(s, adapt(T, Tb, normalize(pooler_output.data.subarray(k * dim, (k + 1) * dim)))));
    while (titleCache.size > TITLE_CACHE_MAX) titleCache.delete(titleCache.keys().next().value);
    for (const i of missing) out[i] = titleCache.get(list[i]);
  }
  return out;
}
async function titles({ titles = [], interests = [], prefix = "" }) {
  const t0 = performance.now();
  await loadShipped();
  await openStore();                      // typed interests are kept there
  const want = await embedTexts(interests);
  const neutralV = await embedTexts(meta.neutral);
  const keep = meta.neutral.map((n, j) => j).filter((j) => Math.max(...want.map((w) => dot(neutralV[j], w))) < meta.interestOverlap);
  const wantNeutral = keep.map((j) => neutralV[j]);
  const t1 = performance.now();
  const tv = await embedTitles(titles.map((t) => prefix + t));
  const textMs = performance.now() - t1;
  const results = titles.map((t, k) => {
    const v = tv[k];
    const [share, i] = blockShare(want, wantNeutral, v);
    let bn = -1, bs = -2;
    keep.forEach((j, m) => { const d = dot(wantNeutral[m], v); if (d > bs) { bs = d; bn = j; } });
    return { title: t, share: round4(share), interest: i, interestDot: round4(dot(want[i], v)),
             subject: meta.neutral[bn], subjectDot: round4(bs) };
  });
  return { results, ms: Math.round(performance.now() - t0), textMs: Math.round(textMs) };
}

/* ---------- the service's operations ---------- */
async function score({ items, prompts = [], interests = [], avoid = [], neutral = null, from = null, like = [], threshold = null, judge = "both" }, forced) {
  const t0 = performance.now();
  await loadShipped();
  await openStore();
  if (judge === "title" && interests.length) return scoreTitlesOnly(items, interests, avoid, t0);
  const vecs = await ensure(items, forced, notePage(from));
  const textVecs = prompts.length ? await embedTexts(prompts) : null;
  const neutralV = await neutralsFor(textVecs, neutral, meta.neutralOverlap);
  const want = interests.length ? await embedTexts(interests) : null;
  const wantNeutral = want ? await interestRivals(want, avoid, neutral) : null;
  const ex = blockExamples();
  // a search's title matches ("seeds"): how much each photo looks like one
  const likeV = like.map((id) => vecs.get(id) || (photos.get(id) || {}).v).filter(Boolean);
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
    if (likeV.length) r.likeness = round4(Math.max(...likeV.map((s) => dot(s, v))));
    return r;
  });
  // "photo and title": the title of a listing whose photo passed is read
  // too (~11 ms on the GPU; ~1 in 20 listings on Today's picks), and the
  // content script hides it if the title clearly says something else. The
  // text model (downloaded once) isn't waited for: until it's loaded the
  // photo decides alone, the result says titlePending, and the content
  // script asks again. (Reading every title, for a title to show a listing
  // whose photo didn't pass, showed a gym bike and a newspaper.)
  if (want && judge !== "photo") {
    const titled = results.filter((r) => !r.error && threshold != null && r.interestShare >= threshold)
      .map((r) => [r, (items.find((it) => it.id === r.id) || {}).title || ""]).filter(([, t]) => t.trim());
    if (titled.length) {
      if (!text) {
        loadText().catch(() => {});
        for (const [r] of titled) r.titlePending = true;
      } else {
        const tv = await embedTitles(titled.map(([, t]) => t));
        titled.forEach(([r], k) => { r.titleShare = round4(blockShare(want, wantNeutral, tv[k])[0]); r.titleModel = textChoice; });
      }
    }
  }
  return { results, ms: Math.round(performance.now() - t0), examples: ex.length };
}

// "title only": interests judged from titles alone. No photo is downloaded
// or looked at, so the photo categories and "like a dismissed one" don't
// apply. Waits for the text model like the photo model on first use.
async function scoreTitlesOnly(items, interests, avoid, t0) {
  const want = await embedTexts(interests);
  const wantNeutral = await interestRivals(want, avoid, null);
  const titled = items.filter((it) => (it.title || "").trim());
  const tv = titled.length ? await embedTitles(titled.map((it) => it.title)) : [];
  const byId = new Map(titled.map((it, k) => [it.id, tv[k]]));
  const results = items.map((it) => {
    const v = byId.get(it.id);
    return v ? { id: it.id, titleShare: round4(blockShare(want, wantNeutral, v)[0]), titleModel: textChoice, titleOnly: true } : { id: it.id, titleOnly: true };
  });
  return { results, ms: Math.round(performance.now() - t0), examples: 0 };
}

async function addExamples({ items, label = "block", from = null }, forced) {
  await openStore();
  const vecs = await ensure(items, forced, notePage(from));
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

// categories learned from dismissals: see compute_learned in server/app.py.
// Runs on every page load and dismissal over every stored photo (up to
// MAX_PHOTOS), so per-photo work is remembered: each photo's closest subject
// (never changes) and whether your descriptions hide it (until they change).
const subjectOf = new Map();               // photo id -> subject index
let hiddenBy = { key: null, ids: new Map() };   // photo id -> hidden by your descriptions

async function learned({ prompts = [], interests = [], threshold = 0.5 }) {
  await loadShipped();
  await openStore();
  const ids = [...photos.keys()];
  if (!ids.length) return { learned: [], photos: 0, examples: 0 };
  const subjects = meta.subjects.flatMap(([g, ss]) => ss.map((s) => [g, s]));
  const V = await embedTexts(subjects.map(([, s]) => "a photo of " + s));
  const key = JSON.stringify([prompts, interests, threshold]);
  if (hiddenBy.key !== key) hiddenBy = { key, ids: new Map() };
  let t = null, n = null, wt = null, wn = null;
  if (prompts.length) { t = await embedTexts(prompts); n = await neutralsFor(t, null, meta.neutralOverlap); }
  if (interests.length) { wt = await embedTexts(interests); wn = await neutralsFor(wt, null, meta.interestOverlap); }

  const blockIds = new Set(blockExamples().map((e) => e.id));
  const dismissedN = new Array(subjects.length).fill(0), keptN = new Array(subjects.length).fill(0);
  for (const id of ids) {
    const v = photos.get(id).v;
    let si = subjectOf.get(id);
    if (si === undefined) {
      let bs = -2;
      V.forEach((sv, j) => { const d = dot(sv, v); if (d > bs) { bs = d; si = j; } });
      subjectOf.set(id, si);
    }
    if (blockIds.has(id)) { dismissedN[si]++; continue; }
    let hidden = hiddenBy.ids.get(id);
    if (hidden === undefined) {
      hidden = (t && blockShare(t, n, v)[0] >= threshold) || (wt && blockShare(wt, wn, v)[0] < threshold) || false;
      hiddenBy.ids.set(id, hidden);
    }
    if (!hidden) keptN[si]++;
  }
  const qualifies = (d, k) => d >= meta.learnMinDismissed && d / Math.max(1, d + k) >= meta.learnMinShare;
  const out = [];
  let start = 0;
  for (const [g, ss] of meta.subjects) {
    const idx = ss.map((_, k) => start + k);
    start += ss.length;
    if (g) {
      const d = idx.reduce((a, i) => a + dismissedN[i], 0), k = idx.reduce((a, i) => a + keptN[i], 0);
      if (qualifies(d, k)) {
        out.push({ key: "group:" + g, label: g, dismissed: d, kept: k, prompts: ss.map((s) => "a photo of " + s) });
        continue;
      }
    }
    for (const i of idx) {
      if (qualifies(dismissedN[i], keptN[i])) {
        const s = subjects[i][1];
        out.push({ key: "subject:" + s, label: s, dismissed: dismissedN[i], kept: keptN[i], prompts: ["a photo of " + s] });
      }
    }
  }
  return { learned: out, photos: ids.length, examples: blockIds.size };
}

// load: start loading the image model (the popup's Test button) without waiting
async function health({ load = false, text: wantText = false } = {}, forced) {
  await loadShipped();
  await openStore();
  if (load && !vision) loadVision(forced).catch(() => {});
  if (wantText && !text && !textLoading) loadText().catch(() => {});
  let state = vision ? "ready" : visionLoading ? "loading" : "idle";
  let problem = visionFailed;
  if (problem) state = "failed";
  else if (visionLoading && !vision) {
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
    restart: problem ? problem.restart : undefined,
    progress: percent("vision"), textModel: text ? "ready" : textLoading ? `loading ${percent("text")}%` : "not needed yet",
    // the text model (interests' titles, typed descriptions), for the settings
    text: { state: text ? "ready" : textLoading ? "loading" : textFailed ? "failed" : "idle",
            progress: percent("text"), size: TEXT_MB(), on: textChoice === "gpu" ? "graphics chip" : "processor",
            error: textFailed || undefined },
    model: "SigLIP 2 base + adapter (in this browser)",
    device: device === "wasm" ? "cpu (wasm)" : gpu ? `webgpu · ${[gpu.vendor, gpu.architecture].filter(Boolean).join(" ")}` : "no webgpu",
    cached: photos.size, examples: examples.size, usableExamples: blockExamples().length,
    stats: { photos: stats.photos, gpuMsPerPhoto: stats.photos ? Math.round(stats.gpuMs / stats.photos) : null,
             requestMsPerPhoto: stats.photos ? Math.round(stats.waitMs / stats.photos) : null, prepWorkers: PREP_WORKERS,
             photosWaitingToPrepare: pool ? pool.waiting() : 0, batchesWaitingForGpu: gpuWaiting, photosInFlight: inflight.size }
  };
}

export const operations = { score, addExamples, removeExamples, learned, health, titles };
