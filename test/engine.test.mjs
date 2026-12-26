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
                   imageInterestsOn: true, interestsOwn: true, imageLearn: true,
                   // the mock's titles are its photo names ("mtb-00"): photos are
                   // checked on their own here; the title section sets each mode
                   interestJudge: "photo" };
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

    // "not these": its lines compete with the interests. The same line as
    // the pickup interest leaves that interest at most half of the match, so
    // pickups are hidden; the other interests are left alone. ("a photo of a
    // pickup truck" against "pickup truck or off-road vehicle" was nearly a
    // tie: 1 of 3 hidden.)
    await b.ev(`chrome.storage.sync.set({ imageAvoid: ["a photo of a pickup truck or off-road vehicle"] })`, pop.sessionId);
    let av = [];
    const kindIs = (c, kind, re) => c.filter((x) => x.photo.startsWith(kind) && re.test(x.state)).length;
    for (let i = 0; i < 60; i++) {
      await sleep(1000);
      av = await cards(b, page.sessionId).catch(() => []);
      if (av.length && av.every((c) => c.state && c.state !== "pending") && kindIs(av, "pickup", /^hide/) === 3) break;
    }
    check(kindIs(av, "pickup", /^hide/) === 3, `not these: pickups hidden (${kindIs(av, "pickup", /^hide/)} of 3)`);
    check(kindIs(av, "dirtbike", /^show/) + kindIs(av, "mtb", /^show/) >= 5,
          `not these: dirt bikes and mountain bikes still shown (${kindIs(av, "dirtbike", /^show/) + kindIs(av, "mtb", /^show/)} of 6)`);
    await b.ev(`chrome.storage.sync.set({ imageAvoid: [] })`, pop.sessionId);

    // the list ("What I'm looking for") instead of own descriptions: search
    // words, with no pickups on it
    await b.ev(`chrome.storage.sync.set({ interestsOwn: false, mySearches: ["husqvarna te250", "emoto", "mountain bike", "emtb"] })`, pop.sessionId);
    for (let i = 0; i < 60; i++) {
      await sleep(1000);
      av = await cards(b, page.sessionId).catch(() => []);
      if (av.length && av.every((c) => c.state && c.state !== "pending") && kindIs(av, "pickup", /^hide/) === 3) break;
    }
    check(kindIs(av, "dirtbike", /^show/) + kindIs(av, "mtb", /^show/) >= 5,
          `the list: dirt bikes and mountain bikes shown (${kindIs(av, "dirtbike", /^show/) + kindIs(av, "mtb", /^show/)} of 6)`);
    check(kindIs(av, "pickup", /^hide/) === 3 && kindIs(av, "sofa", /^hide/) + kindIs(av, "house", /^hide/) >= 5, "the list: pickups, sofas and houses hidden");
    await b.ev(`chrome.storage.sync.set({ interestsOwn: true })`, pop.sessionId);

    // a search: no search rule of its own (Facebook's results, in its
    // sort), interests don't apply, the photo categories still do. Back on
    // the feed without a reload, interests apply again.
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
    let sc = await nav(server.url("engine-cards") + "?query=zzzz");
    check(tally(sc, "sofa", /^show/) === 3 && tally(sc, "house", /^show/) === 3,
          `search: sofas and houses shown, though not interests nor named like it (${tally(sc, "sofa", /^show/)}/3, ${tally(sc, "house", /^show/)}/3)`);
    check(tally(sc, "dog", /animals/) >= 2, `search: dogs still hidden by the animals category (${tally(sc, "dog", /animals/)} of 3)`);
    // f. back on the feed
    sc = await nav(server.url("engine-cards") + "?query=zzzz");
    await b.ev(`history.pushState({}, "", location.pathname); document.body.append(document.createElement("i"))`, page.sessionId);
    sc = await settle((c) => tally(c, "sofa", /not-interest/) + tally(c, "house", /not-interest/) >= 5);
    check(tally(sc, "sofa", /not-interest/) + tally(sc, "house", /not-interest/) >= 5,
          `back on the feed: not-interests hidden again (${tally(sc, "sofa", /not-interest/) + tally(sc, "house", /not-interest/)} of 6)`);

    // the title, judged after the photo ("photo and title"): clearly
    // something else hides a listing whose photo passed; a title never shows
    // one whose photo didn't; a name the model doesn't know (Husqvarna)
    // leaves it to the photo. (No car titles: these interests include
    // "pickup truck or off-road vehicle".)
    const card = (id, photo, title) => `<div class="c"><a href="/marketplace/item/${id}/"><img src="https://scontent.xx.fbcdn.net/photos/${photo}.jpg" width="200" height="200"><div>$10</div><div>${title}</div><div>Denver, CO</div></a></div>`;
    const TITLE_CARDS = [["5000000000000001", "dirtbike-01", "Washer and dryer set"], ["5000000000000002", "dirtbike-01", "2023 Husqvarna 250"],
                         ["5000000000000003", "sofa-01", "Kids 20 inch bike"], ["5000000000000004", "dirtbike-02", "Leather sofa"]];
    const judged = async () => {
      let r;
      for (let i = 0; i < 90; i++) {
        await sleep(1000);
        r = await b.ev(`${JSON.stringify(TITLE_CARDS.map(([id]) => id))}.map((id) => { const a = document.querySelector('a[href*="/' + id + '/"]');
          return a ? (a.dataset.mplens || "") + " " + (a.dataset.mplensWhy || "") + " " + (a.dataset.mplensImg || "") : "missing"; })`, page.sessionId);
        if (r.every((x) => !/^(pending|missing)/.test(x) && !/title=pending/.test(x))) break;
      }
      console.log("     " + r.map((x, k) => TITLE_CARDS[k][1] + " \"" + TITLE_CARDS[k][2] + "\": " + x).join("\n     "));
      return r;
    };
    await b.ev(`chrome.storage.sync.set({ interestJudge: "both" })`, pop.sessionId);
    const addCards = () => b.ev(`document.querySelector(".row").insertAdjacentHTML("beforeend", ${JSON.stringify(TITLE_CARDS.map((c) => card(...c)).join(""))})`, page.sessionId);
    await addCards();
    let tc = await judged();
    check(/^hide not-interest-title/.test(tc[0]), "photo and title: a dirt bike photo titled as a washer and dryer is hidden by its title");
    check(/^show/.test(tc[1]), "photo and title: the same photo titled as a Husqvarna 250 is shown");
    check(/^hide not-interest\b(?!-title)/.test(tc[2]), "photo and title: a sofa photo titled as a kids' bike stays hidden (a title alone doesn't show it)");
    // "photo only": titles ignored. "title" (title only, removed) saved
    // from an older version counts as photo only.
    await b.ev(`chrome.storage.sync.set({ interestJudge: "title" })`, pop.sessionId);
    tc = await judged();
    check(/^show/.test(tc[0]) && /^hide not-interest\b(?!-title)/.test(tc[2]), "photo only (an old saved \"title\"): the dirt bike titled as a washer shown, the sofa titled as a bike hidden");
    await b.ev(`chrome.storage.sync.set({ interestJudge: "photo" })`, pop.sessionId);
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
