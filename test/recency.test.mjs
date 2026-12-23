// "Listed within": Facebook ignores daysSinceListed on Today's picks (seen
// Dec 22 2026: /marketplace?daysSinceListed=1 showed listings 13d to 5mo
// old), so the extension hides older listings itself, by each listing's
// creation_time; also with the date labels off. A listing without a date
// is shown after a wait (a few seconds). The mock, like Today's picks,
// ignores the parameter. A card drawn before its date (Facebook draws a
// listing as its answer streams in; the dates are read once it's complete)
// waits for it instead of showing and then leaving a hole (owner, Dec 22
// 2026: Today's picks full of gaps).
//   node test/recency.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const STATES = `Object.fromEntries([...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((a) =>
  [a.getAttribute("href").match(/\\d+/)[0], (a.dataset.mplens || "-") + (a.dataset.mplensWhy ? ":" + a.dataset.mplensWhy : "")]))`;
const shown = (s) => Object.keys(s).filter((id) => s[id] === "show").sort().join(" ");
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  await b.ev(`chrome.storage.sync.set({ recency: 7, showDates: false })`, pop.sessionId);
  await sleep(300);
  const page = await b.open(server.url("dates") + "?daysSinceListed=7");
  await sleep(300);
  // every listing ever shown on this page
  await b.ev(`window.everShown = new Set();
    const note = () => { for (const a of document.querySelectorAll('a[data-mplens="show"]')) everShown.add(a.getAttribute("href").match(/\\d+/)[0]); };
    new MutationObserver(note).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-mplens"] }); note();`, page.sessionId);
  await sleep(2500);
  check((await b.ev(`document.querySelector('a[href*="/7005/"]').dataset.mplens`, page.sessionId)) === "pending",
        "the undated listing waits a while for its date");
  await sleep(7000);
  let s = await b.ev(STATES, page.sessionId);
  console.log("   " + Object.entries(s).map(([id, v]) => `${id}:${v}`).join(" "));
  check(/daysSinceListed=7/.test(await b.ev("location.href", page.sessionId)), "Facebook is still asked (daysSinceListed=7)");
  check(shown(s) === "7001 7002 7005 7006", `last 7 days, labels off: 3h, 2d, 20m and the undated one shown (${shown(s)})`);
  // (checked again later, they're hidden from memory: "remembered")
  check(["7003", "7004", "7007", "7008"].every((id) => /^hide:(age|remembered)$/.test(s[id])),
        "older ones hidden as too old, from the page's data and a load-more answer drawn before its dates");
  const ever = (await b.ev(`[...everShown].sort().join(" ")`, page.sessionId));
  check(ever === "7001 7002 7005 7006", `none of them was ever shown, so no holes (ever shown: ${ever})`);

  await b.ev(`chrome.storage.sync.set({ recency: 1, showDates: true })`, pop.sessionId);
  await sleep(11000);
  s = await b.ev(STATES, page.sessionId);
  check(shown(s) === "7001 7005 7006", `last 24h: 3h, 20m and the undated one (${shown(s)})`);

  // hours: Facebook takes whole days, so it is asked for one; the hour is ours
  await b.ev(`chrome.storage.sync.set({ recency: 1 / 24 })`, pop.sessionId);
  await sleep(11000);
  s = await b.ev(STATES, page.sessionId);
  const href = await b.ev("location.href", page.sessionId);
  check(shown(s) === "7005 7006" && /daysSinceListed=1(&|$)/.test(href), `last hour: 20m and the undated one; Facebook asked for a day (${shown(s)}; ${href.replace(/^.*\?/, "?")})`);

  await b.ev(`chrome.storage.sync.set({ recency: 0 })`, pop.sessionId);
  await sleep(4000);
  s = await b.ev(STATES, page.sessionId);
  check(Object.keys(s).length === 8 && Object.values(s).every((v) => v === "show"), "any time: all shown");
  await b.send("Target.closeTarget", { targetId: page.targetId });

  // --- a search: "Listed within" doesn't apply (Dec 23 2026, "evoc pro bike
  // bag": the bags, 1 day to a week old, hidden at 12 hours) ---
  await b.ev(`chrome.storage.sync.set({ recency: 1, showDates: false })`, pop.sessionId);
  await sleep(300);
  // browsing first: the older ones are hidden and remembered, with the reason
  let p2 = await b.open(server.url("dates") + "?daysSinceListed=1");
  await sleep(10000);
  await b.ev("location.reload()", p2.sessionId);
  await sleep(3000);
  s = await b.ev(STATES, p2.sessionId);
  check(s["7003"] === "hide:age" && s["7002"] === "hide:age", `after a reload, remembered ones say why: too old (7002 ${s["7002"]}, 7003 ${s["7003"]})`);
  await b.send("Target.closeTarget", { targetId: p2.targetId });
  // the search, with the day carried over from browsing
  p2 = await b.open(server.url("dates") + "?query=bag&daysSinceListed=1");
  await sleep(10000);
  s = await b.ev(STATES, p2.sessionId);
  let href2 = await b.ev("location.href", p2.sessionId);
  check(Object.keys(s).length === 8 && Object.values(s).every((v) => v === "show"),
        `a search shows every date, remembered "too old" ones too (${Object.entries(s).map(([id, v]) => id + ":" + v).join(" ")})`);
  check(!/daysSinceListed/.test(href2) && /query=bag/.test(href2), `the carried-over day is taken off the search (${href2.replace(/^.*\?/, "?")})`);
  const pill = await b.ev(`document.querySelector("#mplens-launcher .mplens-count").textContent`, p2.sessionId);
  check(!/24h/.test(pill), `the pill doesn't say 24h on a search (${pill})`);
  // Facebook's "Date listed" picked on that search: it stays
  await b.ev(`location.assign(location.href + "&daysSinceListed=1")`, p2.sessionId);
  await sleep(5000);
  href2 = await b.ev("location.href", p2.sessionId);
  check(/daysSinceListed=1/.test(href2), `a day picked in Facebook's menu on the search stays (${href2.replace(/^.*\?/, "?")})`);
  // back to browsing: the limit applies again
  await b.ev(`location.assign(${JSON.stringify(server.url("dates"))})`, p2.sessionId);
  await sleep(10000);
  s = await b.ev(STATES, p2.sessionId);
  href2 = await b.ev("location.href", p2.sessionId);
  check(shown(s) === "7001 7005 7006" && /daysSinceListed=1/.test(href2), `browsing again: last 24h, and Facebook asked for a day (${shown(s)})`);
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
