/* Marketplace Lens — background service worker
 * Geocodes place strings -> {lat, lon} using free, no-key APIs, with caching.
 *   - Places ("City, ST"): Open-Meteo geocoding
 *   - Center as US ZIP (5 digits): Zippopotam
 * Results cached in chrome.storage.local so repeat lookups cost nothing.
 */
"use strict";
importScripts("image-categories.js", "wanted.js");

const US_STATES = {
  AL:"Alabama",AK:"Alaska",AZ:"Arizona",AR:"Arkansas",CA:"California",CO:"Colorado",
  CT:"Connecticut",DE:"Delaware",FL:"Florida",GA:"Georgia",HI:"Hawaii",ID:"Idaho",
  IL:"Illinois",IN:"Indiana",IA:"Iowa",KS:"Kansas",KY:"Kentucky",LA:"Louisiana",
  ME:"Maine",MD:"Maryland",MA:"Massachusetts",MI:"Michigan",MN:"Minnesota",
  MS:"Mississippi",MO:"Missouri",MT:"Montana",NE:"Nebraska",NV:"Nevada",
  NH:"New Hampshire",NJ:"New Jersey",NM:"New Mexico",NY:"New York",
  NC:"North Carolina",ND:"North Dakota",OH:"Ohio",OK:"Oklahoma",OR:"Oregon",
  PA:"Pennsylvania",RI:"Rhode Island",SC:"South Carolina",SD:"South Dakota",
  TN:"Tennessee",TX:"Texas",UT:"Utah",VT:"Vermont",VA:"Virginia",WA:"Washington",
  WV:"West Virginia",WI:"Wisconsin",WY:"Wyoming",DC:"District of Columbia"
};

/* run outbound lookups with limited concurrency (fast, still polite) */
let active = 0;
const queue = [];
const MAX_CONCURRENT = 5;
function schedule(fn) {
  return new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    pump();
  });
}
function pump() {
  while (active < MAX_CONCURRENT && queue.length) {
    const { fn, resolve, reject } = queue.shift();
    active++;
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => { active--; pump(); });
  }
}

const sGet = (k) => new Promise((r) => chrome.storage.local.get(k, r));
const sSet = (o) => new Promise((r) => chrome.storage.local.set(o, r));

const FETCH_TIMEOUT_MS = 8000;

// Returns {lat, lon}, or null when the place genuinely isn't found.
// Throws on network trouble, so callers don't mistake an outage for a miss.
async function geocodePlace(place) {
  const parts = place.split(",").map((s) => s.trim());
  const name = parts[0];
  const region = parts[1] || "";
  if (!name) return null;

  const url =
    "https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&name=" +
    encodeURIComponent(name);
  const r = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!r.ok) throw new Error("geocode HTTP " + r.status);
  const j = await r.json();
  const results = j.results || [];
  if (!results.length) return null;

  let pick = results[0];
  if (region) {
    const full = (US_STATES[region.toUpperCase()] || region).toLowerCase();
    const m = results.find(
      (x) =>
        (x.admin1 && x.admin1.toLowerCase() === full) ||
        (x.country_code && x.country_code.toLowerCase() === region.toLowerCase())
    );
    if (m) pick = m;
  }
  return { lat: pick.latitude, lon: pick.longitude };
}

