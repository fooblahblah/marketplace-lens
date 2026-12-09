// The image filter must say when it can't work (no host access) and work
// when it can. Needs the real image service: MPLENS_SERVER and MPLENS_TOKEN.
//   MPLENS_SERVER=http://192.168.1.50:8000 MPLENS_TOKEN=... node test/image-warning.test.mjs
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const SERVER = process.env.MPLENS_SERVER, TOKEN = process.env.MPLENS_TOKEN;
if (!SERVER || !TOKEN) { console.error("set MPLENS_SERVER and MPLENS_TOKEN"); process.exit(2); }
const src = resolve(import.meta.dirname, "..");
const tmp = process.env.MPLENS_TEST_TMP || tmpdir();

// a copy of the extension, optionally already allowed to reach the service
function extensionCopy(allowService) {
  const dir = mkdtempSync(join(tmp, "mplens-ext-"));
  cpSync(src, dir, { recursive: true, filter: (p) => !/\/(server|test|lab|scripts|\.git)(\/|$)/.test(p.slice(src.length)) });
  if (allowService) {
    const m = JSON.parse(readFileSync(join(dir, "manifest.json")));
    const u = new URL(SERVER);
    m.host_permissions.push(`${u.protocol}//${u.hostname}/*`);
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(m, null, 2));
  }
  return dir;
}

const server = startMockServer();
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };

for (const allow of [false, true]) {
  const b = await launch({ extension: extensionCopy(allow), args: server.chromeArgs });
  try {
    const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
    await sleep(600);
    await b.ev(`chrome.storage.sync.set({imageFilter: true, imageEngine: "server", imageServer: ${JSON.stringify(SERVER)},
                                         imageCategories: ["posing", "animals"]})
      .then(() => chrome.storage.local.set({imageToken: ${JSON.stringify(TOKEN)}}))`, pop.sessionId);
    const page = await b.open(server.url("image-cards"));
    await sleep(4000);
    const st = await b.ev(`(() => {
      const l = document.getElementById("mplens-launcher");
      document.querySelector("#mplens-launcher .mplens-count").click();
      const dog = document.querySelector('a[href*="4593588680952675"]');
      return { warn: l.classList.contains("mplens-warn"), pill: l.textContent.trim(), title: l.title,
               panel: (document.querySelector(".mplens-hp-warn") || {}).textContent || "",
               dog: dog.dataset.mplens + " " + (dog.dataset.mplensWhy || "") };
    })()`, page.sessionId);
    await b.send("Page.reload", {}, pop.sessionId);
    await sleep(1500);
    const popupStatus = await b.ev(`document.getElementById("imageStatus").textContent`, pop.sessionId);
    if (!allow) {
      check(st.warn && /image filter off/.test(st.pill), `no access: pill warns ("${st.pill}")`);
      check(/isn't letting/.test(st.title) && /Test/.test(st.title), `no access: tooltip explains ("${st.title}")`);
      check(/isn't letting/.test(st.panel), "no access: hidden list explains");
      check(/not working/.test(popupStatus) && /Test/.test(popupStatus), `no access: popup says so ("${popupStatus}")`);
      check(st.dog.startsWith("show"), "no access: listings are shown (filter can't run)");
    } else {
      check(!st.warn, `with access: no warning ("${st.pill}")`);
      check(/^✓/.test(popupStatus), `with access: popup check is OK ("${popupStatus}")`);
      check(st.dog.startsWith("hide") && /image-match/.test(st.dog), `with access: the dog photo is hidden (${st.dog})`);
    }
  } catch (e) {
    console.error("FAILED:", e.message); failures++;
  } finally {
    b.kill();
  }
}
server.close();
process.exit(failures ? 1 : 0);
