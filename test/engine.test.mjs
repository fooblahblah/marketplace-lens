// The image filter (engine/): the model runs in Chrome. Needs the test photos (python3 lab/fetch-photos.py lab/photos) and
// vendor/ (scripts/fetch-vendor.sh). Downloads the 372 MB model each run.
//   node test/engine.test.mjs
// WebGPU in headless Chrome needs flags, e.g. on Linux:
//   MPLENS_CHROME_ARGS="--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan"
// MPLENS_ENGINE_DEVICE=wasm runs the model on the CPU instead (~1 s a photo).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch, sleep } from "./cdp.mjs";
import { startMockServer } from "./mock-server.mjs";

const src = resolve(import.meta.dirname, "..");
const tmp = process.env.MPLENS_TEST_TMP || tmpdir();
const photos = join(src, "lab", "photos");
if (!existsSync(join(photos, "manifest.json"))) { console.error("no test photos: python3 lab/fetch-photos.py lab/photos"); process.exit(2); }
if (!existsSync(join(src, "vendor", "transformers.min.js"))) { console.error("no vendor/: scripts/fetch-vendor.sh"); process.exit(2); }
const DEVICE = process.env.MPLENS_ENGINE_DEVICE || "";
const ARGS = (process.env.MPLENS_CHROME_ARGS || "").split(" ").filter(Boolean);

// a copy of the extension; allowPhotos false takes away Facebook's photos
// (required in the manifest, but Chrome lets you limit an extension's sites)
function extensionCopy(name, allowPhotos, { noVendor = false } = {}) {
  const dir = join(tmp, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(src, dir, { recursive: true, filter: (p) => !/\/(server|test|lab|scripts|\.git)(\/|$)/.test(p.slice(src.length)) &&
    !(noVendor && /^\/vendor(\/|$)/.test(p.slice(src.length))) });
  if (!allowPhotos) {
    const m = JSON.parse(readFileSync(join(dir, "manifest.json")));
    m.host_permissions = m.host_permissions.filter((h) => !/fbcdn/.test(h));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(m, null, 2));
  }
  return dir;
}

const server = startMockServer(8765, { photosDir: photos });
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
// interests: explicit (the built-in ones, pre-computed), so the test doesn't
// follow changes to the defaults
const SETTINGS = { imageFilter: true, imageCategories: ["posing", "animals"],
                   imageInterests: ["a photo of a dirt bike or motorcycle", "a photo of a mountain bike or e-bike",
                                    "a photo of bicycle or motorcycle parts", "a photo of a pickup truck or off-road vehicle",
                                    "a photo of riding gear or a helmet"],
                   imageInterestsOn: true, imageLearn: true };
const ask = (b, s, msg) => b.ev(`new Promise((r) => chrome.runtime.sendMessage(${JSON.stringify(msg)}, r))`, s);

async function cards(b, sessionId) {
  return b.ev(`[...document.querySelectorAll('a[href*="/marketplace/item/"]')].map((a) => ({
    photo: (a.querySelector("img") ? a.querySelector("img").src.split("/").pop() : "").replace(".jpg", ""), state: a.dataset.mplens || "", why: a.dataset.mplensWhy || "" }))`, sessionId);
}

