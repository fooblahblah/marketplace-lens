// My picks with the real image filter: in "show only my interests" mode a
// card is drawn only for a listing whose photo matches an interest, and
// nothing else is ever drawn (a drawn card can't be taken away again).
// Needs the test photos (python3 lab/fetch-photos.py lab/photos) and vendor/
// (scripts/fetch-vendor.sh); without them it prints SKIP and passes.
// Downloads the 372 MB model each run. WebGPU flags and MPLENS_ENGINE_DEVICE
// as for test/engine.test.mjs.
//   node test/picks-engine.test.mjs
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";
import { FIXTURES } from "./fresh-fixtures.mjs";

const src = resolve(import.meta.dirname, "..");
const tmp = process.env.MPLENS_TEST_TMP || tmpdir();
const photos = join(src, "lab", "photos");
if (!existsSync(join(photos, "manifest.json"))) { console.log("SKIP: no test photos (python3 lab/fetch-photos.py lab/photos)"); process.exit(0); }
if (!existsSync(join(src, "vendor", "transformers.min.js"))) { console.log("SKIP: no vendor/ (scripts/fetch-vendor.sh)"); process.exit(0); }
const DEVICE = process.env.MPLENS_ENGINE_DEVICE || "";
const ARGS = (process.env.MPLENS_CHROME_ARGS || "").split(" ").filter(Boolean);

const dir = join(tmp, "mplens-picks-engine-ext");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
cpSync(src, dir, { recursive: true, filter: (p) => !/\/(server|test|lab|scripts|docs|\.git|\.superpowers)(\/|$)/.test(p.slice(src.length)) });

const server = startMockServer(8766, { photosDir: photos });
const b = await launch({ extension: dir, args: [...server.chromeArgs, ...ARGS] });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const SETTINGS = { imageFilter: true, imageCategories: ["posing", "animals"], imageInterestsOn: true, interestsOwn: true, imageLearn: true, interestJudge: "photo",
                   imageInterests: ["a photo of a dirt bike or motorcycle", "a photo of a mountain bike or e-bike",
                                    "a photo of bicycle or motorcycle parts", "a photo of riding gear or a helmet"],
                   mySearches: ["photo bike"] };
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(600);
  await b.ev(`chrome.storage.sync.set(${JSON.stringify(SETTINGS)})
    .then(() => chrome.storage.local.set({ engineDevice: ${JSON.stringify(DEVICE)}, picksOn: true }))`, pop.sessionId);
  const ask = (msg) => b.ev(`new Promise((r) => chrome.runtime.sendMessage(${JSON.stringify(msg)}, r))`, pop.sessionId);
  let h, t0 = Date.now();
  for (;;) {
    h = await ask({ type: "imageHealth", load: true });
    if (h.error || h.state === "ready" || Date.now() - t0 > 600000) break;
    if (h.progress) process.stdout.write(`\r   model loading: ${h.progress}%   `);
    await sleep(1000);
  }
  console.log(`\r   model ready in ${((Date.now() - t0) / 1000).toFixed(1)} s on ${h.device}`);
  check(h.state === "ready" && !h.error, `model loads (${h.error || h.state})`);
  await ask({ type: "imageExampleRemove", all: true });

  let page = await b.open(server.url("fresh-search") + "?query=dirt+bike");      // teaches the recipe
  await sleep(2000);
  await b.send("Target.closeTarget", { targetId: page.targetId });

  page = await b.open("https://www.facebook.com/marketplace?page=fresh-home");
  // every card ever added to My picks' grid
  await sleep(300);
  await b.ev(`window.__ever = new Set();
    new MutationObserver(() => { for (const c of document.querySelectorAll("#mplens-picks .mplens-pick")) window.__ever.add(c.dataset.id); })
      .observe(document.documentElement, { childList: true, subtree: true }); 1`, page.sessionId);
  const state = () => b.ev(`({ cards: [...document.querySelectorAll("#mplens-picks .mplens-pick")].map((c) => c.dataset.id),
    waiting: document.querySelectorAll("#mplens-picks .mplens-pick-wait").length, ever: [...window.__ever],
    status: (document.querySelector("#mplens-picks .mplens-picks-status") || {}).textContent || "" })`, page.sessionId);
  let s, waited = 0;
  do { await sleep(1000); s = await state(); waited++; } while ((!/listings? ·/.test(s.status) || s.waiting) && waited < 120);
  console.log(`   decided in ${waited} s: ${s.status}`);
  const name = (id) => FIXTURES["photo bike"].find((f) => f.id === id).photo.split("/").pop().replace(".jpg", "");
  console.log(`   cards: ${s.cards.map(name).join(" ")}`);
  const shown = s.cards.map(name);
  check(shown.filter((n) => /^(dirtbike|mtb)-/.test(n)).length >= 3, `dirt bikes and mountain bikes are drawn (${shown.join(" ")})`);
  check(!shown.some((n) => /^(sofa|dog)-/.test(n)), "the sofa and the dog aren't");
  check(s.ever.length === s.cards.length, `no card was ever drawn and taken away (${s.ever.map(name).join(" ")})`);
  check(!/weren't checked/.test(s.status), `every listing was checked (${s.status})`);
  const order = s.cards.map((id) => FIXTURES["photo bike"].find((f) => f.id === id).ageS);
  check(order.every((a, i) => !i || a >= order[i - 1]), "newest first");
} catch (e) {
  console.error("FAILED:", e.stack || e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
