// The pill's on/off switch: one click turns all filtering off (Facebook as
// it is: every listing visible, the pill says "Off"), another turns it back
// on; it opens no panel, and the rest of the pill works as before.
//   node test/onoff.test.mjs [extension dir]
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const ext = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: ext, args: server.chromeArgs });
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const STATE = `(() => {
  const cards = [...document.querySelectorAll('a[href*="/marketplace/item/"]')];
  // the listing itself (a hidden one's box may be drawn as a grey placeholder)
  const visible = cards.filter((a) => { const cs = getComputedStyle(a), box = getComputedStyle(a.closest(".c"));
    return cs.visibility !== "hidden" && box.display !== "none" && +box.opacity > 0; }).length;
  const l = document.getElementById("mplens-launcher");
  return { cards: cards.length, visible, pill: l.querySelector(".mplens-count").textContent, off: l.classList.contains("mplens-off"),
           checked: l.querySelector(".mplens-onoff").getAttribute("aria-checked"),
           panels: [...document.querySelectorAll("#mplens-panel.open, #mplens-hidden-panel.open")].length };
})()`;
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(500);
  const page = await b.open(server.url("late-marker") + "?max=8");    // 4 of 5 listings hidden
  const s = page.sessionId;
  await sleep(2500);
  const click = async () => {
    const r = await b.ev(`(() => { const e = document.querySelector("#mplens-launcher .mplens-onoff").getBoundingClientRect();
      return { x: Math.round(e.left + e.width / 2), y: Math.round(e.top + e.height / 2) }; })()`, s);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await b.send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 }, s);
    }
    await sleep(1200);
  };
  let st = await b.ev(STATE, s);
  check(st.visible < st.cards && !st.off && st.checked === "true", `on: ${st.visible} of ${st.cards} listings visible, pill "${st.pill}"`);

  await click();
  st = await b.ev(STATE, s);
  const enabled = await b.ev(`new Promise((r) => chrome.storage.sync.get({ enabled: true }, (v) => r(v.enabled)))`, pop.sessionId);
  check(enabled === false, "one click turns the extension off (the same setting as the settings' switch)");
  check(st.visible === st.cards, `off: every listing visible (${st.visible} of ${st.cards})`);
  check(st.off && st.pill === "Off" && st.checked === "false", `the pill says so ("${st.pill}")`);
  check(st.panels === 0, "and no panel opened");

  await click();
  st = await b.ev(STATE, s);
  check(st.visible < st.cards && !st.off && /hidden/.test(st.pill), `another click turns it back on: ${st.visible} of ${st.cards} visible, "${st.pill}"`);
  check(st.panels === 0, "still no panel opened");
} catch (e) {
  console.error("FAILED:", e.message);
  ok = false;
} finally {
  b.kill(); server.close();
}
process.exit(ok ? 0 : 1);
