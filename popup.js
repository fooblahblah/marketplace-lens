"use strict";

const DEFAULTS = {
  enabled: true,
  locationAllow: [],
  locationBlock: [],
  keywordsExclude: [],
  keywordsInclude: [],
  priceMin: null,
  priceMax: null,
  hideUnknownLocation: true,
  hideShipped: true,
  showBadge: true,
  radiusEnabled: false,
  radiusMiles: 25,
  recency: 0,
  sortNewest: false,
  localPickupOnly: false,
  steerFb: false,
  tidyGrid: true,
  showDismiss: true,
  hideSponsored: true,
  hideRepeats: true,
  hideStyle: "compact",
  debug: false,
  imageFilter: false,
  imageCategories: ["posing"],
  imagePrompts: [],
  imageLearn: true,
  imageLearnedOff: [],
  imageInterestsOn: false,
  imageInterests: [
    "a photo of a dirt bike or motorcycle",
    "a photo of a mountain bike or e-bike",
    "a photo of bicycle or motorcycle parts",
    "a photo of a pickup truck or off-road vehicle",
    "a photo of riding gear or a helmet"
  ],
  imageThreshold: 0.5,
  imageSimilarity: 0.9,
  imageServer: "",
  imageEngine: "browser"          // "browser" (engine/, no setup) or "server" (your GPU service)
};

const LIST_FIELDS = [
  "locationAllow",
  "locationBlock",
  "keywordsExclude",
  "keywordsInclude"
];
const BOOL_FIELDS = [
  "enabled", "hideUnknownLocation", "hideShipped", "showBadge", "debug",
  "radiusEnabled", "sortNewest", "localPickupOnly", "steerFb", "tidyGrid",
  "showDismiss", "hideSponsored", "hideRepeats", "imageFilter", "imageLearn", "imageInterestsOn"
];
const NUM_FIELDS = ["priceMin", "priceMax", "radiusMiles", "imageThreshold", "imageSimilarity"];
const SELECT_FIELDS = ["recency"];          // numeric values
const CHOICE_FIELDS = ["hideStyle", "imageEngine"];   // string values
const TEXT_FIELDS = ["imageServer"];
// one prompt per line, case and commas kept (unlike the keyword lists)
const LINE_FIELDS = ["imagePrompts", "imageInterests"];
// the image descriptions shipped before categories existed (now the "posing" preset)
const OLD_DEFAULT_PROMPTS = [
  "a photo of a woman posing in lingerie or underwear",
  "a photo of a woman in a bikini or swimsuit",
  "a sexy or suggestive photo of a woman",
  "a photo of a young woman posing for the camera",
  "a photo of a woman posing with a car, truck or van"
];

const $ = (id) => document.getElementById(id);

