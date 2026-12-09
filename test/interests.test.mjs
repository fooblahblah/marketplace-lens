// "Show only my interests": off = only the block rules apply; on = anything
// that isn't an interest is hidden too, while dirt bikes and pickups stay. Needs the
// real image service (cached photos): MPLENS_SERVER and MPLENS_TOKEN.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const SERVER = process.env.MPLENS_SERVER, TOKEN = process.env.MPLENS_TOKEN;
if (!SERVER || !TOKEN) { console.error("set MPLENS_SERVER and MPLENS_TOKEN"); process.exit(2); }
const src = resolve(import.meta.dirname, "..");
const ext = mkdtempSync(join(process.env.MPLENS_TEST_TMP || tmpdir(), "mplens-ext-"));
cpSync(src, ext, { recursive: true, filter: (p) => !/\/(server|test|lab|scripts|\.git)(\/|$)/.test(p.slice(src.length)) });
const m = JSON.parse(readFileSync(join(ext, "manifest.json")));
const u = new URL(SERVER);
m.host_permissions.push(`${u.protocol}//${u.hostname}/*`);
writeFileSync(join(ext, "manifest.json"), JSON.stringify(m, null, 2));

const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(600);
  await b.ev(`chrome.storage.sync.set({imageFilter: true, imageEngine: "server", imageServer: ${JSON.stringify(SERVER)}, imageCategories: ["posing", "animals"]})
    .then(() => chrome.storage.local.set({imageToken: ${JSON.stringify(TOKEN)}}))`, pop.sessionId);
  const page = await b.open(server.url("interest-cards"));
  const state = () => b.ev(`Object.fromEntries([...document.querySelectorAll("a[data-mplens]")].map(a =>
      [a.children[2].textContent.slice(0, 18), a.dataset.mplens + (a.dataset.mplensWhy ? " " + a.dataset.mplensWhy : "")]))`, page.sessionId);
  await sleep(3500);
  let s = await state();
  console.log("interests off:", JSON.stringify(s));
  check(s["KTM 350 XC-F"] === "show" && s["2000 Toyota Tacoma"] === "show", "off: dirt bike and pickup shown");
  check(s["Stihl MS 660 chain"] === "show", "off: chainsaw shown (no rule hides it)");
  check(/^hide/.test(s["Dog rehoming"]), "off: dog hidden by the animals category");

  await b.send("Page.reload", {}, pop.sessionId);
  await sleep(800);
  await b.ev(`document.getElementById("imageInterestsOn").click()`, pop.sessionId);
  await sleep(3500);
  s = await state();
  console.log("interests on: ", JSON.stringify(s));
  check(s["KTM 350 XC-F"] === "show" && s["2000 Toyota Tacoma"] === "show", "on: dirt bike and pickup still shown");
  check(s["Stihl MS 660 chain"] === "hide not-interest", "on: chainsaw hidden as not an interest");
  check(/^hide/.test(s["1983 datsun 280zx"]) && /^hide/.test(s["2009 Subaru WRX"]), "on: cars hidden");
  check(/^hide image-match/.test(s["Dog rehoming"]), "on: dog still hidden by its own category");
  await b.ev(`document.querySelector("#mplens-launcher .mplens-count").click()`, page.sessionId);
  await sleep(300);
  const panel = await b.ev(`[...document.querySelectorAll(".mplens-hp-meta")].map(e => e.textContent).join(" | ")`, page.sessionId);
  check(/not one of your interests/.test(panel), `on: hidden list gives the reason (${panel})`);
} catch (e) {
  console.error("FAILED:", e.message); failures++;
} finally {
  b.kill(); server.close();
}
process.exit(failures ? 1 : 0);
