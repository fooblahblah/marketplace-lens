// Look-ahead: with most listings hidden, loading keeps going without
// scrolling until the shown listings reach ~3 screens below the window, then
// stops on its own; scrolling down into that reserve starts it again.
//   node test/lookahead.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
const MAX = 400;                                       // batches the mock feed has
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };

try {
  const page = await b.open(server.url("late-marker") + `?max=${MAX}`);
  const state = () => b.ev(`(() => {
    const shown = [...document.querySelectorAll('a[data-mplens="show"]')];
    const end = Math.max(0, ...shown.map((a) => a.closest('.c').getBoundingClientRect().bottom + scrollY));
    return { batches: window.__batches, shown: shown.length, end: Math.round(end), h: innerHeight, sy: Math.round(scrollY) };
  })()`, page.sessionId);
  // wait until loading stops (no new batch for 4 s), at most 90 s
  async function settle() {
    let last = -1, since = Date.now(), r;
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) {
      r = await state();
      if (r.batches !== last) { last = r.batches; since = Date.now(); }
      else if (Date.now() - since > 4000) return r;
      await sleep(500);
    }
    return { ...r, timedOut: true };
  }

  const a = await settle();                            // no scrolling at all
  const want = a.sy + a.h + 3 * a.h;
  check(!a.timedOut && a.batches < MAX,
        `loading stopped on its own after ${a.batches} batches (feed has ${MAX})`);
  check(a.end >= want && a.end <= want + 700,
        `${a.shown} listings shown, ending at ${a.end}px: about 3 windows (${want}px) below the top`);

  // scroll most of the way into the reserve: loading must start again
  await b.ev(`scrollTo(0, ${a.end - a.h - 300})`, page.sessionId);
  const c = await settle();
  const want2 = c.sy + c.h + 3 * c.h;
  check(c.batches > a.batches, `after scrolling down, loading resumed: ${a.batches} → ${c.batches} batches`);
  check(c.end >= want2 && c.end <= want2 + 700,
        `listings now end at ${c.end}px: about 3 windows below the new position (${want2}px)`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