// list <-> textarea (split on newlines or commas, lowercased)
function listToText(arr) {
  return (arr || []).join("\n");
}
function textToList(text) {
  return text
    .split(/[\n,]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function load() {
  chrome.storage.sync.get(DEFAULTS, (s) => {
    LIST_FIELDS.forEach((k) => ($(k).value = listToText(s[k])));
    BOOL_FIELDS.forEach((k) => ($(k).checked = !!s[k]));
    NUM_FIELDS.forEach((k) => ($(k).value = s[k] == null ? "" : s[k]));
    SELECT_FIELDS.forEach((k) => ($(k).value = String(s[k] ?? 0)));
    CHOICE_FIELDS.forEach((k) => ($(k).value = s[k] ?? DEFAULTS[k]));
    TEXT_FIELDS.forEach((k) => ($(k).value = s[k] || ""));
    syncEngine();
    // descriptions saved before categories existed: the built-in ones become
    // the "posing" preset; lines you wrote yourself stay in your own list
    let cats = s.imageCategories || DEFAULTS.imageCategories;
    const saved = s.imagePrompts || [];
    if (saved.some((p) => OLD_DEFAULT_PROMPTS.includes(p))) {
      s.imagePrompts = saved.filter((p) => !OLD_DEFAULT_PROMPTS.includes(p));
      if (!cats.includes("posing")) cats = [...cats, "posing"];
      chrome.storage.sync.set({ imagePrompts: s.imagePrompts, imageCategories: cats });
    }
    document.querySelectorAll("[data-image-cat]").forEach((el) => (el.checked = cats.includes(el.dataset.imageCat)));
    LINE_FIELDS.forEach((k) => ($(k).value = (s[k] || []).join("\n")));
    syncRadiusBody(); // run AFTER checkbox state is restored, not before
    syncImageBody();
  });
}

function collect() {
  const out = {};
  LIST_FIELDS.forEach((k) => (out[k] = textToList($(k).value)));
  BOOL_FIELDS.forEach((k) => (out[k] = $(k).checked));
  NUM_FIELDS.forEach((k) => {
    const v = $(k).value.trim();
    out[k] = v === "" ? null : Number(v);
  });
  SELECT_FIELDS.forEach((k) => (out[k] = Number($(k).value)));
  CHOICE_FIELDS.forEach((k) => (out[k] = $(k).value));
  TEXT_FIELDS.forEach((k) => (out[k] = $(k).value.trim()));
  LINE_FIELDS.forEach((k) => (out[k] = $(k).value.split("\n").map((l) => l.trim()).filter(Boolean)));
  out.imageCategories = [...document.querySelectorAll("[data-image-cat]:checked")].map((el) => el.dataset.imageCat);
  return out;
}

let saveTimer = null;
function flashSaved() {
  const el = $("status");
  el.textContent = "saved ✓";
  el.classList.add("show");
  clearTimeout(flashSaved._t);
  flashSaved._t = setTimeout(() => el.classList.remove("show"), 1100);
}

function save() {
  chrome.storage.sync.set(collect(), flashSaved);
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 350);
}

document.addEventListener("DOMContentLoaded", () => {
  load();

  // text/number inputs: debounced auto-save
  [...LIST_FIELDS, ...NUM_FIELDS, ...TEXT_FIELDS, ...LINE_FIELDS].forEach((k) =>
    $(k).addEventListener("input", scheduleSave)
  );
  // toggles: save immediately (the image filter first asks for host access)
  BOOL_FIELDS.filter((k) => k !== "imageFilter")
    .forEach((k) => $(k).addEventListener("change", save));
  // selects: save immediately
  [...SELECT_FIELDS, ...CHOICE_FIELDS].forEach((k) => $(k).addEventListener("change", save));
  document.querySelectorAll("[data-image-cat]").forEach((el) => el.addEventListener("change", save));

  $("clear").addEventListener("click", () => {
    // keep the image service address; everything else goes back to defaults
    const { imageServer, imageEngine, ...rest } = DEFAULTS;
    chrome.storage.sync.set(rest, () => {
      load();
      flashSaved();
    });
  });

  // ---- remembered hidden listings ----
  refreshMemory();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes.dismissed || changes.allowed || changes.ruleCache)) refreshMemory();
  });
  // restoring every dismissal can't be undone, so it takes a second click
  $("restoreDismissed").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    if (!btn.classList.contains("confirm")) {
      btn.classList.add("confirm");
      btn.textContent = "Sure?";
      clearTimeout(btn._t);
      btn._t = setTimeout(() => {
        btn.classList.remove("confirm");
        btn.textContent = "Restore all";
      }, 3000);
      return;
    }
    clearTimeout(btn._t);
    btn.classList.remove("confirm");
    btn.textContent = "Restore all";
    chrome.storage.local.remove("dismissed");
    // the image service learns from dismissals: forget those examples too
    chrome.runtime.sendMessage({ type: "imageExampleRemove", all: true }, () => void chrome.runtime.lastError);
  });
  $("clearAllowed").addEventListener("click", () => chrome.storage.local.remove("allowed"));
  $("forgetRejected").addEventListener("click", () => {
    chrome.storage.local.remove("ruleCache");
  });

  // ---- image filter ----
  refreshLearned();
  quietImageCheck();
  $("imageLearn").addEventListener("change", () => setTimeout(refreshLearned, 400));
  chrome.storage.local.get({ imageToken: "" }, ({ imageToken }) => ($("imageToken").value = imageToken));
  $("imageToken").addEventListener("input", () => {
    chrome.storage.local.set({ imageToken: $("imageToken").value.trim() });
  });
  $("imageFilter").addEventListener("change", async (e) => {
    if (e.target.checked && !(await grantImageAccess())) e.target.checked = false;
    syncImageBody();
    save();
    if (e.target.checked) testImageService();
  });
  $("imageTest").addEventListener("click", async () => {
    if (await grantImageAccess()) testImageService();
  });
  $("imageEngine").addEventListener("change", () => {
    syncEngine();
    setImageStatus("");
    setTimeout(quietImageCheck, 300);
  });

  // ---- debug report: this tab's timings + the image engine's, to paste in a bug report
  $("copyReport").addEventListener("click", () => {
    const note = $("copyReportNote");
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      const done = (page) => chrome.runtime.sendMessage({ type: "imageHealth" }, async (engine) => {
        void chrome.runtime.lastError;
        const report = { version: chrome.runtime.getManifest().version, time: new Date().toISOString(),
                         ua: navigator.userAgent, page: page || "no Marketplace tab", engine: engine || null };
        const text = JSON.stringify(report);
        // shown too, in case the clipboard refuses (select it and copy by hand)
        const out = $("reportOut");
        out.hidden = false;
        out.value = text;
        out.focus();
        out.select();
        let copied = false;
        try { await navigator.clipboard.writeText(text); copied = true; }
        catch (e) { try { copied = document.execCommand("copy"); } catch (e2) {} }
        note.textContent = copied ? `copied (${(text.length / 1024).toFixed(1)} KB): paste it into the chat`
                                  : "couldn't copy: select the text below and copy it";
      });
      if (!tab || !tab.id) return done(null);
      chrome.tabs.sendMessage(tab.id, { type: "debugReport" }, (r) => { void chrome.runtime.lastError; done(r); });
    });
  });

  // ---- radius center ----
  refreshCenter();
  refreshRecencyStatus();
  $("radiusEnabled").addEventListener("change", syncRadiusBody);

  $("setCenter").addEventListener("click", () => {
    const q = $("centerInput").value.trim();
    if (!q) return;
    const btn = $("setCenter");
    const st = $("centerStatus");
    btn.disabled = true;
    btn.textContent = "…";
    st.className = "center-status";
    st.textContent = "looking up…";
    chrome.runtime.sendMessage({ type: "setCenter", query: q }, (c) => {
      btn.disabled = false;
      btn.textContent = "Set";
      if (c) {
        st.className = "center-status ok";
        st.textContent = "📍 " + (c.label || `${c.lat.toFixed(3)}, ${c.lon.toFixed(3)}`);
        $("centerInput").value = "";
      } else {
        st.className = "center-status err";
        st.textContent = "couldn't find that — try \"City, ST\" or a ZIP";
      }
    });
  });
});

