// Updating from the two lists of 1.3.2 (searches, interests) to one: the
// background moves the settings when the extension is updated or reloaded.
//   node test/one-list.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const b = await launch({ extension: ext });
let ok = true;
const check = (c, m) => { console.log(`${c ? "PASS" : "FAIL"}: ${m}`); if (!c) ok = false; };
const url = `chrome-extension://${b.extId}/popup.html`;
const OLD = ["a photo of a dirt bike", "a photo of a mountain bike or e-bike", "a photo of bicycle or motorcycle parts", "a photo of riding gear or a helmet"];
async function update(stored) {
  let p = await b.open(url);
  await sleep(600);
  await b.ev(`chrome.storage.sync.clear().then(() => chrome.storage.sync.set(${JSON.stringify(stored)}))`, p.sessionId);
  await b.send("Extensions.loadUnpacked", { path: ext });          // as the reload button does
  await sleep(1500);
  p = await b.open(url);
  await sleep(1200);
  return b.ev(`chrome.storage.sync.get(null).then((s) => ({ s, box: document.getElementById("mySearches").value,
    own: document.getElementById("interestsOwn").checked, ownText: document.getElementById("imageInterests").value,
    ownShown: !document.getElementById("interestsOwnBody").hidden }))`, p.sessionId);
}
try {
  let r = await update({ mySearches: ["husqvarna te250", "emtb"], imageInterests: OLD, imageInterestsOn: true });
  check(r.s.oneList && !r.s.imageInterests && !r.own && r.box === "husqvarna te250\nemtb" && r.s.imageInterestsOn === true,
        `shipped interests: the searches are the list (${JSON.stringify(r)})`);
  r = await update({ imageInterests: [...OLD, "a photo of a kayak"] });
  check(r.own && r.ownShown && /kayak/.test(r.ownText) && r.box.startsWith("dirt bike\nmountain bike\n"), "a hand-written interest: kept in use, under Advanced");
} catch (e) { console.error("FAILED:", e.stack || e.message); ok = false; }
finally { b.kill(); }
process.exit(ok ? 0 : 1);
