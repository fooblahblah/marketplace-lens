// An idle page stays idle: once the feed stops loading, the placeholders
// below the screen don't animate (hundreds of shimmering placeholders kept
// the page busy ~28% of the time, doing nothing), and the ones you scroll to
// do shimmer. Facebook's own photo shimmer in hidden listings is paused too
// (their photos never load), while shown listings keep theirs.
//   node test/idle.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
try {
  const page = await b.open(server.url("late-marker") + "?net&every=10&max=150&glimmer");   // 1 listing in 10 shown
  const s = page.sessionId;
  await b.send("Performance.enable", {}, s);
  let last = -1, since = Date.now();
  for (const t0 = Date.now(); Date.now() - t0 < 120000; ) {
    await sleep(1000);
    const n = await b.ev("window.__batches", s);
    if (n !== last) { last = n; since = Date.now(); } else if (Date.now() - since > 4000) break;
  }
  const state = () => b.ev(`(() => { const all = [...document.querySelectorAll(".mplens-filler")];
    const on = all.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
    const running = document.getAnimations().filter((a) => a.playState === "running");
    const ours = running.filter((a) => a.animationName === "mplens-shimmer");
    const theirs = running.filter((a) => a.animationName === "fbglimmer");
    const inHidden = (a) => a.effect.target.closest(".mplens-row > *").querySelector('[data-mplens^="hide"]');
    return { fillers: all.length, onScreen: on.length, animating: ours.length,
             liveOnScreen: on.filter((e) => e.getAnimations().some((a) => a.playState === "running")).length,
             theirsHidden: theirs.filter(inHidden).length, theirsShown: theirs.filter((a) => !inHidden(a)).length,
             shownListings: document.querySelectorAll('a[data-mplens="show"]').length }; })()`, s);
  const busy = async () => {
    const m = async () => (await b.send("Performance.getMetrics", {}, s)).metrics.find((x) => x.name === "TaskDuration").value;
    const a = await m(); await sleep(5000); return Math.round((await m() - a) * 1000);
  };
  const a = await state();
  check(a.fillers > 50, `loading stopped with ${a.fillers} placeholders after ${last} batches`);
  check(a.animating === a.liveOnScreen, `only placeholders on screen animate (${a.animating} animating, ${a.onScreen} on screen)`);
  check(a.theirsHidden === 0, `the page's own animations in hidden listings are paused (${a.theirsHidden} running)`);
  check(a.theirsShown === a.shownListings, `shown listings keep theirs (${a.theirsShown} of ${a.shownListings})`);
  const ms = await busy();
  check(ms < 250, `idle page: busy ${ms} ms in 5 s`);

  await b.ev(`(() => { const f = document.querySelector(".mplens-filler"); scrollTo(0, f.getBoundingClientRect().top + scrollY - 100); })()`, s);
  await sleep(1500);
  const c = await state();
  check(c.onScreen > 0 && c.liveOnScreen === c.onScreen, `scrolled to them: the ${c.onScreen} on screen shimmer (${c.liveOnScreen})`);
  check(c.animating <= c.onScreen + 5, `and not the ones off screen (${c.animating} animating in all)`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
