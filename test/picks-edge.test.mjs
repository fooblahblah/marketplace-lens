// My picks, the harder cases (found by the review of the first build):
// Facebook's feed drawn late as one container; leaving the home page while
// searches or photo checks are out; photo checks sent in batches; many
// search words; a page slow to make its first request; a tab in the
// background; settings changed on another page.
//   node test/picks-edge.test.mjs [extension dir]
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
// a stand-in for the image filter, in the content scripts' world: answers
// in 200 ms; with interests asked, listings with an odd id match them
const FAKE = `(() => {
  if (globalThis.__img) return "already";
  const real = chrome.runtime.sendMessage.bind(chrome.runtime);
  globalThis.__img = { calls: [] };
  chrome.runtime.sendMessage = (msg, cb) => {
    if (msg && msg.type === "imageScore") {
      __img.calls.push({ n: msg.items.length, ids: msg.items.map((i) => i.id), path: location.pathname });
      setTimeout(() => cb({ results: msg.items.map((it) => ({ id: it.id, blockShare: 0,
        interestShare: msg.interests && msg.interests.length ? (Number(it.id) % 2 ? 0.9 : 0.1) : undefined })) }), 200);
      return;
    }
    if (msg && msg.type === "imageHealth") { cb && cb({ state: "ready" }); return; }
    if (msg && msg.type === "imageLearned") { cb && setTimeout(() => cb({ learned: [] }), 5); return; }
    if (msg && /^imageExample/.test(msg.type)) { cb && setTimeout(() => cb({}), 5); return; }
    return real(msg, cb);
  };
  return "installed";
})()`;
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  await b.ev(`chrome.storage.sync.set({ mySearches: ["dirt bike", "mountain bike"], hideNoPhoto: false })`, pop.sessionId);
  // each visit asks anew: the last one's answers aren't used again, and the
  // hour's searches don't run out (test/picks-budget.test.mjs has those)
  const openPage = b.open;
  const anew = () => b.ev(`chrome.storage.local.remove(["picksRun", "freshSent"])`, pop.sessionId);
  b.open = async (url) => { if (/page=fresh-home/.test(url)) await anew(); return openPage(url); };
  await sleep(500);
  const store = (area, o) => b.ev(`chrome.storage.${area}.set(${JSON.stringify(o)})`, pop.sessionId);
  const local = (key) => b.ev(`chrome.storage.local.get(${JSON.stringify(key)}).then((o) => o[${JSON.stringify(key)}] ?? null)`, pop.sessionId);
  const close = (page) => b.send("Target.closeTarget", { targetId: page.targetId });
  const ids = (page) => b.ev(`[...document.querySelectorAll("#mplens-picks .mplens-pick")].map((c) => c.dataset.id)`, page.sessionId);
  const waits = (page) => b.ev(`document.querySelectorAll("#mplens-picks .mplens-pick-wait").length`, page.sessionId);
  const text = (page, sel) => b.ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent ?? null`, page.sessionId);
  const sentSince = (n) => server.searches.slice(n).map((x) => x.query).join(", ");
  const go = (page, path) => b.ev(`history.pushState({}, "", ${JSON.stringify(path)}); document.body.append(document.createElement("p")); 1`, page.sessionId);
  const teach = async () => { const p = await b.open(server.url("fresh-search") + "?query=dirt+bike"); await sleep(1500); await close(p); };

  await teach();
  await store("local", { picksOn: true, freshWay: "B" });

  // --- Facebook draws its feed after the page has loaded, as one container ---
  let before = server.searches.length;
  let page = await b.open(HOME + "&oneRow=1500");
  await sleep(5000);
  let got = await ids(page);
  check(got.length === 29 && (await b.ev(`!!document.getElementById("mplens-picks")`, page.sessionId)),
        `feed drawn late as one row, My picks selected: the switch and the cards are there (${got.length} cards, ${server.searches.length - before} searches)`);
  // back by Facebook's own navigation, the feed drawn anew as one row
  await go(page, "/marketplace/category/dates");
  await b.ev(`document.getElementById("feed").replaceChildren(); 1`, page.sessionId);
  await sleep(600);
  await b.ev(`history.pushState({}, "", "/marketplace?page=fresh-home"); row([9001, 9002, 9003, 9004, 9005]); 1`, page.sessionId);
  await sleep(1500);
  check((await ids(page)).length === 29 && (await b.ev(`document.querySelector("#mplens-picks .mplens-pick").checkVisibility()`, page.sessionId)),
        `back on the home page with the feed redrawn as one row: My picks is there (${(await ids(page)).length} cards)`);
  await close(page);
  await store("local", { picksOn: false });
  page = await b.open(HOME + "&oneRow=1500");
  await sleep(4000);
  check((await text(page, "#mplens-launcher [data-picks][aria-selected=true]")) === "Today's", "the same page with Today's picks selected: the switch is there");
  await close(page);

  // --- photo checks go out together, not one listing at a time ---
  await store("sync", { imageLearn: false });
  page = await b.open(HOME);
  await sleep(2000);
  await b.evExt(FAKE, page);
  await store("sync", { imageFilter: true });
  await sleep(1500);
  await b.evExt(`__img.calls.length = 0; 1`, page);
  await b.ev(`document.querySelector('#mplens-launcher [data-picks="mine"]').click()`, page.sessionId);
  await sleep(2500);
  let calls = await b.evExt(`__img.calls.map((c) => c.n)`, page);
  check((await ids(page)).length === 29 && (await waits(page)) === 0 && calls.length <= 6 && Math.max(...calls) === 8,
        `29 listings' photos are checked in a few messages, all drawn within 2.5 s (${(await ids(page)).length} cards; photos a message: ${calls.join(" ")})`);
  await close(page);

  // --- leaving the home page while photos are being checked: nothing is
  //     judged by the other page's rules, and nothing waits for good ---
  await store("sync", { imageInterestsOn: true });
  await store("local", { picksOn: false });
  page = await b.open(HOME);
  await sleep(2000);
  await b.evExt(FAKE, page);
  await b.ev(`document.querySelector('#mplens-launcher [data-picks="mine"]').click()`, page.sessionId);
  await sleep(120);                                         // answers in, photo checks out
  await go(page, "/marketplace/category/fresh-search?query=land+cruiser");
  await sleep(2500);
  // (Facebook's own cards on the mock page are 8001-8013)
  calls = await b.evExt(`__img.calls.filter((c) => c.path !== "/marketplace").flatMap((c) => c.ids).filter((id) => id[0] !== "8")`, page);
  check(calls.length === 0, `on the search page none of My picks' photos are sent for checking (${calls.join(" ")})`);
  await go(page, "/marketplace?page=fresh-home");
  await sleep(4000);
  got = await ids(page);
  check(got.length > 0 && got.every((id) => Number(id) % 2 === 1) && (await waits(page)) === 0,
        `back home: only listings matching the interests are drawn, none still waiting (${got.length} cards, ${got.filter((id) => Number(id) % 2 === 0).length} not matching, ${await waits(page)} placeholders)`);
  // clothing by title, whatever its photo scores (here: every odd id passes)
  const judged = await b.evExt(`["Men's MTB Shorts", "Mountain bike"].map((title, i) => MPLENS_CORE.judge({ id: String(99901 + i * 2), title, price: 45, priceText: "$45", place: "Denver, CO", photo: "https://scontent.xx.fbcdn.net/photos/1.jpg", t: Date.now() / 1000, delivery: ["IN_PERSON"] })).map((j) => j.state + ":" + (j.reason || ""))`, page);
  check(judged[0] === "hide:not-interest" && judged[1].startsWith("pending"), `clothing with only bikes on the list: hidden by its title, a bike goes on to the photo check (${judged.join(" ")})`);
  await close(page);
  await store("sync", { imageInterestsOn: false, imageFilter: false, imageLearn: true });
  await store("local", { picksOn: true });

  // --- leaving while the first search is out: the other words aren't sent from the other page ---
  await b.ev(`chrome.storage.local.remove("freshWay")`, pop.sessionId);
  await store("sync", { mySearches: ["slow bike", "dirt bike", "mountain bike"] });
  page = await b.open(HOME);
  await sleep(3000);
  await go(page, "/marketplace/category/dates");
  const atLeave = server.searches.length;
  await sleep(6000);
  check(server.searches.length === atLeave, `left while the first search was out: nothing sent from the other page (${sentSince(atLeave)})`);
  before = server.searches.length;
  await go(page, "/marketplace?page=fresh-home");
  await sleep(9000);
  check(sentSince(before).split(", ").sort().join(", ") === "dirt bike, mountain bike, slow bike" && (await ids(page)).length > 15,
        `back home: the searches are asked again, since they never all went out (${sentSince(before)}; ${(await ids(page)).length} cards)`);
  await close(page);

  // --- a tab in the background asks nothing until it is looked at ---
  await store("sync", { mySearches: ["dirt bike", "mountain bike"] });
  const front = await b.open("about:blank");
  before = server.searches.length;
  await anew();
  const { targetId } = await b.send("Target.createTarget", { url: HOME, background: true });
  const bg = { targetId, sessionId: (await b.send("Target.attachToTarget", { targetId, flatten: true })).sessionId };
  await sleep(500);
  await b.send("Target.activateTarget", { targetId: front.targetId });
  await sleep(3500);
  const hidden = await b.ev(`document.hidden`, bg.sessionId);
  check(hidden === true && server.searches.length === before, `a tab in the background sends nothing (hidden: ${hidden}; ${server.searches.length - before} searches)`);
  await b.send("Target.activateTarget", { targetId: bg.targetId });
  await sleep(3500);
  check(server.searches.length === before + 2 && (await ids(bg)).length === 29, `looked at: the searches go out once (${server.searches.length - before})`);
  await b.send("Target.activateTarget", { targetId: front.targetId });
  await sleep(800);
  await b.send("Target.activateTarget", { targetId: bg.targetId });
  await sleep(1500);
  check(server.searches.length === before + 2, "hidden and shown again: nothing more");
  await close(bg); await close(front);

  // --- many search words: only the first eight are asked ---
  await store("sync", { mySearches: ["dirt bike", "mountain bike", "emoto", "odd bike", "far bike", "nothing", "w7", "w8", "w9", "w10", "w11", "w12"] });
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  check(server.searches.length === before + 8 && /first 8/.test((await text(page, "#mplens-picks .mplens-picks-status")) || ""),
        `twelve search words: eight requests, and the page says so (${server.searches.length - before}; ${await text(page, "#mplens-picks .mplens-picks-status")})`);
  await close(page);
  await store("sync", { mySearches: ["dirt bike", "mountain bike"] });

  // --- the rest of Facebook's page: the heading and loading tiles of its
  //     feed go with it; the rail and the top bar stay; My picks sits in the
  //     feed's own column ---
  for (const frame of ["1", "plain"]) {
    page = await b.open(HOME + "&frame=" + frame);
    await sleep(4000);
    const look = () => b.ev(`(() => { const q = (s) => document.querySelector(s), vis = (s) => !!q(s) && q(s).checkVisibility(), box = (s) => q(s).getBoundingClientRect();
      return { head: vis("#fbhead"), skel: vis("#skel"), next: vis("#nextskel"), fbskel: vis("#fbskel"), loc: vis("#loc"), rail: vis("#rail"), bar: vis("#bar"), fbCard: vis('a[href*="/marketplace/item/8001"]'),
               left: Math.round(box("#mplens-picks").left), railRight: Math.round(box("#rail").right), bottom: Math.round(box("#mplens-picks").bottom), headTop: Math.round(box("#fbhead").top),
               cards: document.querySelectorAll("#mplens-picks .mplens-pick").length }; })()`, page.sessionId);
    let seen = await look();
    check(seen.cards === 29 && !seen.head && !seen.skel && !seen.next && !seen.fbskel && !seen.fbCard && seen.rail && seen.bar && seen.loc && seen.left >= seen.railRight,
          `page with a rail, a heading and loading tiles (${frame === "1" ? "marked as navigation" : "nothing marked"}): only the feed's column is replaced (${JSON.stringify(seen)})`);
    // the status and Check again sit above the cards, not over them
    const clear = await b.ev(`(() => { const bar = document.querySelector("#mplens-picks .mplens-picks-bar").getBoundingClientRect(), card = document.querySelector("#mplens-picks .mplens-pick").getBoundingClientRect();
      return { barBottom: Math.round(bar.bottom), cardTop: Math.round(card.top) }; })()`, page.sessionId);
    check(clear.barBottom <= clear.cardTop, `at the top of the page the bar is above the first row (${JSON.stringify(clear)})`);
    await b.ev(`document.querySelector('#mplens-launcher [data-picks="fb"]').click()`, page.sessionId);
    await sleep(800);
    seen = await look();
    const picksShown = await b.ev(`document.getElementById("mplens-picks").checkVisibility()`, page.sessionId);
    check(seen.head && seen.skel && seen.next && seen.fbskel && seen.fbCard && seen.rail && !picksShown,
          `…and Today's picks is whole again, nothing of My picks above its heading (${JSON.stringify(seen)})`);
    await b.ev(`document.querySelector('#mplens-launcher [data-picks="mine"]').click()`, page.sessionId);
    await sleep(500);
    await close(page);
  }

  // --- no date limit is sent unless "Listed within" is set ---
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(3000);
  check(server.searches.length === before + 2 && server.searches.slice(before).every((x) => x.days === null && x.sort === null),
        `"Listed within" off: the searches carry no date limit (${JSON.stringify(server.searches.slice(before).map((x) => x.days))})`);
  await close(page);
  await store("sync", { recency: 3 });
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(3000);
  check(server.searches.length === before + 2 && server.searches.slice(before).every((x) => String(x.days).split(";").length === 4),
        `"Listed within" 3 days: that limit goes with them (${JSON.stringify(server.searches.slice(before).map((x) => x.days))})`);
  await close(page);
  // hours: Facebook is asked for whole days, the listings are cut to the hour
  await store("sync", { recency: 4 / 24 });
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(3500);
  const ageOf = (id) => { for (const list of Object.values(FIXTURES)) for (const f of list) if (f.id === id) return f.ageS; };
  got = await ids(page);
  const pillText = await b.ev(`(document.querySelector("#mplens-launcher .mplens-count") || {}).textContent || ""`, page.sessionId);
  check(server.searches.slice(before).every((x) => x.sort === "CREATION_TIME_DESCEND" && x.days === null || String(x.days).split(";").length === 2) && got.length >= 10 && got.every((id) => ageOf(id) < 4 * 3600) && /\b4h\b/.test(pillText),
        `"Listed within" 4 hours: a day asked of Facebook, only listings under 4 hours drawn, the pill says 4h (${got.length} cards, oldest ${Math.max(...got.map(ageOf))} s; ${JSON.stringify(server.searches.slice(before).map((x) => x.days))}; ${pillText})`);
  await close(page);
  await store("sync", { recency: 0 });

  // --- scrolling to the end asks the next page of each search that has one ---
  await store("sync", { mySearches: ["deep bike", "dirt bike"] });
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  const first = await ids(page);
  const endText = () => b.ev(`(document.querySelector("#mplens-picks .mplens-picks-end") || {}).textContent || ""`, page.sessionId);
  check(first.length === 39 && server.searches.length === before + 2, `a search with more pages: its first 24 with the other's 15 (${first.length} cards)`);
  await sleep(2500);
  check(server.searches.length === before + 2, "nothing more is asked while the end is far below");
  // the end of the list always says where things stand
  check(/Scroll for more/.test(await endText()), `more to come: the end says so (${await endText()})`);
  await store("sync", { mySearches: ["deep bike", "dirt bike", "emoto"] });
  await sleep(600);
  check(/searches changed.*Check again/.test(await endText()), `the list changed: the end says what to do (${await endText()})`);
  await store("sync", { mySearches: ["deep bike", "dirt bike"] });
  await sleep(600);
  await b.ev(`(() => { const e = document.querySelector("#mplens-picks .mplens-picks-end"); window.__end = [];
    new MutationObserver(() => window.__end.push(e.dataset.state + ": " + e.textContent)).observe(e, { attributes: true, childList: true, subtree: true, characterData: true }); })()`, page.sessionId);
  await b.ev(`scrollTo(0, document.documentElement.scrollHeight); 1`, page.sessionId);
  await sleep(3000);
  got = await ids(page);
  const sent = server.searches.slice(before + 2);
  check(got.length === 55 && got.slice(0, 39).join() === first.join() && sent.length === 1 && sent[0].query === "deep bike" && sent[0].cursor === "p1",
        `scrolled to the end: one request, for the search with a next page; 16 new cards after the others (${got.length} cards; ${JSON.stringify(sent.map((x) => [x.query, x.cursor]))})`);
  // every search's pages have run out: nothing more, and the page says so
  await b.ev(`scrollTo(0, document.documentElement.scrollHeight); 1`, page.sessionId);
  await sleep(2000);
  check(server.searches.length === before + 3 && /everything/i.test(await endText()), `at the end of every search: nothing more asked, and the page says so (${server.searches.length - before}; ${await endText()})`);
  const said = await b.ev(`({ all: window.__end, now: document.querySelector("#mplens-picks .mplens-picks-end").dataset.state })`, page.sessionId);
  check(said.all.some((t) => /^loading: Loading more/.test(t)) && said.now === "done" && /55 shown/.test(await endText()),
        `it said "loading" meanwhile, and now it's done, with the count (${said.now}; ${said.all.join(" | ").slice(0, 200)})`);
  await close(page);

  // --- an empty page that says there is a next one: the search goes on ---
  await store("sync", { mySearches: ["gappy bike"] });
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(3500);
  for (let i = 0; i < 6; i++) { await b.ev(`scrollTo(0, document.documentElement.scrollHeight); 1`, page.sessionId); await sleep(800); }
  got = await ids(page);
  const cursors = JSON.stringify(server.searches.slice(before).map((x) => x.cursor));
  check(got.length === 25 && cursors === JSON.stringify([null, "p1", "p2"]), `an empty page with a next page: asked on past it (${got.length} cards; ${cursors})`);
  await close(page);
  await store("sync", { mySearches: ["dirt bike", "mountain bike"] });

  // --- a page slow to load makes its first request late: the search waits for it ---
  before = server.searches.length;
  page = await b.open(HOME + "&slowLoad=4000&feedAt=7500");
  await sleep(6500);
  check(server.searches.length === before && (await ids(page)).length === 0, "page still loading, no request of Facebook's yet: nothing sent, nothing given up");
  await sleep(4000);
  check(server.searches.length === before + 2 && (await ids(page)).length === 29, `once the page has made a request the searches go out (${server.searches.length - before}; ${(await ids(page)).length} cards)`);
  await close(page);

  // --- a page that never made a request: coming back to it asks again ---
  before = server.searches.length;
  page = await b.open(HOME + "&noFeed=1");
  await sleep(7000);
  check(server.searches.length === before && /couldn't get listings/.test((await text(page, "#mplens-picks .mplens-picks-note")) || ""), "no request of Facebook's within 5 s of loading: nothing sent, the page says so");
  await b.ev(`(() => { const x = new XMLHttpRequest(); x.open("POST", "/api/graphql/");
    x.send(new URLSearchParams({ fb_dtsg: "TESTTOKEN", lsd: "LSDTOKEN", fb_api_req_friendly_name: "SomethingElse", doc_id: "5", mock_response: "{}" }).toString()); })(); 1`, page.sessionId);
  await go(page, "/marketplace/category/dates");
  await sleep(500);
  await go(page, "/marketplace?page=fresh-home&noFeed=1");
  await sleep(3000);
  check(server.searches.length === before + 2 && (await ids(page)).length === 29 && (await local("freshWay")) === "B",
        `come back to after the page has made one: asked again, answered (${server.searches.length - before}; ${(await ids(page)).length} cards)`);
  await close(page);

  // --- settings changed on another Marketplace page count on return ---
  page = await b.open(HOME);
  await sleep(4000);
  await go(page, "/marketplace/category/dates");
  await sleep(500);
  before = server.searches.length;
  await store("sync", { keywordsExclude: ["mountain"], mySearches: ["dirt bike", "mountain bike", "emoto"] });
  await sleep(800);
  await go(page, "/marketplace?page=fresh-home");
  await sleep(1500);
  got = await ids(page);
  check(got.length === 15 && got.every((id) => id[0] === "1") && /Check again/.test((await text(page, "#mplens-picks .mplens-picks-status")) || "") && server.searches.length === before,
        `a keyword and a search word changed elsewhere: back home the keyword applies and the page says to check again (${got.length} cards; ${await text(page, "#mplens-picks .mplens-picks-status")})`);
  await close(page);
  await store("sync", { keywordsExclude: [], mySearches: ["dirt bike", "mountain bike"] });

  // --- ×, a filter change while the Undo toast is up, Undo: the card is back ---
  page = await b.open(HOME);
  await sleep(4000);
  got = await ids(page);
  await b.ev(`document.querySelector('#mplens-picks .mplens-pick[data-id="${got[2]}"] .mplens-pick-x').click()`, page.sessionId);
  await sleep(300);
  await store("sync", { priceMax: 50000 });
  await sleep(700);
  await b.ev(`document.querySelector("#mplens-toast button").click()`, page.sessionId);
  await sleep(800);
  check((await ids(page)).includes(got[2]) && (await ids(page)).length === got.length, `×, then a filter changed, then Undo: the card is back (${(await ids(page)).length} of ${got.length})`);
  await store("sync", { priceMax: null });
  await sleep(500);

  // --- Check again with a slow search: the status doesn't say "0 listings" over the old cards ---
  await store("sync", { mySearches: ["slow bike"] });
  await sleep(500);
  await b.ev(`document.querySelector("#mplens-picks .mplens-picks-again").click()`, page.sessionId);
  await sleep(1500);
  const during = await text(page, "#mplens-picks .mplens-picks-status");
  check((await ids(page)).length === got.length && /^Checking again/.test(during || ""), `while Check again waits, the old cards stay and the status says so (${(await ids(page)).length} cards; ${during})`);
  await close(page);
} catch (e) {
  console.error("FAILED:", e.stack || e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