async function geocodeQuery(q) {
  q = (q || "").trim();
  if (!q) return null;

  // US ZIP
  if (/^\d{5}$/.test(q)) {
    try {
      const r = await fetch("https://api.zippopotam.us/us/" + q,
        { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!r.ok) return null;
      const j = await r.json();
      const p = j.places && j.places[0];
      if (!p) return null;
      return {
        lat: parseFloat(p.latitude),
        lon: parseFloat(p.longitude),
        label: `${p["place name"]}, ${p["state abbreviation"]} ${q}`
      };
    } catch (e) {
      return null;
    }
  }

  try {
    const g = await geocodePlace(q);
    return g ? { ...g, label: q } : null;
  } catch (e) {
    return null;
  }
}

async function cachedGeocodePlace(place) {
  const key = "geo:" + place.toLowerCase();
  const got = await sGet(key);
  if (got && got[key]) return got[key].miss ? null : got[key];

  let res;
  try {
    res = await schedule(() => geocodePlace(place));
  } catch (e) {
    return { error: true };   // not cached: the page retries later
  }
  await sSet({ [key]: res || { miss: true } });
  return res;
}

// Image filter failures carry a code so the page and popup can say what's
// wrong: no-access (Chrome isn't letting it load Facebook's photos), no-gpu
// (no WebGPU), no-gpu-memory (other programs fill the graphics chip's
// memory), no-runtime (vendor/ missing), loading (model still
// downloading), slow, error.
class ServiceError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Settings and the token from the GPU-server days (the image filter now only
// runs in this browser)
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.remove(["imageServer", "imageEngine", "sortNewest"]);   // sorting: Facebook's own "Sort by"
  // "title only" was removed (Dec 22 2026: titles alone did poorly)
  chrome.storage.sync.get("interestJudge").then((s) => { if (s.interestJudge === "title") chrome.storage.sync.set({ interestJudge: "photo" }); });
  chrome.storage.local.remove("imageToken");
  // the interests became part of the one list (wanted.js)
  chrome.storage.sync.get(["oneList", "imageInterests"]).then(async (s) => {
    const m = MPLENS_WANTED.migrate(s);
    if (!m) return;
    if (m.remove.length) await chrome.storage.sync.remove(m.remove);
    await chrome.storage.sync.set(m.set);
  });
});

/* ---------- image filter (engine/, offscreen.html) ----------
 * The model runs on this computer's graphics chip in a hidden extension
 * page, which stays open so the model stays loaded. */
const PHOTO_ORIGINS = ["https://*.fbcdn.net/*"];
let creatingOffscreen = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  creatingOffscreen ??= chrome.offscreen.createDocument({
    url: "offscreen.html", reasons: ["WORKERS"],
    justification: "runs the image filter's model on this computer's graphics chip"
  }).catch((e) => { if (!/single offscreen/i.test(String(e))) throw e; })
    .finally(() => { creatingOffscreen = null; });
  await creatingOffscreen;
}

// The model runtime (vendor/) isn't in git: a fresh clone needs scripts/fetch-vendor.sh
async function runtimePresent() {
  try { return (await fetch(chrome.runtime.getURL("vendor/transformers.min.js"), { method: "HEAD" })).ok; }
  catch (e) { return false; }
}

const NO_RECEIVER = /Receiving end does not exist|Could not establish connection/i;
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

// The offscreen page, started once and shared by every request: it answers
// "ping" as soon as it's listening (it loads the model runtime afterwards).
// Each request used to restart a page that hadn't answered yet, so concurrent
// requests kept closing each other's half-loaded page (27 s before the first
// photo was checked after an extension reload).
let engineUp = null;
function engineReady() {
  engineUp ??= (async () => {
    await ensureOffscreen();
    for (const deadline = Date.now() + 15000; ;) {
      try {
        const r = await chrome.runtime.sendMessage({ target: "mplens-engine", op: "ping" });
        if (r && r.ok) return;
      } catch (e) {
        if (!NO_RECEIVER.test(String((e && e.message) || e))) throw e;
      }
      if (Date.now() > deadline) {
        throw new ServiceError("error", "the image model's page didn't start (its errors are on chrome://extensions)");
      }
      await wait(100);
    }
  })().catch((e) => { engineUp = null; throw e; });
  return engineUp;
}

async function sendToEngine(msg) {
  await engineReady();
  try {
    return await chrome.runtime.sendMessage(msg);
  } catch (e) {
    if (!NO_RECEIVER.test(String((e && e.message) || e))) throw e;
    // the page was closed or crashed since: start it again, once
    engineUp = null;
    await engineReady();
    return chrome.runtime.sendMessage(msg);
  }
}

// The engine's page can't use the graphics chip any more after a failed load
// (e.g. out of memory: a retry in the same page failed, or hung, even once
// memory was free): close it, so the next request starts a fresh one.
function restartEngine() {
  engineUp = null;
  chrome.offscreen.closeDocument().catch(() => {});
}

