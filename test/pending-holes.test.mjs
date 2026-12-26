// Cards still being checked mustn't take the free slots before a listing
// that's showing (interests mode, Dec 22 2026: rows of holes on screen, each
// flashing a placeholder as the next batch's cards were checked there and
// hidden again, with the matches drawn further down, below the holes).
//  1. two listings shown, the rest hidden;
//  2. a batch arrives: five cards not checked yet (not rendered), then a
//     match, then four more not checked: the match goes right after the two
//     shown ones, and the unchecked cards after it;
//  3. the unchecked cards are hidden: no hole between the shown ones.
// (Their date labels flashed in the holes too: hidden until shown.)
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
// drawn position of listings, by id (page coordinates), and their state
const POS = `(() => Object.fromEntries([...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((a) => {
  const c = a.closest('.c'); const r = c.getBoundingClientRect();
  return [a.getAttribute('href').match(/\\d+/)[0], [Math.round(r.left), Math.round(r.top + scrollY), a.dataset.mplens || ""]];
})))()`;
const order = (p) => (a, b) => p[a][1] - p[b][1] || p[a][0] - p[b][0];
try {
  const page = await b.open(server.url("holes"));
  await sleep(1500);
  const start = await b.ev(POS, page.sessionId);
  // reading order of the slots, from the listings as first drawn
  const slots = Object.keys(start).sort(order(start)).map((id) => start[id].slice(0, 2).join(","));

  // 1. only 9801 and 9802 shown
  await b.ev(`for (let n = 9803; n <= 9840; n++) hideListing(String(n))`, page.sessionId);
  await sleep(800);

  // 2. a batch: 5 unrendered, 1 match, 4 unrendered (in two rows, like Facebook's)
  await b.ev(`(() => {
    // not rendered yet: no box (Facebook fills cards in after adding them)
    const card = (id, html) => '<div class="c"><a href="/marketplace/item/' + id + '/"' + (html ? "" : ' style="display:none"') + '>' + html + '</a>' +
      (html ? "" : '<div class="sizer" style="height:206px"></div>') + '</div>';
    const match = (id) => '<div class="img"><img src="data:,"></div><div>$' + id + '</div><div>Item ' + id + '</div><div class="loc">Denver, CO</div>';
    const rows = [[9901, 9902, 9903, 9904, 9905], [9906, 9907, 9908, 9909, 9910]];
    for (const ids of rows) {
      const row = document.createElement("div"); row.className = "row";
      row.innerHTML = ids.map((id) => card(id, id === 9906 ? match(id) : "")).join("") + '<div class="c"></div>'.repeat(5);
      const wrap = document.createElement("div"); wrap.append(row);
      document.getElementById("feed").append(wrap);
    }
  })()`, page.sessionId);
  await sleep(800);
  let p = await b.ev(POS, page.sessionId);
  const pendingIds = Object.keys(p).filter((id) => p[id][2] === "pending");
  console.log(`   unchecked: ${pendingIds.length}, the match: ${p["9906"] && p["9906"][2]}`);
  const slotOf = (id) => slots.indexOf(p[id].slice(0, 2).join(","));
  check(p["9906"] && p["9906"][2] === "show" && slotOf("9906") === 2,
        `the match is drawn right after the two shown listings (slot ${p["9906"] ? slotOf("9906") : "?"}, want 2)`);
  const before = pendingIds.filter((id) => slotOf(id) >= 0 && slotOf(id) < slotOf("9906"));
  check(pendingIds.length >= 5 && before.length === 0,
        `no unchecked card is drawn before it (${before.join(", ") || "none"})`);

  // a date label (drawn outside the link) isn't shown on a card being checked
  const ageShown = await b.ev(`(() => {
    const cell = document.querySelector('a[href*="/9901/"]').closest(".c");
    const tag = document.createElement("span"); tag.className = "mplens-age"; tag.textContent = "3w"; cell.prepend(tag);
    const shown = getComputedStyle(tag).display !== "none"; tag.remove(); return shown; })()`, page.sessionId);
  check(!ageShown, "a card being checked shows no date label");

  // 3. the unchecked cards turn out not to match
  await b.ev(`for (const id of [9901, 9902, 9903, 9904, 9905, 9907, 9908, 9909, 9910]) {
    const a = document.querySelector('a[href*="/' + id + '/"]');
    a.innerHTML = '<div class="img"><img src="data:,"></div><div>$' + id + '</div><div>Item ' + id + '</div><div class="loc">Ships to you</div>';
    a.style.display = ""; a.parentElement.querySelector(".sizer").remove(); }`, page.sessionId);
  await sleep(800);
  p = await b.ev(POS, page.sessionId);
  const shown = Object.keys(p).filter((id) => p[id][2] === "show").sort(order(p));
  check(shown.join(",") === "9801,9802,9906" && shown.every((id, i) => slotOf(id) === i),
        `the shown listings sit in the first slots, no holes (${shown.map((id) => id + "@" + slotOf(id)).join(", ")})`);
} catch (e) {
  console.error("FAILED:", e.message); failures++;
} finally {
  b.kill();
  server.close();
}
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
