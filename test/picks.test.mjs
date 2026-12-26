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
const b = await launch({ extension: ext, args: server.chromeArgsNoNet });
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
  const text = (page, sel) => b.ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent ?? null`, page.sessionId);
  // the switch is in the pill: "My picks" | "Today's"
  const tab = (page, name) => b.ev(`document.querySelector('#mplens-launcher [data-picks="${name === "My picks" ? "mine" : "fb"}"]').click()`, page.sessionId);
  const selected = async (page) => { const t = await text(page, "#mplens-launcher .mplens-picks-pill:not([hidden]) [aria-selected=true]"); return t === "Today's" ? "Today's picks" : t; };
  const fbShown = (page) => b.ev(`!!document.querySelector('a[href*="/marketplace/item/8001"]') && document.querySelector('a[href*="/marketplace/item/8001"]').checkVisibility()`, page.sessionId);
  const sentSince = (n) => server.searches.slice(n).map((x) => x.query).sort().join(", ");

  // the recipe: one search on a search page
  let page = await b.open(server.url("fresh-search") + "?query=dirt+bike");
  await sleep(2000);
  check((await local("freshRecipe")) !== null, "a search page taught the recipe");
  await sleep(500);
  check((await b.ev(`(() => { const p = document.querySelector("#mplens-launcher .mplens-picks-pill"); return !!document.querySelector("#mplens-launcher") && (!p || p.hidden); })()`, page.sessionId)) === true,
        "on a search page the pill has no My picks switch");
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
  check(sent.every((x) => x.priceMax === 214748364700 && x.priceMin === 0 && JSON.stringify(x.category) === "[]" && x.days === null),
        "without the taught search's price cap, category and date limit");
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
  before = server.searches.length;
  await store("sync", { hideNoPhoto: true });
  await sleep(1000);
  const withPhoto = await ids(page);
  check(!withPhoto.includes("7002") && !withPhoto.includes("7004") && withPhoto.length === got.length - 2 && server.searches.length === before,
        `"Hide listings without a photo": those two go, nothing is asked (${withPhoto.join(" ")})`);
  await store("sync", { hideNoPhoto: false });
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
  got = (await ids(page)).filter((id) => id < "990000");      // (newest first goes on with unrelated listings)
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

  // --- ×, the hidden list, the pill ---
  const age = (id) => { for (const list of Object.values(FIXTURES)) for (const f of list) if (f.id === id) return f.noDate ? Infinity : f.ageS; };
  const newestFirst = (list) => list.every((id, i) => !i || age(id) >= age(list[i - 1]));
  const pill = (pg) => text(pg, "#mplens-launcher .mplens-count");
  const rect = (pg, id) => b.ev(`(() => { const r = document.querySelector('#mplens-picks .mplens-pick[data-id="${id}"]').getBoundingClientRect(); return Math.round(r.x) + "," + Math.round(r.y); })()`, pg.sessionId);
  const hiddenRows = (pg) => b.ev(`[...document.querySelectorAll("#mplens-hidden-panel .mplens-hp-row")].map((r) => r.querySelector(".mplens-hp-title").textContent + " | " + r.querySelector(".mplens-hp-meta").textContent)`, pg.sessionId);
  const rowButton = (pg, title, label) => b.ev(`(() => { const row = [...document.querySelectorAll("#mplens-hidden-panel .mplens-hp-row")].find((r) => r.querySelector(".mplens-hp-title").textContent === ${JSON.stringify(title)});
    const btn = row && [...row.querySelectorAll("button")].find((x) => x.textContent === ${JSON.stringify(label)}); if (btn) btn.click(); return !!btn; })()`, pg.sessionId);
  await store("sync", { mySearches: ["dirt bike", "odd bike"] });
  await b.ev(`chrome.storage.local.remove(["picksLook", "dismissed", "allowed"])`, pop.sessionId);
  page = await b.open(HOME);
  await sleep(4000);
  let list = await ids(page);
  check(list.length === 21 && newestFirst(list) && (await b.ev(`!document.querySelector("#mplens-picks .mplens-picks-since")`, page.sessionId)),
        `two searches: ${list.length} cards, newest first; on the first visit ever nothing is marked new`);
  check(/^4 hidden/.test((await pill(page)) || ""), `the pill counts what My picks left out (${await pill(page)})`);
  const [third, fourth] = [list[2], list[3]];
  const thirdAt = await rect(page, third);
  check((await b.ev(`(() => { const x = document.querySelector('#mplens-picks .mplens-pick[data-id="${third}"] .mplens-pick-x'); if (x) x.click(); return !!x; })()`, page.sessionId)) === true, "a card has a ×");
  await sleep(600);
  let after = await ids(page);
  check(!after.includes(third) && after.join(" ") === list.filter((id) => id !== third).join(" ") && (await rect(page, fourth)) === thirdAt,
        `×: the card goes, the next ones close up, the order stays (${after.slice(0, 4).join(" ")})`);
  check(!!((await local("dismissed")) || {})[third] && (await b.ev(`location.href`, page.sessionId)).includes("page=fresh-home"), "the dismissal is remembered; the listing wasn't opened");
  check(/^5 hidden/.test((await pill(page)) || ""), `and counted as hidden (${await pill(page)})`);
  await b.ev(`document.querySelector("#mplens-toast button").click()`, page.sessionId);
  await sleep(600);
  after = await ids(page);
  check(after.join(" ") === list.join(" ") && !((await local("dismissed")) || {})[third], `Undo puts it back where it was (${after.slice(0, 4).join(" ")})`);
  await b.ev(`document.querySelector("#mplens-launcher .mplens-count").click()`, page.sessionId);
  await sleep(400);
  let rows = await hiddenRows(page);
  check(rows.length === 4 && ["Sold bike | $1,050 · sold", "Shipped bike | $1,070 · ships to you", "Twin bike | $500 · repeat of a listing above", "No photo, price or place | no city / group post"].every((x) => rows.includes(x)),
        `the hidden list names each and why (${rows.join("; ")})`);
  check(await rowButton(page, "Sold bike", "Show"), "a row has Show");
  await sleep(500);
  after = await ids(page);
  let i = after.indexOf("7005");
  check(i > 0 && age(after[i - 1]) <= age("7005") && age(after[i + 1]) >= age("7005") && after.length === 22, `Show draws its card between its neighbours by date (${after.slice(i - 1, i + 2).join(" ")})`);
  check((await hiddenRows(page)).length === 3 && /^3 hidden/.test((await pill(page)) || ""), `and takes it off the list (${await pill(page)})`);
  await rowButton(page, "Shipped bike", "Always");
  await sleep(500);
  check((await ids(page)).includes("7007") && !!((await local("allowed")) || {})["7007"], "Always draws it too, and remembers");
  await close(page);

  // --- new since the last look ---
  const HOUR = 3600000;
  await store("local", { picksLook: { t: Date.now() - 2 * HOUR, mark: Date.now() - 5 * HOUR } });
  page = await b.open(HOME);
  await sleep(4000);
  // no line across the grid (with scroll loading each page is drawn below
  // the last, so a line placed in a later page called old listings new);
  // the pill counts what's new
  const noLine = () => b.ev(`!document.querySelector("#mplens-picks .mplens-picks-since")`, page.sessionId);
  const newCount = async () => +(((await pill(page)) || "").match(/^(\d+) new/) || [0, -1])[1];
  check((await ids(page)).includes("7007") && !(await ids(page)).includes("7005"), "after a reload: the listing set to Always is drawn, the one only shown isn't");
  check(await noLine(), "last looked 2 hours ago: no line across the grid");
  check(/^9 new · 3 hidden/.test((await pill(page)) || ""), `the pill counts the listings posted since (${await pill(page)})`);
  await close(page);
  page = await b.open(HOME);
  await sleep(4000);
  check((await newCount()) === 9, `looking again at once: still counted from the same moment (${await pill(page)})`);
  await close(page);
  const look = await local("picksLook");
  await store("local", { picksLook: { t: Date.now() - 11 * 60000, mark: look.mark } });
  page = await b.open(HOME);
  await sleep(4000);
  const look2 = await local("picksLook");
  check((await newCount()) === 1 && (await noLine()) && Math.abs(look2.mark - (Date.now() - 11 * 60000)) < 60000, `after more than ten minutes away: new since that visit (${await pill(page)})`);

  // --- Check again ---
  before = server.searches.length;
  await sleep(5000);
  check(server.searches.length === before, "nothing is asked again by itself");
  // every change to the grid is looked at (a grid emptied and refilled a moment later counts)
  await b.ev(`window.__least = 99; window.__samples = 0; window.__watch = new MutationObserver(() => { window.__samples++;
    window.__least = Math.min(window.__least, document.querySelectorAll("#mplens-picks .mplens-pick").length); });
    window.__watch.observe(document.querySelector("#mplens-picks .mplens-picks-grid"), { childList: true }); 1`, page.sessionId);
  check((await b.ev(`(() => { const x = document.querySelector("#mplens-picks .mplens-picks-again"); if (x) x.click(); return !!x; })()`, page.sessionId)) === true, "there is a Check again button");
  await sleep(4000);
  const least = await b.ev(`window.__watch.disconnect(); [window.__least, window.__samples]`, page.sessionId);
  check(sentSince(before) === "dirt bike, odd bike" && (await ids(page)).length === 22 && least[0] > 0 && least[1] > 0,
        `Check again asks each search once more; the page is never empty meanwhile (${sentSince(before)}; least ${least[0]} cards in ${least[1]} changes)`);
  check((await newCount()) === 1, `and keeps what counts as new (${await pill(page)})`);
  await close(page);
  await b.ev(`chrome.storage.local.remove(["dismissed", "allowed"])`, pop.sessionId);

  // --- settings changed while My picks shows: Facebook is asked again only by Check again ---
  const report = () => b.ev(`(async () => {
    for (const t of await chrome.tabs.query({})) {
      if (!(t.url || "").includes("page=fresh-home")) continue;
      try { return await chrome.tabs.sendMessage(t.id, { type: "debugReport" }); } catch (e) { return { failed: String(e) }; }
    }
    return null; })()`, pop.sessionId);
  const statusOf = (pg) => text(pg, "#mplens-picks .mplens-picks-status");
  await store("sync", { mySearches: ["dirt bike"] });
  page = await b.open(HOME);
  await sleep(4000);
  before = server.searches.length;
  await store("sync", { priceMax: 1100 });                 // the dirt bikes cost $1,010 to $1,150
  await sleep(1000);
  check((await ids(page)).length === 10 && server.searches.length === before && /\b5 hidden/.test((await pill(page)) || "") &&
        (await b.ev(`location.search`, page.sessionId)) === "?page=fresh-home",
        `a price limit set meanwhile: what is there is judged again; no reload, nothing asked (${(await ids(page)).length} cards; ${await pill(page)})`);
  await store("sync", { priceMax: null });
  await sleep(1000);
  check((await ids(page)).length === 15 && newestFirst(await ids(page)), "limit taken off: all 15 again, in order");
  await store("sync", { mySearches: ["dirt bike", "emoto"] });
  await sleep(1500);
  check(server.searches.length === before && (await ids(page)).length === 15 && /Check again/.test((await statusOf(page)) || ""),
        `a search word added: nothing is asked by itself; the page says to check again (${await statusOf(page)})`);
  await b.ev(`document.querySelector("#mplens-picks .mplens-picks-again").click()`, page.sessionId);
  await sleep(4000);
  check(sentSince(before) === "dirt bike, emoto" && (await ids(page)).length === 30 && !/Check again/.test((await statusOf(page)) || ""),
        `Check again asks with the new words (${sentSince(before)}; ${(await ids(page)).length} cards)`);
  const rep = await report();
  const pk = (rep && rep.picks) || {};
  console.log("   picks: " + JSON.stringify({ ...pk, listings: (pk.listings || []).slice(0, 2) }).slice(0, 900));
  check(pk.on === true && pk.drawn === 30 && Array.isArray(pk.searches) && pk.searches.map((x) => `${x.term}:${x.state}:${x.listings}`).join(" ") === "dirt bike:ok:15 emoto:ok:15" &&
        pk.searches.every((x) => x.ms >= 0 && x.way === "B" && x.hasNext === false), `the debug report says what each search gave (${JSON.stringify(pk.searches)})`);
  check(Array.isArray(pk.listings) && pk.listings.length === 30 && pk.listings[0].title === "Dirt bike 1" && pk.listings[0].state === "show", "…and each listing with what was decided");
  const own = (rep && rep.fresh && rep.fresh.facebooksOwnSearch) || [];
  check(pk.searches.every((x) => x.sent && x.sent.params && x.sent.params.bqf && x.sent.params.bqf.query === x.term && Array.isArray(x.pageInfos) && x.pageInfos.some((p) => p.used)) &&
        own.length > 0 && own.every((o) => o.listings >= 0 && o.sent && o.sent.params) ,
        `the report has what each search asked and where its next-page marker was, and the same for Facebook's own search page (${own.length} of Facebook's; ${JSON.stringify(pk.searches[0].pageInfos)})`);
  const flat = JSON.stringify(rep);
  check(rep && !/TESTTOKEN|LSDTOKEN/.test(flat) && !/"filter_location_(latitude|longitude)":-?\d|"filter_radius_km":\d/.test(flat) && /"\(place\)"/.test(flat),
        "no token or place in the report (the place's keys say \"(place)\")");
  before = server.searches.length;
  await store("sync", { mySearches: [] });
  await sleep(1000);
  check(/Add search words/.test((await text(page, "#mplens-picks .mplens-picks-note")) || "") && (await ids(page)).length === 0 && server.searches.length === before,
        "the search words emptied: says so at once, sends nothing");
  await close(page);

  // --- home with a place picked: /marketplace/<place id>/ (where Facebook's
  // "Marketplace" link leads once a place was picked); not a page under it ---
  await store("sync", { mySearches: ["dirt bike", "mountain bike"] });
  await store("local", { picksOn: true });
  before = server.searches.length;
  page = await b.open("https://www.facebook.com/marketplace/106083096088679/?page=fresh-home&loader=1");
  await sleep(4000);
  got = await ids(page);
  check((await selected(page)) === "My picks" && got.length > 0 && server.searches.length > before,
        `/marketplace/<place id>/ is the home page: the switch, and My picks asks and draws (${await selected(page)}, ${got.length} cards, ${server.searches.length - before} searches)`);
  await close(page);
  const noPicks = `(() => { const p = document.querySelector("#mplens-launcher .mplens-picks-pill");
    return !!document.querySelector("#mplens-launcher") && (!p || p.hidden) && !document.querySelector(".mplens-picks-on"); })()`;
  before = server.searches.length;
  page = await b.open("https://www.facebook.com/marketplace/106083096088679/fresh-home");
  await sleep(2500);
  check((await b.ev(noPicks, page.sessionId)) === true && server.searches.length === before, "a page under the place (a category): no switch, nothing sent");
  await close(page);
  page = await b.open("https://www.facebook.com/marketplace/106083096088679/fresh-search?query=dirt+bike");
  await sleep(2500);
  check((await b.ev(noPicks, page.sessionId)) === true, "a search within the place: no switch");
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
