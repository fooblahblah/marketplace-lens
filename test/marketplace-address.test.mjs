// Facebook's top-bar Marketplace button leads to /marketplace?ref=app_tab,
// with no slash after "marketplace" (Dec 15 2026). The extension has to start
// there, count it as Marketplace (badge shown) and steer its address (sort).
//   node test/marketplace-address.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const SHOWN = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false;
  const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
  return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.opacity !== "0"; })()`;
const go = (path) => `history.pushState({}, "", ${JSON.stringify(path)}); document.body.append(document.createElement("i"))`;
const ROOT = "https://www.facebook.com/marketplace?ref=app_tab&page=late-marker&max=8";
try {
  const page = await b.open(ROOT);
  const s = page.sessionId;
  await sleep(2500);
  const checked = await b.ev(`document.querySelectorAll('a[href*="/marketplace/item/"][data-mplens]').length`, s);
  check(checked > 0, `the extension checks the listings at /marketplace (${checked} checked)`);
  check(await b.ev(SHOWN("#mplens-launcher"), s), "the badge shows at /marketplace");
  await b.ev(go("/"), s);
  await sleep(500);
  check(!(await b.ev(SHOWN("#mplens-launcher"), s)), "on Home the badge is hidden");
  await b.ev(go("/marketplace?ref=app_tab&page=late-marker&max=8"), s);
  await sleep(500);
  check(await b.ev(SHOWN("#mplens-launcher"), s), "back at /marketplace the badge shows again");

  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  await b.ev(`chrome.storage.sync.set({ sortNewest: true })`, pop.sessionId);
  await sleep(2500);
  const q = await b.ev("location.search", s);
  check(q.includes("sortBy=creation_time_descend"), `"Sort newest first" applies at /marketplace (${q})`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
