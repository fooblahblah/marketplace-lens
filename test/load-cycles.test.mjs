// Debug report: each "load more" cycle is broken down (request, rows drawn,
// new load marker, marker in range, next request, time this extension spent).
//   node test/load-cycles.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  await b.ev(`chrome.storage.sync.set({ debug: true })`, pop.sessionId);
  await b.open(server.url("late-marker") + "?net&max=30");
  await sleep(12000);
  const report = await b.ev(`new Promise((done) => chrome.tabs.query({ url: "https://www.facebook.com/*" }, ([tab]) =>
    chrome.tabs.sendMessage(tab.id, { type: "debugReport" }, done)))`, pop.sessionId);
  const cycles = (report && report.feed && report.feed.cycles) || [];
  console.table(cycles.map(({ at, requestMs, listings, lastRows, markerAdded, markerInRange, markerFired, nextRequest, busyMs, ourMs }) =>
    ({ at, requestMs, listings, lastRows, markerAdded, markerInRange, markerFired, nextRequest, busyMs, ourMs })));
  const full = cycles.filter((c) => c.nextRequest != null);
  check(full.length >= 5, `${full.length} complete load cycles in the report`);
  check(full.every((c) => c.listings === 5), "each cycle counts its batch's 5 listings");
  check(full.every((c) => c.markerAdded != null && c.markerInRange === true && c.markerFired != null),
        "each cycle has the new marker, in range, and when it fired");
  check(full.every((c) => c.markerAdded <= c.markerFired && c.markerFired <= c.nextRequest),
        "marker added → fired → next request, in that order");
  // the mock adds the marker 300 ms after the rows, and requests 0 ms after it fires
  check(full.every((c) => c.markerAdded - c.lastRows >= 250 && c.markerAdded - c.lastRows < 1000),
        "the mock's 300 ms marker delay shows up");
  check(full.every((c) => typeof c.ourMs === "number" && typeof c.busyMs === "number"), "time spent is reported");
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
