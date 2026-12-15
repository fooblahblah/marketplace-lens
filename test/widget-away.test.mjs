// Facebook changes pages without reloading, so once a Marketplace page has
// loaded the extension keeps running on Home and elsewhere. The badge and its
// panels belong to Marketplace: they're hidden off it and back on return.
//   node test/widget-away.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
// shown = takes space on screen and isn't transparent
const SHOWN = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false;
  const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
  return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.opacity !== "0"; })()`;
// a Facebook page change: the address changes, then the page is redrawn
const go = (path) => `history.pushState({}, "", ${JSON.stringify(path)}); document.body.append(document.createElement("i"))`;
try {
  const page = await b.open(server.url("late-marker") + "?max=8");
  const s = page.sessionId;
  await sleep(2500);
  check(await b.ev(SHOWN("#mplens-launcher"), s), "on Marketplace the badge shows");
  await b.ev(`document.querySelector("#mplens-launcher .mplens-count").click()`, s);
  await sleep(300);
  check(await b.ev(SHOWN("#mplens-hidden-panel"), s), "its hidden-listings panel opens");

  await b.ev(go("/"), s);
  await sleep(500);
  check(!(await b.ev(SHOWN("#mplens-launcher"), s)), "on Home the badge is hidden");
  check(!(await b.ev(SHOWN("#mplens-hidden-panel"), s)), "on Home the open panel is hidden too");
  await b.ev(go("/groups/feed/"), s);
  await sleep(500);
  check(!(await b.ev(SHOWN("#mplens-launcher"), s)), "on another Facebook page the badge is hidden");

  await b.ev(go("/marketplace/category/late-marker?max=8"), s);
  await sleep(500);
  check(await b.ev(SHOWN("#mplens-launcher"), s), "back on Marketplace the badge shows again");
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