function refreshCenter() {
  chrome.runtime.sendMessage({ type: "getCenter" }, (c) => {
    const st = $("centerStatus");
    if (c) {
      st.className = "center-status ok";
      st.textContent = "📍 " + (c.label || `${c.lat.toFixed(3)}, ${c.lon.toFixed(3)}`);
    } else {
      st.className = "center-status";
      st.textContent = "no center set";
    }
  });
}

function refreshMemory() {
  chrome.storage.local.get(["dismissed", "allowed", "ruleCache"], ({ dismissed, allowed, ruleCache }) => {
    const a = Object.keys(allowed || {}).length;
    $("allowedCount").textContent = `${a} always shown`;
    $("clearAllowed").disabled = a === 0;
    const d = Object.keys(dismissed || {}).length;
    const r = Object.keys((ruleCache && ruleCache.rejected) || {}).length;
    $("dismissedCount").textContent = `${d} dismissed`;
    $("restoreDismissed").disabled = d === 0;
    $("rejectedCount").textContent = `${r} remembered from filters`;
    $("forgetRejected").disabled = r === 0;
  });
}

// The fields stay usable while the filter is off: the address and token have
// to be filled in before it can be turned on.
function syncImageBody() {}

// the server's address and token only matter when photos go to the server
function syncEngine() {
  const browser = $("imageEngine").value === "browser";
  $("serverFields").hidden = browser;
  $("browserNote").hidden = !browser;
}

