// Asking Facebook a search from the home page, where Facebook never sends
// one: the extension learns the shape of Facebook's search request on a
// search page (the "recipe": query id and variables, no tokens), and My
// picks sends searches of its own with it. The session's parameters come
// from one of Facebook's own requests on the page (way B), else from the
// page's modules (A2, A), and never leave page-hooks.js.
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
  await b.ev(`chrome.storage.sync.set({ mySearches: ["dirt bike", "mountain bike"], hideNoPhoto: false })`, pop.sessionId);
  // each visit asks anew: the last one's answers aren't used again
  // (test/picks-budget.test.mjs has that)
  const openPage = b.open;
  b.open = async (url) => { await b.ev(`chrome.storage.local.remove(["picksRun", "freshSent"])`, pop.sessionId); return openPage(url); };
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
  const cards = (page) => b.ev(`document.querySelectorAll("#mplens-picks .mplens-pick").length`, page.sessionId);
  const note = (page) => b.ev(`(document.querySelector("#mplens-picks .mplens-picks-note") || {}).textContent || ""`, page.sessionId);
  const sentWords = (n) => server.searches.slice(n).map((x) => x.query).join(", ");

  // --- a search page teaches the recipe ---
  let page = await b.open(server.url("fresh-search") + "?query=dirt+bike");
  await sleep(2000);
  const recipe = await local("freshRecipe");
  check(recipe && Object.keys(recipe).sort().join(" ") === "at doc_id fb_api_caller_class fb_api_req_friendly_name server_timestamps url variables",
        `the search page's request is kept as a recipe (${recipe && Object.keys(recipe).sort().join(" ")})`);
  check(recipe && recipe.doc_id === "777" && JSON.parse(recipe.variables).params.bqf.query === "dirt bike", "…with its query id and variables");
  check(recipe && !JSON.stringify(recipe).includes("TESTTOKEN"), "no token in it");
  await close(page);

  // --- Today's picks selected (the default): nothing is asked, debug mode or not ---
  await b.ev(`chrome.storage.sync.set({ debug: true })`, pop.sessionId);
  let before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  check(server.searches.length === before, `Today's picks: the home page sends no search (${server.searches.length - before})`);
  await close(page);

  // --- My picks: the first search finds the way (copied from the page's
  //     own request), then the others are sent ---
  await b.ev(`chrome.storage.local.set({ picksOn: true })`, pop.sessionId);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  let sent = server.searches.slice(before);
  check(sent.length === 2 && sentWords(before) === "dirt bike, mountain bike" && sent.every((x) => x.hasToken === true && x.sort === null && x.cursor === null),
        `My picks: one request a search word, with the session's token (${sentWords(before)})`);
  check((await cards(page)) === 29, `answered: ${await cards(page)} cards`);
  check((await local("freshWay")) === "B", "way B is remembered");
  let r = await report("page=fresh-home");
  check(r && r.fresh && r.fresh.recipe && r.fresh.recipe.ageMinutes >= 0 && r.fresh.recipe.query === "CometMarketplaceSearchContentPaginationQuery" && r.fresh.way === "B",
        `the debug report names the recipe, its age and the way (${JSON.stringify(r && r.fresh)})`);
  check(r && !JSON.stringify(r).includes("TESTTOKEN") && !JSON.stringify(r).includes("LSDTOKEN"), "no token in the debug report");
  await sleep(3000);
  check(server.searches.length === before + 2, "and not asked again on that page");
  await close(page);

  // --- the page has made no request yet: the parameters come from its modules ---
  await b.ev(`chrome.storage.local.remove("freshWay")`, pop.sessionId);
  before = server.searches.length;
  page = await b.open(HOME + "&noFeed=1");
  await sleep(3000);
  check(server.searches.length === before, "no request of the page's to copy from: nothing sent for the first seconds");
  await sleep(6000);
  check(server.searches.length === before + 2 && (await cards(page)) === 29, `then the page's modules give the parameters (${sentWords(before)}; ${await cards(page)} cards)`);
  check((await local("freshWay")) === "A2", "way A2 is remembered");
  await close(page);

  // --- neither: nothing is sent, the page says so, and the recipe is kept (Facebook never refused it) ---
  await b.ev(`chrome.storage.local.remove("freshWay")`, pop.sessionId);
  before = server.searches.length;
  page = await b.open(HOME + "&noFeed=1&noRequire=1");
  await sleep(9000);
  check(server.searches.length === before && (await cards(page)) === 0 && /couldn't get listings/.test(await note(page)),
        `no parameters anywhere: nothing sent, and the page says it couldn't (${await note(page)})`);
  check((await local("freshRecipe")) !== null, "the recipe is kept");
  await close(page);

  // --- leaving the home page while a search waits: nothing is sent from the other page ---
  before = server.searches.length;
  page = await b.open(HOME + "&noFeed=1&noRequire=1");
  await sleep(2500);                                        // the first search is waiting for a request of the page's to copy
  await b.ev(`history.pushState({}, "", "/marketplace/category/fresh-search?query=land+cruiser"); document.body.append(document.createElement("p"));
    const x = new XMLHttpRequest(); x.open("POST", "/api/graphql/");
    x.send(new URLSearchParams({ fb_dtsg: "TESTTOKEN", lsd: "LSDTOKEN", fb_api_req_friendly_name: "SomethingElse", doc_id: "5", mock_response: "{}" }).toString()); 1`, page.sessionId);
  await sleep(5000);
  check(server.searches.length === before, `left for a search page: no search sent from there (${server.searches.length - before})`);
  check((await b.ev(`!document.getElementById("mplens-picks")`, page.sessionId)) === true, "…and nothing of My picks is on that page");
  check((await local("freshRecipe")) !== null, "the recipe is kept");
  await close(page);

  // --- reaching the home page from a search without a reload (how the owner gets there) ---
  before = server.searches.length;
  page = await b.open(server.url("fresh-search") + "?query=mountain+bike");
  await sleep(1500);
  const own = server.searches.length;                       // the search page's own request
  await b.ev(`history.pushState({}, "", "/marketplace?page=fresh-home"); document.body.append(document.createElement("p")); 1`, page.sessionId);
  await sleep(4000);
  check(own === before + 1 && sentWords(own) === "dirt bike, mountain bike",
        `after moving to the home page without a reload: My picks asks its searches (${sentWords(own)})`);
  await close(page);

  // --- a recipe Facebook no longer accepts: the first search tries every way, the others aren't sent ---
  await b.ev(`chrome.storage.local.remove("freshWay")`, pop.sessionId);
  await b.ev(`chrome.storage.local.get("freshRecipe").then((o) => chrome.storage.local.set({ freshRecipe: { ...o.freshRecipe, doc_id: "000" } }))`, pop.sessionId);
  await sleep(300);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(6000);
  check(server.searches.length === before + 4 && sentWords(before) === "dirt bike, dirt bike, dirt bike, dirt bike",
        `a refused recipe: the first search tries all four ways, the other search isn't sent (${sentWords(before)})`);
  check((await cards(page)) === 0 && /couldn't get listings/.test(await note(page)), `the page says it couldn't (${await note(page)})`);
  check((await local("freshRecipe")) === null && (await local("freshWay")) === null, "the recipe is forgotten");
  await close(page);

  // --- Facebook refuses with a way that has worked: the recipe is forgotten
  //     and the way kept (the other ways aren't what to send to a Facebook
  //     that is refusing); refused again with a new recipe, the way goes ---
  page = await b.open(server.url("fresh-search") + "?query=dirt+bike");
  await sleep(1500);
  await close(page);
  await b.ev(`chrome.storage.local.set({ freshWay: "A" })`, pop.sessionId);
  await b.ev(`chrome.storage.sync.set({ mySearches: ["broken bike"] })`, pop.sessionId);
  await sleep(300);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  check(server.searches.length === before + 1 && (await local("freshWay")) === "A" && (await local("freshRecipe")) === null,
        `the remembered way got an error: one request, the recipe forgotten, the way kept (${server.searches.length - before})`);
  await close(page);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(3000);
  check(server.searches.length === before && /needs to see one Facebook search first/.test(await note(page)), "the next visit sends nothing, and says a search is needed");
  await close(page);
  page = await b.open(server.url("fresh-search") + "?query=dirt+bike");
  await sleep(1500);
  await close(page);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  check(server.searches.length === before + 1 && (await local("freshWay")) === null && (await local("freshRecipe")) !== null,
        `refused again with a new recipe: one request, now the way is forgotten, the recipe kept (${server.searches.length - before})`);
  await close(page);
  // a way that works again clears the doubt
  await b.ev(`chrome.storage.local.set({ freshWay: "B", freshDoubt: true })`, pop.sessionId);
  await b.ev(`chrome.storage.sync.set({ mySearches: ["dirt bike"] })`, pop.sessionId);
  await sleep(300);
  page = await b.open(HOME);
  await sleep(4000);
  check((await cards(page)) === 15 && (await local("freshDoubt")) === null, "answered again: the earlier refusal is forgotten");
  await close(page);

  // --- no recipe: nothing asked, and the page says what to do ---
  await b.ev(`chrome.storage.local.remove(["freshRecipe", "freshWay"])`, pop.sessionId);
  await b.ev(`chrome.storage.sync.set({ mySearches: ["dirt bike"] })`, pop.sessionId);
  await sleep(300);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(3000);
  check(server.searches.length === before && /needs to see one Facebook search first/.test(await note(page)), `no recipe: nothing sent, with what to do (${await note(page)})`);
} catch (e) {
  console.error("FAILED:", e.stack || e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
