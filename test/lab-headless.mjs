// Runs a lab page headlessly, prints its log and saves window.__results.
//   node test/lab-headless.mjs "lab/e2e.html?auto&device=wasm" out.json [extra chrome args...]
// The page sets window.__results.done when finished.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const [page = "lab/e2e.html?auto", out = "lab-results.json", ...chromeArgs] = process.argv.slice(2);
const b = await launch({ extension: resolve(import.meta.dirname, ".."), args: chromeArgs });
try {
  const p = await b.open(`chrome-extension://${b.extId}/${page}`);
  let shown = 0;
  for (let i = 0; i < 300; i++) {
    await sleep(2000);
    const text = await b.ev('document.getElementById("log").textContent', p.sessionId).catch(() => "");
    if (text.length > shown) { process.stdout.write(text.slice(shown)); shown = text.length; }
    if (await b.ev("!!(window.__results && window.__results.done)", p.sessionId).catch(() => false)) break;
  }
  writeFileSync(out, await b.ev("JSON.stringify(window.__results)", p.sessionId));
  console.log("results: " + out);
} catch (e) {
  console.error("FAILED:", e.message);
} finally {
  b.kill();
}
