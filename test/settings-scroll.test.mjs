// The settings open at the top: the image filter's status line, filled in as
// the settings load (and every 1.5 s while a model downloads), used to scroll
// itself into view, so the panel opened scrolled to wherever that line was
// (owner, Dec 22 2026: "it has a mind of its own"). Only a click on Test, or
// turning the filter on, brings the line into view. No vendor/ needed: the
// status then says the filter isn't working, which is a status all the same.
//   node test/settings-scroll.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const b = await launch({ extension: ext });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const url = `chrome-extension://${b.extId}/popup.html`;
try {
  const setup = await b.open(url);
  await sleep(500);
  await b.ev(`chrome.storage.sync.set({ imageFilter: true })`, setup.sessionId);
  const pop = await b.open(url);
  await sleep(2500);
  const st = await b.ev(`({ y: scrollY, room: document.documentElement.scrollHeight - innerHeight,
    status: document.getElementById("imageStatus").textContent })`, pop.sessionId);
  console.log(`   status "${st.status.slice(0, 60)}", scrolled ${st.y} of ${st.room}`);
  check(st.status.length > 0, "the image status line was filled in");
  check(st.room > 0 && st.y === 0, "the settings stay at the top");
  await b.ev(`scrollTo(0, 0); document.getElementById("imageTest").click()`, pop.sessionId);
  await sleep(2500);
  const y = await b.ev(`scrollY`, pop.sessionId);
  check(y > 0, `a click on Test brings its answer into view (scrolled ${y})`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill();
}
process.exit(ok ? 0 : 1);
