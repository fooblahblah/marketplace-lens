// One list for My picks and Today's picks: do photo descriptions made from
// plain search words ("dirt bike", "emtb", "husqvarna te250") pick the same
// photos as the interest lines? Scores lab/photos with the real engine.
// Needs vendor/ and lab/photos/; downloads the models (372 MB + 283 MB).
//   MPLENS_CHROME_ARGS="..." node lab/list-probe.mjs [out.json]
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch, sleep } from "../test/cdp.mjs";
import { startMockServer } from "../test/mock-server.mjs";

const src = resolve(import.meta.dirname, "..");
const photos = join(src, "lab", "photos");
const dir = join(process.env.MPLENS_TEST_TMP || tmpdir(), "mplens-list-probe-ext");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
cpSync(src, dir, { recursive: true, dereference: true, filter: (p) => !/\/(server|test|lab|scripts|docs|\.git|\.superpowers)(\/|$)/.test(p.slice(src.length)) });
const P = (s) => "a photo of " + s;
const SETS = {
  "today: default lines": [P("a dirt bike or motorcycle"), P("a mountain bike or e-bike"), P("bicycle or motorcycle parts"), P("riding gear or a helmet")],
  "today: owner's lines": [P("a dirt bike"), P("a mountain bike or e-bike"), P("bicycle or motorcycle parts"), P("riding gear or a helmet")],
  "list, translated: te250 / mtb / emtb": [P("a dirt bike"), P("a mountain bike"), P("a mountain bike or e-bike")],
  "list, translated, + parts": [P("a dirt bike"), P("a mountain bike"), P("a mountain bike or e-bike"), P("bicycle or motorcycle parts")],
  "list, translated, + parts, helmet": [P("a dirt bike"), P("a mountain bike"), P("a mountain bike or e-bike"), P("bicycle or motorcycle parts"), P("a helmet")],
  "only dirt bike": [P("a dirt bike")],
  "only mountain bike": [P("a mountain bike")],
  "only mountain bike or e-bike": [P("a mountain bike or e-bike")],
  "only helmet": [P("a helmet")],
  "words as they are: te250 / mtb / emtb / electric mtb": [P("a husqvarna te250"), P("a mountain bike"), P("a emtb"), P("a electric mountain bike")],
  "only 'husqvarna te250' as it is": [P("a husqvarna te250")],
  "only 'emtb' as it is": [P("a emtb")],
  "only 'emoto' as it is": [P("a emoto")],
  "only 'couch' as it is (typed)": [P("a sofa")]
};
const files = JSON.parse(readFileSync(join(photos, "manifest.json"))).map((m) => m.file);
const server = startMockServer(8767, { photosDir: photos });
const b = await launch({ extension: dir, args: [...server.chromeArgs, ...(process.env.MPLENS_CHROME_ARGS || "").split(" ").filter(Boolean)] });
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(600);
  const ask = (m) => b.ev(`new Promise((r) => chrome.runtime.sendMessage(${JSON.stringify(m)}, r))`, pop.sessionId);
  const t0 = Date.now();
  let h;
  for (;;) {
    h = await ask({ type: "imageHealth", load: true, text: true });
    if (h.error || h.state === "ready" || Date.now() - t0 > 900000) break;
    await sleep(1500);
  }
  console.log(`model: ${h.state || h.error} on ${h.device}, ${Math.round((Date.now() - t0) / 1000)} s`);
  const items = files.map((f, i) => ({ id: String(9000000 + i), image_url: `https://scontent.xx.fbcdn.net/photos/${f}`, title: "" }));
  const out = {};
  for (const [name, interests] of Object.entries(SETS)) {
    const res = [];
    for (let i = 0; i < items.length; i += 8) {
      let r;
      for (let k = 0; k < 40; k++) {
        r = await ask({ type: "imageScore", items: items.slice(i, i + 8), prompts: [], interests, avoid: [], judge: "photo", threshold: 0.5 });
        if (!r || r.code !== "loading") break;
        await sleep(3000);
      }
      if (!r || r.error) throw new Error(`${name}: ${JSON.stringify(r)}`);
      res.push(...r.results);
    }
    const kinds = {};
    res.forEach((r, i) => { const k = files[i].split("-")[0]; (kinds[k] ||= []).push(r.error ? null : r.interestShare); });
    out[name] = kinds;
    console.log(name.padEnd(54) + Object.entries(kinds).map(([k, v]) => `${k} ${v.filter((x) => x >= 0.5).length}/${v.length}`).join("  "));
  }
  if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(out));
} catch (e) { console.error("FAILED:", e.stack || e.message); process.exitCode = 1; }
finally { b.kill(); server.close(); }