// Categories the image service learned from your dismissals, each with its
// evidence and a switch (turned-off keys live in imageLearnedOff).
function refreshLearned() {
  const box = $("learnedList");
  chrome.storage.sync.get({ imageFilter: false, imageLearn: true, imageLearnedOff: [] }, (s) => {
    if (!s.imageFilter || !s.imageLearn) { box.replaceChildren(); return; }
    chrome.runtime.sendMessage({ type: "imageLearned" }, (r) => {
      box.replaceChildren();
      if (chrome.runtime.lastError || !r || r.error) return;
      if (!r.learned.length) {
        const p = document.createElement("p");
        p.className = "note";
        p.textContent = `Nothing yet: a category is learned once you've dismissed at least 3 photos of it ` +
          `and they're a third or more of those you've seen (${r.examples} dismissed so far).`;
        box.append(p);
        return;
      }
      for (const c of r.learned) {
        const label = document.createElement("label");
        label.className = "check learned";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = !s.imageLearnedOff.includes(c.key);
        input.addEventListener("change", () => {
          chrome.storage.sync.get({ imageLearnedOff: [] }, ({ imageLearnedOff }) => {
            const off = new Set(imageLearnedOff);
            if (input.checked) off.delete(c.key); else off.add(c.key);
            chrome.storage.sync.set({ imageLearnedOff: [...off] });
          });
        });
        const text = document.createElement("span");
        text.textContent = `${c.label} `;
        const ev = document.createElement("em");
        ev.textContent = `(${c.dismissed} dismissed, ${c.kept} kept)`;
        text.append(ev);
        label.append(input, text);
        box.append(label);
      }
    });
  });
}

