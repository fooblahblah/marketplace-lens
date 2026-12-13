// The layout recovers when its picture of the page goes stale:
//  A) something else resets the cards' styles (Facebook re-drawing them, as
//     may happen around a laptop's sleep): the next pass notices, measures
//     the cards as they are, and leaves no gaps or overlaps;
//  B) a wake-up (Chrome resuming the tab) lays the feed out from scratch.
//   node test/layout-heal.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
// where the shown listings are drawn: empty slots before the last one, and
// listings drawn on top of each other
const STATE = `(() => {
  const shown = [...document.querySelectorAll('a[data-mplens="show"]')].map((a) => a.closest('.c').getBoundingClientRect())
    .map((r) => [Math.round(r.left), Math.round(r.top + scrollY)]);
  const key = ([x, y]) => x + ',' + y;
  const taken = new Map();
  for (const s of shown) taken.set(key(s), (taken.get(key(s)) || 0) + 1);
  const xs = [...new Set(shown.map((s) => s[0]))].sort((a, b) => a - b);
  const ys = [...new Set(shown.map((s) => s[1]))].sort((a, b) => a - b);
  const last = ys[ys.length - 1], lastXs = shown.filter((s) => s[1] === last).map((s) => s[0]);
  let gaps = 0;
  for (const y of ys) for (const x of xs) if ((y < last || x < Math.max(...lastXs)) && !taken.has(key([x, y]))) gaps++;
  return { shown: shown.length, gaps, overlaps: [...taken.values()].filter((n) => n > 1).length };
})()`;
const report = (pop) => b.ev(`new Promise((done) => chrome.tabs.query({ url: "https://www.facebook.com/*" }, ([tab]) =>
  chrome.tabs.sendMessage(tab.id, { type: "debugReport" }, (r) => done(r && r.layout))))`, pop.sessionId);
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  const page = await b.open(server.url("holes")); const s = page.sessionId;
  await sleep(1500);
  await b.ev(`hideListing("9802"); hideListing("9804")`, s);           // cards from below move up
  await sleep(800);
  const moved = await b.ev(`[...document.querySelectorAll(".c")].filter((c) => c.style.translate).length`, s);
  let st = await b.ev(STATE, s);
  check(moved > 0 && st.gaps === 0 && st.overlaps === 0, `two hidden: ${moved} cards moved up, no gaps or overlaps`);

  // A: their positions are wiped behind the extension's back, then a pass runs
  await b.ev(`document.querySelectorAll(".c").forEach((c) => c.style.removeProperty("translate"))`, s);
  await b.ev(`hideListing("9807")`, s);
  await sleep(800);
  st = await b.ev(STATE, s);
  let l = await report(pop);
  check(st.gaps === 0 && st.overlaps === 0, `after styles were reset: no gaps or overlaps (${st.gaps} gaps, ${st.overlaps} overlaps)`);
  check(l.staleShifts > 0, `the stale positions were noticed (${l.staleShifts})`);

  // B: Chrome resumes the tab: a full re-layout
  await b.ev(`document.dispatchEvent(new Event("resume"))`, s);
  await sleep(500);
  l = await report(pop);
  st = await b.ev(STATE, s);
  check(l.why === "woke up" && l.wakes.length === 1 && l.wakes[0].why === "tab resumed", `a resume lays the feed out again ("${l.why}")`);
  check(st.gaps === 0 && st.overlaps === 0, `and leaves no gaps or overlaps (${st.gaps}, ${st.overlaps})`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
