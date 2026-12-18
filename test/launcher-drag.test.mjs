// The pill can be dragged out of the way (it covered Facebook's banner ×):
// a drag moves it and doesn't open anything, a click still opens the
// panel (next to the pill), and the spot is kept after a reload.
//   node test/launcher-drag.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const RECT = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null;
  const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom),
  open: e.classList.contains("open"), vis: getComputedStyle(e).opacity !== "0" }; })()`;
try {
  const page = await b.open(server.url("late-marker") + "?max=8");    // 4 of 5 listings hidden
  const s = page.sessionId;
  await sleep(2500);
  const mouse = (type, x, y) => b.send("Input.dispatchMouseEvent",
    { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 }, s);
  const start = await b.ev(RECT("#mplens-launcher"), s);
  const sx = Math.round((start.x + start.r) / 2), sy = Math.round((start.y + start.b) / 2);
  const click = async (x, y) => { await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y); await sleep(400); };
  // the middle of the "n hidden" count (the on/off switch is at the pill's right end)
  const countAt = () => b.ev(`(() => { const r = document.querySelector("#mplens-launcher .mplens-count").getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`, s);
  const opened = async () => ({ settings: (await b.ev(RECT("#mplens-panel"), s)).open, hidden: (await b.ev(RECT("#mplens-hidden-panel"), s)).open });
  const countText = await b.ev(`document.querySelector("#mplens-launcher .mplens-count").textContent`, s);
  // before any drag: the count opens the list of hidden listings
  await click(...(await countAt()));
  let o = await opened();
  check(o.hidden && !o.settings, `a click on the count ("${countText}") opens the hidden list`);
  await b.ev("document.body.click()", s); await sleep(300);    // closes panels
  // drag the pill to the lower left
  const tx = 200, ty = 380;
  await mouse("mousePressed", sx, sy);
  for (let i = 1; i <= 10; i++) await mouse("mouseMoved", sx + (tx - sx) * i / 10, sy + (ty - sy) * i / 10);
  await mouse("mouseReleased", tx, ty);
  await sleep(300);
  const moved = await b.ev(RECT("#mplens-launcher"), s);
  const mx = Math.round((moved.x + moved.r) / 2), my = Math.round((moved.y + moved.b) / 2);
  check(Math.abs(mx - tx) <= 3 && Math.abs(my - ty) <= 3, `dragged from (${sx},${sy}) to (${mx},${my}), aimed at (${tx},${ty})`);
  const p1 = await b.ev(RECT("#mplens-panel"), s), h1 = await b.ev(RECT("#mplens-hidden-panel"), s);
  check(!p1.open && !h1.open, "the drag opened nothing");

  // a click (on the magnifier) opens settings, next to the pill
  await mouse("mousePressed", moved.x + 16, my);
  await mouse("mouseReleased", moved.x + 16, my);
  await sleep(400);
  const p2 = await b.ev(RECT("#mplens-panel"), s);
  const h = await b.ev("innerHeight", s);
  check(p2.open, "a click still opens the settings panel");
  check(Math.abs(p2.x - moved.x) <= 4 && (Math.abs(p2.y - (moved.b + 8)) <= 2 || Math.abs(p2.b - (moved.y - 8)) <= 2) && p2.b <= h && p2.y >= 0,
        `the panel opens beside the pill (panel ${p2.x},${p2.y}–${p2.b}; pill ${moved.x},${moved.y}–${moved.b}; window ${h})`);
  await b.ev("document.body.click()", s); await sleep(300);    // closes panels
  // after the drag: the count still opens the hidden list
  await click(...(await countAt()));
  o = await opened();
  check(o.hidden && !o.settings, "after the drag, a click on the count still opens the hidden list");
  await b.ev("document.body.click()", s); await sleep(300);    // closes panels

  // kept after a reload
  await b.send("Page.reload", {}, s);
  await sleep(2500);
  const after = await b.ev(RECT("#mplens-launcher"), s);
  // kept by its right edge (its width follows its text)
  check(Math.abs(after.r - moved.r) <= 2 && Math.abs(after.y - moved.y) <= 2,
        `after a reload the pill is still there (right edge ${after.r}, top ${after.y}; was ${moved.r}, ${moved.y})`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
