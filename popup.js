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
  showBadge: true,
  radiusEnabled: false,
  radiusMiles: 25,
  recency: 0,
  sortNewest: false,
  localPickupOnly: false,
  steerFb: false,
  tidyGrid: true
};

const LIST_FIELDS = [
  "locationAllow",
  "locationBlock",
  "keywordsExclude",
  "keywordsInclude"
];
const BOOL_FIELDS = [
  "enabled", "hideUnknownLocation", "showBadge",
  "radiusEnabled", "sortNewest", "localPickupOnly", "steerFb", "tidyGrid"
];
const NUM_FIELDS = ["priceMin", "priceMax", "radiusMiles"];
const SELECT_FIELDS = ["recency"];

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
    syncRadiusBody(); // run AFTER checkbox state is restored, not before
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
  [...LIST_FIELDS, ...NUM_FIELDS].forEach((k) =>
    $(k).addEventListener("input", scheduleSave)
  );
  // toggles: save immediately
  BOOL_FIELDS.forEach((k) => $(k).addEventListener("change", save));
  // selects: save immediately
  SELECT_FIELDS.forEach((k) => $(k).addEventListener("change", save));

  $("clear").addEventListener("click", () => {
    chrome.storage.sync.set(DEFAULTS, () => {
      load();
      flashSaved();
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