// 1. allowed to load Facebook's photos: filters with no server at all
{
  // a fresh profile each run: a kept one (to keep the model cached) can run a
  // stale copy of the background script, which Chrome keeps while the version
  // is unchanged; the model downloads again instead (~15 s on a fast line)
  const b = await launch({ extension: extensionCopy("mplens-engine-ext", true), args: [...server.chromeArgs, ...ARGS] });
  try {
    const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
    await sleep(600);
    await b.ev(`chrome.storage.sync.set(${JSON.stringify(SETTINGS)})
      .then(() => chrome.storage.local.set({ engineDevice: ${JSON.stringify(DEVICE)} }))`, pop.sessionId);
    // what the popup's Test does: load the model, report progress until ready
    let h, t0 = Date.now();
    for (;;) {
      h = await ask(b, pop.sessionId, { type: "imageHealth", load: true });
      if (h.error || h.state === "ready" || Date.now() - t0 > 600000) break;
      if (h.progress) process.stdout.write(`\r   model loading: ${h.progress}%   `);
      await sleep(1000);
    }
    console.log(`\r   model ready in ${((Date.now() - t0) / 1000).toFixed(1)} s on ${h.device}`);
    check(h.state === "ready" && !h.error, `model loads (${h.error || h.state})`);
    await ask(b, pop.sessionId, { type: "imageExampleRemove", all: true });

    // likeness to seed photos (a search's title matches): the best cosine
    // between a photo and any seed photo; unknown seeds are skipped
    {
      const photo = (f) => ({ id: "p-" + f, image_url: "https://scontent.xx.fbcdn.net/photos/" + f + ".jpg", title: f });
      const sc = await ask(b, pop.sessionId, { type: "imageScore", prompts: [], interests: [],
        items: ["pickup-00", "pickup-01", "pickup-07", "sofa-00", "house-00"].map(photo), like: ["p-pickup-00", "p-nope"] });
      const L = Object.fromEntries((sc.results || []).map((r) => [r.id.slice(2), r.likeness]));
      console.log(`   likeness to pickup-00: ${JSON.stringify(L)}${sc.error ? " error: " + sc.error : ""}`);
      check(L["pickup-00"] > 0.99, `a seed is like itself (${L["pickup-00"]})`);
      check(L["pickup-01"] >= 0.7 && L["pickup-07"] >= 0.7, `pickups are like the pickup seed (${L["pickup-01"]}, ${L["pickup-07"]})`);
      check(L["sofa-00"] < 0.7 && L["house-00"] < 0.7, `sofa and house aren't (${L["sofa-00"]}, ${L["house-00"]})`);
      const none = await ask(b, pop.sessionId, { type: "imageScore", prompts: [], interests: [], items: [photo("sofa-00")], like: [] });
      check(none.results && none.results[0].likeness === undefined, "no seeds: no likeness");
    }

    const page = await b.open(server.url("engine-cards"));
    let cs, waited = 0;
    t0 = Date.now();
    do { await sleep(1000); cs = await cards(b, page.sessionId).catch(() => []); waited++; }
    while ((!cs.length || cs.some((c) => !c.state || c.state === "pending")) && waited < 120);
    console.log(`   all ${cs.length} cards decided in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    for (const c of cs) console.log(`     ${c.photo.padEnd(12)} ${c.state} ${c.why}`);
    const of = (kind) => cs.filter((c) => c.photo.startsWith(kind));
    for (const kind of ["dirtbike", "mtb", "pickup"]) {
      const shown = of(kind).filter((c) => c.state.startsWith("show")).length;
      check(shown >= 2, `${kind}: interest, shown (${shown} of 3)`);
    }
    for (const kind of ["sofa", "house"]) {
      const hidden = of(kind).filter((c) => c.state.startsWith("hide") && /not-interest/.test(c.why)).length;
      check(hidden >= 2, `${kind}: hidden as not an interest (${hidden} of 3)`);
    }
    const dogs = of("dog").filter((c) => c.state.startsWith("hide") && /image-match/.test(c.why)).length;
    check(dogs >= 2, `dog: hidden by the animals category (${dogs} of 3)`);
    const warn = await b.ev(`document.getElementById("mplens-launcher").classList.contains("mplens-warn")`, page.sessionId);
    check(!warn, "no warning on the page");

    // a dismissal becomes an example; learned categories are computed locally
    const add = await ask(b, pop.sessionId, { type: "imageExampleAdd",
      items: [{ id: "2000000000000010", image_url: "https://scontent.xx.fbcdn.net/photos/sofa-00.jpg", title: "sofa-00" }] });
    check(add.added === 1, `a dismissal is stored as an example (${JSON.stringify(add)})`);
    const learned = await ask(b, pop.sessionId, { type: "imageLearned" });
    check(!learned.error && learned.photos >= 18, `learned categories computed locally (${learned.photos} photos, ${learned.learned && learned.learned.length} learned)`);
    await b.send("Page.reload", {}, pop.sessionId);
    await sleep(1500);
    const status = await b.ev(`document.getElementById("imageStatus").textContent`, pop.sessionId);
    check(/^✓/.test(status) && /1 dismissed/.test(status), `popup says it works ("${status}")`);
    const h2 = await ask(b, pop.sessionId, { type: "imageHealth" });
    console.log(`   speed: ${JSON.stringify(h2.stats)}`);
    await ask(b, pop.sessionId, { type: "imageExampleRemove", all: true });

    // interests you type yourself: read by the small text model (downloaded the
    // first time; meanwhile the page says it's loading and retries)
    await b.ev(`chrome.storage.sync.set({ imageInterests: ["a photo of a motocross bike", "a photo of a bicycle for trails",
                                                           "a photo of a pickup"] })`, pop.sessionId);
    await b.send("Page.reload", {}, page.sessionId);
    t0 = Date.now();
    let sawLoading = false;
    for (waited = 0; waited < 600; waited++) {
      await sleep(1000);
      const st = await b.ev(`(() => { const l = document.getElementById("mplens-launcher");
        return l ? l.title : ""; })()`, page.sessionId).catch(() => "");
      if (/loading/.test(st)) sawLoading = true;
      cs = await cards(b, page.sessionId).catch(() => []);
      if (cs.length && !/loading/.test(st) && cs.every((c) => c.state && c.state !== "pending") &&
          cs.some((c) => c.state.startsWith("hide"))) break;
    }
    console.log(`   typed interests decided in ${((Date.now() - t0) / 1000).toFixed(1)} s` +
                (sawLoading ? " (the page said the text model was loading meanwhile)" : ""));
    for (const c of cs) console.log(`     ${c.photo.padEnd(12)} ${c.state} ${c.why}`);
    const shownOf = (kind) => of(kind).filter((c) => c.state.startsWith("show")).length;
    const hiddenOf = (kind) => of(kind).filter((c) => c.state.startsWith("hide")).length;
    check(shownOf("dirtbike") + shownOf("mtb") + shownOf("pickup") >= 7, "typed interests: bikes and pickups shown (7+ of 9)");
    check(hiddenOf("sofa") + hiddenOf("house") >= 5, "typed interests: sofas and houses hidden (5+ of 6)");
    await b.ev(`chrome.storage.sync.set({ imageInterests: ${JSON.stringify(SETTINGS.imageInterests)} })`, pop.sessionId);

    // a search: "only my interests" becomes "only what I searched for":
    // listings whose title has the search words, and listings whose photo
    // looks like one of those (0.7+); the categories still apply. With no
    // title match on the page, everything is shown. Back on the feed without
    // a reload, interests apply again.
    const settle = async (pred = () => true) => {
      let c;
      for (let i = 0; i < 60; i++) {
        await sleep(1000);
        c = await cards(b, page.sessionId).catch(() => []);
        if (c.length && c.every((x) => x.state && x.state !== "pending") && pred(c)) return c;
      }
      return c;
    };
    const nav = async (url) => { await b.send("Page.navigate", { url }, page.sessionId); await sleep(500); return settle(); };
    const tally = (c, kind, re) => c.filter((x) => x.photo.startsWith(kind) && re.test(x.state + " " + x.why)).length;
    const show = (c) => c.map((x) => `${x.photo}:${x.state}${x.why ? "/" + x.why : ""}`).join(" ");
    // a. no title matches on the page: everything shown, categories still apply
    let sc = await nav(server.url("engine-cards") + "?query=zzzz");
    check(tally(sc, "sofa", /^show/) === 3 && tally(sc, "house", /^show/) === 3,
          `search without title matches: sofas and houses shown (${tally(sc, "sofa", /^show/)}/3, ${tally(sc, "house", /^show/)}/3)`);
    check(tally(sc, "dog", /animals/) >= 2, `search: dogs still hidden by the animals category (${tally(sc, "dog", /animals/)} of 3)`);
    // b. title matches and look-alikes
    sc = await nav(server.url("search-cards") + "?query=toyota%20tacoma");
    console.log(`     ${show(sc)}`);
    check(tally(sc, "pickup-00", /^show/) + tally(sc, "pickup-08", /^show/) === 2, "search: title matches shown");
    check(tally(sc, "pickup", /^show/) >= 4, `search: look-alike pickups shown (${tally(sc, "pickup", /^show/) - 2} of the 3 untitled)`);
    const unrelated = (c) => tally(c, "sofa", /not-like-search/) + tally(c, "house", /not-like-search/);
    check(unrelated(sc) >= 5, `search: unrelated hidden as not like your search (${unrelated(sc)} of 6)`);
    check(tally(sc, "dog", /animals/) === 1, "search: a title match in a hidden category is still hidden");
    // c. the first title match arrives later: the listings shown meanwhile are checked again
    sc = await nav(server.url("search-cards") + "?query=ford%20ranger");
    check(tally(sc, "sofa", /^show/) === 3, `no title match yet: sofas shown (${tally(sc, "sofa", /^show/)}/3)`);
    await b.ev(`document.querySelector(".row").insertAdjacentHTML("beforeend", '<div class="c"><a href="/marketplace/item/3000000000000099/"><img src="https://scontent.xx.fbcdn.net/photos/pickup-05.jpg" width="200" height="200"><div>$30</div><div>Ford Ranger XLT clean</div><div>Denver, CO</div></a></div>')`, page.sessionId);
    sc = await settle((c) => tally(c, "sofa", /not-like-search/) >= 2);
    check(tally(sc, "sofa", /not-like-search/) >= 2, `after the first title match: sofas hidden (${tally(sc, "sofa", /not-like-search/)} of 3)`);
    // d. another search without a reload: the old title matches don't count
    await b.ev(`history.pushState({}, "", location.pathname + "?query=zzzz"); document.body.append(document.createElement("i"))`, page.sessionId);
    sc = await settle((c) => tally(c, "sofa", /^show/) === 3);
    check(tally(sc, "sofa", /^show/) === 3, `new search, no title matches: sofas shown again (${tally(sc, "sofa", /^show/)}/3)`);
    // d2. an answer that arrives after another search started counts for
    // nothing: a listing whose (slow) photo was asked about under "toyota
    // tacoma" and comes back after Facebook redrew the page for "zzzz"
    sc = await nav(server.url("search-cards") + "?query=toyota%20tacoma");
    const slowCard = `<div class="c" id="slow"><a href="/marketplace/item/3000000000000098/"><img src="https://scontent.xx.fbcdn.net/photos/sofa-04.jpg?delay=4000" width="200" height="200"><div>$31</div><div>For sale</div><div>Denver, CO</div></a></div>`;
    await b.ev(`document.querySelector(".row").insertAdjacentHTML("beforeend", ${JSON.stringify(slowCard)})`, page.sessionId);
    await sleep(800);
    await b.ev(`document.getElementById("slow").remove(); history.pushState({}, "", location.pathname + "?query=zzzz"); document.body.append(document.createElement("i"))`, page.sessionId);
    await sleep(5500);
    await b.ev(`document.querySelector(".row").insertAdjacentHTML("beforeend", ${JSON.stringify(slowCard)})`, page.sessionId);
    sc = await settle();
    check(tally(sc, "sofa-04", /^show/) === 1, `an answer from the previous search doesn't count (${show(sc.filter((x) => x.photo.startsWith("sofa-04")))})`);
    // d3. the first screen: unrelated listings wait for the title match's
    // photo (slow, in another batch) instead of showing and then vanishing
    await b.send("Page.navigate", { url: server.url("search-slow-seed") + "?query=toyota%20tacoma" }, page.sessionId);
    let flashed = new Set();
    for (let i = 0; i < 10; i++) {
      await sleep(250);
      for (const x of await cards(b, page.sessionId).catch(() => [])) {
        if (/^(sofa|house)/.test(x.photo) && x.state.startsWith("show")) flashed.add(x.photo);
      }
    }
    sc = await settle();
    check(flashed.size === 0, `first screen: no unrelated listing shown before the title match's photo (${[...flashed].join(", ") || "none"})`);
    check(unrelated(sc) === 8,
          `first screen: then hidden as not like your search (${show(sc)})`);
    // e. interests mode off: a search hides nothing for not being like it
    await b.ev(`chrome.storage.sync.set({ imageInterestsOn: false })`, pop.sessionId);
    sc = await nav(server.url("search-cards") + "?query=toyota%20tacoma");
    check(unrelated(sc) === 0, `interests mode off: nothing hidden as not like your search (${unrelated(sc)})`);
    await b.ev(`chrome.storage.sync.set({ imageInterestsOn: true })`, pop.sessionId);
    // f. back on the feed
    sc = await nav(server.url("engine-cards") + "?query=zzzz");
    await b.ev(`history.pushState({}, "", location.pathname); document.body.append(document.createElement("i"))`, page.sessionId);
    sc = await settle((c) => tally(c, "sofa", /not-interest/) + tally(c, "house", /not-interest/) >= 5);
    check(tally(sc, "sofa", /not-interest/) + tally(sc, "house", /not-interest/) >= 5,
          `back on the feed: not-interests hidden again (${tally(sc, "sofa", /not-interest/) + tally(sc, "house", /not-interest/)} of 6)`);
  } catch (e) {
    console.error("FAILED:", e.message); failures++;
  } finally {
    b.kill();
  }
}

// 2. not allowed to load Facebook's photos: says so, shows listings
{
  const b = await launch({ extension: extensionCopy("mplens-engine-ext-noaccess", false), args: [...server.chromeArgs, ...ARGS] });
  try {
    const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
    await sleep(600);
    await b.ev(`chrome.storage.sync.set(${JSON.stringify(SETTINGS)})`, pop.sessionId);
    const page = await b.open(server.url("engine-cards"));
    await sleep(4000);
    const st = await b.ev(`(() => { const l = document.getElementById("mplens-launcher");
      return { warn: l.classList.contains("mplens-warn"), pill: l.textContent.trim(), title: l.title }; })()`, page.sessionId);
    const cs = await cards(b, page.sessionId);
    check(st.warn && /photos/.test(st.title), `no access: warns ("${st.title}")`);
    check(cs.every((c) => c.state.startsWith("show")), "no access: listings are shown");
  } catch (e) {
    console.error("FAILED:", e.message); failures++;
  } finally {
    b.kill();
  }
}
// 3. a fresh clone without the model runtime (vendor/): says what to run
{
  const b = await launch({ extension: extensionCopy("mplens-engine-ext-novendor", true, { noVendor: true }),
                           args: [...server.chromeArgs, ...ARGS] });
  try {
    const pop = await b.open(`chrome-extension://${b.extId}/popup.html`);
    await sleep(600);
    await b.ev(`chrome.storage.sync.set(${JSON.stringify(SETTINGS)})`, pop.sessionId);
    const page = await b.open(server.url("engine-cards"));
    await sleep(5000);
    const title = await b.ev(`document.getElementById("mplens-launcher").title`, page.sessionId);
    await b.send("Page.reload", {}, pop.sessionId);
    await sleep(2000);
    const status = await b.ev(`document.getElementById("imageStatus").textContent`, pop.sessionId);
    check(/vendor/.test(title) && /fetch-vendor/.test(title), `no runtime: the page says what to run ("${title}")`);
    check(/vendor/.test(status) && /fetch-vendor/.test(status), `no runtime: so does the popup ("${status}")`);
  } catch (e) {
    console.error("FAILED:", e.message); failures++;
  } finally {
    b.kill();
  }
}
server.close();
process.exit(failures ? 1 : 0);
