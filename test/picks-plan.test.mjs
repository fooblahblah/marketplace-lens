// picks-plan.js: which page of which search My picks asks next for one
// search word. "Listed within" a day or less: newest first with the day
// list, then newest first of any age, then Facebook's "Suggested" order,
// each up to a number of pages. Otherwise "Suggested" alone. No browser:
//   node test/picks-plan.test.mjs
await import("../picks-plan.js");
const { createPlan } = globalThis.MPLENS_PICKS_PLAN;
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const NOW = 1_800_000_000_000, H = 3600;
// a page of listings of these ages (hours), with a next page unless told otherwise
let n = 0;
const page = (ages, o = {}) => ({ way: "B", tried: [{ way: "B", status: 200 }], error: null, hasNext: true, endCursor: "c" + ++n,
  listings: ages.map((h, i) => ({ id: `${n}${i}`, t: h == null ? null : NOW / 1000 - h * H })), ...o });
const failed = (error, o = {}) => ({ way: null, tried: [{ way: "B", status: 200, error }], listings: [], endCursor: null, hasNext: false, error, ...o });
const plan = (recency, state) => createPlan({ recency, nowMs: () => NOW, state });
const kind = (p) => { const a = p.ask(); return a && a.source; };
// ask and answer until the plan is over: how many pages of each
const runAll = (p, answer, most = 60) => { const out = {}; for (let i = 0; i < most && p.ask(); i++) { const k = kind(p); out[k] = (out[k] || 0) + 1; p.got(answer(k)); } return out; };

try {
  // --- no "Listed within", or more than a day: as before ---
  for (const recency of [0, 7]) {
    const p = plan(recency);
    const a = p.ask();
    check(a.source === "suggested" && a.sort === "suggested" && a.cursor === null && !("days" in a), `Listed within ${recency}: Suggested, the first page, the usual days (${JSON.stringify(a)})`);
    const pages = runAll(p, () => page([1, 500]), 40);
    check(JSON.stringify(pages) === '{"suggested":40}' && p.ask(), `…and on for as long as Facebook has a next page (${JSON.stringify(pages)})`);
  }

  // --- a day ---
  let p = plan(1);
  let a = p.ask();
  check(a.source === "newest" && a.sort === null && a.cursor === null && !("days" in a), `24h: newest first with the day list comes first (${JSON.stringify(a)})`);
  p.got(page([0.1, 1, 2], { endCursor: "next" }));
  check(p.ask().source === "newest" && p.ask().cursor === "next", "then its next page");
  p = plan(1);
  const all = runAll(p, () => page([1, 2, 3]));
  check(JSON.stringify(all) === '{"newest":4,"anyAge":4,"suggested":7}' && p.ask() === null, `at most 4, 4 and 7 pages (${JSON.stringify(all)})`);
  check(p.capped() === true, "and it says there may have been more");
  p = plan(1);
  for (let i = 0; i < 4; i++) p.got(page([1]));
  a = p.ask();
  check(a.source === "anyAge" && a.sort === null && a.days === null && a.cursor === null, `newest first of any age: no day list, from its first page (${JSON.stringify(a)})`);

  // --- past the limit: the rest is older still ---
  p.got(page([20, 21, 23]));
  check(kind(p) === "anyAge", "a page within the 24 hours: its next page");
  p.got(page([23, 25, 30]));
  check(kind(p) === "suggested", "most of a page older than that: no more of it");
  p = plan(4 / 24);
  p.got(page([0.1, 1, 200]));
  check(kind(p) === "newest", "one old listing among new ones doesn't end it");
  p.got(page([3, 5, 6]));
  check(kind(p) === "anyAge", "4 hours: ended by the 4 hours, not by the day");
  p = plan(1);
  for (let i = 0; i < 8; i++) p.got(page([1]));
  p.got(page([100, 200, 300]));
  check(kind(p) === "suggested", "Suggested comes in no order of age: old listings don't end it");

  // --- ends ---
  p = plan(1);
  p.got(page([1], { hasNext: false, endCursor: null }));
  check(kind(p) === "anyAge", "no next page: on to the next search");
  p = plan(0);
  p.got(page([])); p.got(page([]));
  check(kind(p) === "suggested", "two empty pages with a next one: asked on");
  p.got(page([]));
  check(p.ask() === null && p.capped() === false, "three in a row: over");
  p = plan(1);
  p.got(failed("Sorry, something went wrong"));
  check(p.ask() === null, "refused: this word is over (the other searches would be refused too)");

  // --- not now: the same page again later ---
  for (const [name, answer] of [["a rate limit", failed("Rate limit exceeded")], ["a search never sent", failed("left the page", { tried: [], unsent: true })]]) {
    p = plan(1);
    p.got(page([1], { endCursor: "here" }));
    p.got(answer);
    check(p.ask() && p.ask().source === "newest" && p.ask().cursor === "here", `${name}: the same page is what's next`);
  }

  // --- kept and picked up again ---
  p = plan(1);
  for (let i = 0; i < 5; i++) p.got(page([1], { endCursor: "k" + i }));
  const kept = JSON.parse(JSON.stringify(p.state()));
  const q = plan(1, kept);
  check(JSON.stringify(q.ask()) === JSON.stringify(p.ask()) && q.ask().cursor === "k4", `picked up where it was left (${JSON.stringify(q.ask())})`);
  const rest = runAll(q, () => page([1]));
  check(JSON.stringify(rest) === '{"anyAge":3,"suggested":7}', `with the pages already asked counted (${JSON.stringify(rest)})`);
  p.stop();
  check(p.ask() === null && plan(1, p.state()).ask() === null, "stopped: over, also when picked up again");
} catch (e) {
  console.error("FAILED:", e.stack || e.message);
  ok = false;
}
process.exit(ok ? 0 : 1);
