// Repeated listings: the first copy on the page stays; the same listing again
// (same ID) and a repost (new ID, same title, price and place) are hidden;
// near misses (other price, other place) stay; the setting turns it off.
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const server = startMockServer();
const b = await launch({ extension: resolve(import.meta.dirname, ".."), args: server.chromeArgs });
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
const STATES = `[...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((a) =>
  a.getAttribute("href").match(/\\d+/)[0] + ":" + (a.dataset.mplens || "?") + (a.dataset.mplensWhy ? ":" + a.dataset.mplensWhy : "")).join(" ")`;
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  const page = await b.open(server.url("repeats"));
  await sleep(1500);
  let s = await b.ev(STATES, page.sessionId);
  console.log("   " + s);
  check(s === "3001:show 3002:show 3001:hide:repeat 3003:hide:repeat 3004:show 3005:show",
        "first copies shown; same listing again and a repost hidden; other price / place shown");
  await b.ev(`chrome.storage.sync.set({ hideRepeats: false })`, pop.sessionId);
  await sleep(800);
  s = await b.ev(STATES, page.sessionId);
  check(s.split(" ").every((x) => x.endsWith(":show")), `setting off: all shown (${s})`);
} catch (e) {
  console.error("FAILED:", e.message); failures++;
} finally {
  b.kill(); server.close();
}
process.exit(failures ? 1 : 0);
