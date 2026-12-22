// "Listed within": Facebook ignores daysSinceListed on Today's picks (seen
// Dec 22 2026: /marketplace?daysSinceListed=1 showed listings 13d to 5mo
// old), so the extension hides older listings itself, by each listing's
// creation_time; also with the date labels off. A listing without a date
// stays (can't tell). The mock, like Today's picks, ignores the parameter.
//   node test/recency.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const STATES = `Object.fromEntries([...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((a) =>
  [a.getAttribute("href").match(/\\d+/)[0], (a.dataset.mplens || "-") + (a.dataset.mplensWhy ? ":" + a.dataset.mplensWhy : "")]))`;
const shown = (s) => Object.keys(s).filter((id) => s[id] === "show").sort().join(" ");
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  await b.ev(`chrome.storage.sync.set({ recency: 7, showDates: false })`, pop.sessionId);
  await sleep(300);
  const page = await b.open(server.url("dates"));
  await sleep(4000);
  let s = await b.ev(STATES, page.sessionId);
  console.log("   " + Object.entries(s).map(([id, v]) => `${id}:${v}`).join(" "));
  check(/daysSinceListed=7/.test(await b.ev("location.href", page.sessionId)), "Facebook is still asked (daysSinceListed=7)");
  check(shown(s) === "7001 7002 7005 7006", `last 7 days, labels off: 3h, 2d, 20m and the undated one shown (${shown(s)})`);
  // after the reload that asks Facebook, the first ones are hidden from memory
  check(["7003", "7004", "7007", "7008"].every((id) => /^hide:(age|remembered)$/.test(s[id])) && s[7007] === "hide:age",
        "older ones hidden as too old, from the page's data and a load-more answer drawn before its dates");

  await b.ev(`chrome.storage.sync.set({ recency: 1, showDates: true })`, pop.sessionId);
  await sleep(4000);
  s = await b.ev(STATES, page.sessionId);
  check(shown(s) === "7001 7005 7006", `last 24h: 3h, 20m and the undated one (${shown(s)})`);

  await b.ev(`chrome.storage.sync.set({ recency: 0 })`, pop.sessionId);
  await sleep(4000);
  s = await b.ev(STATES, page.sessionId);
  check(Object.keys(s).length === 8 && Object.values(s).every((v) => v === "show"), "any time: all shown");
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
