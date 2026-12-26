// The settings are open in two places at once (the toolbar popup and the
// panel on the Marketplace page). An interest deleted in one must stay
// deleted when something else is changed in the other, which was opened
// earlier and still showed it (it saved every field, so the line came back);
// and the other copy shows the change.
//   node test/settings-sync.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const b = await launch({ extension: ext });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const LINE = "a photo of a toyota land cruiser";
try {
  const url = `chrome-extension://${b.extId}/popup.html`;
  const a = await b.open(url);
  await sleep(600);
  await b.ev(`chrome.storage.sync.set({ imageInterests: ["a photo of a dirt bike or motorcycle", ${JSON.stringify(LINE)}] })`, a.sessionId);
  const other = await b.open(url);                // opened now: shows the Land Cruiser line
  await sleep(800);
  await b.send("Page.reload", {}, a.sessionId);
  await sleep(800);
  check((await b.ev(`document.getElementById("imageInterests").value`, other.sessionId)).includes(LINE), "both copies show the line");

  // delete it in one copy (typing in the box, in front, as you would)
  await b.send("Page.bringToFront", {}, a.sessionId);
  await b.ev(`(() => { const t = document.getElementById("imageInterests"); t.focus();
    t.value = "a photo of a dirt bike or motorcycle"; t.dispatchEvent(new Event("input", { bubbles: true })); t.blur(); })()`, a.sessionId);
  await sleep(800);
  // change something else in the copy opened earlier
  await b.send("Page.bringToFront", {}, other.sessionId);
  await b.ev(`document.getElementById("showDates").click()`, other.sessionId);
  let saved;
  for (let i = 0; i < 15; i++) {                 // the synced storage can take a moment
    await sleep(200);
    saved = await b.ev(`new Promise((r) => chrome.storage.sync.get({ imageInterests: [], showDates: true }, r))`, a.sessionId);
    if (saved.showDates === false) break;
  }
  check(!saved.imageInterests.includes(LINE), `the deleted line stays deleted (${JSON.stringify(saved.imageInterests)})`);
  check(saved.showDates === false, "the other copy's change was saved");
  check(!(await b.ev(`document.getElementById("imageInterests").value`, other.sessionId)).includes(LINE), "the other copy shows the deletion");

  // What I'm looking for (My picks' searches): typed in one copy, shown in the other
  await b.send("Page.bringToFront", {}, a.sessionId);
  await b.ev(`(() => { const t = document.getElementById("mySearches"); t.focus();
    t.value = "dirt bike\\nktm 300"; t.dispatchEvent(new Event("input", { bubbles: true })); t.blur(); })()`, a.sessionId);
  let words;
  for (let i = 0; i < 15; i++) {
    await sleep(200);
    words = await b.ev(`new Promise((r) => chrome.storage.sync.get({ mySearches: null }, (o) => r(o.mySearches)))`, a.sessionId);
    if (words && words.includes("ktm 300")) break;
  }
  check(JSON.stringify(words) === JSON.stringify(["dirt bike", "ktm 300"]), `the list is saved, one per line (${JSON.stringify(words)})`);
  check((await b.ev(`document.getElementById("mySearches").value`, other.sessionId)) === "dirt bike\nktm 300", "the other copy shows them");

  // under the list: what the photo check makes of a line
  await b.ev(`chrome.storage.sync.set({ imageFilter: true, imageInterestsOn: true })`, a.sessionId);
  await sleep(800);
  const info = () => b.ev(`document.getElementById("wantedInfo").textContent`, a.sessionId);
  check(/ktm 300 → photos that look like a dirt bike/.test(await info()), `the settings say what a name's photos look like (${await info()})`);
  await b.ev(`chrome.storage.sync.set({ mySearches: ["honda 300"] })`, a.sessionId);
  await sleep(800);
  check(/may not know this name/.test(await info()), `and warn about one it can't place (${await info()})`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill();
}
process.exit(ok ? 0 : 1);
