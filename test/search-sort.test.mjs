// "Sort newest first" sorts feeds and category pages, not searches: there
// Facebook's own ranking ("Suggested") puts what you searched for first, and
// newest-first mixed in unrelated recent listings (a "stark varg" search led
// with a road bike, a Harley and a pickup). A newest-first sort carried into
// a new search is taken off once; picking it again on that search stays.
//   node test/search-sort.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const NEWEST = "sortBy=creation_time_descend";
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  await b.ev(`chrome.storage.sync.set({ sortNewest: true })`, pop.sessionId);
  const page = await b.open("about:blank");
  const visit = async (q) => {
    await b.send("Page.navigate", { url: server.url("dates") + q }, page.sessionId);
    await sleep(2500);
    return b.ev("location.search", page.sessionId);
  };

  let s = await visit("");
  check(s.includes(NEWEST), `a category page gets newest first (${s})`);
  s = await visit("?query=stark%20varg");
  check(!s.includes("sortBy"), `a search isn't sorted newest first (${s})`);
  s = await visit("?query=talaria&" + NEWEST);
  check(!s.includes("sortBy"), `newest first carried into a new search is taken off (${s})`);
  s = await visit("?query=talaria&" + NEWEST);
  check(s.includes(NEWEST), `newest first picked again on that search stays (${s})`);
  s = await visit("?query=surron&sortBy=price_ascend");
  check(s.includes("sortBy=price_ascend"), `another sort on a search is left alone (${s})`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
