// The layout recovers when its picture of the page goes stale:
//  A) something else resets the cards' styles (Facebook re-drawing them, as
//     may happen around a laptop's sleep): the next pass notices, measures
//     the cards as they are, and leaves no gaps or overlaps;
//  B) a wake-up (Chrome resuming the tab) lays the feed out from scratch;
//  C) and keeps most of what you could see on screen.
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

  // C: a fresh page scrolled partway down, listings on screen hidden (their
  // gaps filled from below), then a wake-up: most of what you could see is
  // still on screen
  const p2 = await b.open(server.url("holes")); const s2 = p2.sessionId;
  await sleep(1500);
  await b.ev(`scrollTo(0, 420)`, s2); await sleep(600);
  await b.ev(`["9812","9813","9816"].forEach(hideListing)`, s2); await sleep(800);
  const VISIBLE = `[...document.querySelectorAll('a[data-mplens="show"]')].filter((a) => {
    const r = a.closest('.c').getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })
    .map((a) => a.getAttribute('href').match(/\\d+/)[0])`;
  const seen = await b.ev(VISIBLE, s2);
  await b.ev(`document.dispatchEvent(new Event("resume"))`, s2); await sleep(800);
  const still = await b.ev(VISIBLE, s2);
  const kept = seen.filter((id) => still.includes(id)).length;
  check(kept >= Math.ceil(seen.length * 2 / 3), `after a wake-up, ${kept} of the ${seen.length} listings you could see are still on screen`);
  st = await b.ev(STATE, s2);
  check(st.gaps === 0 && st.overlaps === 0, `and no gaps or overlaps (${st.gaps}, ${st.overlaps})`);
  // a full re-layout while scrolled down keeps Facebook's order from the top
  // (it used to fill the slots from the screen down first, so the last
  // listings landed in the top row)
  const order = await b.ev(`[...document.querySelectorAll('a[data-mplens="show"]')].map((a) => {
    const r = a.closest('.c').getBoundingClientRect(); return [Math.round(r.top + scrollY), Math.round(r.left), +a.getAttribute('href').match(/\\d+/)[0]]; })
    .sort((p, q) => p[0] - q[0] || p[1] - q[1]).map((p) => p[2])`, s2);
  check(order.every((id, i) => i === 0 || id > order[i - 1]), `listings are in reading order (${order.slice(0, 6).join(", ")}…)`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
