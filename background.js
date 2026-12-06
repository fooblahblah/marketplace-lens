/* Marketplace Lens — background service worker
 * Geocodes place strings -> {lat, lon} using free, no-key APIs, with caching.
 *   - Places ("City, ST"): Open-Meteo geocoding
 *   - Center as US ZIP (5 digits): Zippopotam
 * Results cached in chrome.storage.local so repeat lookups cost nothing.
 */
"use strict";
importScripts("image-categories.js");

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

/* ---------- image service (server/, on your own GPU machine) ----------
 * Called from here rather than the content script: an https Facebook page
 * may not call a plain-http address on your network, the extension may (once
 * you grant it that host in the popup). The token stays in storage.local. */
// Failures carry a code so the page and popup can say what's wrong:
// no-server, no-access (Chrome hasn't allowed the address), unreachable,
// slow, token, error.
class ServiceError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function imageRequest(path, body, timeoutMs) {
  const { imageServer } = await chrome.storage.sync.get({ imageServer: "" });
  const { imageToken } = await chrome.storage.local.get({ imageToken: "" });
  if (!imageServer) throw new ServiceError("no-server", "no image service address is set");
  let url;
  try { url = new URL(imageServer.replace(/\/+$/, "") + path); }
  catch (e) { throw new ServiceError("no-server", "the image service address isn't valid"); }
  // Chrome blocks the request outright without this; say so instead of failing quietly
  const origin = `${url.protocol}//${url.hostname}/*`;
  if (!(await chrome.permissions.contains({ origins: [origin] }))) {
    throw new ServiceError("no-access", `Chrome isn't letting the extension reach ${url.host}`);
  }
  let r;
  try {
    r = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", "X-Mplens-Token": imageToken },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e) {
    throw e && e.name === "TimeoutError"
      ? new ServiceError("slow", `the image service at ${url.host} is too slow to answer`)
      : new ServiceError("unreachable", `can't reach the image service at ${url.host}`);
  }
  if (r.status === 401) throw new ServiceError("token", "the image service rejected the token");
  if (!r.ok) throw new ServiceError("error", `the image service answered HTTP ${r.status}`);
  return r.json();
}

function relay(promise, sendResponse) {
  promise.then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e), code: (e && e.code) || "error" }));
  return true;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "imageScore") {
    return relay(imageRequest("/score", { items: msg.items, prompts: msg.prompts, interests: msg.interests || [],
                                          threshold: msg.threshold }, 2800), sendResponse);
  }
  if (msg.type === "imageExampleAdd") {
    return relay(imageRequest("/examples", { items: msg.items }, 8000), sendResponse);
  }
  if (msg.type === "imageExampleRemove") {
    const body = msg.all ? { all: true } : { ids: msg.ids };
    return relay(imageRequest("/examples/remove", body, 8000), sendResponse);
  }
  if (msg.type === "imageLearned") {
    // learned categories are judged against the descriptions you chose (never
    // the learned ones), so they don't feed themselves
    return relay(chrome.storage.sync.get({ imageCategories: ["posing"], imagePrompts: [], imageThreshold: 0.5,
                                           imageInterestsOn: false, imageInterests: [] })
      .then((s) => imageRequest("/learned", { prompts: globalThis.mplensChosenPrompts(s).list,
                                              interests: s.imageInterestsOn ? s.imageInterests : [],
                                              threshold: s.imageThreshold }, 8000)), sendResponse);
  }
  if (msg.type === "imageHealth") {
    return relay(imageRequest("/health", null, 5000), sendResponse);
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
