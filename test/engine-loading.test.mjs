// Turning the image filter on while a Marketplace page is open, with the
// model still to download (throttled to ~3 MB/s, ~2 minutes):
// cards wait while it loads (up to a minute), are then shown with a warning,
// and are checked again once the model is ready, without blanking meanwhile.
// Same needs as test/engine.test.mjs (photos, vendor/, MPLENS_CHROME_ARGS).
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const src = resolve(import.meta.dirname, "..");
const tmp = process.env.MPLENS_TEST_TMP || tmpdir();
const ARGS = (process.env.MPLENS_CHROME_ARGS || "").split(" ").filter(Boolean);
const dir = join(tmp, "mplens-engine-loading-ext");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
cpSync(src, dir, { recursive: true, filter: (p) => !/\/(server|test|lab|scripts|\.git)(\/|$)/.test(p.slice(src.length)) });

const server = startMockServer(8765, { photosDir: join(src, "lab", "photos") });
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
const b = await launch({ extension: dir, args: [...server.chromeArgs, ...ARGS] });   // fresh profile: no cached model
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(600);
  await b.ev(`chrome.storage.sync.set({ imageFilter: false, imageCategories: ["posing", "animals"], imageInterestsOn: true, interestsOwn: true, interestJudge: "photo",
    // its own interests (the built-in ones it was written against), not the defaults
    imageInterests: ["a photo of a dirt bike or motorcycle", "a photo of a mountain bike or e-bike",
                     "a photo of bicycle or motorcycle parts", "a photo of a pickup truck or off-road vehicle",
                     "a photo of riding gear or a helmet"] })
    .then(() => chrome.storage.local.set({ engineDevice: ${JSON.stringify(process.env.MPLENS_ENGINE_DEVICE || "")} }))`, pop.sessionId);
  const page = await b.open(server.url("engine-cards"));
  await sleep(3000);
  // open the engine's page without loading the model, slow its network, then turn the filter on
  await b.ev(`new Promise((r) => chrome.runtime.sendMessage({ type: "imageHealth" }, r))`, pop.sessionId);
  const off = (await b.send("Target.getTargets")).targetInfos.find((t) => t.url.includes("offscreen.html"));
  const { sessionId: offS } = await b.send("Target.attachToTarget", { targetId: off.targetId, flatten: true });
  await b.send("Network.enable", {}, offS);
  await b.send("Network.emulateNetworkConditions", { offline: false, latency: 20, downloadThroughput: 3e6, uploadThroughput: 1e6 }, offS);
  await b.ev(`chrome.storage.sync.set({ imageFilter: true })`, pop.sessionId);

  const t0 = Date.now(), log = [];
  let ready = 0;
  for (let i = 0; i < 40; i++) {
    await sleep(5000);
    const st = await b.ev(`({ cards: [...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((a) => (a.dataset.mplens || "?")[0]).join(""),
                              pill: document.getElementById("mplens-launcher").textContent.trim() })`, page.sessionId);
    const h = await b.ev(`new Promise((r) => chrome.runtime.sendMessage({ type: "imageHealth" }, r))`, pop.sessionId);
    const s = Math.round((Date.now() - t0) / 1000);
    log.push({ s, ...st, engine: h.state });
    console.log(`   ${String(s).padStart(3)}s ${st.cards}  ${st.pill.padEnd(24)} engine ${h.state} ${h.progress}%`);
    if (h.state === "ready" && !ready) ready = s;
    if (ready && s > ready + 40) break;
  }
  const early = log.filter((l) => l.s <= 50);
  check(early.every((l) => /^p+$/.test(l.cards)), "while it loads (first 50 s), cards wait instead of showing unfiltered");
  check(early.some((l) => /loading image model/.test(l.pill)), "the pill says the model is loading");
  const shownPhase = log.findIndex((l) => /^s+$/.test(l.cards));
  check(shownPhase >= 0 && /image filter off/.test(log[shownPhase].pill), "after a minute: shown, with a warning");
  check(log.slice(shownPhase).every((l) => !/p/.test(l.cards)), "re-checks don't blank shown cards");
  const last = log[log.length - 1];
  check(ready > 0 && last.cards === "ssssssssshhhhhhhhh", `once the model is ready, the cards are checked again (${last.cards})`);
} catch (e) {
  console.error("FAILED:", e.message); failures++;
} finally {
  b.kill();
  server.close();
}
process.exit(failures ? 1 : 0);
