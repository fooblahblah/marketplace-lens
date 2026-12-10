// The graphics chip running out of memory while the image model loads (other
// programs using it): the filter says so ("no-gpu-memory", not a raw WebGPU
// validation error), and the engine's page is restarted, so the model loads
// once memory is free. A retry in the same page failed (ONNX Runtime's WebGPU
// device was destroyed) or hung, even with memory free.
// The out-of-memory error is simulated (one buffer made invalid, with the
// error WebGPU reports), so the test doesn't fill a real graphics chip.
// Needs WebGPU (MPLENS_CHROME_ARGS, see CLAUDE.md) and vendor/; downloads the
// 372 MB model.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const src = resolve(import.meta.dirname, "..");
const tmp = process.env.MPLENS_TEST_TMP || tmpdir();
const ARGS = (process.env.MPLENS_CHROME_ARGS || "").split(" ").filter(Boolean);
const dir = join(tmp, "mplens-engine-gpu-memory-ext");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
cpSync(src, dir, { recursive: true, filter: (p) => !/\/(server|test|lab|scripts|\.git)(\/|$)/.test(p.slice(src.length)) });

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };

// in the engine's page, before the model loads: the 100th (unmapped) buffer
// fails as out of memory, as on a real graphics chip: an invalid buffer, and
// the error on the device's "uncapturederror" event
const SIMULATE_OOM = `(() => {
  const create = GPUDevice.prototype.createBuffer;
  let n = 0;
  GPUDevice.prototype.createBuffer = function (d) {
    if (d.mappedAtCreation || ++n !== 100) return create.call(this, d);
    queueMicrotask(() => this.dispatchEvent(new GPUUncapturedErrorEvent("uncapturederror",
      { error: new GPUOutOfMemoryError("simulated: vkAllocateMemory failed with VK_ERROR_OUT_OF_DEVICE_MEMORY") })));
    return create.call(this, { ...d, usage: 0 });   // an invalid buffer
  };
  return true;
})()`;

const b = await launch({ extension: dir, args: ARGS });
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(600);
  const health = (load = false) => b.ev(`new Promise((r) => chrome.runtime.sendMessage({ type: "imageHealth", load: ${load} }, r))`, pop.sessionId);
  const offscreen = async () => (await b.send("Target.getTargets")).targetInfos.find((t) => t.url.includes("offscreen.html"));
  async function attach(target) {
    const { sessionId } = await b.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    // headless Chrome on Linux: a page's first requestAdapter() can return null
    await b.ev("navigator.gpu.requestAdapter().then(() => true)", sessionId);
    return sessionId;
  }
  async function waitLoaded(what) {
    for (let i = 0; i < 90; i++) {
      const h = await health();
      if (h.error || h.state !== "loading") return h;
      await sleep(2000);
    }
    throw new Error(what + ": still loading after 3 minutes");
  }

  await health();                                    // starts the engine's page without loading the model
  const first = await offscreen();
  check(!!first, "the engine's page is open");
  await b.ev(SIMULATE_OOM, await attach(first));
  await health(true);
  const failed = await waitLoaded("first load");
  console.log("   first load:", JSON.stringify({ code: failed.code, error: failed.error }));
  check(failed.code === "no-gpu-memory", "an out-of-memory load is reported as no-gpu-memory");
  check(/out of memory/.test(failed.error || ""), "with a plain message");

  await sleep(500);
  const gone = !(await b.send("Target.getTargets")).targetInfos.some((t) => t.targetId === first.targetId);
  check(gone, "the failed engine page is closed");

  // memory is free now: the next request starts a fresh page, which loads the model
  await health();
  const second = await offscreen();
  check(!!second && second.targetId !== first.targetId, "the next request starts a fresh engine page");
  if (second) await attach(second);
  await health(true);
  const t0 = Date.now();
  const ok = await waitLoaded("second load");
  console.log(`   second load: ${JSON.stringify({ state: ok.state, code: ok.code, error: ok.error, device: ok.device })} after ${Math.round((Date.now() - t0) / 1000)} s`);
  check(ok.state === "ready" && !ok.error, "the fresh page loads the model");
} catch (e) {
  console.error("FAILED:", e.message); failures++;
} finally {
  b.kill();
}
process.exit(failures ? 1 : 0);
