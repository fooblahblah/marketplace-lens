/* Marketplace Lens — content script
 * Runs on facebook.com/marketplace/* pages. Reads listing cards already in your
 * browser and hides ones that don't match your filters. Radius mode geocodes
 * each card's city (via the background worker) and hides anything beyond your
 * mile cutoff. Nothing is uploaded; geocoding hits free place-lookup APIs only.
 */
(() => {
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
    recency: 0,            // 0=any, else daysSinceListed (1/7/30)
    sortNewest: false,
    localPickupOnly: false,
    steerFb: false,        // best-effort: push center lat/long/radius into FB URL
    tidyGrid: true         // collapse layout gaps left by hidden cards
  };

  let settings = { ...DEFAULTS };
  let center = null;                 // {lat, lon, label}
  const geoMap = new Map();          // placeLower -> {lat,lon} | null(miss)
  const pending = new Set();

  const ITEM_SEL = 'a[href*="/marketplace/item/"]';
  const NOISE = [
    "ships to you", "just listed", "free shipping", "shipping available",
    "you may also like", "sponsored", "new listing", "price drop"
  ];

  /* ---------- settings + center ---------- */
  function loadSettings() {
    return new Promise((res) => {
      try {
        chrome.storage.sync.get(DEFAULTS, (s) => {
          settings = { ...DEFAULTS, ...s };
          res();
        });
      } catch (e) { res(); }
    });
  }

  function loadCenter() {
    try {
      chrome.runtime.sendMessage({ type: "getCenter" }, (c) => {
        center = c || null;
        reconcileUrl();
        apply();
      });
    } catch (e) {}
  }

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === "sync") {
      for (const k of Object.keys(changes)) settings[k] = changes[k].newValue;
      reconcileUrl();
      apply();
    } else if (area === "local" && changes.geoCenter) {
      center = changes.geoCenter.newValue || null;
      reconcileUrl();
      apply();
    }
  });

  /* ---------- geocoding bridge ---------- */
  function haversineMiles(a, b) {
    const R = 3958.8, toRad = (d) => d * Math.PI / 180;
    const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
    const la1 = toRad(a.lat), la2 = toRad(b.lat);
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function requestGeo(place) {
    const key = place.toLowerCase();
    if (pending.has(key) || geoMap.has(key)) return;
    pending.add(key);
    try {
      chrome.runtime.sendMessage({ type: "geocodePlace", place }, (res) => {
        geoMap.set(key, res || null);
        pending.delete(key);
        scheduleApply();
      });
    } catch (e) { pending.delete(key); }
  }

  /* ---------- parsing ---------- */
  function parseCard(anchor) {
    if (anchor.__mplens) return anchor.__mplens;
    const raw = (anchor.innerText || "")
      .split("\n").map((l) => l.trim()).filter(Boolean);

    let price = null, location = null, priceIdx = -1, locIdx = -1;
    raw.forEach((line, i) => {
      const low = line.toLowerCase();
      if (price === null && /(\$|£|€|₹|c\$|\bfree\b)/i.test(line)) {
        price = /free/i.test(low) ? 0 : toNumber(line);
        if (price !== null) priceIdx = i;
      }
      if (/,/.test(line) && !/\d/.test(line) && !/[$£€₹]/.test(line) &&
          /^[A-Za-z\u00C0-\u017F .,'’\-]+,\s*[A-Za-z]{2,}\.?$/.test(line)) {
        location = line; locIdx = i;
      }
    });

    let title = "";
    raw.forEach((line, i) => {
      if (i === priceIdx || i === locIdx) return;
      if (NOISE.includes(line.toLowerCase())) return;
      if (line.length > title.length) title = line;
    });

    const data = { price, location, title, text: raw.join(" \u00b7 ").toLowerCase() };
    anchor.__mplens = data;
    return data;
  }

  function toNumber(str) {
    const m = str.replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
    return m ? parseFloat(m[1]) : null;
  }

  /* ---------- matching ---------- */
  function shouldHide(d) {
    const loc = (d.location || "").toLowerCase();

    if (settings.locationBlock.length && loc &&
        settings.locationBlock.some((b) => loc.includes(b))) return true;

    if (settings.locationAllow.length) {
      if (!loc) { if (settings.hideUnknownLocation) return true; }
      else if (!settings.locationAllow.some((a) => loc.includes(a))) return true;
    } else if (!d.location && settings.hideUnknownLocation && !settings.radiusEnabled) {
      return true;
    }

    // radius
    if (settings.radiusEnabled && center) {
      if (!d.location) {
        if (settings.hideUnknownLocation) return true;
      } else if (geoMap.has(loc)) {
        const c = geoMap.get(loc);
        if (!c) { if (settings.hideUnknownLocation) return true; }       // geocode miss
        else if (haversineMiles(center, c) > settings.radiusMiles) return true;
      } else {
        requestGeo(d.location); // resolve async; leave visible until it returns
      }
    }

    if (settings.keywordsExclude.length &&
        settings.keywordsExclude.some((k) => d.text.includes(k))) return true;
    if (settings.keywordsInclude.length &&
        !settings.keywordsInclude.some((k) => d.text.includes(k))) return true;

    if (d.price !== null) {
      if (settings.priceMin != null && d.price < settings.priceMin) return true;
      if (settings.priceMax != null && d.price > settings.priceMax) return true;
    }
    return false;
  }

  /* ---------- server-side re-query via FB's own URL params ---------- */
  // Eligible = any Marketplace results surface (browse feed, category, search).
  // Excluded = item pages and personal/management pages, where the params do
  // nothing or don't belong.
  function canApplyParams() {
    const p = location.pathname;
    if (!p.startsWith("/marketplace/")) return false;
    const blocked = ["/item/", "/you", "/selling", "/notifications",
                     "/messages", "/inbox", "/saved", "/create"];
    return !blocked.some((b) => p.includes(b));
  }

  // is our recency param actually present in the current URL right now?
  function recencyActive() {
    const v = new URL(location.href).searchParams.get("daysSinceListed");
    return settings.recency ? v === String(settings.recency) : false;
  }

  function desiredParams() {
    const p = {
      daysSinceListed: settings.recency ? String(settings.recency) : null,
      sortBy: settings.sortNewest ? "creation_time_descend" : null,
      deliveryMethod: settings.localPickupOnly ? "local_pick_up" : null,
      minPrice: settings.priceMin != null ? String(settings.priceMin) : null,
      maxPrice: settings.priceMax != null ? String(settings.priceMax) : null,
      latitude: null,
      longitude: null,
      radius: null
    };
    // best-effort: steer FB's own search toward our geocoded center.
    // FB may override this with the account's saved location; the strict
    // client-side radius still enforces regardless. Radius padded ~25% and
    // sent in km (FB's internal unit) so FB casts a slightly wider net.
    if (settings.steerFb && settings.radiusEnabled && center) {
      p.latitude = center.lat.toFixed(5);
      p.longitude = center.lon.toFixed(5);
      p.radius = String(Math.max(1, Math.round(settings.radiusMiles * 1.60934 * 1.25)));
    }
    return p;
  }

  function reconcileUrl() {
    if (!settings.enabled || !canApplyParams()) return;
    const url = new URL(location.href);
    const params = url.searchParams;
    const want = desiredParams();
    let changed = false;

    for (const [k, v] of Object.entries(want)) {
      const cur = params.get(k);
      if (v === null) {
        if (cur === null) continue;
        // only retract sort/delivery if they're the values we set, so a manual
        // FB choice isn't wiped; recency/price are ours to manage freely
        if (k === "sortBy" && cur !== "creation_time_descend") continue;
        if (k === "deliveryMethod" && cur !== "local_pick_up") continue;
        // don't auto-strip FB's geo params — they may belong to FB's own picker
        if (k === "latitude" || k === "longitude" || k === "radius") continue;
        params.delete(k);
        changed = true;
      } else if (cur !== v) {
        params.set(k, v);
        changed = true;
      }
    }
    if (changed) location.assign(url.toString());
  }

  /* ---------- grid cell ---------- */
  function findCell(anchor) {
    let el = anchor;
    for (let i = 0; i < 12 && el && el.parentElement; i++) {
      const parent = el.parentElement;
      const cardSibs = Array.from(parent.children).filter(
        (s) => s.querySelector && s.querySelector(ITEM_SEL)
      );
      if (cardSibs.length >= 3) return el;
      el = parent;
    }
    return anchor;
  }

  /* ---------- apply ---------- */
  let launcherEl = null, countEl = null, panelEl = null;

  function ensureUI() {
    if (launcherEl) return;
    // launcher pill = entry point + live status, injected into the page
    launcherEl = document.createElement("button");
    launcherEl.id = "mplens-launcher";
    launcherEl.type = "button";
    launcherEl.title = "Marketplace Lens — filters";
    launcherEl.innerHTML =
      '<svg class="mplens-mark" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.5" cy="10.5" r="6.5"></circle><line x1="15.5" y1="15.5" x2="21" y2="21"></line></svg><span class="mplens-count"></span>';
    countEl = launcherEl.querySelector(".mplens-count");

    // settings panel reuses the exact popup UI via an extension-origin iframe,
    // so it stays in sync with the toolbar popup automatically
    panelEl = document.createElement("div");
    panelEl.id = "mplens-panel";
    const frame = document.createElement("iframe");
    frame.src = chrome.runtime.getURL("popup.html");
    frame.setAttribute("title", "Marketplace Lens settings");
    panelEl.appendChild(frame);

    launcherEl.addEventListener("click", (e) => {
      e.stopPropagation();
      panelEl.classList.toggle("open");
    });
    document.addEventListener("click", (e) => {
      if (panelEl.classList.contains("open") &&
          !panelEl.contains(e.target) && e.target !== launcherEl) {
        panelEl.classList.remove("open");
      }
    });

    document.documentElement.appendChild(panelEl);
    document.documentElement.appendChild(launcherEl);
  }

  function apply() {
    const anchors = document.querySelectorAll(ITEM_SEL);
    if (!settings.enabled) {
      anchors.forEach((a) => {
        const cell = a.__mplensCell || findCell(a);
        cell.classList.remove("mplens-hidden");
        if (cell.parentElement) cell.parentElement.classList.remove("mplens-grid");
      });
      updateBadge(0);
      return;
    }

    const seen = new Set();
    const grids = new Map(); // grid container -> # hidden children
    let hidden = 0;
    anchors.forEach((a) => {
      const cell = a.__mplensCell || (a.__mplensCell = findCell(a));
      if (seen.has(cell)) return;
      seen.add(cell);
      const isHidden = shouldHide(parseCard(a));
      cell.classList.toggle("mplens-hidden", isHidden);
      if (isHidden) hidden++;
      const grid = cell.parentElement;
      if (grid) grids.set(grid, (grids.get(grid) || 0) + (isHidden ? 1 : 0));
    });

    // tidy: only normalize containers that actually have hidden items, so
    // pages with nothing filtered are left exactly as Facebook drew them
    grids.forEach((hiddenCount, grid) => {
      grid.classList.toggle("mplens-grid", settings.tidyGrid && hiddenCount > 0);
    });

    updateBadge(hidden);
  }

  function updateBadge(n) {
    ensureUI();
    const working =
      settings.enabled && settings.radiusEnabled && !!center && pending.size > 0;
    launcherEl.classList.toggle("mplens-working", working);
    launcherEl.classList.toggle("mplens-active", settings.enabled && n > 0 && !working);

    if (working) { countEl.textContent = "filtering\u2026"; return; }
    if (!settings.showBadge || !settings.enabled) { countEl.textContent = "Filters"; return; }
    const parts = [];
    if (settings.radiusEnabled && center) parts.push(`\u2264${settings.radiusMiles}mi`);
    if (settings.recency) parts.push(settings.recency === 1 ? "24h" : `${settings.recency}d`);
    const suffix = parts.length ? " \u00b7 " + parts.join(" \u00b7 ") : "";
    countEl.textContent = `${n} hidden${suffix}`;
  }

  chrome.runtime?.onMessage?.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "pageStatus") {
      sendResponse({ eligible: canApplyParams(), active: recencyActive() });
    }
  });

  /* ---------- observe ---------- */
  let timer = null;
  let lastHref = location.href;
  function scheduleApply() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (location.href !== lastHref) {   // FB SPA navigation
        lastHref = location.href;
        reconcileUrl();
      }
      apply();
    }, 250);
  }
  const observer = new MutationObserver(scheduleApply);

  async function init() {
    await loadSettings();
    ensureUI();
    loadCenter();
    reconcileUrl();
    observer.observe(document.body, { childList: true, subtree: true });
    apply();
  }

  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", init);
  else init();
})();
