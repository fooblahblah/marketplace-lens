// Runs lab/bench.html headlessly and prints its log.
//   node test/bench-headless.mjs [variants] [extra chrome args...]
// e.g. node test/bench-headless.mjs wasm:q8
//      node test/bench-headless.mjs webgpu:q4f16 --enable-unsafe-webgpu
// Writes the results JSON to $MPLENS_TEST_TMP (or the OS temp dir)/bench-results.json.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";

const [variants = "wasm:q8", ...chromeArgs] = process.argv.slice(2);
const b = await launch({ extension: resolve(import.meta.dirname, ".."), args: chromeArgs });
try {
  const page = await b.open(`chrome-extension://${b.extId}/lab/bench.html?auto&variants=${variants}`);
  let shown = 0;
  for (let i = 0; i < 150; i++) {
    await sleep(2000);
    const text = await b.ev('document.getElementById("log").textContent', page.sessionId).catch(() => "");
    if (text.length > shown) { process.stdout.write(text.slice(shown)); shown = text.length; }
    if (i % 10 === 9) console.log(`   … ${(i + 1) * 2}s`);
    if (await b.ev("!!(window.__results && window.__results.done)", page.sessionId).catch(() => false)) break;
  }
  const out = join(process.env.MPLENS_TEST_TMP || tmpdir(), "bench-results.json");
  writeFileSync(out, await b.ev("JSON.stringify(window.__results)", page.sessionId));
  console.log("results: " + out);
} catch (e) {
  console.error("FAILED:", e.message);
} finally {
  b.kill();
}
