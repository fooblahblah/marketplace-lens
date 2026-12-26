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
  localPickupOnly: false,
  steerFb: false,
  tidyGrid: true,
  showDismiss: true,
  showDates: true,
  hideSponsored: true,
  hideNoPhoto: true,
  hideRepeats: true,
  hideStyle: "compact",
  debug: false,
  imageFilter: false,
  imageCategories: ["posing"],
  imagePrompts: [],
  imageLearn: true,
  imageLearnedOff: [],
  imageInterestsOn: false,
  interestJudge: "photo",
  interestsOwn: false,
  imageInterests: [],
  imageAvoid: [],
  imageThreshold: 0.5,
  imageSimilarity: 0.9,
  mySearches: MPLENS_WANTED.DEFAULT   // "What I'm looking for" (wanted.js)
};
// settings from the GPU-server days, removed when the extension updates
// (background.js) and on "Clear all"
const OLD_KEYS = ["imageServer", "imageEngine", "sortNewest"];

const LIST_FIELDS = [
  "locationAllow",
  "locationBlock",
  "keywordsExclude",
  "keywordsInclude"
];
const BOOL_FIELDS = [
  "enabled", "hideUnknownLocation", "hideShipped", "showBadge", "debug",
  "radiusEnabled", "localPickupOnly", "steerFb", "tidyGrid",
  "showDismiss", "showDates", "hideSponsored", "hideNoPhoto", "hideRepeats", "imageFilter", "imageLearn", "imageInterestsOn", "interestsOwn"
];
const NUM_FIELDS = ["priceMin", "priceMax", "radiusMiles", "imageThreshold", "imageSimilarity"];
const SELECT_FIELDS = ["recency"];          // numeric values
const CHOICE_FIELDS = ["hideStyle", "interestJudge"];        // string values
// one prompt per line, case and commas kept (unlike the keyword lists)
const LINE_FIELDS = ["imagePrompts", "imageInterests", "imageAvoid", "mySearches"];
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

// What's saved, as this page last saw it. The settings are open in two
// places at once (the toolbar popup and the panel on the Marketplace page,
// which stays loaded with the page), so a save writes only what was changed
// here: writing every field from a page opened earlier put back an interest
// that had been deleted in the other one.
let known = {};
// the form shows `s`, except the box you're typing in (skip)
function fill(s, skip) {
  const put = (k, set) => { if ($(k) !== skip) set($(k)); };
  LIST_FIELDS.forEach((k) => put(k, (el) => (el.value = listToText(s[k]))));
  BOOL_FIELDS.forEach((k) => put(k, (el) => (el.checked = !!s[k])));
  NUM_FIELDS.forEach((k) => put(k, (el) => (el.value = s[k] == null ? "" : s[k])));
  SELECT_FIELDS.forEach((k) => put(k, (el) => (el.value = String(s[k] ?? 0))));
  CHOICE_FIELDS.forEach((k) => put(k, (el) => (el.value = s[k] ?? DEFAULTS[k])));
  const cats = s.imageCategories || DEFAULTS.imageCategories;
  document.querySelectorAll("[data-image-cat]").forEach((el) => (el.checked = cats.includes(el.dataset.imageCat)));
  LINE_FIELDS.forEach((k) => put(k, (el) => (el.value = (s[k] || []).join("\n"))));
  syncRadiusBody();
  syncImageBody();
  showWanted();
}

