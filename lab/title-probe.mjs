// How well does the small text model tell, from a listing's title alone,
// whether it's one of the interests? Scores lab/titles.json (labelled 1 / 0 /
// ?) with the engine's "titles" operation (the same share of the match as a
// photo gets: interests vs everyday subjects), and prints the scores and how
// many of each kind a cutoff would get right.
//   node lab/title-probe.mjs [profile dir] [prefix]
// The profile dir keeps the text model (283 MB) between runs.
// MPLENS_ENGINE_TEXT=gpu: the fp32 text model on WebGPU (1.1 GB) instead of
// int8 on the CPU (needs MPLENS_CHROME_ARGS with the WebGPU flags headless).
// MPLENS_SCORES_OUT=file.json: also write each title's score, to compare runs.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { launch, sleep } from "../test/cdp.mjs";

const root = resolve(import.meta.dirname, "..");
const profile = process.argv[2] ? resolve(process.argv[2]) : undefined;
if (profile) mkdirSync(profile, { recursive: true });
const prefixes = process.argv[3] !== undefined ? [process.argv[3]] : ["", "a photo of "];
const set = JSON.parse(readFileSync(resolve(import.meta.dirname, "titles.json"), "utf8")).titles;
const popupDefaults = readFileSync(resolve(root, "popup.js"), "utf8");
const interests = JSON.parse("[" + /imageInterests: \[([^\]]*)\]/.exec(popupDefaults)[1] + "]");

const b = await launch({ extension: root, profile, args: (process.env.MPLENS_CHROME_ARGS || "").split(" ").filter(Boolean) });
try {
  const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
  await sleep(800);
  const ask = (msg) => b.ev(`new Promise((r) => chrome.runtime.sendMessage(${JSON.stringify(msg)}, r))`, pop.sessionId);
  await b.ev(`chrome.storage.local.set({ engineText: ${JSON.stringify(process.env.MPLENS_ENGINE_TEXT || "")} })`, pop.sessionId);
  console.log("text model:", process.env.MPLENS_ENGINE_TEXT === "gpu" ? "fp32 on WebGPU" : "int8 on the CPU");
  console.log("interests:", interests.join(" | "));
  for (const prefix of prefixes) {
    let r;
    for (let i = 0; i < 240; i++) {          // first run: the text model downloads
      r = await ask({ type: "imageTitles", titles: set.map(([t]) => t), interests, prefix });
      if (!r || !r.error || !/loading/.test(r.error)) break;
      await sleep(5000);
    }
    if (!r || r.error) { console.log("error:", r && r.error); continue; }
    // a second run on fresh titles: the time per title with the model loaded
    const fresh = set.slice(0, 40).map(([t]) => t + " (2)");
    const timed = await ask({ type: "imageTitles", titles: fresh, interests, prefix });
    console.log(`\n=== prefix "${prefix}": ${set.length} titles; ${timed.textMs} ms for 40 new titles (${(timed.textMs / 40).toFixed(1)} ms each)`);
    const rows = r.results.map((x, k) => ({ ...x, label: set[k][1] })).sort((a, b) => b.share - a.share);
    if (process.env.MPLENS_SCORES_OUT) writeFileSync(process.env.MPLENS_SCORES_OUT, JSON.stringify(Object.fromEntries(r.results.map((x) => [x.title, x.share]))));
    for (const x of rows) {
      console.log(`${String(x.label).padStart(1)} ${x.share.toFixed(3)}  ${x.title.slice(0, 48).padEnd(48)} → ${interests[x.interest].replace("a photo of ", "").slice(0, 26).padEnd(26)} ${x.interestDot.toFixed(3)} | ${x.subject.replace("a photo of ", "").slice(0, 22)} ${x.subjectDot.toFixed(3)}`);
    }
    const yes = rows.filter((x) => x.label === 1), no = rows.filter((x) => x.label === 0);
    console.log("\ncutoff   hide below: not-interests hidden / interests wrongly hidden    show above: interests shown / not-interests wrongly shown");
    for (const c of [0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 0.8, 0.9, 0.95]) {
      const nh = no.filter((x) => x.share < c).length, yh = yes.filter((x) => x.share < c).length;
      const ys = yes.filter((x) => x.share >= c).length, ns = no.filter((x) => x.share >= c).length;
      console.log(`${c.toFixed(2).padStart(5)}    ${String(nh).padStart(3)}/${no.length}  ${String(yh).padStart(3)}/${yes.length}                                     ${String(ys).padStart(3)}/${yes.length}  ${String(ns).padStart(3)}/${no.length}`);
    }
  }
} finally { b.kill(); }