async function engineRequest(op, body, timeoutMs) {
  if ((op === "score" || op === "addExamples") && !(await chrome.permissions.contains({ origins: PHOTO_ORIGINS }))) {
    throw new ServiceError("no-access", "Chrome isn't letting the extension load Facebook's photos");
  }
  if (!(await runtimePresent())) {
    throw new ServiceError("no-runtime", "the model runtime (vendor/) is missing from the extension's folder");
  }
  await ensureOffscreen();
  const { engineDevice, engineText } = await chrome.storage.local.get({ engineDevice: "", engineText: "" });   // tests: "wasm"; "gpu": the text model in fp32 on WebGPU
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ServiceError("slow", "the image model in this browser is too slow to answer")), timeoutMs);
  });
  let r;
  try {
    r = await Promise.race([sendToEngine({ target: "mplens-engine", op, body, device: engineDevice, text: engineText }), late]);
  } finally { clearTimeout(timer); }
  if (!r) throw new ServiceError("error", "the image model in this browser didn't answer");
  if (r.restart) restartEngine();
  if (r.error || r.ok === false) throw new ServiceError(r.code || "error", r.error || "the image model failed");
  return r;
}

// op -> how long it may take (the first photos wait for the model to load)
const IMAGE_TIMEOUTS = { score: 25000, addExamples: 25000, removeExamples: 8000, learned: 15000, health: 20000, titles: 60000 };
const imageCall = (op, body) => engineRequest(op, body, IMAGE_TIMEOUTS[op]);

// which page asked (the in-browser engine drops a reloaded page's queued photos)
function pageOf(sender) {
  return sender && sender.tab ? { tab: sender.tab.id, doc: sender.documentId || null } : null;
}

function relay(promise, sendResponse) {
  promise.then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e), code: (e && e.code) || "error" }));
  return true;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === "mplens-engine") return;   // for the offscreen page
  if (msg.type === "imageScore") {
    return relay(imageCall("score", { items: msg.items, prompts: msg.prompts, interests: msg.interests || [], avoid: msg.avoid || [],
                                      like: msg.like || [], threshold: msg.threshold, judge: msg.judge || "both", from: pageOf(sender) }), sendResponse);
  }
  if (msg.type === "imageExampleAdd") {
    return relay(imageCall("addExamples", { items: msg.items, from: pageOf(sender) }), sendResponse);
  }
  if (msg.type === "imageExampleRemove") {
    const body = msg.all ? { all: true } : { ids: msg.ids };
    return relay(imageCall("removeExamples", body), sendResponse);
  }
  if (msg.type === "imageLearned") {
    // learned categories are judged against the descriptions you chose (never
    // the learned ones), so they don't feed themselves
    return relay(chrome.storage.sync.get({ imageCategories: ["posing"], imagePrompts: [], imageThreshold: 0.5,
                                           imageInterestsOn: false, imageInterests: [], interestsOwn: false,
                                           mySearches: MPLENS_WANTED.DEFAULT })
      .then((s) => imageCall("learned", { prompts: globalThis.mplensChosenPrompts(s).list,
                                          interests: s.imageInterestsOn ? MPLENS_WANTED.interests(s) : [],
                                          threshold: s.imageThreshold })), sendResponse);
  }
  // listing titles scored against interests (lab/title-probe and the title check)
  if (msg.type === "imageTitles") {
    return relay(imageCall("titles", { titles: msg.titles || [], interests: msg.interests || [], prefix: msg.prefix || "" }), sendResponse);
  }
  if (msg.type === "imageHealth") {
    return relay(imageCall("health", { load: !!msg.load, text: !!msg.text }), sendResponse);
  }
  if (msg.type === "geocodePlace") {
    cachedGeocodePlace(msg.place).then(sendResponse);
    return true;
  }
  if (msg.type === "setCenter") {
    schedule(() => geocodeQuery(msg.query)).then((c) => {
      if (c) chrome.storage.local.set({ geoCenter: c });
      sendResponse(c);
    });
    return true;
  }
  if (msg.type === "getCenter") {
    chrome.storage.local.get("geoCenter", (d) => sendResponse(d.geoCenter || null));
    return true;
  }
  if (msg.type === "clearGeoCache") {
    chrome.storage.local.get(null, (all) => {
      const keys = Object.keys(all).filter((k) => k.startsWith("geo:"));
      chrome.storage.local.remove(keys, () => sendResponse({ cleared: keys.length }));
    });
    return true;
  }
});
