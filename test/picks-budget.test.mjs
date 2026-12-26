// My picks and Facebook's limit on searches: "Listed within 24 hours" asks
// three searches a word, one page at a time; an opening soon after the last
// one uses its answers again; at most so many searches an hour; and nothing
// more is sent once Facebook has answered "Rate limit exceeded".
//   node test/picks-budget.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";
import { FIXTURES } from "./fresh-fixtures.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgsNoNet });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const HOME = "https://www.facebook.com/marketplace?page=fresh-home";
const HOUR_CAP = 150, MIN = 60000;
const ageOf = (id) => { for (const list of Object.values(FIXTURES)) for (const f of list) if (f.id === id) return f.ageS; return 0; };
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  await b.ev(`chrome.storage.sync.set({ mySearches: ["dirt bike", "mountain bike"], hideNoPhoto: false })`, pop.sessionId);
  await sleep(500);
  const store = (area, o) => b.ev(`chrome.storage.${area}.set(${JSON.stringify(o)})`, pop.sessionId);
  const local = (key) => b.ev(`chrome.storage.local.get(${JSON.stringify(key)}).then((o) => o[${JSON.stringify(key)}] ?? null)`, pop.sessionId);
  const forget = (...keys) => b.ev(`chrome.storage.local.remove(${JSON.stringify(keys)})`, pop.sessionId);
  const close = (page) => b.send("Target.closeTarget", { targetId: page.targetId });
  const ids = (page) => b.ev(`[...document.querySelectorAll("#mplens-picks .mplens-pick")].map((c) => c.dataset.id)`, page.sessionId);
  const text = (page, sel) => b.ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent ?? ""`, page.sessionId);
  const status = (page) => text(page, "#mplens-picks .mplens-picks-status");
  const note = (page) => text(page, "#mplens-picks .mplens-picks-note");
  const end = (page) => text(page, "#mplens-picks .mplens-picks-end");
  const again = (page) => b.ev(`document.querySelector("#mplens-picks .mplens-picks-again").click()`, page.sessionId);
  const down = async (page, times) => { for (let i = 0; i < times; i++) { await b.ev(`scrollTo(0, document.documentElement.scrollHeight); 1`, page.sessionId); await sleep(700); } };
  const open = async (ms = 3500) => { const p = await b.open(HOME); await sleep(ms); return p; };
  const since = (n) => server.searches.slice(n);
  const search = async () => { const p = await b.open(server.url("fresh-search") + "?query=dirt+bike"); await sleep(1500); await close(p); };
  const newestFirst = (list) => list.every((id, i) => !i || ageOf(id) >= ageOf(list[i - 1]));
  const stamps = (n, agoMs = MIN) => Array.from({ length: n }, () => Date.now() - agoMs);

  await search();
  await store("local", { picksOn: true, freshWay: "B" });

  // --- "Listed within 24 hours": three searches a word, one after another ---
  await store("sync", { mySearches: ["day bike"], recency: 1 });
  let before = server.searches.length;
  let page = await open();
  await down(page, 12);
  const kinds = since(before).map((x) => (x.sort == null ? "suggested" : x.days == null ? "any" : "newest") + ":" + (x.cursor || "first"));
  check(kinds.join(" ") === "newest:first newest:p1 newest:p2 newest:p3 any:first any:p1 suggested:first",
        `24h: newest first, then of any age until past the 24 hours, then Suggested (${kinds.join(" ")})`);
  let got = await ids(page);
  const has = (from, to) => got.filter((id) => +id >= from && +id <= to).length;
  check(has(8101, 8130) === 30 && has(8201, 8248) === 22 && got.every((id) => ageOf(id) <= 24 * 3600) && has(8301, 8308) === 8,
        `each one's listings are drawn, none older than 24 hours (${has(8101, 8130)}, ${has(8201, 8248)}, ${has(8301, 8308)})`);
  check(new Set(got).size === got.length, "a listing in two of them is drawn once");
  check(/as far as My picks looks/.test(await end(page)), `the end says My picks stopped there, not that Facebook has no more (${await end(page)})`);
  check((await local("freshSent") || []).length >= 7, "each request is counted");

  // --- opened again within 15 minutes: the same answers ---
  const all = [...got].sort();
  await close(page);
  before = server.searches.length;
  page = await open();
  got = await ids(page);
  check(server.searches.length === before && [...got].sort().join() === all.join(),
        `opened again: nothing asked, all the listings are there (${got.length} of ${all.length}; ${server.searches.length - before} searches)`);
  check(newestFirst(got.filter((id) => ageOf(id))), "newest first");
  check(/checked \d/.test(await status(page)), `the status says when Facebook was asked (${await status(page)})`);
  await again(page);
  await sleep(2500);
  check(server.searches.length > before, "Check again asks all the same");
  await close(page);
  let kept = await local("picksRun");
  await store("local", { picksRun: { ...kept, at: Date.now() - 16 * MIN } });
  before = server.searches.length;
  page = await open();
  check(server.searches.length > before, "more than 15 minutes later: asked again");
  await close(page);
  await store("sync", { recency: 0 });
  before = server.searches.length;
  page = await open();
  check(server.searches.length > before, "\"Listed within\" changed since: asked again");
  await close(page);

  // --- picked up in the middle: scrolling goes on where the last page left off ---
  await store("sync", { mySearches: ["deep bike"] });
  page = await open();
  await close(page);
  before = server.searches.length;
  page = await open(2000);
  check((await ids(page)).length === 24 && server.searches.length === before, "a search with more pages, opened again: its first page's listings, nothing asked");
  await down(page, 3);
  check(since(before).map((x) => x.cursor).join() === "p1" && (await ids(page)).length === 40, `scrolled: its second page, not the first again (${since(before).map((x) => x.cursor).join()}; ${(await ids(page)).length} cards)`);
  await close(page);

  // --- so many searches an hour ---
  await store("sync", { mySearches: ["dirt bike", "mountain bike"] });
  await forget("picksRun");
  await store("local", { freshSent: stamps(HOUR_CAP) });
  before = server.searches.length;
  page = await open();
  check(server.searches.length === before && /hour/.test(await note(page)) && /Check again after \d/.test(await note(page)), `the hour's searches used up: nothing sent, and the page says when to come back (${await note(page)})`);
  await again(page);
  await sleep(1500);
  check(server.searches.length === before, "Check again doesn't get round it");
  await close(page);
  await store("local", { freshSent: [...stamps(HOUR_CAP - 5, 61 * MIN), ...stamps(5)] });
  page = await open();
  check(server.searches.length === before + 2 && (await ids(page)).length === 29, `searches of more than an hour ago don't count (${server.searches.length - before})`);
  await close(page);
  kept = await local("picksRun");
  await store("local", { freshSent: stamps(HOUR_CAP), picksRun: { ...kept, at: Date.now() - 50 * MIN } });
  before = server.searches.length;
  page = await open();
  check(server.searches.length === before && (await ids(page)).length === 29, `used up, with answers from 50 minutes ago: those are shown (${(await ids(page)).length} cards)`);
  await again(page);
  await sleep(1500);
  check(server.searches.length === before && (await ids(page)).length === 29 && /hour/.test(await status(page)), `Check again then: the cards stay, and the status says why (${await status(page)})`);
  await close(page);
  await store("sync", { mySearches: ["deep bike"] });
  await forget("picksRun");
  await store("local", { freshSent: stamps(HOUR_CAP - 1) });
  before = server.searches.length;
  page = await open();
  await down(page, 4);
  check(server.searches.length === before + 1 && (await ids(page)).length === 24 && /hour/.test(await end(page)), `used up while scrolling: stops, and the end says so (${server.searches.length - before}; ${await end(page)})`);
  await close(page);

  // used up halfway through an opening
  await store("sync", { mySearches: ["dirt bike", "mountain bike"] });
  await forget("picksRun");
  await store("local", { freshSent: stamps(HOUR_CAP - 1) });
  before = server.searches.length;
  page = await open();
  check(server.searches.length === before + 1 && (await ids(page)).length === 15, `room for one of two searches: that one's listings (${server.searches.length - before}; ${(await ids(page)).length} cards)`);
  await close(page);
  page = await open();
  check(server.searches.length === before + 1 && (await ids(page)).length === 15, `reloaded: still there (${(await ids(page)).length} cards; ${await note(page)})`);
  await close(page);
  await forget("freshSent");
  page = await open();
  check(server.searches.length === before + 3 && (await ids(page)).length === 29, `room again: both are asked, however recent the half answer (${server.searches.length - before}; ${(await ids(page)).length} cards)`);
  await close(page);

  // --- "Rate limit exceeded" ---
  await store("sync", { mySearches: ["deep bike", "dirt bike", "mountain bike"] });
  await forget("picksRun", "freshSent");
  page = await open();
  const cards = (await ids(page)).length;
  server.limit(true);
  before = server.searches.length;
  await down(page, 4);
  await sleep(1500);
  check(server.searches.length === before + 1 && (await ids(page)).length === cards && /limiting searches/.test(await end(page)),
        `while scrolling: one request, then no more; the cards stay (${server.searches.length - before}; ${await end(page)})`);
  check((await local("freshRecipe")) !== null && (await local("freshWay")) === "B" && !(await local("freshDoubt")), "what was learned from Facebook's search is kept");
  before = server.searches.length;
  await again(page);
  await sleep(2500);
  check(server.searches.length === before + 1 && (await ids(page)).length === cards && /limiting searches/.test(await status(page)),
        `Check again tries one search, and the cards stay (${server.searches.length - before}; ${(await ids(page)).length} of ${cards}; ${await status(page)})`);
  await close(page);
  await forget("picksRun");
  before = server.searches.length;
  page = await open();
  check(server.searches.length === before && /limiting searches/.test(await note(page)), `opened while limited: nothing sent (${await note(page)})`);
  const links = await b.ev(`document.querySelectorAll("#mplens-picks .mplens-picks-note a").length`, page.sessionId);
  check(links === 3, "with a link to each search on Facebook");
  // Facebook's own search page works again: so does My picks
  server.limit(false);
  await search();
  check(!(await local("freshLimited")), "a search page of Facebook's with listings ends it");
  before = server.searches.length;
  await b.send("Target.activateTarget", { targetId: page.targetId });
  await b.ev(`document.dispatchEvent(new Event("visibilitychange")); 1`, page.sessionId);
  await sleep(3000);
  check(server.searches.length === before + 3 && (await ids(page)).length > 29, `back on the home page: asked again by itself (${server.searches.length - before}; ${(await ids(page)).length} cards)`);
  await close(page);

  // limited from the first search on
  await forget("picksRun");
  server.limit(true);
  before = server.searches.length;
  page = await open();
  check(server.searches.length === before + 3 && /limiting searches/.test(await note(page)) && (await local("freshRecipe")) !== null,
        `every search refused for the limit: said so, and the recipe is kept (${server.searches.length - before}; ${await note(page)})`);
  await close(page);
  await forget("freshLimited", "freshWay");
  before = server.searches.length;
  page = await open();
  check(server.searches.length === before + 1, `no way known yet: the other ways aren't tried on a limited account (${server.searches.length - before})`);
  await close(page);
  // Facebook's own search page is the one that's refused
  await store("local", { freshWay: "B" });
  await forget("freshLimited");
  await search();
  check(!!(await local("freshLimited")), "Facebook's own search page refused: My picks knows");
  server.limit(false);
  await store("local", { freshLimited: Date.now() - 25 * 60 * MIN });
  before = server.searches.length;
  page = await open();
  check(server.searches.length === before + 3, `a day later: asked again (${server.searches.length - before})`);
  await close(page);
} catch (e) {
  console.error("FAILED:", e.stack || e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
