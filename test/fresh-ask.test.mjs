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
  let r = await report("page=fresh-home");
  check(r && r.fresh && r.fresh.test && r.fresh.test.notRun === "debug mode is off", `the report says why (${JSON.stringify(r && r.fresh && r.fresh.test)})`);
  await close(page);

  // --- debug on: the home page asks, with the session's parameters copied
  //     from the page's own request, then measures how far back searches reach ---
  await b.ev(`chrome.storage.sync.set({ debug: true })`, pop.sessionId);
  await sleep(300);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(8000);
  let sent = server.searches.slice(before);
  console.log("   sent: " + sent.map((x) => `${x.query}|${x.cursor}|${x.sort ? "new" : "sug"}|${x.priceMin}`).join("  "));
  check(sent.length === 6, `debug on: six searches from the home page (${sent.length})`);
  const s = sent[0] || {};
  check(s.query === "dirt bike" && s.cursor === null && s.sort === "CREATION_TIME_DESCEND" && s.hasToken === true,
        `first the first Fresh search, first page, newest first, with the session's token (${JSON.stringify(s)})`);
  check(s.priceMax === 214748364700 && s.priceMin === 0 && JSON.stringify(s.category) === "[]" && String(s.days).split(";").length === 8,
        "without the search page's price cap and category; 8 day numbers");
  check(sent[1] && sent[1].query === "ktm" && sent[1].cursor === null && sent[1].sort === "CREATION_TIME_DESCEND", "then a narrow word, newest first");
  check(sent.slice(2, 5).every((x) => x.query === "dirt bike" && x.priceMin === 400000 && x.sort) &&
        sent.slice(2, 5).map((x) => x.cursor).join(" ") === " p1 p2", "then a price band of the first search, three pages");
  check(sent[5] && sent[5].query === "dirt bike" && sent[5].sort === null && sent[5].priceMin === 0, "then the first search in Facebook's Suggested order");
  r = await report("page=fresh-home");
  let f = (r && r.fresh) || {};
  console.log("   fresh: " + JSON.stringify(f).slice(0, 1500));
  check(f.recipe && f.recipe.ageMinutes >= 0 && f.recipe.query === "CometMarketplaceSearchContentPaginationQuery", "the report names the recipe and its age");
  const t0 = (f.test && f.test.tried && f.test.tried[0]) || {};
  check(f.test && f.test.tried.length === 1 && t0.way === "B" && t0.status === 200 && t0.listings === 24, `way B answered with 24 listings (${JSON.stringify(t0)})`);
  check(f.test && f.test.query === "dirt bike" && f.test.listings === 24 && f.test.error === null && f.test.newestFirst === "23/23" &&
        Array.isArray(f.test.ages) && f.test.ages[0] < f.test.ages[1], `…newest first (${f.test && f.test.newestFirst}, ages ${f.test && f.test.ages})`);
  check(f.way === "B" && (await local("freshWay")) === "B", "way B is remembered");
  const reach = (f.test && f.test.reach) || [];
  const [narrow, band, suggested] = reach;
  check(reach.length === 3 && narrow.what === "narrow word" && narrow.query === "ktm" && narrow.stopped === "reached" &&
        narrow.pages.length === 1 && narrow.ages[1] > 48, `the narrow word reaches past two days on its first page (${JSON.stringify(narrow)})`);
  check(band && band.what === "price band" && band.pages.length === 3 && band.kept === 60 && band.stopped === "padding" &&
        band.ages[1] > 30 && band.prices[0] >= 4000, `the price band: 60 listings, then Facebook's padding (${JSON.stringify(band)})`);
  check(suggested && suggested.what === "suggested" && suggested.kept === 15 && suggested.pages.length === 1,
        `Suggested: its 15 listings (${JSON.stringify(suggested)})`);
  check(r && !JSON.stringify(r).includes("TESTTOKEN") && !JSON.stringify(r).includes("LSDTOKEN"), "no token in the debug report");
  await sleep(3000);
  check(server.searches.length === before + 6, "and not asked again on that page");
  await close(page);

  // --- the page has made no request yet: the parameters come from its modules ---
  await b.ev(`chrome.storage.local.remove("freshWay")`, pop.sessionId);
  page = await b.open(HOME + "&noFeed=1");
  await sleep(11000);
  r = await report("noFeed=1");
  f = (r && r.fresh) || {};
  let tried = (f.test && f.test.tried) || [];
  check(tried.length === 2 && tried[0].way === "B" && !tried[0].listings && tried[0].status === null && tried[0].error &&
        tried[1].way === "A2" && tried[1].listings === 24, `no request to copy from: B gives up, A2 answers (${JSON.stringify(tried.map((t) => [t.way, t.listings, t.error]))})`);
  check(f.test && f.test.error === null, `an answer carries no earlier way's error (${f.test && f.test.error})`);
  check((await local("freshWay")) === "A2", "way A2 is remembered");
  await close(page);

  // --- neither: nothing is sent, and the recipe is kept (Facebook never refused it) ---
  await b.ev(`chrome.storage.local.remove("freshWay")`, pop.sessionId);
  before = server.searches.length;
  page = await b.open(HOME + "&noFeed=1&noRequire=1");
  await sleep(10000);
  r = await report("noFeed=1");
  tried = (r && r.fresh && r.fresh.test && r.fresh.test.tried) || [];
  check(tried.map((t) => t.way).join(" ") === "B A2 A C" && tried.every((t) => t.status === null && !t.listings) && server.searches.length === before,
        `no parameters anywhere: four ways, nothing sent (${JSON.stringify(tried.map((t) => [t.way, t.status, t.error]))})`);
  check((await local("freshRecipe")) !== null, "the recipe is kept");
  await close(page);

  // --- leaving the home page while the test waits: nothing is sent from the other page ---
  before = server.searches.length;
  page = await b.open(HOME + "&noFeed=1&noRequire=1");
  await sleep(3500);                                        // the test is waiting for a request of the page's to copy
  await b.ev(`history.pushState({}, "", "/marketplace/category/fresh-search?query=land+cruiser"); document.body.append(document.createElement("p"));
    const x = new XMLHttpRequest(); x.open("POST", "/api/graphql/");
    x.send(new URLSearchParams({ fb_dtsg: "TESTTOKEN", lsd: "LSDTOKEN", fb_api_req_friendly_name: "SomethingElse", doc_id: "5", mock_response: "{}" }).toString()); 1`, page.sessionId);
  await sleep(4000);
  check(server.searches.length === before, `left for a search page: no search sent from there (${server.searches.length - before})`);
  r = await report("land+cruiser");
  tried = (r && r.fresh && r.fresh.test && r.fresh.test.tried) || [];
  check(tried.length === 1 && tried[0].way === "B" && tried[0].error === "left the page", `…and the report says so (${JSON.stringify(tried)})`);
  check((await local("freshRecipe")) !== null, "the recipe is kept");
  await close(page);

  // --- reaching the home page from a search without a reload (how the owner gets there) ---
  before = server.searches.length;
  page = await b.open(server.url("fresh-search") + "?query=mountain+bike");
  await sleep(1500);
  const own = server.searches.length;                       // the search page's own request
  await b.ev(`history.pushState({}, "", "/marketplace?page=fresh-home"); document.body.append(document.createElement("p")); 1`, page.sessionId);
  await sleep(7000);
  sent = server.searches.slice(own);
  check(own === before + 1 && sent.length === 6 && sent[0].query === "dirt bike",
        `after moving to the home page without a reload: the same six searches (${sent.length})`);
  r = await report("page=fresh-home");
  check(r && r.fresh && r.fresh.test && r.fresh.test.listings === 24, "…answered, in the report");
  await close(page);

  // --- a recipe Facebook no longer accepts: every way fails, the recipe is forgotten ---
  await b.ev(`chrome.storage.local.remove("freshWay")`, pop.sessionId);
  await b.ev(`chrome.storage.local.get("freshRecipe").then((o) => chrome.storage.local.set({ freshRecipe: { ...o.freshRecipe, doc_id: "000" } }))`, pop.sessionId);
  await sleep(300);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(6000);
  r = await report("page=fresh-home");
  f = (r && r.fresh) || {};
  const all = (f.test && f.test.tried) || [];
  check(all.length === 4 && all.map((t) => t.way).join(" ") === "B A2 A C" && all.every((t) => !t.listings && t.status === 200),
        `a refused recipe: all four ways tried, none answers (${JSON.stringify(all.map((t) => [t.way, t.listings, t.error]))})`);
  check(server.searches.length === before + 4, "and nothing more is asked after that");
  check((await local("freshRecipe")) === null && (await local("freshWay")) === null, "the recipe is forgotten");
  await close(page);

  // --- no recipe: nothing asked, and the report says what to do ---
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  r = await report("page=fresh-home");
  check(server.searches.length === before && r && r.fresh && r.fresh.test && /no recipe/.test(r.fresh.test.notRun || ""),
        `no recipe: not run, with the reason (${JSON.stringify(r && r.fresh && r.fresh.test)})`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