function setImageStatus(text, kind) {
  const st = $("imageStatus");
  st.className = "center-status" + (kind ? " " + kind : "");
  st.textContent = text;
  st.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// The extension may only call the image service once you allow that host.
// Must run inside the click/change handler (a user gesture).
async function grantServerAccess() {
  let origin;
  try {
    const u = new URL($("imageServer").value.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error();
    origin = `${u.protocol}//${u.hostname}/*`;      // match patterns can't carry a port
  } catch (e) {
    setImageStatus("enter the image service address first (e.g. http://192.168.1.50:8000), then the token", "err");
    $("imageServer").focus();
    return false;
  }
  save();                                          // the background reads it from storage
  let ok = false, failed = false;
  try { ok = await chrome.permissions.request({ origins: [origin] }); }
  catch (e) { failed = true; }
  if (failed) setImageStatus("Chrome couldn't ask for access here: use the toolbar icon's popup for this step", "err");
  else if (!ok) setImageStatus("access to that address was not allowed", "err");
  return ok;
}

// In this browser the extension needs Facebook's photo host instead.
// Must run inside the click/change handler (a user gesture).
async function grantImageAccess() {
  if ($("imageEngine").value !== "browser") return grantServerAccess();
  save();
  let ok = false;
  try { ok = await chrome.permissions.request({ origins: ["https://*.fbcdn.net/*"] }); }
  catch (e) {
    setImageStatus("Chrome couldn't ask for access here: use the toolbar icon's popup for this step", "err");
    return false;
  }
  if (!ok) setImageStatus("access to Facebook's photos was not allowed", "err");
  return ok;
}

const SERVICE_HINTS = {
  "no-access": "click Test to allow access",
  "no-gpu": "choose \"my GPU server\" instead",
  "no-runtime": "run scripts/fetch-vendor.sh in the extension's folder, then reload the extension",
  "loading": "click Test to see its progress",
  "no-server": "enter the address above",
  "token": "check the token below",
  "unreachable": "is it running?",
  "slow": "it may be busy"
};

// On opening the popup: if the filter is on, say whether the service works,
// without asking Chrome for anything (that needs a click on Test)
function quietImageCheck() {
  chrome.storage.sync.get({ imageFilter: false, imageServer: "", imageEngine: "browser" }, (s) => {
    const browser = s.imageEngine === "browser";
    if (!s.imageFilter || (!browser && !s.imageServer)) return;
    chrome.runtime.sendMessage({ type: "imageHealth" }, (r) => {
      if (chrome.runtime.lastError || !r) return;
      if (r.error) setImageStatus(`⚠ not working: ${r.error}` + (SERVICE_HINTS[r.code] ? ` (${SERVICE_HINTS[r.code]})` : ""), "err");
      else if (browser && r.state === "loading") setImageStatus(`loading the image model: ${r.progress}%…`);
      else if (browser && r.state !== "ready") setImageStatus(`${r.device} · the model loads when Marketplace needs it (or click Test)`);
      else setImageStatus(healthLine(r), "ok");
    });
  });
}

const healthLine = (r) => `✓ ${r.device} · ${r.cached} photos cached · ${r.usableExamples} dismissed examples`;

let testPoll = null;
function testImageService() {
  const browser = $("imageEngine").value === "browser";
  setImageStatus(browser ? "loading the image model…" : "contacting the image service…");
  clearTimeout(testPoll);
  // give the debounced saves (address, token) a moment to land
  const ask = (first) => {
    chrome.runtime.sendMessage({ type: "imageHealth", load: browser }, (r) => {
      if (chrome.runtime.lastError || !r) setImageStatus("no answer from the extension", "err");
      else if (r.error) setImageStatus("can't use it: " + r.error + (SERVICE_HINTS[r.code] ? ` (${SERVICE_HINTS[r.code]})` : ""), "err");
      else if (browser && r.state !== "ready") {
        // first time: a 372 MB download; afterwards a few seconds from the cache
        setImageStatus(r.progress ? `downloading the image model: ${r.progress}% of 372 MB (only the first time)…`
                                  : "loading the image model…");
        testPoll = setTimeout(() => ask(false), 1000);
      } else setImageStatus(healthLine(r), "ok");
    });
  };
  setTimeout(() => ask(true), 400);
}

function syncRadiusBody() {
  $("radiusBody").classList.toggle("off", !$("radiusEnabled").checked);
}

// Ask the active tab's content script whether recency/sort/pickup can apply
// here (they only work on FB search & category pages, not the home feed).
function refreshRecencyStatus() {
  const st = $("recencyStatus");
  const labels = { "0": "any time", "1": "last 24h", "7": "last 7 days", "30": "last 30 days" };
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) { st.className = "page-status off"; st.textContent = ""; return; }
      chrome.tabs.sendMessage(tab.id, { type: "pageStatus" }, (resp) => {
        if (chrome.runtime.lastError || !resp) {
          st.className = "page-status off";
          st.textContent = "open Facebook Marketplace to use these";
        } else if (resp.active) {
          st.className = "page-status ok";
          st.textContent = "\u2713 active on this page (" + (labels[$("recency").value] || "filtered") + ")";
        } else if (resp.eligible) {
          st.className = "page-status ok";
          st.textContent = "\u2713 applies here — set a window above (page reloads)";
        } else {
          st.className = "page-status warn";
          st.textContent = "go to a results page (browse, a category, or a search)";
        }
      });
    });
  } catch (e) {
    st.className = "page-status off";
    st.textContent = "";
  }
}
