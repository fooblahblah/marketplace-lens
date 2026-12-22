// picks-pool.js: My picks runs one search per search word, all at once;
// the pool holds their answers until all are in (or a few seconds have
// passed), then hands them out newest first, one entry per listing. What
// comes later is handed out later: the view appends it, so drawn cards
// never move. No browser:
//   node test/picks-pool.test.mjs
await import("../picks-pool.js");
const { createPool } = globalThis.MPLENS_PICKS_POOL;
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const L = (id, t, o = {}) => ({ id: String(id), title: "Item " + id, t, ...o });
const ids = (list) => list.map((l) => l.id).join(" ");

try {
  let clock = 0;
  const nowMs = () => clock;

  // --- two searches, both answered ---
  let pool = createPool({ terms: ["a", "b"], nowMs });
  check(ids(pool.take()) === "" && !pool.done(), "nothing answered: nothing to draw");
  pool.add("a", { listings: [L(1, 500), L(2, 900), L(3, 100)] });      // "Suggested": in no order of age
  check(ids(pool.take()) === "", "one of two answered: still waiting for the other");
  pool.add("b", { listings: [L(4, 700), L(2, 900), L(5, 300)] });
  const all = pool.take();
  check(ids(all) === "2 4 1 5 3", `both answered: everything, newest first (${ids(all)})`);
  check(all[0].terms.join(",") === "a,b" && all[1].terms.join(",") === "b", "a listing in both searches comes once, with both words");
  check(ids(pool.take()) === "" && pool.done(), "each listing is handed out once");
  check(JSON.stringify(pool.status()) === JSON.stringify([{ term: "a", listings: 3, state: "ok", error: null }, { term: "b", listings: 3, state: "ok", error: null }]),
        `status per search (${JSON.stringify(pool.status())})`);

  // --- a slow search: the others aren't held up for long ---
  clock = 0;
  pool = createPool({ terms: ["a", "slow"], nowMs });
  pool.add("a", { listings: [L(1, 500), L(2, 900)] });
  clock = 1000;
  check(ids(pool.take()) === "", "after 1 s: still waiting for the slow search");
  clock = 4100;
  check(ids(pool.take()) === "2 1", "after 4 s: the answered search's listings");
  check(pool.status()[1].state === "waiting" && !pool.done(), "the slow one still counts as waiting");
  pool.add("slow", { listings: [L(7, 100), L(8, 950), L(2, 900)] });
  const late = pool.take();
  check(ids(late) === "8 7", `its answer comes out afterwards, newest first among themselves, nothing twice (${ids(late)})`);
  check(pool.done(), "then the pool is done");

  // --- a failed search and an empty one ---
  clock = 0;
  pool = createPool({ terms: ["a", "broken", "none"], nowMs });
  pool.add("broken", { listings: [], error: "Sorry, something went wrong" });
  pool.add("none", { listings: [] });
  pool.add("a", { listings: [L(1, 500)] });
  check(pool.done() && ids(pool.take()) === "1", "a failed and an empty search don't hold the others' listings");
  const st = pool.status();
  check(st[1].state === "error" && st[1].error === "Sorry, something went wrong" && st[2].state === "empty" && st[2].error === null,
        `their states: error and empty (${st[1].state}, ${st[2].state})`);

  // --- odd input ---
  clock = 0;
  pool = createPool({ terms: ["a"], nowMs });
  pool.add("a", { listings: [L(1, null), L(2, 900), L(3, 100)] });
  pool.add("a", { listings: [L(9, 999)] });
  check(ids(pool.take()) === "2 3 1", "a listing without a date goes last; a second answer for a search is ignored");
  pool.add("unknown", { listings: [L(10, 1)] });
  check(ids(pool.take()) === "", "an answer for a word that wasn't asked is ignored");
  pool = createPool({ terms: ["a"], nowMs, waitMs: 500 });
  clock = 600;
  check(ids(pool.take()) === "" && !pool.done(), "the wait can be set; nothing answered: nothing");
} catch (e) {
  console.error("FAILED:", e.stack || e.message);
  ok = false;
}
process.exit(ok ? 0 : 1);
