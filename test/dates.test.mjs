// When each listing was posted: read from Facebook's data (embedded in the
// page, and in "load more" answers) and shown at the top right of the photo
// ("3h", "2d", "3w"…, under a day highlighted); none when there's no date;
// the option turns it off and on.
//   node test/dates.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const LABELS = `Object.fromEntries([...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((a) => {
  const cell = a.closest(".c"), tag = cell.querySelector(".mplens-age");
  if (!tag) return [a.getAttribute("href").match(/\\d+/)[0], null];
  const t = tag.getBoundingClientRect(), img = a.querySelector(".img").getBoundingClientRect();
  return [a.getAttribute("href").match(/\\d+/)[0], { text: tag.textContent, shown: t.width > 0, isNew: tag.classList.contains("mplens-age-new"),
    title: tag.title, right: Math.round(img.right - t.right), top: Math.round(t.top - img.top) }];
}))`;
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  const page = await b.open(server.url("dates"));
  await sleep(3000);
  let l = await b.ev(LABELS, page.sessionId);
  const text = (id) => l[id] && l[id].text;
  console.log("   " + Object.entries(l).map(([id, v]) => `${id}:${v ? v.text : "-"}`).join(" "));
  check(text(7001) === "3h" && text(7002) === "2d" && text(7003) === "3w" && text(7004) === "7mo",
        "listings embedded in the page: 3h, 2d, 3w, 7mo");
  check(text(7006) === "20m" && text(7007) === "10d" && text(7008) === "1y", "listings from a load-more answer: 20m, 10d, 1y");
  check(l[7005] === null, "a listing without a date gets no label");
  check(l[7001].isNew && !l[7002].isNew, "under a day old is highlighted");
  check(Object.values(l).filter(Boolean).every((v) => v.right === 8 && v.top === 8),
        "at the top right of the photo, 8 px in (" + Object.values(l).filter(Boolean).map((v) => v.right + "/" + v.top).join(" ") + ")");
  check(/^Listed .*\d{4}/.test(l[7002].title), `hover shows the date ("${l[7002].title}")`);

  await b.ev(`chrome.storage.sync.set({ showDates: false })`, pop.sessionId);
  await sleep(600);
  l = await b.ev(LABELS, page.sessionId);
  check(Object.values(l).every((v) => !v || !v.shown), "the option off: no labels shown");
  await b.ev(`chrome.storage.sync.set({ showDates: true })`, pop.sessionId);
  await sleep(600);
  l = await b.ev(LABELS, page.sessionId);
  check(l[7001] && l[7001].shown && text(7007) === "10d", "the option on again: labels back");
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
