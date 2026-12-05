// With most listings hidden and Facebook adding its load marker after the
// rows, loading must keep going without scrolling.
//   node test/load-marker.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = false;
try {
  const page = await b.open(server.url("late-marker"));
  await sleep(15000);                                  // no scrolling at all
  const r = await b.ev(`(() => {
    const shown = [...document.querySelectorAll('a[data-mplens="show"]')];
    const end = Math.max(0, ...shown.map((a) => a.closest('.c').getBoundingClientRect().bottom));
    return { batches: window.__batches, shown: shown.length, end: Math.round(end), h: innerHeight };
  })()`, page.sessionId);
  ok = r.batches >= 10 && r.end > r.h + 900;
  console.log(`${ok ? "PASS" : "FAIL"}: ${r.batches} batches loaded, ${r.shown} listings visible, ` +
              `visible content ends at ${r.end}px (window ${r.h}px)`);
} catch (e) {
  console.error("FAILED:", e.message);
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