// under the list: what each line's photos should look like, where that isn't
// plain from the line itself
function showWanted() {
  const box = $("wantedInfo"), own = $("interestsOwn").checked && $("imageInterests").value.trim();
  const words = $("mySearches").value.split("\n").map((l) => l.trim()).filter(Boolean);
  const out = [];
  $("interestsOwnBody").hidden = !$("interestsOwn").checked;
  if (words.length > 8) out.push(["My picks searches for the first 8 lines only.", true]);
  if ($("imageFilter").checked && $("imageInterestsOn").checked) {
    if (own) out.push(["Photos are judged by your own descriptions (Image filter → Advanced), not by this list.", true]);
    else for (const w of words) {
      const p = MPLENS_WANTED.photoFor(w);
      if (!p) continue;
      const what = p.photo.replace("a photo of ", "");
      if (p.unsure) out.push([`"${w}": the photo check may not know this name and hide it. A plain line such as "dirt bike" helps.`, true]);
      else if (what.replace(/^an? /, "") !== w.toLowerCase()) out.push([`${w} → photos that look like ${what}`, false]);
    }
  }
  box.replaceChildren(...out.map(([t, warn]) => { const d = document.createElement("div"); d.textContent = t; if (warn) d.className = "warn"; return d; }));
}
function load() {
  chrome.storage.sync.get(DEFAULTS, (s) => {
    known = JSON.parse(JSON.stringify(s));
    LIST_FIELDS.forEach((k) => ($(k).value = listToText(s[k])));
    BOOL_FIELDS.forEach((k) => ($(k).checked = !!s[k]));
    NUM_FIELDS.forEach((k) => ($(k).value = s[k] == null ? "" : s[k]));
    SELECT_FIELDS.forEach((k) => ($(k).value = String(s[k] ?? 0)));
    CHOICE_FIELDS.forEach((k) => ($(k).value = s[k] ?? DEFAULTS[k]));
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
    showWanted();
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
  clearTimeout(saveTimer);
  saveTimer = null;
  const out = collect(), changed = {};
  for (const [k, v] of Object.entries(out)) {
    if (JSON.stringify(v) !== JSON.stringify(known[k])) changed[k] = v;
  }
  if (!Object.keys(changed).length) return;
  Object.assign(known, JSON.parse(JSON.stringify(changed)));
  chrome.storage.sync.set(changed, flashSaved);
}

// settings changed elsewhere (the other copy of these settings, or the
// page's on/off switch): shown here at once, from the change itself (a form
// still showing the old values for a moment would count them as changed
// here, and save them back). The box you're typing in is left alone; its
// own save writes only what you changed.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync") return;
  let fresh = false;
  for (const [k, c] of Object.entries(changes)) {
    if (JSON.stringify(c.newValue) !== JSON.stringify(known[k])) fresh = true;
    known[k] = c.newValue === undefined ? DEFAULTS[k] : JSON.parse(JSON.stringify(c.newValue));
  }
  if (!fresh) return;
  const a = document.activeElement;
  const typing = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== "checkbox" ? a : null;
  fill({ ...DEFAULTS, ...known }, typing);
});

function scheduleSave(ms = 350) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, ms);
}
// a save still waiting for you to stop typing happens at once when you leave
// the box, switch away or close the settings (closing the popup ended its
// timer, so an edit made just before was lost; a background tab's timers are
// also held back)
function flushSave() { if (saveTimer) save(); }
document.addEventListener("focusout", flushSave);
document.addEventListener("visibilitychange", () => { if (document.hidden) flushSave(); });
addEventListener("pagehide", flushSave);

