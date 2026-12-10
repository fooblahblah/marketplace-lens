// A row Facebook ends early (the end of a batch: 2 listings, the rest of the
// line padded with card-sized empty spacer tiles) must not leave a gap in
// the middle of the feed: listings from below fill those slots. Real page,
// Dec 10 2026: a row of 4 listings and 3 spacers stayed half empty, with
// full rows below it.
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
try {
  const page = await b.open(server.url("partial-row"));
  await sleep(1500);
  // drawn rows: listings per line, by drawn top, for the first lines of the feed
  const lines = await b.ev(`(() => {
    const rows = {};
    for (const a of document.querySelectorAll('a[data-mplens="show"]')) {
      const r = a.closest('.c').getBoundingClientRect();
      if (r.height > 0) rows[Math.round(r.top + scrollY)] = (rows[Math.round(r.top + scrollY)] || 0) + 1;
    }
    return Object.keys(rows).map(Number).sort((x, y) => x - y).map((y) => rows[y]);
  })()`, page.sessionId);
  console.log("   listings per drawn line:", lines.join(", "));
  check(lines.slice(0, 4).every((n) => n === 5), "no gap: the short row is filled from below (first 4 lines full)");
  const total = lines.reduce((a, n) => a + n, 0);
  check(total === 38, `every listing is still drawn (${total} of 38)`);
} catch (e) {
  console.error("FAILED:", e.message); failures++;
} finally {
  b.kill(); server.close();
}
process.exit(failures ? 1 : 0);
