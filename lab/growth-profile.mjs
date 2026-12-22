// How the extension's work per listing changes as the feed grows: a mock
// feed (test/pages/growth.html) grows to 840 listings; CPU profiles of
// listings 70-210 and 700-840, time charged to the extension's own code
// (and the browser calls it makes), by function.
//   node lab/growth-profile.mjs [extension dir] ['{ settings JSON }']
// Dec 22 2026: 1.7-1.9 ms a listing at 700-840, mostly layout passes (each
// measures every row) run several times a frame; once a frame: 1.0-1.2 ms.
import { resolve } from "node:path";
import { launch, sleep } from "../test/cdp.mjs";
import { startMockServer } from "../test/mock-server.mjs";
const repo = resolve(process.argv[2] || resolve(import.meta.dirname, ".."));
const server = startMockServer();
const b = await launch({ extension: repo, args: server.chromeArgs });
const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
await sleep(500);
await b.ev(`chrome.storage.sync.set(${process.argv[3] || '{ recency: 1, showDates: true }'})`, pop.sessionId);
await sleep(300);
const page = await b.open(server.url("growth") + "?daysSinceListed=1&max=840");
const s = page.sessionId;
await b.send("Profiler.enable", {}, s);
await b.send("Profiler.setSamplingInterval", { interval: 200 }, s);
const windows = [];
async function window_(from, to) {
  while ((await b.ev("loaded", s)) < from) await sleep(100);
  await b.send("Profiler.start", {}, s);
  while ((await b.ev("loaded", s)) < to) await sleep(100);
  await sleep(450);
  const { profile } = await b.send("Profiler.stop", {}, s);
  const self = new Map(); let total = 0;
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const dt = profile.timeDeltas; 
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const name = (f) => `${f.functionName || "(anon)"} ${f.url.split("/").pop()}:${f.lineNumber + 1}`;
  profile.samples.forEach((id, i) => {
    const ms = (dt[i] || 0) / 1000;
    // the innermost extension frame on the stack, and the frame itself
    let e = id; while (e && !/chrome-extension:/.test(byId.get(e).callFrame.url)) e = parent.get(e);
    if (!e) return;
    const leaf = byId.get(id).callFrame;
    const key = name(byId.get(e).callFrame) + (/chrome-extension:/.test(leaf.url) ? "" : "  > " + (leaf.functionName || "(native)"));
    self.set(key, (self.get(key) || 0) + ms);
    total += ms;
    // inclusive, by every extension frame on the stack
    const seen = new Set();
    for (let x = id; x; x = parent.get(x)) {
      const f = byId.get(x).callFrame;
      if (!/chrome-extension:/.test(f.url)) continue;
      const k = "incl " + name(f);
      if (seen.has(k)) continue; seen.add(k);
      self.set(k, (self.get(k) || 0) + ms);
    }
  });
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `${v.toFixed(0).padStart(6)} ms  ${k}`);
  windows.push({ from, to, extMs: total.toFixed(0), perListing: (total / (to - from)).toFixed(2) });
  console.log(`--- listings ${from}-${to}: extension self time ${total.toFixed(0)} ms (${(total / (to - from)).toFixed(2)} ms/listing)`);
  console.log(top.join("\n"));
}
try {
  await window_(70, 210);
  await window_(700, 840);
  console.log(JSON.stringify(windows));
} finally { b.kill(); server.close(); }
