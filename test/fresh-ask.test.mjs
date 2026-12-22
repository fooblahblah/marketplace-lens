// Fresh, the go / no-go part: the extension learns the shape of Facebook's
// search request on a search page (the "recipe": query and variables, no
// tokens), and can ask a search of its own from the home page, where
// Facebook never sends one. In debug mode it tries that once per page load
// and says in the debug report which way of getting the session's
// parameters worked (A: the page's own modules; B: copied from one of
// Facebook's requests on the page).
//   node test/fresh-ask.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const HOME = "https://www.facebook.com/marketplace?page=fresh-home";
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  const local = (key) => b.ev(`chrome.storage.local.get(${JSON.stringify(key)}).then((o) => o[${JSON.stringify(key)}] ?? null)`, pop.sessionId);
  // the debug report of the tab whose address contains `part`
  const report = (part) => b.ev(`(async () => {
    for (const t of await chrome.tabs.query({})) {
      if (!(t.url || "").includes(${JSON.stringify(part)})) continue;
      try { return await chrome.tabs.sendMessage(t.id, { type: "debugReport" }); } catch (e) { return { failed: String(e) }; }
    }
    return null; })()`, pop.sessionId);
  const close = (page) => b.send("Target.closeTarget", { targetId: page.targetId });

  // --- a search page teaches the recipe ---
  let page = await b.open(server.url("fresh-search") + "?query=dirt+bike");
  await sleep(2000);
  const recipe = await local("freshRecipe");
  check(recipe && Object.keys(recipe).sort().join(" ") === "at doc_id fb_api_caller_class fb_api_req_friendly_name server_timestamps url variables",
        `the search page's request is kept as a recipe (${recipe && Object.keys(recipe).sort().join(" ")})`);
  check(recipe && recipe.doc_id === "777" && JSON.parse(recipe.variables).params.bqf.query === "dirt bike", "…with its query id and variables");
  check(recipe && !JSON.stringify(recipe).includes("TESTTOKEN"), "no token in it");
  await close(page);

  // --- debug off: nothing is asked ---
  let before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  check(server.searches.length === before, `debug off: the home page sends no search (${server.searches.length - before})`);
  await close(page);

  // --- debug on: one search from the home page, with the page's own tokens ---
  await b.ev(`chrome.storage.sync.set({ debug: true })`, pop.sessionId);
  await sleep(300);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(5000);
  let sent = server.searches.slice(before);
  check(sent.length === 1, `debug on: exactly one search from the home page (${sent.length})`);
  const s = sent[0] || {};
  check(s.query === "dirt bike" && s.cursor === null && s.sort === "CREATION_TIME_DESCEND" && s.hasToken === true,
        `the first Fresh search, first page, newest first, with the session's token (${JSON.stringify(s)})`);
  check(s.priceMax === 214748364700 && JSON.stringify(s.category) === "[]" && String(s.days).split(";").length === 8,
        "without the search page's price cap and category; 8 day numbers");
  let r = await report("page=fresh-home");
  let f = (r && r.fresh) || {};
  console.log("   fresh: " + JSON.stringify(f).slice(0, 400));
  check(f.recipe && f.recipe.ageMinutes >= 0 && f.recipe.query === "CometMarketplaceSearchContentPaginationQuery", "the report names the recipe and its age");
  const t0 = (f.test && f.test.tried && f.test.tried[0]) || {};
  check(t0.way === "A" && t0.status === 200 && t0.listings === 24, `way A answered with 24 listings (${JSON.stringify(t0)})`);
  check(f.test && f.test.query === "dirt bike" && f.test.listings === 24 && f.test.newestFirst === "23/23" &&
        Array.isArray(f.test.ages) && f.test.ages[0] < f.test.ages[1], `…newest first (${f.test && f.test.newestFirst}, ages ${f.test && f.test.ages})`);
  check(f.way === "A" && (await local("freshWay")) === "A", "way A is remembered");
  check(r && !JSON.stringify(r).includes("TESTTOKEN"), "no token in the debug report");
  await sleep(3000);
  check(server.searches.length === before + 1, "and not asked again on that page");
  await close(page);

  // --- the page has no modules to read: tokens from one of Facebook's requests ---
  await b.ev(`chrome.storage.local.remove("freshWay")`, pop.sessionId);
  page = await b.open(HOME + "&noRequire=1");
  await sleep(5000);
  r = await report("noRequire=1");
  f = (r && r.fresh) || {};
  const tried = (f.test && f.test.tried) || [];
  check(tried.length === 3 && tried[0].way === "A" && !tried[0].listings && tried[0].error && tried[1].way === "A2" && !tried[1].listings &&
        tried[2].way === "B" && tried[2].listings === 24, `A and A2 fail, B answers (${JSON.stringify(tried.map((t) => [t.way, t.listings, t.error]))})`);
  check((await local("freshWay")) === "B", "way B is remembered");
  check(r && !JSON.stringify(r).includes("TESTTOKEN"), "no token in the debug report");
  await close(page);

  // --- reaching the home page from a search without a reload (how the owner gets there) ---
  before = server.searches.length;
  page = await b.open(server.url("fresh-search") + "?query=mountain+bike");
  await sleep(1500);
  const own = server.searches.length;                       // the search page's own request
  await b.ev(`history.pushState({}, "", "/marketplace?page=fresh-home"); document.body.append(document.createElement("p")); 1`, page.sessionId);
  await sleep(5000);
  sent = server.searches.slice(own);
  check(own === before + 1 && sent.length === 1 && sent[0].query === "dirt bike",
        `after moving to the home page without a reload: one search (${sent.length})`);
  r = await report("page=fresh-home");
  check(r && r.fresh && r.fresh.test && r.fresh.test.listings === 24, "…answered, in the report");
  await close(page);

  // --- a recipe Facebook no longer accepts: every way fails, the recipe is forgotten ---
  await b.ev(`chrome.storage.local.remove("freshWay")`, pop.sessionId);
  await b.ev(`chrome.storage.local.get("freshRecipe").then((o) => chrome.storage.local.set({ freshRecipe: { ...o.freshRecipe, doc_id: "000" } }))`, pop.sessionId);
  await sleep(300);
  page = await b.open(HOME);
  await sleep(6000);
  r = await report("page=fresh-home");
  f = (r && r.fresh) || {};
  const all = (f.test && f.test.tried) || [];
  check(all.length === 4 && all.map((t) => t.way).join(" ") === "A A2 B C" && all.every((t) => !t.listings),
        `a refused recipe: all four ways tried, none answers (${JSON.stringify(all.map((t) => [t.way, t.listings, t.error]))})`);
  check((await local("freshRecipe")) === null && (await local("freshWay")) === null, "the recipe is forgotten");
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
