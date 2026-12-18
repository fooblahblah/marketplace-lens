// Sorting is Facebook's own "Sort by" alone. The extension used to have a
// "Sort newest first" setting that wrote Facebook's sortBy into the address,
// and since 1.2.5 took a newest-first sort off a new search once; it fought
// the choice you'd just made in Facebook's menu. Now the extension never
// touches sortBy, even with that old setting still saved.
//   node test/sort.test.mjs [extension dir]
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
  await b.ev(`chrome.storage.sync.set({ sortNewest: true })`, pop.sessionId);   // the old setting, as saved before
  const page = await b.open("about:blank");
  const visit = async (q) => {
    await b.send("Page.navigate", { url: server.url("dates") + q }, page.sessionId);
    await sleep(2500);
    return b.ev("location.search", page.sessionId);
  };

  let s = await visit("");
  check(!s.includes("sortBy"), `a category page gets no sort from the extension (${s || "no parameters"})`);
  s = await visit("?query=talaria&" + NEWEST);
  check(s.includes(NEWEST), `newest first on a new search stays (${s})`);
  s = await visit("?query=stark%20varg&" + NEWEST);
  check(s.includes(NEWEST), `and on the next new search too (${s})`);
  s = await visit("?query=surron&sortBy=price_ascend");
  check(s.includes("sortBy=price_ascend"), `another sort stays (${s})`);
  s = await visit("?" + NEWEST);
  check(s.includes(NEWEST), `a sort picked on a category page stays (${s})`);
  check(!(await b.ev(`!!document.getElementById("sortNewest")`, pop.sessionId)), "the settings have no sort option");
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
