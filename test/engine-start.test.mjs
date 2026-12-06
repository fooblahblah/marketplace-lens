// The image model's page can take seconds to load its code (just after an
// extension reload or a browser start). Requests arriving meanwhile must wait
// for it, not restart it: they used to close each other's half-loaded page
// (27 s before the first photo was checked). Simulated with an 8 s delay in
// engine.js; no GPU needed (requests may end in "no WebGPU", never "didn't start").
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const src = resolve(import.meta.dirname, ".."), tmp = process.env.MPLENS_TEST_TMP || tmpdir();
const dir = join(tmp, "mplens-engine-start-ext");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
cpSync(src, dir, { recursive: true, filter: (p) => !/\/(server|test|lab|scripts|\.git)(\/|$)/.test(p.slice(src.length)) });
const eng = join(dir, "engine", "engine.js");
writeFileSync(eng, "await new Promise((r) => setTimeout(r, 8000));\n" + readFileSync(eng, "utf8"));

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
const b = await launch({ extension: dir });
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  await b.ev(`chrome.storage.sync.set({ imageFilter: true, imageEngine: "browser" })`, pop.sessionId);
  const res = await b.ev(`(async () => {
    const t0 = Date.now(), out = [];
    const ask = (delay) => new Promise((r) => setTimeout(() => chrome.runtime.sendMessage({ type: "imageHealth" },
      (h) => { out.push({ sent: delay, at: Date.now() - t0, error: h && h.error }); r(); }), delay));
    await Promise.all([0, 300, 2500, 4500, 6000].map(ask));
    return out;
  })()`, pop.sessionId);
  for (const r of res) console.log(`   sent at ${r.sent} ms, answered at ${r.at} ms${r.error ? ": " + r.error : ""}`);
  check(res.every((r) => !/didn't start/.test(r.error || "")), "no request gave up on the page while it loaded");
  check(Math.max(...res.map((r) => r.at)) < 12000, "all answered soon after it loaded (8 s)");
} catch (e) {
  console.error("FAILED:", e.message); failures++;
} finally {
  b.kill();
}
process.exit(failures ? 1 : 0);
