// My picks: on Marketplace's home page, a switch "My picks | Today's picks".
// My picks sends one search per search word ("My searches"), all at once,
// in Facebook's own "Suggested" order, and draws the pooled results in its
// own grid, newest first, with every filter applied before a card is drawn.
// Facebook's grid is hidden meanwhile and stops loading.
//   node test/picks.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";
import { FIXTURES } from "./fresh-fixtures.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const HOME = "https://www.facebook.com/marketplace?page=fresh-home";
// what a "Suggested" search gives for these words, pooled: newest first, each listing once
const pooled = (...terms) => {
  const seen = new Set(), out = [];
  for (const t of terms) for (const f of FIXTURES[t].slice(0, 15)) if (!seen.has(f.id)) { seen.add(f.id); out.push(f); }
  return out.sort((x, y) => x.ageS - y.ageS).map((f) => f.id);
};
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  const store = (area, o) => b.ev(`chrome.storage.${area}.set(${JSON.stringify(o)})`, pop.sessionId);
  const local = (key) => b.ev(`chrome.storage.local.get(${JSON.stringify(key)}).then((o) => o[${JSON.stringify(key)}] ?? null)`, pop.sessionId);
  const close = (page) => b.send("Target.closeTarget", { targetId: page.targetId });
  const ids = (page) => b.ev(`[...document.querySelectorAll("#mplens-picks .mplens-pick")].map((c) => c.dataset.id)`, page.sessionId);
  const text = (page, sel) => b.ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent ?? null`, page.sessionId);
  const tab = (page, name) => b.ev(`[...document.querySelectorAll("#mplens-picks [role=tab]")].find((t) => t.textContent === ${JSON.stringify(name)}).click()`, page.sessionId);
  const selected = (page) => text(page, "#mplens-picks [role=tab][aria-selected=true]");
  const fbShown = (page) => b.ev(`!!document.querySelector('a[href*="/marketplace/item/8001"]') && document.querySelector('a[href*="/marketplace/item/8001"]').checkVisibility()`, page.sessionId);
  const sentSince = (n) => server.searches.slice(n).map((x) => x.query).sort().join(", ");

  // the recipe: one search on a search page
  let page = await b.open(server.url("fresh-search") + "?query=dirt+bike");
  await sleep(2000);
  check((await local("freshRecipe")) !== null, "a search page taught the recipe");
  await close(page);

  // --- the first time: the switch is there, on Today's picks; nothing is asked ---
  let before = server.searches.length;
  page = await b.open(HOME + "&loader=1");
  await sleep(3000);
  check((await selected(page)) === "Today's picks", `the switch is there, on Today's picks (${await selected(page)})`);
  check(await fbShown(page), "Facebook's listings are shown");
  check(server.searches.length === before && (await ids(page)).length === 0, `no search is sent (${server.searches.length - before})`);

  // --- My picks: one search a word, pooled, newest first ---
  await tab(page, "My picks");
  await sleep(4000);
  let got = await ids(page);
  let want = pooled("dirt bike", "mountain bike");
  check(got.join(" ") === want.join(" "), `My picks: both searches' listings, newest first, each once (${got.length} of ${want.length}: ${got.slice(0, 6).join(" ")}…)`);
  let sent = server.searches.slice(before);
  check(sent.length === 2 && sentSince(before) === "dirt bike, mountain bike" && sent.every((x) => x.sort === null && x.cursor === null && x.hasToken),
        `one request a search word, in Facebook's Suggested order, first page (${JSON.stringify(sent.map((x) => [x.query, x.sort, x.cursor]))})`);
  check(sent.every((x) => x.priceMax === 214748364700 && x.priceMin === 0 && JSON.stringify(x.category) === "[]" && String(x.days).split(";").length === 8),
        "without the taught search's price cap and category; 8 day numbers");
  check((await selected(page)) === "My picks" && !(await fbShown(page)) &&
        (await b.ev(`getComputedStyle(document.querySelector(".mplens-row")).display`, page.sessionId)) === "none", "Facebook's grid is hidden");
  const card = await b.ev(`(() => { const c = document.querySelector('#mplens-picks .mplens-pick[data-id="1001"]');
    return { role: c.getAttribute("role"), tag: c.tagName, title: c.querySelector(".mplens-pick-title").textContent, price: c.querySelector(".mplens-pick-price").textContent,
             place: c.querySelector(".mplens-pick-place").textContent, img: (c.querySelector("img") || {}).src, age: (c.querySelector(".mplens-age") || {}).textContent,
             links: document.querySelectorAll('#mplens-picks a[href*="/marketplace/item/"]').length }; })()`, page.sessionId);
  check(card.role === "link" && card.tag === "DIV" && card.title === "Dirt bike 1" && card.price === "$1,010" && card.place === "Denver, CO" &&
        /fbcdn\.net\/photos\/1001\.jpg$/.test(card.img || "") && card.age === "10m" && card.links === 0,
        `a card: title, price, place, photo, age; not a listing link of Facebook's (${JSON.stringify(card)})`);
  const status = await text(page, "#mplens-picks .mplens-picks-status");
  check(/^29 listings/.test(status || ""), `the status line counts them (${status})`);
  // at the bottom of My picks, where Facebook's load marker would come into range
  const loads = await b.ev(`window.feedLoads`, page.sessionId);
  await b.ev(`scrollTo(0, document.documentElement.scrollHeight); 1`, page.sessionId);
  await sleep(3000);
  const loadsLater = await b.ev(`window.feedLoads`, page.sessionId);
  check(loads === loadsLater, `scrolled to the end: Facebook's feed doesn't load more (${loads} → ${loadsLater} requests)`);
  await b.ev(`scrollTo(0, 0); 1`, page.sessionId);
  await sleep(300);
  check(server.searches.length === before + 2, "and no more searches are sent");

  // --- a click opens the listing in a new tab ---
  const at = await b.ev(`(() => { const r = document.querySelector('#mplens-picks .mplens-pick[data-id="2001"] .mplens-pick-title').getBoundingClientRect();
    return { x: Math.round(r.x + 10), y: Math.round(r.y + r.height / 2) }; })()`, page.sessionId);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await b.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 }, page.sessionId);
  }
  await sleep(1000);
  const targets = (await b.send("Target.getTargets")).targetInfos.filter((t) => t.type === "page").map((t) => t.url);
  check(targets.some((u) => u.endsWith("/marketplace/item/2001/")) && (await b.ev(`location.href`, page.sessionId)).includes("page=fresh-home"),
        `a click opens the listing in a new tab; this page stays (${targets.filter((u) => u.includes("/item/")).join(" ")})`);

  // --- leaving for another Marketplace page without a reload, and coming back ---
  before = server.searches.length;
  await b.ev(`history.pushState({}, "", "/marketplace/category/dates"); document.body.append(document.createElement("p")); 1`, page.sessionId);
  await sleep(800);
  check((await b.ev(`!document.getElementById("mplens-picks") && !document.documentElement.classList.contains("mplens-picks-on") &&
    getComputedStyle(document.querySelector(".mplens-row")).display !== "none"`, page.sessionId)) === true, "on another Marketplace page: nothing of My picks, Facebook's grid is back");
  await b.ev(`history.pushState({}, "", "/marketplace?page=fresh-home&loader=1"); document.body.append(document.createElement("p")); 1`, page.sessionId);
  await sleep(800);
  got = await ids(page);
  check(got.join(" ") === want.join(" ") && server.searches.length === before, `back on the home page: the same cards, nothing asked again (${got.length}, ${server.searches.length - before} searches)`);

  // --- switched off with the pill, and on again ---
  await store("sync", { enabled: false });
  await sleep(800);
  check((await b.ev(`!document.getElementById("mplens-picks")`, page.sessionId)) && (await fbShown(page)), "extension switched off: My picks is gone, Facebook's grid is back");
  await store("sync", { enabled: true });
  await sleep(1500);
  check((await ids(page)).length === want.length && !(await fbShown(page)), "switched on again: My picks is back");
  await close(page);

  // --- the choice is remembered ---
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  check((await selected(page)) === "My picks" && (await ids(page)).length === want.length && server.searches.length === before + 2,
        `the next visit opens My picks by itself (${(await ids(page)).length} cards)`);
  await tab(page, "Today's picks");
  await sleep(500);
  check((await fbShown(page)) && (await b.ev(`!!document.getElementById("mplens-picks") &&
    [...document.querySelectorAll("#mplens-picks .mplens-pick")].every((c) => !c.checkVisibility())`, page.sessionId)),
        "Today's picks: Facebook's grid again, My picks' cards aren't drawn, the switch stays");
  await close(page);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(3000);
  check((await selected(page)) === "Today's picks" && server.searches.length === before, "and that is remembered too: nothing asked");
  await close(page);
  await store("local", { picksOn: true });

  // --- a slow search doesn't hold the others; drawn cards never move ---
  await store("sync", { mySearches: ["dirt bike", "slow bike"] });
  page = await b.open(HOME);
  await sleep(600);
  await b.ev(`window.__moved = []; window.__at = new Map();
    new MutationObserver(() => {
      const now = new Set();
      for (const c of document.querySelectorAll("#mplens-picks .mplens-pick")) {
        const r = c.getBoundingClientRect(), p = Math.round(r.x) + "," + Math.round(r.y + scrollY);
        now.add(c.dataset.id);
        if (!window.__at.has(c.dataset.id)) window.__at.set(c.dataset.id, p);
        else if (window.__at.get(c.dataset.id) !== p) window.__moved.push(c.dataset.id + " moved");
      }
      for (const id of window.__at.keys()) if (!now.has(id)) window.__moved.push(id + " gone");
    }).observe(document.documentElement, { childList: true, subtree: true }); 1`, page.sessionId);
  await sleep(2400);
  check((await ids(page)).length === 0 && (await b.ev(`document.querySelectorAll("#mplens-picks .mplens-pick-wait").length`, page.sessionId)) > 0,
        "one search still out after 3 s: nothing drawn yet, placeholders shown");
  await sleep(2200);
  got = await ids(page);
  check(got.join(" ") === pooled("dirt bike").join(" "), `after 4 s the answered search's listings are drawn (${got.length})`);
  await sleep(3500);
  got = await ids(page);
  check(got.join(" ") === [...pooled("dirt bike"), ...pooled("slow bike")].join(" "), `the slow search's listings come after them, though some are newer (${got.slice(-6).join(" ")})`);
  const moved = await b.ev(`window.__moved`, page.sessionId);
  check(moved.length === 0, `no drawn card moved or disappeared (${moved.slice(0, 4).join("; ")})`);
  check((await b.ev(`document.querySelectorAll("#mplens-picks .mplens-pick-wait").length`, page.sessionId)) === 0, "no placeholders once every search has answered");
  await close(page);

  // --- odd listings ---
  await store("sync", { mySearches: ["odd bike"], hideUnknownLocation: false });
  page = await b.open(HOME);
  await sleep(4000);
  got = await ids(page);
  const odd = await b.ev(`(() => { const c = (id) => document.querySelector('#mplens-picks .mplens-pick[data-id="' + id + '"]');
    return { bare: c("7002") && { title: c("7002").querySelector(".mplens-pick-title").textContent, img: !!c("7002").querySelector("img"), price: c("7002").querySelector(".mplens-pick-price").textContent },
             pwned: typeof window.pwned, markup: c("7003") && c("7003").querySelector(".mplens-pick-title").textContent, imgs: c("7003") && c("7003").querySelectorAll("img").length,
             elsewhere: c("7004") && !!c("7004").querySelector("img"), pending: c("7006") && (c("7006").querySelector(".mplens-pick-tag") || {}).textContent,
             noDate: c("7010") && !!c("7010").querySelector(".mplens-age") }; })()`, page.sessionId);
  check(odd.bare && odd.bare.title === "No photo, price or place" && odd.bare.img === false && odd.bare.price === "", `a listing with no photo, price or place still has a card (${JSON.stringify(odd.bare)})`);
  check(odd.pwned === "undefined" && odd.markup === '<img src=x onerror="window.pwned=1">' && odd.imgs === 1, "a title with markup in it is shown as text");
  check(odd.elsewhere === false, "a photo that isn't on Facebook's photo host isn't loaded");
  check(!got.includes("7005"), "a sold listing isn't drawn");
  check(odd.pending === "Pending", "a pending one is marked");
  check(!got.includes("7007"), "one that only ships isn't drawn (Hide \"Ships to you\" is on)");
  check(got.includes("7008") && !got.includes("7009"), "of two with the same title, price and place, the first is drawn");
  check(got[got.length - 1] === "7010" && odd.noDate === false, `a listing without a date comes last, with no age (${got.join(" ")})`);
  await close(page);

  // --- the other filters apply before a card is drawn ---
  await store("sync", { mySearches: ["far bike"], hideUnknownLocation: true, priceMax: 1000, keywordsExclude: ["parts"], locationBlock: ["salt lake"] });
  page = await b.open(HOME);
  await sleep(4000);
  got = await ids(page);
  check(got.join(" ") === "7101 7105", `price, keyword and location filters apply (${got.join(" ")})`);
  await close(page);
  await store("sync", { recency: 1 });
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  got = await ids(page);
  check(got.join(" ") === "7101" && String((server.searches[before] || {}).days).split(";").length === 2,
        `"Listed within 24 hours": the older listing is left out, and the search asks for 2 days (${got.join(" ")}; ${(server.searches[before] || {}).days})`);
  await close(page);
  await store("sync", { recency: 0, priceMax: null, keywordsExclude: [], locationBlock: [] });

  // --- one search fails: the others' listings are drawn, and the page says which ---
  await store("sync", { mySearches: ["dirt bike", "broken bike"] });
  page = await b.open(HOME);
  await sleep(4000);
  got = await ids(page);
  const failed = await text(page, "#mplens-picks .mplens-picks-status");
  check(got.length === 15 && /broken bike/.test(failed || ""), `a failed search: the other's 15 listings, and the status names it (${got.length}; ${failed})`);
  check((await local("freshRecipe")) !== null && (await local("freshWay")) === "B", "the recipe and the way are kept");
  await close(page);

  // --- a search with no results ---
  await store("sync", { mySearches: ["nothing"] });
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(4000);
  let note = await b.ev(`(() => { const n = document.querySelector("#mplens-picks .mplens-picks-note");
    return n && { text: n.textContent, links: [...n.querySelectorAll("a")].map((a) => a.getAttribute("href")) }; })()`, page.sessionId);
  check((await ids(page)).length === 0 && note && /no listings/i.test(note.text) && note.links.join(" ") === "/marketplace/search?query=nothing",
        `nothing found: the page says so, with a link to Facebook's search (${JSON.stringify(note)})`);
  check(server.searches.length === before + 1 && (await local("freshRecipe")) !== null, "asked once; the recipe is kept");
  await close(page);

  // --- the image filter on: a card is drawn only once its photo has been
  //     checked; if the filter isn't working (here: no model), the listings
  //     are shown unchecked after ten seconds, and the page says so ---
  await store("sync", { mySearches: ["dirt bike"], imageFilter: true });
  page = await b.open(HOME);
  await sleep(8000);
  check((await ids(page)).length === 0 && (await b.ev(`document.querySelectorAll("#mplens-picks .mplens-pick-wait").length`, page.sessionId)) > 0,
        `image filter on, not answering: no card for the first 8 s, placeholders instead (${(await ids(page)).length} cards)`);
  await sleep(7000);
  const unchecked = await text(page, "#mplens-picks .mplens-picks-status");
  check((await ids(page)).length === 15 && /weren't checked/.test(unchecked || ""), `then the listings are shown, and the page says they weren't checked (${(await ids(page)).length}; ${unchecked})`);
  await close(page);
  await store("sync", { imageFilter: false });
  page = await b.open(HOME);
  await sleep(4000);
  check((await ids(page)).length === 15 && !/weren't checked/.test((await text(page, "#mplens-picks .mplens-picks-status")) || ""), "image filter off: the cards at once, no notice");
  await close(page);

  // --- no search words ---
  await store("sync", { mySearches: [] });
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(3000);
  note = await text(page, "#mplens-picks .mplens-picks-note");
  check(/Add search words/.test(note || "") && server.searches.length === before, `no search words: says so, sends nothing (${note})`);
  await close(page);

  // --- no recipe ---
  await store("sync", { mySearches: ["dirt bike", "mountain bike"] });
  await b.ev(`chrome.storage.local.remove(["freshRecipe", "freshWay"])`, pop.sessionId);
  before = server.searches.length;
  page = await b.open(HOME);
  await sleep(3000);
  note = await b.ev(`(() => { const n = document.querySelector("#mplens-picks .mplens-picks-note");
    return n && { text: n.textContent, links: [...n.querySelectorAll("a")].map((a) => a.getAttribute("href")) }; })()`, page.sessionId);
  check(note && /needs to see one Facebook search first/.test(note.text) && note.links.join(" ") === "/marketplace/search?query=dirt%20bike /marketplace/search?query=mountain%20bike" &&
        server.searches.length === before, `no recipe yet: says what to do, with a link a search word; nothing sent (${JSON.stringify(note)})`);
  await close(page);
} catch (e) {
  console.error("FAILED:", e.stack || e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
