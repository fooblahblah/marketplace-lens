// "Hide listings without a photo" on Facebook's own pages, on by default. A
// picture that is only late isn't taken for a missing one.
//   node test/no-photo.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";
const server = startMockServer();
const b = await launch({ extension: resolve(process.argv[2] || resolve(import.meta.dirname, "..")), args: server.chromeArgs });
let ok = true;
const check = (c, m) => { console.log(`${c ? "PASS" : "FAIL"}: ${m}`); if (!c) ok = false; };
const STATES = `[...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((a) =>
  a.getAttribute("href").match(/\\d+/)[0] + ":" + (a.dataset.mplens || "?") + (a.dataset.mplensWhy ? ":" + a.dataset.mplensWhy : "")).join(" ")`;
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  check(await b.ev(`document.getElementById("hideNoPhoto").checked`, pop.sessionId), "on by default");
  const page = await b.open(server.url("no-photo"));
  await sleep(1000);
  let s = await b.ev(STATES, page.sessionId);
  check(/4001:show/.test(s) && /4002:pending/.test(s), `no picture yet: the card waits (${s})`);
  await sleep(3500);
  s = await b.ev(STATES, page.sessionId);
  check(s === "4001:show 4002:hide:no-photo 4003:show 4004:hide:no-photo 4005:show", `then it's hidden; one 1.5 s late is shown (${s})`);
  await sleep(3000);
  s = await b.ev(STATES, page.sessionId);
  check(/4002:hide:no-photo/.test(s) && /4004:show/.test(s), `a picture that comes after all brings its card back (${s})`);
  await b.ev(`chrome.storage.sync.set({ hideNoPhoto: false })`, pop.sessionId);
  await sleep(800);
  s = await b.ev(STATES, page.sessionId);
  check(s.split(" ").every((x) => x.endsWith(":show")), `setting off: all shown (${s})`);
} catch (e) { console.error("FAILED:", e.message); ok = false; }
finally { b.kill(); server.close(); }
process.exit(ok ? 0 : 1);