document.addEventListener("DOMContentLoaded", () => {
  load();

  // text/number inputs: debounced auto-save
  // (the list waits longer: half a word would be read as a description,
  // which can start the text model's download; leaving the box saves at once)
  [...LIST_FIELDS, ...NUM_FIELDS, ...LINE_FIELDS].forEach((k) =>
    $(k).addEventListener("input", () => scheduleSave(k === "mySearches" ? 2500 : 350))
  );
  ["mySearches", "imageInterests"].forEach((k) => $(k).addEventListener("input", showWanted));
  ["imageFilter", "imageInterestsOn", "interestsOwn"].forEach((k) => $(k).addEventListener("change", showWanted));
  // toggles: save immediately (the image filter first asks for host access)
  BOOL_FIELDS.filter((k) => k !== "imageFilter")
    .forEach((k) => $(k).addEventListener("change", save));
  // selects: save immediately
  [...SELECT_FIELDS, ...CHOICE_FIELDS].forEach((k) => $(k).addEventListener("change", save));
  document.querySelectorAll("[data-image-cat]").forEach((el) => el.addEventListener("change", save));

  $("clear").addEventListener("click", () => {
    chrome.storage.sync.remove(OLD_KEYS);
    chrome.storage.sync.set(DEFAULTS, () => {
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
  $("imageFilter").addEventListener("change", async (e) => {
    if (e.target.checked && !(await grantImageAccess())) e.target.checked = false;
    syncImageBody();
    save();
    if (e.target.checked) testImageService();
  });
  $("imageTest").addEventListener("click", async () => {
    if (await grantImageAccess()) testImageService();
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

// reveal: bring the line into view, only for an answer to a click (Test,
// turning the filter on). The quiet check on opening used to scroll too, so
// the settings opened scrolled to wherever this line was
// (test/settings-scroll.test.mjs).
function setImageStatus(text, kind, reveal = true) {
  const st = $("imageStatus");
  st.className = "center-status" + (kind ? " " + kind : "");
  st.textContent = text;
  if (reveal) st.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

// Facebook's photos are a required permission (manifest), so this only asks
// if it was taken away (Chrome lets you limit an extension's site access).
// Asking needs a click (a user gesture), and works only in the toolbar popup.
async function grantImageAccess() {
  save();
  const origins = ["https://*.fbcdn.net/*"];
  if (await chrome.permissions.contains({ origins })) return true;
  let ok = false;
  try { ok = await chrome.permissions.request({ origins }); }
  catch (e) {
    setImageStatus("Chrome needs your OK to load Facebook's photos: click the extension's icon in the toolbar " +
                   "(puzzle piece → Marketplace Lens) and click Test there", "err");
    return false;
  }
  if (!ok) setImageStatus("access to Facebook's photos was not allowed", "err");
  return ok;
}

const SERVICE_HINTS = {
  "no-access": "click Test to allow it",
  "no-gpu": "in Chrome's Settings → System, turn on \"Use graphics acceleration when available\" and relaunch Chrome; " +
            "some older computers can't run it at all",
  "no-gpu-memory": "close programs that use the graphics chip heavily (games, local AI models, video editing); " +
                   "the filter tries again by itself",
  "no-runtime": "the extension's folder is incomplete: download it again, or run scripts/fetch-vendor.sh in a copy from git",
  "loading": "click Test to see its progress",
  "slow": "this computer may be busy"
};

// The text model (reads listing titles for interests, and descriptions you
// type): its own status, as it's a separate, bigger download
function textPart(r) {
  const t = r.text;
  if (!t) return "";
  if (t.state === "ready") return `text model ready (${t.on})`;
  if (t.state === "loading") return t.progress ? `text model downloading: ${t.progress}% of ${t.size} (only the first time)` : "text model loading…";
  if (t.state === "failed") return `text model failed to load: ${t.error}`;
  return `text model not loaded yet (${t.size} the first time; click Test)`;
}
const healthLine = (r) => `✓ ${r.device} · ${r.cached} photos cached · ${r.usableExamples} dismissed examples · ${textPart(r)}`;

// On opening the popup: if the filter is on, say whether the service works,
// without asking Chrome for anything (that needs a click on Test); while the
// text model downloads, keep the line up to date
let quietPoll = null;
function quietImageCheck() {
  chrome.storage.sync.get({ imageFilter: false }, (s) => {
    if (!s.imageFilter) return;
    chrome.runtime.sendMessage({ type: "imageHealth" }, (r) => {
      if (chrome.runtime.lastError || !r) return;
      if (r.error) setImageStatus(`⚠ not working: ${r.error}` + (SERVICE_HINTS[r.code] ? ` (${SERVICE_HINTS[r.code]})` : ""), "err", false);
      else if (r.state === "loading") setImageStatus(`loading the image model: ${r.progress}%…`, "", false);
      else if (r.state !== "ready") setImageStatus(`${r.device} · the model loads when Marketplace needs it (or click Test) · ${textPart(r)}`, "", false);
      else setImageStatus(healthLine(r), "ok", false);
      clearTimeout(quietPoll);
      if (!testPoll && (r.state === "loading" || (r.text && r.text.state === "loading"))) quietPoll = setTimeout(quietImageCheck, 1500);
    });
  });
}

let testPoll = null;
function testImageService() {
  setImageStatus("loading the image model…");
  clearTimeout(testPoll);
  clearTimeout(quietPoll);
  const ask = () => {
    // load both models: the image model, and the text model for titles
    chrome.runtime.sendMessage({ type: "imageHealth", load: true, text: true }, (r) => {
      testPoll = null;
      if (chrome.runtime.lastError || !r) setImageStatus("no answer from the extension", "err");
      else if (r.error) setImageStatus("can't use it: " + r.error + (SERVICE_HINTS[r.code] ? ` (${SERVICE_HINTS[r.code]})` : ""), "err");
      else if (r.state !== "ready") {
        // first time: a 372 MB download; afterwards a few seconds from the cache
        setImageStatus((r.progress ? `downloading the image model: ${r.progress}% of 372 MB (only the first time)…`
                                   : "loading the image model…") + ` · ${textPart(r)}`);
        testPoll = setTimeout(ask, 1000);
      } else {
        setImageStatus(healthLine(r), r.text && r.text.state === "failed" ? "err" : "ok");
        if (r.text && r.text.state === "loading") testPoll = setTimeout(ask, 1000);
      }
    });
  };
  setTimeout(ask, 400);           // let the setting's save land first
}

function syncRadiusBody() {
  $("radiusBody").classList.toggle("off", !$("radiusEnabled").checked);
}

// Ask the active tab's content script whether recency/sort/pickup can apply
// here (they only work on FB search & category pages, not the home feed).
function refreshRecencyStatus() {
  const st = $("recencyStatus");
  const labels = { "0": "any time", "0.041666666666666664": "last hour", "0.16666666666666666": "last 4h", "0.3333333333333333": "last 8h",
                   "0.5": "last 12h", "1": "last 24h", "7": "last 7 days", "30": "last 30 days" };
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) { st.className = "page-status off"; st.textContent = ""; return; }
      chrome.tabs.sendMessage(tab.id, { type: "pageStatus" }, (resp) => {
        if (chrome.runtime.lastError || !resp) {
          st.className = "page-status off";
          st.textContent = "open Facebook Marketplace to use these";
        } else if (resp.search) {
          st.className = "page-status off";
          st.textContent = "not used on searches: they show every date (Facebook's own Date listed still works)";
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
