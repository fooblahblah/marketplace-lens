// When a listing that's already showing gets hidden later:
//  A) on screen: nothing else on screen moves, and the gap is filled by a
//     listing from below;
//  B) scrolled past: nothing on screen moves, and the cards above the screen
//     close the gap out of sight;
//  C) scrolling back to the top shows no gaps.
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
// drawn position of every visible listing, by id, in page coordinates
const POS = `(() => Object.fromEntries([...document.querySelectorAll('a[data-mplens="show"]')].map((a) => {
  const c = a.closest('.c'); const r = c.getBoundingClientRect();
  return [a.getAttribute('href').match(/\\d+/)[0], [Math.round(r.left), Math.round(r.top + scrollY), r.top < innerHeight && r.bottom > 0]];
})))()`;
const at = (pos, x, y) => Object.entries(pos).filter(([, p]) => p[0] === x && p[1] === y).map(([id]) => id);
try {
  const page = await b.open(server.url("holes"));
  await sleep(1500);
  // A: hide a listing on screen (second card of the first row)
  let before = await b.ev(POS, page.sessionId);
  const target = "9802", slot = before[target];
  await b.ev(`hideListing("${target}")`, page.sessionId);
  await sleep(600);
  let after = await b.ev(POS, page.sessionId);
  const moved = Object.keys(before).filter((id) => id !== target && before[id][2] && after[id] &&
    (after[id][0] !== before[id][0] || after[id][1] !== before[id][1]));
  check(moved.length === 0, `A: nothing on screen moved (${moved.join(", ") || "none"})`);
  const filler = at(after, slot[0], slot[1]);
  check(filler.length === 1 && !before[filler[0]][2], `A: the gap was filled by a listing from below (${filler.join(", ") || "empty"})`);

  // B: scroll down, then hide a listing you've scrolled past (first row)
  await b.ev("scrollTo(0, 900)", page.sessionId);
  await sleep(500);
  before = await b.ev(POS, page.sessionId);
  const past = "9804", pastSlot = before[past];
  await b.ev(`hideListing("${past}")`, page.sessionId);
  await sleep(600);
  after = await b.ev(POS, page.sessionId);
  const movedB = Object.keys(before).filter((id) => id !== past && before[id][2] && after[id] &&
    (after[id][0] !== before[id][0] || after[id][1] !== before[id][1]));
  check(movedB.length === 0, `B: nothing on screen moved (${movedB.join(", ") || "none"})`);
  const closer = at(after, pastSlot[0], pastSlot[1]);
  check(closer.length === 1 && !before[closer[0]][2], `B: the gap you scrolled past was closed out of sight (${closer.join(", ") || "empty"})`);

  // C: back to the top: the rows on screen are full
  await b.ev("scrollTo(0, 0)", page.sessionId);
  await sleep(700);
  const top = await b.ev(POS, page.sessionId);
  const rows = {};
  for (const [, [, y, vis]] of Object.entries(top)) if (vis) rows[y] = (rows[y] || 0) + 1;
  const ys = Object.keys(rows).map(Number).sort((a, b) => a - b);
  const full = ys.slice(0, 2).every((y) => rows[y] === 5);
  check(full, `C: back at the top, no gaps (cards per row on screen: ${ys.map((y) => rows[y]).join(", ")})`);
} catch (e) {
  console.error("FAILED:", e.message); failures++;
} finally {
  b.kill(); server.close();
}
process.exit(failures ? 1 : 0);
