// "Listings per load" (experiment): Facebook's feed "load more" request asks
// for N times more listings; other requests are left alone; if Facebook
// answers a modified request with an error, the next ones go out unmodified.
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
const ext = resolve(import.meta.dirname, "..");

async function run(feedBatch) {
  const server = startMockServer();
  const b = await launch({ extension: ext, args: server.chromeArgs });
  try {
    const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
    await sleep(500);
    await b.ev(`chrome.storage.sync.set({ feedBatch: ${feedBatch} })`, pop.sessionId);
    const page = await b.open(server.url("graphql-echo"));
    await sleep(1500);
    return await b.ev("run()", page.sessionId);
  } finally {
    b.kill();
    server.close();
  }
}

let r = await run(1);
check(r.feedXhr.variables.count === 24 && r.feedFetch.variables.count === 24, `off: Facebook's own count (${r.feedXhr.variables.count})`);
r = await run(4);
check(r.feedXhr.variables.count === 96, `4×, XHR: asks for 96 (${r.feedXhr.variables.count})`);
check(r.feedFetch.variables.count === 96, `4×, fetch: asks for 96 (${r.feedFetch.variables.count})`);
check(r.other.variables.count === 24, `4×: other queries untouched (${r.other.variables.count})`);
check(r.feedXhr.variables.cursor === "abc" && r.feedXhr.variables.params.bqf.callsite === "COMMERCE_MKTPLACE_WWW", "4×: the rest of the request unchanged");
process.env.MPLENS_MOCK_GRAPHQL_FAIL = "1";
r = await run(4);
check(r.feedXhr.errors && r.feedXhr2.variables && r.feedXhr2.variables.count === 24,
      `Facebook refuses: later requests go out unmodified (${JSON.stringify(r.feedXhr2.variables && r.feedXhr2.variables.count)})`);
process.exit(failures ? 1 : 0);
