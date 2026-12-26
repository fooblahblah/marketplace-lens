/* Marketplace Lens — content script
 * Runs on facebook.com/marketplace/* pages. Reads listing cards already in your
 * browser and hides ones that don't match your filters. Radius mode geocodes
 * each card's city (via the background worker) and hides anything beyond your
 * mile cutoff. Nothing is uploaded; geocoding hits free place-lookup APIs only.
 *
 * Runs at document_start. It puts a gate class on <html> straight away, and
 * content.css keeps every listing card transparent while the gate is up until
 * this script has checked the card, so rejected listings never flash on screen.
 * Cards are checked as Facebook inserts or changes them (MutationObserver),
 * not by rescanning the whole page.
 *
 * Two kinds of hidden listing are remembered across sessions, separately:
 *   - dismissed: listings you removed with the × button. Kept until you
 *     restore them; changing filters never brings them back.
 *   - ruleCache: listings your filters rejected, tagged with a signature of
 *     those filters. Any filter change discards it; entries expire after a week.
 *     Each entry is [time, reason] (older ones: the time alone), so the hidden
 *     list says why, and a search can skip what doesn't apply there ("age").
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
    hideUnknownLocation: true, // group posts and other cards with no city
    hideShipped: true,     // "Ships to you" listings
    showBadge: true,
    radiusEnabled: false,
    radiusMiles: 25,
    recency: 0,            // 0=any, else days (1/7/30, or hours as a fraction: 1/24, 4/24…); Facebook gets whole days (fbDays)
    localPickupOnly: false,
    steerFb: false,        // best-effort: push center lat/long/radius into FB URL
    tidyGrid: true,        // collapse layout gaps left by hidden cards
    showDismiss: true,     // × button on each card
    showDates: true,       // how long ago each listing was posted, on its photo
    hideSponsored: true,   // hide cards labelled "Sponsored"
    hideNoPhoto: true,     // hide listings without a photo
    hideRepeats: true,     // hide a listing's second copy in the feed
    hideStyle: "compact",  // "compact": close the gaps; "cover": tile over it; "remove"
    debug: false,          // timing log, debug report, page probe (page-hooks.js)
    // image filter: thumbnails are scored by the model in this browser (engine/)
    imageFilter: false,
    imageCategories: ["posing"],  // presets from IMAGE_CATEGORIES
    imagePrompts: [],      // your own extra descriptions
    imageLearn: true,      // apply categories learned from your dismissals
    imageLearnedOff: [],   // learned categories you switched off (keys)
    // "show only" mode: a listing's photo must also match one of these
    imageInterestsOn: false,
    interestJudge: "photo",  // interests judged by "photo" or "both" (photo, then title)
    interestsOwn: false,     // judge by imageInterests (your own descriptions), not the list
    imageInterests: [],
    // interests mode: things that look like an interest but aren't wanted
    // (street motorcycles next to dirt bikes): they compete with the interests
    imageAvoid: [],
    imageThreshold: 0.5,   // hide when blockShare >= this
    imageSimilarity: 0.9,  // hide when this similar to a dismissed listing
    // "What I'm looking for": My picks' searches, and what the image filter
    // keeps in interests mode (wanted.js turns each line into a description)
    mySearches: globalThis.MPLENS_WANTED.DEFAULT
  };

  // settings that decide whether a card is hidden; changing any of them (or
  // the radius center) invalidates the remembered rule rejections
  const RULE_KEYS = [
    "locationAllow", "locationBlock", "keywordsExclude", "keywordsInclude",
    "priceMin", "priceMax", "hideUnknownLocation", "hideShipped", "radiusEnabled", "radiusMiles",
    "hideSponsored", "recency"
  ];
  const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const CACHE_MAX = 5000;
  const GEO_RETRY_MS = 60 * 1000;

  let settings = { ...DEFAULTS };
  let center = null;                 // {lat, lon, label}
  let ready = false;                 // settings + caches loaded
  const geoMap = new Map();          // placeLower -> {lat,lon} | null(miss) | {error, until}
  const pending = new Set();         // places being geocoded

  let dismissed = {};                // listingId -> {t, title}
  let allowed = {};                  // listingId -> {t, title}: "always show"
  let ruleSig = "";                  // signature of the rules `rejected` was built under
  let rejected = new Map();          // listingId -> [time rejected, reason] (or the time alone: before 1.3.1)
  const rejTime = (v) => (Array.isArray(v) ? v[0] : v);
  const rejWhy = (v) => (Array.isArray(v) ? v[1] : null);
  let rejectedDirty = false;

  // Image filter categories (image-categories.js, loaded before this script)
  const IMAGE_CATEGORIES = globalThis.MPLENS_IMAGE_CATEGORIES;
  // descriptions sent to the service, and which category each belongs to:
  // the ones you chose, then the learned ones
  function imagePromptList() {
    const { list, owner } = globalThis.mplensChosenPrompts(settings);
    if (settings.imageLearn) {
      for (const c of learnedCats) {
        if ((settings.imageLearnedOff || []).includes(c.key)) continue;
        for (const p of c.prompts) {
          if (!list.includes(p)) { list.push(p); owner.push("learned:" + c.key); }
        }
      }
    }
    return { list, owner };
  }

  // Categories the image service learned from your dismissals (GET /learned):
  // [{key, label, prompts, dismissed, kept}]. Refreshed on load and after each
  // dismissal; a change rescores the page.
  let learnedCats = [];
  // Scoring waits for the first answer (or LEARNED_WAIT_MS), so a card isn't
  // shown and then hidden once the learned categories arrive. The last answer
  // is kept (storage.local learnedCache), so pages after the first don't wait:
  // they start from it and rescore only if the fresh answer differs.
  let learnedReady = false;
  const LEARNED_WAIT_MS = 1500;
  function learnedArrived() {
    if (learnedReady) return;
    learnedReady = true;
    fullPass();                                // score the cards that waited
    tell(recheckFns, null);
  }
  // the model in this browser takes a second or two to load: start it now,
  // while Facebook is still building the feed
  function warmModel() {
    if (!settings.imageFilter) return;
    try { chrome.runtime.sendMessage({ type: "imageHealth", load: true }, () => void chrome.runtime.lastError); } catch (e) {}
  }

  function fetchLearned() {
    if (!settings.imageFilter) return;
    if (!learnedReady) setTimeout(learnedArrived, LEARNED_WAIT_MS);
    const sentAt = now();
    try {
      chrome.runtime.sendMessage({ type: "imageLearned" }, (r) => {
        const ok = !chrome.runtime.lastError && r && !r.error && Array.isArray(r.learned);
        const log = { sentAt, ms: now() - sentAt, ok, error: r && r.error ? r.code || "error" : undefined };
        if (r && r.error) setImgProblem({ code: r.code, message: r.error });
        if (ok) {
          const keys = (list) => list.map((c) => c.key + c.prompts.length).join("|");
          const changed = keys(r.learned) !== keys(learnedCats);
          learnedCats = r.learned;
          if (changed) chrome.storage.local.set({ learnedCache: { engine: "browser", list: r.learned } });
          // keep the current verdicts until the new ones arrive (clearing them
          // turned every card back into a placeholder, which moved them)
          if (changed && learnedReady) rescoreImages();
          log.changed = changed;
          log.categories = r.learned.map((c) => c.key);
        }
        if (imgTiming.learned.length < 20) imgTiming.learned.push(log);
        learnedArrived();
      });
    } catch (e) { learnedArrived(); }
  }

  // image filter verdicts for this page: listingId ->
  //   {state: "pending"|"done"|"error", res, url, title, stale}
  const imgVerdicts = new Map();
  let imgQueue = new Map();
  let imgTimer = null;
  let imgDownUntil = 0;                 // service unreachable: skip until then
  // why the image filter isn't working right now ({code, message}), or null.
  // Shown on the launcher pill and in the hidden list; cleared by a success.
  let imgProblem = null;
  function setImgProblem(p) {
    const changed = JSON.stringify(p) !== JSON.stringify(imgProblem);
    imgProblem = p;
    if (changed) scheduleBadge();
  }
  // ~50 ms a photo on a laptop's graphics chip: small batches, so cards fill
  // in as they're done, and a long wait (the background gives up first, with
  // a reason; the first photos wait for the model to load)
  const imgTimeoutMs = () => 30000;
  const imgBatch = () => 8;
  const IMG_RETRY_MS = 30 * 1000;
  // the model in this browser is still loading (a few seconds from its cache,
  // longer the first time it downloads): cards wait for it, asking again every
  // few seconds, for up to a minute; then they're shown and checked when it's ready
  const IMG_LOADING_RETRY_MS = 3 * 1000;
  const IMG_LOADING_MAX_MS = 60 * 1000;
  let imgLoadingSince = 0;
  let imgRetryTimer = null;
  const modelLoading = () => !!imgProblem && imgProblem.code === "loading" && imgLoadingSince > 0 &&
    Date.now() - imgLoadingSince < IMG_LOADING_MAX_MS;
  const IMG_SRC_WAIT_MS = 1500;

  const ITEM_SEL = 'a[href*="/marketplace/item/"]';
  const NOISE = [
    "ships to you", "just listed", "free shipping", "shipping available",
    "you may also like", "sponsored", "new listing", "price drop"
  ];

  const root = document.documentElement;
  root.classList.add("mplens-gate");

  /* ---------- optional timing log ----------
   * Popup → Display → Debug mode: logs "[mplens] …" lines with timings (ms
   * since navigation start), saves a debug report to storage.local every 20 s
   * and turns on the page probe (page-hooks.js). */
  // Debug mode is the popup's "Debug mode" setting (applied once settings load)
  let DEBUG = false;
  const perf = {
    ready: null, firstCardInDom: null, firstCardShown: null,
    callbacks: 0, records: 0, callbackMs: 0, slowestCallbackMs: 0,
    cardsProcessed: 0, processMs: 0, fallbackCells: 0, unrendered: 0, adTiles: 0
  };
  const work = [];                  // debug: this script's slower callbacks {t, ms}
  // debug: every page-change callback and layout pass, for "what's busy
  // while the page sits idle" (the last 30 s, in the report)
  const recentMuts = [], recentPasses = [];
  const pushRing = (arr, rec) => { arr.push(rec); if (arr.length > 3000) arr.shift(); };
  // what kind of change Facebook made: type, attribute, inside a card or not
  function mutationKind(m) {
    const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
    const where = !t ? "?" : t.closest(ITEM_SEL) ? "card" : t.closest(".mplens-row") ? "row" : "page";
    return `${m.type}${m.attributeName ? ":" + m.attributeName : ""} ${where}`;
  }
  let workDepth = 0;
  function noteWork(t0) {
    const dt = performance.now() - t0;
    if (dt >= 5) { work.push({ t: Math.round(t0), ms: Math.round(dt) }); if (work.length > 600) work.shift(); }
  }
  // debug: time fn when it isn't called from inside other timed work
  function timed(fn) {
    return function (...args) {
      if (!DEBUG || workDepth) return fn.apply(this, args);
      workDepth++;
      const t0 = performance.now();
      try { return fn.apply(this, args); } finally { workDepth--; noteWork(t0); }
    };
  }
  const now = () => Math.round(performance.now());
  function perfReport(label) {
    const paint = Object.fromEntries(performance.getEntriesByType("paint")
      .map((e) => [e.name, Math.round(e.startTime)]));
    const round = (o) => Object.fromEntries(Object.entries(o)
      .map(([k, v]) => [k, typeof v === "number" ? Math.round(v) : v]));
    console.log(`[mplens] ${label} ` + JSON.stringify({ ...round(perf), paint }));
  }
  let debugTimers = null;
  function startDebug() {
    DEBUG = true;
    if (debugTimers) return;
    console.log("[mplens] debug on; content script started at " + now() + "ms");
    const begin = () => {
      debugTimers = [
        setTimeout(() => perfReport("3s after load"), 3000),
        setTimeout(() => { perfReport("10s after load"); saveStructureReport(); }, 10000),
        // keep the report current while you scroll
        setInterval(saveStructureReport, 20000)
      ];
    };
    debugTimers = [];
    if (document.readyState === "complete") begin();
    else window.addEventListener("load", begin, { once: true });
  }
  function stopDebug() {
    DEBUG = false;
    (debugTimers || []).forEach((t) => { clearTimeout(t); clearInterval(t); });
    debugTimers = null;
  }
  // apply the popup setting; page-hooks.js (page context) starts recording on cue
  function syncDebug() {
    try { localStorage.removeItem("mplensDebug"); } catch (e) {}   // old mechanism
    if (settings.debug) {
      startDebug();
      document.dispatchEvent(new CustomEvent("mplens-probe-on"));
    } else {
      stopDebug();
    }
  }

  const SHOW = { hide: false };
  const PENDING = { hide: false, pending: true };
  const UNRENDERED = { hide: false, pending: true, unrendered: true };
  const REVEALED = { hide: false, revealed: true };

  // Ad labels: a line that is just "Ad" or "Sponsored". Facebook puts a
  // zero-width space in front of "Ad", so those characters are stripped first.
  const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff]/g;
  const AD_LINE = /^(ad|sponsored)$/i;

  /* ---------- state: settings, center, memory ---------- */
  async function loadState() {
    const [s, local] = await Promise.all([
      chrome.storage.sync.get(DEFAULTS),
      chrome.storage.local.get(["geoCenter", "dismissed", "allowed", "ruleCache", "learnedCache", "freshRecipe", "freshWay", "freshDoubt", "freshOwn", "freshSent", "fbSent", "freshSince", "freshLimitLog", "freshLimited", "picksOn"])
    ]);
    picksSelected = !!local.picksOn;
    freshRecipe = local.freshRecipe || null;
    freshWay = local.freshWay || null;
    freshDoubt = !!local.freshDoubt;
    if (Array.isArray(local.freshOwn)) freshOwn = local.freshOwn;
    if (Array.isArray(local.freshSent)) freshSent = local.freshSent;
    if (Array.isArray(local.fbSent)) fbSent = local.fbSent;
    if (Array.isArray(local.freshLimitLog)) freshLimitLog = local.freshLimitLog;
    freshSince = local.freshSince || 0;
    freshLimited = local.freshLimited || 0;
    settings = { ...DEFAULTS, ...s };
    const lc = local.learnedCache;
    if (lc && lc.engine === "browser" && Array.isArray(lc.list)) {     // not the old GPU server's
      learnedCats = lc.list;
      learnedReady = true;
    }
    center = local.geoCenter || null;
    dismissed = local.dismissed || {};
    allowed = local.allowed || {};
    ruleSig = computeSig();
    rejected = new Map();
    const rc = local.ruleCache;
    if (rc && rc.sig === ruleSig && rc.rejected) {
      const cutoff = Date.now() - CACHE_TTL_MS;
      for (const [id, t] of Object.entries(rc.rejected)) {
        if (rejTime(t) > cutoff) rejected.set(id, t);
      }
    } else if (rc) {
      chrome.storage.local.remove("ruleCache");   // built under other filters
    }
  }

  function computeSig() {
    const o = {};
    for (const k of RULE_KEYS) o[k] = settings[k];
    o.center = settings.radiusEnabled && center ? [center.lat, center.lon] : null;
    return JSON.stringify(o);
  }

  // drop remembered rejections if the rules they were made under have changed
  function refreshSig() {
    const sig = computeSig();
    if (sig === ruleSig) return;
    ruleSig = sig;
    rejected = new Map();
    rejectedDirty = false;
    clearTimeout(persistTimer);
    try { chrome.storage.local.set({ ruleCache: { sig, rejected: {} } }); } catch (e) {}
  }

  let persistTimer = null;
  function rememberRejection(id, why) {
    if (rejected.has(id)) return;
    rejected.set(id, [Date.now(), why]);
    rejectedDirty = true;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persistRejected, 1000);
  }

  // merge with what other tabs have stored under the same rules, then prune
  async function persistRejected() {
    if (!rejectedDirty) return;
    rejectedDirty = false;
    const sig = ruleSig;
    try {
      const { ruleCache } = await chrome.storage.local.get("ruleCache");
      if (sig !== ruleSig) return;
      const merged = ruleCache && ruleCache.sig === sig && ruleCache.rejected
        ? { ...ruleCache.rejected } : {};
      for (const [id, t] of rejected) merged[id] = t;
      const cutoff = Date.now() - CACHE_TTL_MS;
      let entries = Object.entries(merged).filter(([, t]) => rejTime(t) > cutoff);
      if (entries.length > CACHE_MAX) {
        entries = entries.sort((a, b) => rejTime(b[1]) - rejTime(a[1])).slice(0, CACHE_MAX);
      }
      await chrome.storage.local.set({ ruleCache: { sig, rejected: Object.fromEntries(entries) } });
    } catch (e) {}
  }

  // memory first so the page reacts at once, then merge into storage
  function setDismissed(id, entry) {
    const next = { ...dismissed };
    if (entry) next[id] = entry; else delete next[id];
    dismissed = next;
    return storeEntry("dismissed", id, entry);
  }

  function setAllowed(id, entry) {
    const next = { ...allowed };
    if (entry) next[id] = entry; else delete next[id];
    allowed = next;
    return storeEntry("allowed", id, entry);
  }

  async function storeEntry(key, id, entry) {
    try {
      const { [key]: stored = {} } = await chrome.storage.local.get(key);
      if (entry) stored[id] = entry; else delete stored[id];
      await chrome.storage.local.set({ [key]: stored });
    } catch (e) {}
  }

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (!ready) return;
    if (area === "sync") {
      const lookedFor = JSON.stringify(MPLENS_WANTED.interests(settings));
      for (const k of Object.keys(changes)) {
        settings[k] = changes[k].newValue ?? DEFAULTS[k];
      }
      // (a line added that looks like one already there changes nothing)
      const interestsNew = JSON.stringify(MPLENS_WANTED.interests(settings)) !== lookedFor;
      if (changes.imagePrompts || changes.imageCategories || changes.imageFilter ||
          changes.imageLearn || changes.imageLearnedOff ||
          changes.imageInterestsOn || (settings.imageInterestsOn && interestsNew) || changes.imageAvoid || changes.interestJudge) { imgVerdicts.clear(); ruleGen++; }
      if (changes.imageInterestsOn || (settings.imageInterestsOn && interestsNew)) fetchLearned();
      if (changes.imageInterestsOn || changes.imageFilter) ruleKeyHere = imageRuleKey();
      if (changes.imageFilter) { setImgProblem(null); imgDownUntil = 0; fetchLearned(); }
      if (changes.debug) syncDebug();
      settingsChanged();
      return;
    }
    if (area !== "local") return;
    if (changes.freshRecipe) freshRecipe = changes.freshRecipe.newValue || null;
    if (changes.freshWay) freshWay = changes.freshWay.newValue || null;
    if (changes.freshDoubt) freshDoubt = !!changes.freshDoubt.newValue;
    if (changes.freshSent) freshSent = changes.freshSent.newValue || [];
    if (changes.fbSent) fbSent = changes.fbSent.newValue || [];
    if (changes.freshSince) freshSince = changes.freshSince.newValue || 0;
    if (changes.freshLimitLog) freshLimitLog = changes.freshLimitLog.newValue || [];
    if (changes.freshLimited) freshLimited = changes.freshLimited.newValue || 0;
    if (changes.geoCenter) {
      center = changes.geoCenter.newValue || null;
      settingsChanged();
    }
    let rerun = false;
    if (changes.dismissed) {
      dismissed = changes.dismissed.newValue || {};
      rerun = true;
    }
    if (changes.allowed) {
      allowed = changes.allowed.newValue || {};
      rerun = true;
    }
    if (changes.ruleCache) {
      const rc = changes.ruleCache.newValue;
      if (!rc) {                                   // "Forget" in the popup
        rejected = new Map();
        rejectedDirty = false;
        clearTimeout(persistTimer);
        rerun = true;
      } else if (rc.sig === ruleSig && rc.rejected) {
        for (const [id, t] of Object.entries(rc.rejected)) {
          if (!rejected.has(id)) rejected.set(id, t);
        }
      }
    }
    if (rerun) fullPass();
  });

  /* ---------- searches of the extension's own (My picks) ----------
   * docs/superpowers/specs/2026-12-22-fresh-feed-design.md. page-hooks.js
   * (the page's world) notes the shape of Facebook's search request on a
   * search page: the "recipe" (query id and variables, no tokens), kept in
   * chrome.storage.local. With it, picks.js asks searches of its own from
   * the home page (askFresh): page-hooks.js sends them with the session's
   * parameters, which never leave that script. */
  let picksSelected = false;         // My picks is the home page's view (picks.js; storage.local "picksOn")
  let freshRecipe = null;            // { url, doc_id, variables, …, at }
  let freshWay = null;               // where the session's parameters came from when it last worked: A, A2, B, C
  let freshDoubt = false;            // that way was refused once since ("freshDoubt")
  let freshOwn = [];                 // Facebook's own search page's last requests (debug report; "freshOwn")
  const RECIPE_FIELDS = ["url", "doc_id", "variables", "fb_api_req_friendly_name", "fb_api_caller_class", "server_timestamps"];
  // the search itself, whichever page of it was asked
  const recipeSearch = (r) => {
    try { const v = JSON.parse(r.variables); delete v.cursor; return r.doc_id + JSON.stringify(v); } catch (e) { return null; }
  };
  document.addEventListener("mplens-fresh-recipe", (e) => {
    let r;
    try { r = JSON.parse(e.detail); } catch (err) { return; }
    if (!r || typeof r.doc_id !== "string" || typeof r.variables !== "string") return;
    const recipe = { at: Date.now() };
    for (const k of RECIPE_FIELDS) if (typeof r[k] === "string") recipe[k] = r[k];
    // each "load more" of one search has the same recipe: written once
    if (freshRecipe && recipeSearch(freshRecipe) === recipeSearch(recipe)) return;
    freshRecipe = recipe;
    try { chrome.storage.local.set({ freshRecipe: recipe }); } catch (err) {}
  });

  // Facebook's own search page's last few requests and answers, for the
  // debug report (to compare with My picks'): storage.local "freshOwn"
  document.addEventListener("mplens-fresh-own", (e) => {
    let o;
    try { o = JSON.parse(e.detail); } catch (err) { return; }
    if (!o || typeof o !== "object") return;
    fbSent = lastDay([...fbSent, Date.now()]);
    try { chrome.storage.local.set({ fbSent }); } catch (err) {}
    if ((o.errors || []).some((x) => RATE_LIMIT.test(x))) setLimited(true, "Facebook's search page");
    else if (o.listings > 0) setLimited(false);
    freshOwn = [...freshOwn, { at: Date.now(), ...o }].slice(-12);
    try { chrome.storage.local.set({ freshOwn }); } catch (err) {}
  });

  // Marketplace's home (Today's picks), the only place My picks is:
  // /marketplace, or /marketplace/<place id>/
  // where Facebook keeps the place picked earlier (a numeric id; same rule in
  // page-hooks.js, which sends My picks' searches only from here). Not search,
  // item, category or your own pages.
  const onHome = () => /^\/marketplace(?:\/\d+)?\/?$/.test(location.pathname) && !new URL(location.href).searchParams.has("query");

  // Facebook limits how many searches an account makes. On Dec 23 2026 the
  // owner's was refused ("Rate limit exceeded", a 200 with no listings, on
  // Facebook's own search page too) for about a day, after several hundred in
  // about two hours. The real limit isn't known, so My picks has none of its
  // own (it had 90, then 150 an hour, until Dec 26 2026: ordinary use reached
  // both): every search is counted, and the counts are kept when Facebook
  // refuses one (freshLimitLog, debug report). Nothing is sent once it has,
  // until a search page of Facebook's own shows listings again, a try with
  // Check again (probe) is answered, or LIMIT_MS have passed.
  const HOUR_MS = 3600000, LIMIT_MS = 24 * HOUR_MS;
  const RATE_LIMIT = /rate limit/i;
  let freshSent = [];                // when each search was sent, the last day's (storage.local "freshSent")
  let fbSent = [];                   // the same for Facebook's own search page's requests ("fbSent")
  let freshSince = 0;                // counting whole days since ("freshSince"): earlier counts are short
  let freshLimitLog = [];            // each time Facebook refused: { at, by, mine, facebooks, clearedAt } ("freshLimitLog")
  let freshLimited = 0;              // when Facebook last refused one for the limit; 0: it isn't ("freshLimited")
  const lastDay = (list) => list.filter((t) => t > Date.now() - LIMIT_MS).sort((a, b) => a - b);
  function countSent(list) {
    const within = (ms) => list.filter((t) => t > Date.now() - ms).length;
    return { tenMinutes: within(HOUR_MS / 6), hour: within(HOUR_MS), twoHours: within(2 * HOUR_MS), day: within(LIMIT_MS) };
  }
  // by: whose search was refused, "My picks" or "Facebook's search page"
  function setLimited(on, by) {
    if (!on && !freshLimited) return;
    const now = Date.now();
    if (on && !(freshLimited && now - freshLimited < LIMIT_MS)) {
      freshLimitLog = [...freshLimitLog, { at: now, by, mine: countSent(freshSent), facebooks: countSent(fbSent), countingSince: freshSince || null }].slice(-20);
    } else if (!on && freshLimitLog.length && !freshLimitLog[freshLimitLog.length - 1].clearedAt) {
      freshLimitLog = [...freshLimitLog.slice(0, -1), { ...freshLimitLog[freshLimitLog.length - 1], clearedAt: now }];
    }
    freshLimited = on ? now : 0;
    try {
      chrome.storage.local.set({ freshLimitLog, ...(on ? { freshLimited } : {}) });
      if (!on) chrome.storage.local.remove("freshLimited");
    } catch (err) {}
  }
  function saveSent(list) {
    freshSent = lastDay(list);
    if (!freshSince) freshSince = Date.now();
    try { chrome.storage.local.set({ freshSent, freshSince }); } catch (err) {}
  }
  function freshBudget() {
    return { limited: freshLimited && Date.now() - freshLimited < LIMIT_MS ? freshLimited : 0,
             mine: countSent(freshSent), facebooks: countSent(fbSent), atLimit: freshLimitLog[freshLimitLog.length - 1] || null };
  }

  const FRESH_ANSWER_MS = 90000;     // page-hooks.js may wait a minute for a request of Facebook's to copy from
  const freshWaiting = new Map();    // reqId -> resolve
  let freshSeq = 0;
  document.addEventListener("mplens-fresh-answer", (e) => {
    let a;
    try { a = JSON.parse(e.detail); } catch (err) { return; }
    const done = a && freshWaiting.get(a.reqId);
    if (done) done(a);
  });
  // One page of one search: newest first, or sort "suggested" (Facebook's
  // own order); price [low, high] in cents (a price band). Resolves with
  // page-hooks.js's answer: { way, tried, listings, endCursor, hasNext,
  // empty, error }; way is set when Facebook answered, also with nothing
  // found (empty). unsent: it never went to Facebook. days: how many to ask
  // for, null for listings of any age.
  // By default: "Suggested" with a date limit gave 15 listings a search and
  // no second page (Dec 22 2026), so the limit goes only when the owner set
  // one ("Listed within"). Newest first always has one.
  function askFresh({ query, cursor = null, sort = null, price = null, probe = false,
                      days = fbDays() || (sort === "suggested" ? null : 7) }) {
    const none = (error, unsent = true) => ({ way: null, tried: [], listings: [], endCursor: null, hasNext: false, error, unsent });
    if (!freshRecipe) return Promise.resolve(none("no recipe"));
    if (!onHome() || document.hidden) return Promise.resolve(none("left the page"));
    const budget = freshBudget();
    if (budget.limited && !probe) return Promise.resolve(none("Rate limit exceeded"));
    const recipe = {};
    for (const k of RECIPE_FIELDS) if (k in freshRecipe) recipe[k] = freshRecipe[k];
    const at = Date.now(), reqId = `${at}-${++freshSeq}`;
    saveSent([...freshSent, at]);
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(none("no answer", false)), FRESH_ANSWER_MS);
      const finish = (a) => {
        clearTimeout(timer);
        freshWaiting.delete(reqId);
        // (the answer came through a page event: taken for no more than it should be)
        a.listings = Array.isArray(a.listings) ? a.listings.filter((l) => l && typeof l.id === "string" && /^\d+$/.test(l.id)) : [];
        if (!Array.isArray(a.tried)) a.tried = [];
        // counted as one when asked: it may have been none, or several (each way tried)
        const answers = a.tried.filter((t) => t && t.status != null).length;
        a.unsent = !!a.error && !answers && !/^(no answer|the request failed)/.test(a.error);
        if (a.unsent) { const i = freshSent.indexOf(at); if (i >= 0) saveSent(freshSent.filter((_, k) => k !== i)); }
        else if (answers > 1) saveSent([...freshSent, ...Array(answers - 1).fill(at)]);
        if (RATE_LIMIT.test(a.error || "")) setLimited(true, "My picks");
        else if (a.way && at >= freshLimited) setLimited(false);
        if (a.way && a.way !== freshWay) { freshWay = a.way; try { chrome.storage.local.set({ freshWay }); } catch (err) {} }
        if (a.way && freshDoubt) { freshDoubt = false; try { chrome.storage.local.remove("freshDoubt"); } catch (err) {} }
        resolve(a);
      };
      freshWaiting.set(reqId, finish);
      document.dispatchEvent(new CustomEvent("mplens-fresh-ask", { detail: JSON.stringify({
        reqId, recipe, query, cursor, sort, price, way: freshWay || null, days }) }));
    });
  }

  // Facebook refused every search of a run (answered, but with an error or
  // something else). The recipe is forgotten: nothing more is sent until a
  // search page of Facebook's own has taught a new one. A way of getting
  // the session's parameters that has worked is kept: when Facebook is
  // refusing, the other ways (other shapes of request) aren't what to send
  // next. Only if it is refused again with the new recipe is it forgotten
  // (the recipe kept), and the next run's first search tries them all. Not
  // for searches that were never sent (no parameters yet, the page left).
  function freshRefused() {
    if (freshWay && freshDoubt) {
      freshWay = null; freshDoubt = false;
      try { chrome.storage.local.remove(["freshWay", "freshDoubt"]); } catch (err) {}
      return;
    }
    if (freshWay) { freshDoubt = true; try { chrome.storage.local.set({ freshDoubt: true }); } catch (err) {} }
    freshRecipe = null;
    try { chrome.storage.local.remove("freshRecipe"); } catch (err) {}
  }
  function freshReport() {
    return { facebooksOwnSearch: freshOwn.map((o) => ({ ...o, minutesAgo: Math.round((Date.now() - o.at) / 60000), at: undefined })), recipe: freshRecipe && { ageMinutes: Math.round((Date.now() - freshRecipe.at) / 60000), query: freshRecipe.fb_api_req_friendly_name },
             way: freshWay, wayRefusedOnce: freshDoubt, searchesSent: { mine: countSent(freshSent), facebooks: countSent(fbSent), countingSinceHours: freshSince ? Math.round((Date.now() - freshSince) / HOUR_MS * 10) / 10 : null },
             refusedForTheLimit: freshLimitLog.map((l) => ({ ...l, at: new Date(l.at).toISOString(), clearedAfterHours: l.clearedAt ? Math.round((l.clearedAt - l.at) / HOUR_MS * 10) / 10 : null, clearedAt: undefined,
               countingSince: undefined, countedHoursBefore: l.countingSince ? Math.round((l.at - l.countingSince) / HOUR_MS * 10) / 10 : null })),
             limitedMinutesAgo: freshLimited ? Math.round((Date.now() - freshLimited) / 60000) : null };
  }

  function settingsChanged() {
    refreshSig();
    syncRootClasses();
    reconcileUrl();
    fullPass(true);
    scheduleBadge();                          // the pill shows on/off and the count
    tell(settingsFns);
  }

  // Facebook changes pages without reloading, so this script keeps running
  // after you leave Marketplace: the badge and its panels are hidden there
  function syncAway() {
    root.classList.toggle("mplens-away", !onMarketplace());
  }
  // Facebook's top-bar button leads to /marketplace?ref=app_tab (no slash)
  function onMarketplace() {
    const p = location.pathname;
    return p === "/marketplace" || p.startsWith("/marketplace/");
  }

  function syncRootClasses() {
    syncAway();
    root.classList.toggle("mplens-gate", !!settings.enabled);
    root.classList.toggle("mplens-dismiss-on", !!(settings.enabled && settings.showDismiss));
    const dates = !!(settings.enabled && settings.showDates);
    if (root.classList.contains("mplens-dates-on") !== dates) {
      root.classList.toggle("mplens-dates-on", dates);
      if (dates) refreshAllDates();
    }
    // page-hooks.js reads the dates from Facebook's data only while asked:
    // for the labels, and for "Listed within" (see evaluate)
    const want = !!(settings.enabled && (settings.showDates || settings.recency));
    if (datesAsked !== want) {
      document.dispatchEvent(new CustomEvent(want ? "mplens-dates-on" : "mplens-dates-off"));
      datesAsked = want;
    }
  }

  /* ---------- when each listing was posted ----------
   * Facebook's data has each listing's creation_time; page-hooks.js passes
   * them here (listing ID -> Unix seconds) and the age is drawn at the top
   * right of the card's photo. */
  const listedAt = new Map();
  let datesAsked = null;
  document.addEventListener("mplens-dates", (e) => {
    let got;
    try { got = JSON.parse(e.detail); } catch (err) { return; }
    const fresh = [];
    for (const [id, t] of Object.entries(got)) {
      if (listedAt.get(id) !== t) { listedAt.set(id, t); fresh.push(id); }
    }
    // cards drawn before their dates arrived: with "Listed within" they're
    // checked again (which labels the ones still shown), else just labelled
    if (!ready) return;
    const recheck = [];
    for (const id of fresh) {
      for (const a of document.querySelectorAll(`a[href*="/marketplace/item/${id}"]`)) {
        if (settings.recency) { if (a.dataset.mplens !== "hide") recheck.push(a); continue; }
        if (!settings.showDates) continue;
        const c = cellFor(a);
        if (!c.fallback && a.dataset.mplens === "show") ensureDate(c.cell, id);
      }
    }
    if (recheck.length) processAnchors(recheck);
  });
  function ageLabel(t) {
    const d = Math.max(0, Date.now() / 1000 - t);
    if (d < 3600) return Math.max(1, Math.round(d / 60)) + "m";
    if (d < 86400) return Math.round(d / 3600) + "h";
    if (d < 14 * 86400) return Math.round(d / 86400) + "d";
    if (d < 60 * 86400) return Math.round(d / (7 * 86400)) + "w";
    if (d < 365 * 86400) return Math.round(d / (30 * 86400)) + "mo";
    return Math.round(d / (365 * 86400)) + "y";
  }
  function renderAge(tag) {
    const t = +tag.dataset.t;
    tag.textContent = ageLabel(t);
    tag.title = "Listed " + new Date(t * 1000).toLocaleString(undefined,
      { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    tag.classList.toggle("mplens-age-new", Date.now() / 1000 - t < 86400);
  }
  function ensureDate(cell, id) {
    if (!settings.showDates || !id) return;
    const t = listedAt.get(id);
    if (t == null) return;
    let tag = cell.querySelector(":scope > .mplens-age");
    if (!tag) {
      // positioned against the card (a static flex item: making it relative
      // moves nothing), inside its padding, so it sits on the photo's corner
      if (getComputedStyle(cell).position === "static") cell.classList.add("mplens-pos");
      const cs = getComputedStyle(cell);
      tag = document.createElement("span");
      tag.className = "mplens-age";
      tag.style.top = `calc(${cs.paddingTop} + 8px)`;
      tag.style.right = `calc(${cs.paddingRight} + 8px)`;
      cell.prepend(tag);
    }
    if (tag.dataset.t !== String(t)) { tag.dataset.t = String(t); renderAge(tag); }
  }
  function refreshAllDates() {
    for (const tag of document.querySelectorAll(".mplens-age")) renderAge(tag);
  }
  // ages move on ("5h" becomes "6h"): relabel now and then (no animation)
  setInterval(() => { if (settings.showDates && !document.hidden) refreshAllDates(); }, 5 * 60 * 1000);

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
    if (pending.has(key)) return;
    pending.add(key);
    const done = (res) => {
      pending.delete(key);
      geoMap.set(key, res && res.error
        ? { error: true, until: Date.now() + GEO_RETRY_MS }
        : (res || null));
      processAnchors(document.querySelectorAll(ITEM_SEL + '[data-mplens="pending"]'));
      tell(recheckFns, null);
    };
    try {
      chrome.runtime.sendMessage({ type: "geocodePlace", place }, (res) => {
        done(chrome.runtime.lastError ? { error: true } : res);
      });
    } catch (e) {
      queueMicrotask(() => done({ error: true }));
    }
  }

  // -> {lat,lon} | null (place not found) | "pending" | "error"
  function geoLookup(key, place) {
    const g = geoMap.get(key);
    if (g === undefined) { requestGeo(place); return "pending"; }
    if (g && g.error) {
      if (Date.now() < g.until) return "error";
      geoMap.delete(key);
      requestGeo(place);
      return "pending";
    }
    return g;
  }

  /* ---------- parsing ---------- */
  function listingId(anchor) {
    const m = (anchor.getAttribute("href") || "").match(/\/marketplace\/item\/(\d+)/);
    return m ? m[1] : null;
  }

  // Parses are cached per anchor and reused while its text is unchanged.
  function parseCard(anchor, cell) {
    const tc = anchor.textContent;
    if (anchor.__mplens && anchor.__mplensText === tc) return anchor.__mplens;

    const inner = renderedText(anchor, cell);
    if (inner === null) return null;              // not rendered yet: can't read it

    const raw = inner.split("\n").map((l) => l.replace(ZERO_WIDTH, "").trim()).filter(Boolean);

    let price = null, loc = null, priceIdx = -1, locIdx = -1;
    raw.forEach((line, i) => {
      const low = line.toLowerCase();
      if (price === null && /(\$|£|€|₹|c\$|\bfree\b)/i.test(line)) {
        price = /free/i.test(low) ? 0 : toNumber(line);
        if (price !== null) priceIdx = i;
      }
      if (/,/.test(line) && !/\d/.test(line) && !/[$£€₹]/.test(line) &&
          /^[A-Za-zÀ-ſ .,'’\-]+,\s*[A-Za-z]{2,}\.?$/.test(line)) {
        loc = line; locIdx = i;
      }
    });

    let title = "";
    raw.forEach((line, i) => {
      if (i === priceIdx || i === locIdx) return;
      if (NOISE.includes(line.toLowerCase())) return;
      if (line.length > title.length) title = line;
    });

    const sponsored = raw.some((l) => AD_LINE.test(l));
    // shipped listings show "Ships to you" where a city would be
    const shipped = raw.some((l) => /^ships to you$/i.test(l));
    const data = { price, priceText: priceIdx >= 0 ? raw[priceIdx] : "", location: loc, title, sponsored, shipped,
                   text: raw.join(" · ").toLowerCase() };
    anchor.__mplens = data;
    anchor.__mplensText = tc;
    return data;
  }

  // innerText of `el`, or null if it isn't rendered. innerText needs layout:
  // inside a display:none container (Facebook adds its first batch of cards
  // that way) it returns all the text run together on one line. A card we hid
  // ourselves is un-hidden just for this read; nothing paints in between.
  function renderedText(el, hiddenBox) {
    // covered cards hide their content with visibility:hidden, which innerText
    // also skips, so the cover is lifted for the read too
    const lifted = ["mplens-hidden", "mplens-covered", "mplens-ghost"].filter((c) => hiddenBox.classList.contains(c));
    lifted.forEach((c) => hiddenBox.classList.remove(c));
    const text = el.checkVisibility() ? (el.innerText || "") : null;
    lifted.forEach((c) => hiddenBox.classList.add(c));
    return text;
  }

  // Cards and tiles found before Facebook renders them stay gated; this
  // checks them again as soon as they get a box.
  const renderWatch = new ResizeObserver((entries) => {
    const cards = [], tiles = [];
    for (const e of entries) {
      const box = e.target;
      if (!box.checkVisibility()) continue;
      renderWatch.unobserve(box);
      if (hasCard(box)) {
        if (box.matches(ITEM_SEL)) cards.push(box);
        else cards.push(...box.querySelectorAll(ITEM_SEL));
      } else {
        tiles.push(box);
      }
    }
    if (cards.length) processAnchors(cards);
    tiles.forEach(checkTile);
    if (tiles.length) { compactIfDirty(); scheduleBadge(); }
  });

  function toNumber(str) {
    const m = str.replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
    return m ? parseFloat(m[1]) : null;
  }

  /* ---------- matching ---------- */
  // -> {hide, pending?, cacheable?}. cacheable = safe to remember by listing ID:
  // only decisions made from a fully rendered card (location and price read),
  // never "no readable location", which may just mean the text hadn't loaded.
  // "Listed within": a listing's date usually comes with Facebook's answer,
  // read once the answer is complete, while Facebook draws each listing as
  // the answer streams in. A card without its date waits for it (shown and
  // then hidden as too old, it left a hole on screen: Today's picks full of
  // gaps, Dec 22 2026), but not for ever: some listings have none.
  const DATE_WAIT_MS = 8000;
  const dateWait = new Map();                  // listing ID -> first checked
  function waitingForDate(id) {
    if (!recencyApplies() || !id || listedAt.has(id)) return false;
    const now = Date.now();
    if (!dateWait.has(id)) {
      dateWait.set(id, now);
      setTimeout(() => {
        const waiting = [...document.querySelectorAll(`a[href*="/marketplace/item/${id}"]`)]
          .filter((a) => a.dataset.mplens === "pending");
        if (waiting.length) processAnchors(waiting);
      }, DATE_WAIT_MS + 50);
    }
    return now - dateWait.get(id) < DATE_WAIT_MS;
  }

  // "Listed within" is for browsing: on a search you want the thing you
  // searched for, however long ago it was listed ("evoc pro bike bag", Dec 23
  // 2026: the three Evoc bags, 1 day to a week old, were all hidden at 12 hours
  // while Facebook, asked for a day, still returned them). Facebook's own
  // "Date listed" on a search page still works (reconcileUrl).
  function recencyApplies() { return !!settings.recency && !onSearchPage(); }

  function evaluate(d, id) {
    const r = evaluateRules(d, id);
    return !r.hide && !r.pending && waitingForDate(id) ? PENDING : r;
  }

  function evaluateRules(d, id) {
    const loc = (d.location || "").toLowerCase();
    const complete = !!d.location && d.price !== null;
    const hide = (cacheable, reason) => ({ hide: true, cacheable: cacheable && complete, reason });

    if (settings.hideSponsored && d.sponsored) return { hide: true, cacheable: true, reason: "sponsored" };
    if (settings.hideShipped && d.shipped) return hide(false, "shipped");
    // no city and not shipped: a group post ("posted in" a group's name) or
    // a location we can't read
    const unknown = !d.location && !d.shipped;

    if (settings.locationBlock.length && loc &&
        settings.locationBlock.some((b) => loc.includes(b))) return hide(true, "location-block");

    if (settings.locationAllow.length) {
      if (!loc) { if (unknown && settings.hideUnknownLocation) return hide(false, "no-location"); }
      else if (!settings.locationAllow.some((a) => loc.includes(a))) return hide(true, "location-allow");
    } else if (unknown && settings.hideUnknownLocation && !settings.radiusEnabled) {
      return hide(false, "no-location");
    }

    if (settings.keywordsExclude.length &&
        settings.keywordsExclude.some((k) => d.text.includes(k))) return hide(true, "keyword-exclude");
    if (settings.keywordsInclude.length &&
        !settings.keywordsInclude.some((k) => d.text.includes(k))) return hide(true, "keyword-include");

    if (d.price !== null) {
      if (settings.priceMin != null && d.price < settings.priceMin) return hide(true, "price");
      if (settings.priceMax != null && d.price > settings.priceMax) return hide(true, "price");
    }

    // "Listed within": Facebook ignores daysSinceListed on Today's picks, so
    // it's checked here too. No date known yet: see waitingForDate
    if (recencyApplies() && id) {
      const t = listedAt.get(id);
      if (t != null && Date.now() / 1000 - t > settings.recency * 86400) return hide(true, "age");
    }

    // radius last, so cards the cheaper rules already reject cost no lookups
    if (settings.radiusEnabled && center) {
      if (!d.location) {
        if (unknown && settings.hideUnknownLocation) return hide(false, "no-location");
      } else {
        const g = geoLookup(loc, d.location);
        if (g === "pending") return PENDING;     // stays gated until it resolves
        if (g === "error") return SHOW;          // lookup failed: show, retry later
        if (!g) { if (settings.hideUnknownLocation) return hide(true, "geocode-miss"); }
        else if (haversineMiles(center, g) > settings.radiusMiles) return hide(true, "radius");
      }
    }
    return SHOW;
  }

  // Facebook repeats listings in the feed: the same one again, or a seller's
  // repost under a new ID (same title, price and place). The first copy on the
  // page stays; later ones are hidden. Only within this page: never remembered.
  const firstById = new Map(), firstByText = new Map();   // key -> first anchor
  function isRepeat(map, key, anchor) {
    if (!key) return false;
    const first = map.get(key);
    if (first && first !== anchor && first.isConnected) {
      if (first.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING) return true;
      // this copy comes first on the page: it stays, the other is checked again
      map.set(key, anchor);
      setTimeout(() => processAnchors([first]), 0);
      return false;
    }
    map.set(key, anchor);
    return false;
  }
  const repeatText = (d) => (d.title && d.title.length >= 4 && d.price !== null
    ? [d.title.toLowerCase().replace(/\s+/g, " ").trim(), d.price, (d.location || "").toLowerCase()].join("|") : null);

  function decide(anchor, cell) {
    if (!settings.enabled) return SHOW;
    const id = listingId(anchor);
    if (id && revealed.has(id)) return REVEALED;   // "show" clicked: until reload or "hide again"
    if (id && allowed[id]) return SHOW;            // "always show"
    if (id && dismissed[id]) return { hide: true, reason: "dismissed" };
    // remembered by reason; on a search only what applies there (an entry
    // from before reasons were kept may be "age": judged again there)
    const rj = id ? rejected.get(id) : undefined;
    if (rj !== undefined) {
      const why = rejWhy(rj);
      if (!onSearchPage() || (why && why !== "age")) return { hide: true, reason: why || "remembered" };
    }
    if (settings.hideRepeats && id && isRepeat(firstById, id, anchor)) return { hide: true, reason: "repeat" };
    const d = parseCard(anchor, cell);
    if (!d) return UNRENDERED;
    if (settings.hideRepeats && isRepeat(firstByText, repeatText(d), anchor)) return { hide: true, reason: "repeat" };
    const r = evaluate(d, id);
    if (r.hide && r.cacheable && id) rememberRejection(id, r.reason);
    if (r.hide) return r;
    // still looking up the city: check the photo meanwhile, so the card isn't
    // waiting for one and then the other
    const np = noPhoto(anchor, id);
    if (np) return np;
    if (r.pending) { imageCheck(anchor, id, d); return r; }
    return imageCheck(anchor, id, d);
  }

  // A listing without a photo: the photo rules have nothing to judge, so it
  // got past "show only what I'm looking for" (Dec 26 2026, My picks). On
  // Facebook's own page the picture may only be late: the card waits a
  // moment for one before it's hidden. Not remembered.
  const PICTURE = 'img, image, video, [style*="background-image"]';
  const NO_PHOTO_WAIT_MS = 3000;
  const noPhotoSince = new Map();              // listing ID -> first seen without a picture
  function noPhoto(anchor, id) {
    if (!settings.hideNoPhoto || !id) return null;
    if (anchor.querySelector(PICTURE)) { noPhotoSince.delete(id); return null; }
    const now = Date.now();
    if (!noPhotoSince.has(id)) {
      noPhotoSince.set(id, now);
      setTimeout(() => reprocessIds([id]), NO_PHOTO_WAIT_MS + 50);
    }
    return now - noPhotoSince.get(id) < NO_PHOTO_WAIT_MS ? PENDING : { hide: true, reason: "no-photo" };
  }

  /* ---------- image filter ----------
   * Cards that pass every other rule are scored by the image service before
   * they're revealed. Verdicts are not remembered across pages (the service
   * caches embeddings, so rescoring is fast) and not added to the rule cache:
   * they depend on the dismissed examples, which change as you use ×. */
  function thumbnailUrl(anchor) {
    const img = anchor.querySelector("img");
    if (!img) return undefined;                    // no picture at all
    return img.currentSrc || img.getAttribute("src") || null;   // null: not set yet
  }

  function imageCheck(anchor, id, d) {
    return imageCheckUrl(id, () => thumbnailUrl(anchor), d.title);
  }
  // photo(): the photo's address; null: not set yet; undefined: no picture
  // at all. (Asked only when needed: for a card it is a DOM lookup.)
  function imageCheckUrl(id, photo, title) {
    if (!settings.imageFilter || !id) return SHOW;
    if (interestsApply() && MPLENS_WANTED.wrongTitle(title, settings)) return { hide: true, reason: "not-interest" };
    if (Date.now() < imgDownUntil) {
      // the filter isn't working: show the card now, check it again once it is
      if (!imgVerdicts.has(id)) imgVerdicts.set(id, { state: "error", url: photo(), title });
      return SHOW;
    }
    if (settings.imageLearn && !learnedReady) return PENDING;   // see fetchLearned
    const v = imgVerdicts.get(id);
    if (v && (v.state === "pending" || v.state === "waiting")) {
      if (v.state === "waiting" && photo()) imgVerdicts.delete(id);   // src arrived
      else return PENDING;
    }
    if (v && v.state === "error") return SHOW;
    if (v && v.state === "done") {
      if (v.stale) { v.stale = false; queueImage(id, v.url, v.title); }
      return imageVerdict(v.res, v.title);
    }
    const url = photo();
    if (url === undefined) return SHOW;
    if (url === null) {
      // thumbnail not set yet: the src change re-checks the card; if it never
      // comes, show the card anyway after a short wait
      imgVerdicts.set(id, { state: "waiting" });
      setTimeout(() => {
        const w = imgVerdicts.get(id);
        if (w && w.state === "waiting") { imgVerdicts.set(id, { state: "error" }); reprocessIds([id]); }
      }, IMG_SRC_WAIT_MS);
      return PENDING;
    }
    imgVerdicts.set(id, { state: "pending" });
    queueImage(id, url, title);
    return PENDING;
  }

  function imageVerdict(res, title) {
    if (res.blockShare != null && res.blockShare >= settings.imageThreshold) {
      const owner = imagePromptList().owner[res.prompt];
      return { hide: true, reason: owner ? "image-match:" + owner : "image-match" };
    }
    if (res.similarity != null && res.similarity >= settings.imageSimilarity) {
      return { hide: true, reason: "image-similar" };
    }
    if (interestsApply()) {
      const t = res.titleShare;
      // "photo and title": a title that's clearly something else hides a
      // listing whose photo passed (a Toyota 4Runner listed with a photo of a
      // bracket that looks like bike parts). A title alone never shows one
      // whose photo didn't: that showed "Rogue Echo Bike" (a gym bike) and
      // "Original 1965 Rocky Mountain News" (a newspaper).
      if (t != null && t < (res.titleModel === "gpu" ? TITLE_VETO : TITLE_VETO_INT8)) return { hide: true, reason: "not-interest-title" };
      // "show only" mode: hide anything whose photo isn't one of your interests
      if (res.interestShare != null && res.interestShare < settings.imageThreshold) {
        return { hide: true, reason: "not-interest" };
      }
    }
    return SHOW;
  }
  // How sure a title must be that it's something else. Measured with the
  // fp32 text model on 140 labelled titles (lab/titles.json,
  // lab/title-probe.mjs, Dec 22 2026): below 0.01 hid 43 of 61 non-interests
  // and none of 65 interests (the lowest, "2020 Transition Sentinel", 0.019).
  // The model doesn't know many bicycle model names (Pivot Switchblade 0.03,
  // Yeti SB140 0.05): those are left to the photo.
  const TITLE_VETO = 0.01;
  // the int8 text model (the default) scores titles lower: the lowest
  // interest in the same set was 0.0015 ("2016 Other mb200")
  const TITLE_VETO_INT8 = 0.001;
  // titles not read yet (the text model still downloading): checked again
  const TITLE_RECHECK_MS = 20000;
  let titleRecheckTimer = null;
  function scheduleTitleRecheck() {
    if (titleRecheckTimer) return;
    titleRecheckTimer = setTimeout(() => {
      titleRecheckTimer = null;
      const ids = [];
      for (const [id, v] of imgVerdicts) if (v.state === "done" && v.res.titlePending) { v.stale = true; ids.push(id); }
      if (ids.length) reprocessIds(ids);
    }, TITLE_RECHECK_MS);
  }

  // how long cards wait for their photo's verdict (Copy debug report, popup)
  // first: the page's first answers (the start is when things go wrong:
  // the last 50 alone hid it); learned: each learned-categories answer;
  // unshown: listings shown, then hidden without you doing anything (they
  // leave a hole on screen until the next match fills it)
  const imgTiming = { queued: new Map(), waits: [], responses: [], first: [], learned: [], unshown: [] };

  function imageTimingReport() {
    const pct = (xs, p) => (xs.length ? xs.slice().sort((a, b) => a - b)[Math.floor((xs.length - 1) * p)] : null);
    const waits = imgTiming.waits.map((w) => w.ms);
    const states = {};
    for (const v of imgVerdicts.values()) states[v.state] = (states[v.state] || 0) + 1;
    const cards = [...document.querySelectorAll(ITEM_SEL)];
    const onScreen = (a) => { const r = a.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; };
    const t = now();
    return {
      at: t, engine: "browser", interestsMode: settings.imageInterestsOn, interestsHere: interestsApply(), learnedReady,
      problem: imgProblem, downForMs: Math.max(0, imgDownUntil - Date.now()), loadingSinceMs: imgLoadingSince ? Date.now() - imgLoadingSince : 0,
      verdicts: states, waitingNow: imgTiming.queued.size,
      oldestWaitingMs: imgTiming.queued.size ? t - Math.min(...imgTiming.queued.values()) : 0,
      cards: { total: cards.length, pending: cards.filter((a) => a.dataset.mplens === "pending").length,
               pendingOnScreen: cards.filter((a) => a.dataset.mplens === "pending" && onScreen(a)).length,
               shownOnScreen: cards.filter((a) => a.dataset.mplens === "show" && onScreen(a)).length },
      waitMs: { decided: waits.length, p50: pct(waits, 0.5), p90: pct(waits, 0.9), max: pct(waits, 1) },
      recentWaits: imgTiming.waits.slice(-40),
      responses: imgTiming.responses.slice(-50),
      firstResponses: imgTiming.first,
      learned: imgTiming.learned,
      shownThenHidden: imgTiming.unshown
    };
  }

  function queueImage(id, url, title) {
    if (!imgTiming.queued.has(id)) imgTiming.queued.set(id, now());
    imgQueue.set(id, { id, image_url: url, title: title || "" });
    if (!imgTimer) imgTimer = setTimeout(flushImages, 15);   // batch a page update
  }

  function flushImages() {
    imgTimer = null;
    const items = [...imgQueue.values()];
    imgQueue = new Map();
    const n = imgBatch();
    for (let i = 0; i < items.length; i += n) sendImages(items.slice(i, i + n));
  }

  function sendImages(items) {
    let settled = false;
    const gen = ruleGen;
    const sentAt = now();
    const finish = (results, problem) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // asked under another rule (another search, the feed, other settings):
      // the cards were sent again under the new one; this answer counts for nothing
      if (gen !== ruleGen) return;
      const t = now();
      const resp = { sentAt, ms: t - sentAt, n: items.length, code: results ? null : (problem && problem.code) || "error" };
      imgTiming.responses.push(resp);
      if (imgTiming.first.length < 40) imgTiming.first.push(resp);
      if (imgTiming.responses.length > 200) imgTiming.responses.shift();
      if (results) {
        for (const it of items) {
          const q = imgTiming.queued.get(it.id);
          if (q === undefined) continue;
          imgTiming.queued.delete(it.id);
          imgTiming.waits.push({ ms: t - q, at: t });
        }
        if (imgTiming.waits.length > 1000) imgTiming.waits.splice(0, imgTiming.waits.length - 1000);
      }
      if (!results && problem && problem.code === "loading") {
        if (!imgLoadingSince) imgLoadingSince = Date.now();
        if (Date.now() - imgLoadingSince < IMG_LOADING_MAX_MS) {
          // keep these cards waiting and ask again shortly
          setImgProblem(problem);
          for (const it of items) {
            const v = imgVerdicts.get(it.id);
            if (!v || v.state !== "done") imgVerdicts.set(it.id, { state: "pending" });
          }
          setTimeout(() => { for (const it of items) queueImage(it.id, it.image_url, it.title); }, IMG_LOADING_RETRY_MS);
          return;
        }
      }
      const recovered = !!results && !!imgProblem;
      if (results) imgLoadingSince = 0;
      else {
        imgDownUntil = Date.now() + IMG_RETRY_MS;
        scheduleImgRetry(IMG_RETRY_MS);
      }
      setImgProblem(results ? null : problem || { code: "error", message: "the image filter didn't answer" });
      const byId = new Map((results || []).map((r) => [r.id, r]));
      for (const it of items) {
        const r = byId.get(it.id);
        const prev = imgVerdicts.get(it.id);
        if (r && !r.error) {
          imgVerdicts.set(it.id, { state: "done", res: r, url: it.image_url, title: it.title });
        } else if (!prev || prev.state !== "done") {
          // show it (never hold a card hostage); kept to check again later
          imgVerdicts.set(it.id, { state: "error", url: it.image_url, title: it.title });
        }
      }
      reprocessIds(items.map((it) => it.id));
      if ((results || []).some((r) => r.titlePending)) scheduleTitleRecheck();
      if (recovered) retryFailed();
    };
    const timer = setTimeout(() => finish(null, { code: "slow", message: "the image filter is too slow to answer" }), imgTimeoutMs());
    try {
      chrome.runtime.sendMessage({ type: "imageScore", items, prompts: imagePromptList().list,
                                   interests: activeInterests(), avoid: activeInterests().length ? settings.imageAvoid || [] : [],
                                   judge: settings.interestJudge === "both" ? "both" : "photo",
                                   threshold: settings.imageThreshold }, (resp) => {
        if (chrome.runtime.lastError || !resp) finish(null, { code: "error", message: "the extension's background didn't answer" });
        else if (resp.error) finish(null, { code: resp.code, message: resp.error });
        else finish(resp.results);
      });
    } catch (e) {
      finish(null, { code: "error", message: "the extension was reloaded: reload this page" });
    }
  }

  // Cards shown because the filter wasn't working get checked again: when it
  // answers again, or on a timer (nothing else would ask while you sit still).
  function scheduleImgRetry(ms) {
    clearTimeout(imgRetryTimer);
    imgRetryTimer = setTimeout(retryFailed, ms + 100);
  }

  function retryFailed() {
    clearTimeout(imgRetryTimer);
    imgRetryTimer = null;
    imgDownUntil = 0;
    // the cards stay shown while they're checked again; a verdict replaces that
    for (const [id, v] of imgVerdicts) {
      if (v.state === "error" && v.url) queueImage(id, v.url, v.title);
    }
  }

  // On a search, the search says what you want: "show only my interests"
  // there hid most of what you searched for (a "land cruiser" search showed
  // mostly bikes, the owner's interests). Every other filter still applies.
  // Facebook's search results (also within a category) carry ?query=, at
  // /marketplace/<place>/search/.
  const onSearchPage = () => new URL(location.href).searchParams.has("query") ||
    /^\/marketplace\/(?:[^/]+\/)?search\/?$/.test(location.pathname);
  const interestsApply = () => !!settings.imageInterestsOn && !onSearchPage();
  function activeInterests() {
    return interestsApply() ? MPLENS_WANTED.interests(settings) : [];
  }

  // On a search there's no search rule of its own: Facebook's results are
  // shown in the sort you picked, with your other filters. A rule that kept
  // only listings named like the search (Dec 2026: plus, from 1.2.5, photo
  // look-alikes) let other brands through as look-alikes, found next to
  // nothing sorted newest first, and kept loading hundreds of listings when
  // matches ran out; Facebook's "Suggested" order did better on its own.
  let ruleGen = 0;                          // bumped when verdicts are cleared: older answers are dropped

  // moving between a feed and a search, or to another search, without a
  // reload: check the photos again under the other rule (their pictures are
  // cached, so it's quick)
  const imageRuleKey = () => String(interestsApply());
  let ruleKeyHere = null;
  function syncImageRulesForPage() {
    const now = imageRuleKey();
    if (ruleKeyHere === null) { ruleKeyHere = now; return; }
    if (now === ruleKeyHere) return;
    ruleKeyHere = now;
    if (!settings.imageFilter) return;
    imgVerdicts.clear();
    ruleGen++;
    fullPass();
    tell(recheckFns, null);
  }

  function reprocessIds(ids) {
    const anchors = [];
    for (const id of ids) {
      anchors.push(...document.querySelectorAll(`a[href*="/marketplace/item/${id}"]`));
    }
    if (anchors.length) processAnchors(anchors);
    tell(recheckFns, ids);
  }

  // A new dismissal changes "similar to a dismissed listing": rescore what's
  // on the page, keeping current verdicts until the new ones arrive.
  function rescoreImages() {
    for (const v of imgVerdicts.values()) if (v.state === "done") v.stale = true;
    fullPass();
    tell(recheckFns, null);
  }

  function sendExample(type, payload) {
    if (!settings.imageFilter) return;
    try {
      chrome.runtime.sendMessage({ type, ...payload }, () => {
        void chrome.runtime.lastError;
        if (type === "imageExampleAdd") rescoreImages();
        fetchLearned();                       // a new category may have qualified
      });
    } catch (e) {}
  }

  /* ---------- server-side re-query via FB's own URL params ---------- */
  // Eligible = any Marketplace results surface (browse feed, category, search).
  // Excluded = item pages and personal/management pages, where the params do
  // nothing or don't belong.
  function canApplyParams() {
    const p = location.pathname;
    if (!onMarketplace()) return false;
    const blocked = ["/item/", "/you", "/selling", "/notifications",
                     "/messages", "/inbox", "/saved", "/create"];
    return !blocked.some((b) => p.includes(b));
  }

  // "Listed within" as Facebook takes it: whole days. Hours (a fraction of
  // a day) ask Facebook for a day; evaluateRules cuts the listings to the hour.
  function fbDays() { return settings.recency ? Math.ceil(settings.recency) : 0; }
  // is our recency param actually present in the current URL right now?
  function recencyActive() {
    const v = new URL(location.href).searchParams.get("daysSinceListed");
    return settings.recency ? v === String(fbDays()) : false;
  }

  function desiredParams() {
    const p = {
      daysSinceListed: settings.recency ? String(fbDays()) : null,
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

  const SEARCH_SEEN = "mplens-search-seen";   // sessionStorage: the last search reconcileUrl saw

  function reconcileUrl() {
    if (!settings.enabled || !canApplyParams()) return;
    // My picks is showing instead of Facebook's feed: nothing of Facebook's
    // to re-query, and a reload would ask My picks' searches again
    if (picksSelected && onHome()) return;
    const url = new URL(location.href);
    const params = url.searchParams;
    const want = desiredParams();
    let changed = false;

    for (const [k, v] of Object.entries(want)) {
      const cur = params.get(k);
      // On a search "Listed within" doesn't apply (recencyApplies), and
      // daysSinceListed is Facebook's "Date listed" menu: never set. The day
      // carried over from a page where it was ours (the same number) is
      // taken off once, when a search is first come to in this tab; a day
      // picked in the menu afterwards stays (a second strip would fight it).
      if (k === "daysSinceListed" && onSearchPage()) {
        const q = params.get("query") || location.pathname;
        let first = true;
        try { first = sessionStorage.getItem(SEARCH_SEEN) !== q; sessionStorage.setItem(SEARCH_SEEN, q); } catch (e) {}
        if (first && settings.recency && cur === String(fbDays())) { params.delete(k); changed = true; }
        continue;
      }
      if (v === null) {
        if (cur === null) continue;
        // only retract delivery if it's the value we set, so a manual FB
        // choice isn't wiped; recency/price are ours to manage freely.
        // (Sorting is Facebook's own "Sort by" alone: the extension's
        // "Sort newest first" duplicated it and fought it on searches.)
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
  function hasCard(el) {
    return el.matches(ITEM_SEL) || !!el.querySelector(ITEM_SEL);
  }

  // The cell is the anchor's ancestor that sits directly in a container of 3+
  // cards. Falls back to the anchor itself if that ancestor would also hold
  // other listings, so hiding it can never take neighbours with it.
  function findCell(anchor) {
    const id = listingId(anchor);
    let el = anchor;
    for (let i = 0; i < 12 && el.parentElement; i++) {
      const parent = el.parentElement;
      let cards = 0;
      for (const s of parent.children) if (hasCard(s)) cards++;
      if (cards >= 3) {
        for (const a of el.querySelectorAll(ITEM_SEL)) {
          if (listingId(a) !== id) return { cell: anchor, fallback: true };
        }
        return { cell: el, fallback: false };
      }
      el = parent;
    }
    return { cell: anchor, fallback: true };
  }

  function cellFor(anchor) {
    const c = anchor.__mplensCell;
    if (c && !c.fallback && c.cell.isConnected && c.cell.contains(anchor)) return c;
    return (anchor.__mplensCell = findCell(anchor));
  }

  /* ---------- apply ---------- */
  // Reads (parsing, which forces layout) all happen before writes (classes),
  // so a batch costs one layout rather than one per card.
  const OUR_UI = "#mplens-panel, #mplens-hidden-panel, #mplens-launcher, #mplens-toast";

  function processAnchors(anchors) {
    if (!ready) return;
    anchors = [...anchors].filter((a) => !a.closest(OUR_UI));
    const t0 = DEBUG ? performance.now() : 0;
    const work = [];
    for (const a of anchors) {
      if (!a.isConnected) continue;
      let c = null, r;
      try {
        c = cellFor(a);
        r = decide(a, c.cell);
      } catch (e) {
        r = SHOW;                                  // never leave a card gated by a bug
        c = c || { cell: a, fallback: true };
      }
      work.push([a, c, r]);
    }
    const rows = new Set();
    for (const [a, c, r] of work) {
      applyDecision(a, c, r);
      if (!c.fallback && c.cell.parentElement) rows.add(c.cell.parentElement);
    }
    rows.forEach(checkRow);
    compactIfDirty();
    scheduleBadge();
    if (DEBUG) {
      perf.cardsProcessed += work.length;
      perf.processMs += performance.now() - t0;
      for (const [, c, r] of work) {
        if (c.fallback) perf.fallbackCells++;
        if (perf.firstCardShown === null && !r.hide && !r.pending) perf.firstCardShown = now();
      }
    }
  }

  function applyDecision(anchor, c, r) {
    const state = r.pending ? "pending" : r.hide ? "hide" : "show";
    if (DEBUG && anchor.dataset.mplens === "show" && state === "hide" && r.reason !== "dismissed" &&
        imgTiming.unshown.length < 100) {
      imgTiming.unshown.push({ t: Math.round(now()), title: ((anchor.__mplens && anchor.__mplens.title) || "").slice(0, 50), why: r.reason });
    }
    if (anchor.dataset.mplens !== state) {
      anchor.dataset.mplens = state;
      markDirty("card checked");
    }
    // why it's hidden, for debugging (Elements panel / debug report)
    if (r.hide && r.reason) anchor.dataset.mplensWhy = r.reason;
    else if (anchor.dataset.mplensWhy) delete anchor.dataset.mplensWhy;
    // image scores, for tuning thresholds (Elements panel)
    const v = settings.imageFilter && imgVerdicts.get(listingId(anchor));
    if (v && v.state === "done") {
      anchor.dataset.mplensImg = `match=${v.res.blockShare ?? "-"} similar=${v.res.similarity ?? "-"} interest=${v.res.interestShare ?? "-"} title=${v.res.titleShare ?? (v.res.titlePending ? "pending" : "-")}`;
    }
    const cell = c.cell;
    if (r.unrendered) {
      renderWatch.observe(cell);
      if (DEBUG) perf.unrendered++;
    }
    setHidden(cell, !!r.hide, r.reason, c.fallback);
    cell.classList.toggle("mplens-revealed", !!r.revealed);
    if (!r.hide) {
      ensureCardButtons(cell, !!listingId(anchor) && settings.showDismiss, !!r.revealed);
      ensureDate(cell, listingId(anchor));
    }
  }

  /* ---------- hiding: remove or cover ----------
   * Facebook's feed is separate row containers; removing a card leaves a gap
   * at the end of its row that can't be reflowed. "cover" keeps the card's
   * slot and lays a plain tile over it instead, so the grid stays intact. */
  const revealed = new Set();                   // listing IDs shown via "show"
  const REASONS = {
    "dismissed": "dismissed", "remembered": "filtered", "no-location": "no city / group post",
    "shipped": "ships to you", "no-photo": "no photo",
    "location-block": "location", "location-allow": "location", "keyword-exclude": "keyword",
    "keyword-include": "keyword", "price": "price", "age": "listed too long ago", "radius": "distance",
    "geocode-miss": "unknown place", "sponsored": "ad", "ad": "ad",
    "image-match": "photo match", "image-similar": "like one you dismissed",
    "repeat": "repeat of a listing above", "sold": "sold",
    "not-interest": "not what you're looking for",
    "not-interest-title": "its title isn't one of your interests"
  };
  function reasonLabel(reason) {
    const [base, cat] = (reason || "").split(":");
    if (base === "image-match" && cat) {
      if (cat === "learned") {
        const key = reason.slice("image-match:learned:".length);
        const c = learnedCats.find((x) => x.key === key);
        return "photo: " + (c ? c.label : "learned") + " (learned)";
      }
      return "photo: " + (cat === "custom" ? "your description" : (IMAGE_CATEGORIES[cat] || {}).label || cat);
    }
    return REASONS[reason] || "filtered";
  }

  const HIDDEN_SEL = ".mplens-hidden, .mplens-covered, .mplens-ghost";

  function setHidden(cell, hide, reason, fallback) {
    // a fallback cell is the link itself: it can only be removed
    const style = fallback ? "remove" : settings.hideStyle;
    const ghost = hide && style === "compact";
    const cover = hide && style === "cover";
    const remove = hide && !ghost && !cover;
    if (cell.classList.contains("mplens-ghost") !== ghost ||
        cell.classList.contains("mplens-hidden") !== remove) markDirty("hidden changed");
    cell.classList.toggle("mplens-ghost", ghost);
    cell.classList.toggle("mplens-hidden", remove);
    cell.classList.toggle("mplens-covered", cover);
    if (cover) ensureCover(cell, reason);
    if (remove && settings.tidyGrid && !fallback && cell.parentElement) {
      cell.parentElement.classList.add("mplens-grid");
    }
  }

  /* ---------- closing the gaps ----------
   * Facebook's feed is separate row containers that Facebook measures and
   * sizes itself, so the layout must not change: hiding a card from a row
   * would leave a gap at the row's end, and reflowing rows breaks the feed.
   * Instead a hidden card stays in place, invisible (visibility: hidden, so
   * every box keeps its size), and the visible cards are moved, visually
   * only, into the slots in reading order with the CSS `translate`
   * property. Layout boxes never change, so Facebook sees its own grid;
   * any empty slots end up at the end of the loaded feed. */
  let compactDirty = false;
  let compactInfo = null;                    // what the last pass did (debug report)
  // what we've drawn: element -> { dx, dy, sx, sy } (translate, and scale
  // for placeholders). A pass measures elements where they're drawn and
  // subtracts these, so it never has to take them off first, and it writes
  // only what changed: taking every offset off and putting it back made the
  // browser restyle and re-lay out the whole feed on every pass, and passes
  // got slower as the feed grew (~1 s per batch at 450 listings).
  const shifted = new Map();
  // ghosts drawn as loading placeholders -> whether that one shimmers. Only
  // those on screen do: the shimmer restyles every frame, and with hundreds of
  // placeholders below the screen (interests mode, look-ahead) an idle page
  // was busy ~28% of the time. The others are drawn still; the pass that runs
  // when scrolling stops makes the ones you scrolled to shimmer.
  const fillers = new Map();
  // A card that's showing keeps its slot: only cards still being checked,
  // or just shown, are placed, into the free slots. Everything is re-packed
  // only after something you do (dismiss, show, hide again, settings).
  const placed = new Map();                  // shown card cell -> slot cell
  const VIEW_MARGIN = 150;                   // px around the screen counted as "on screen"
  let repackNext = false;
  const dirtyWhy = new Set();
  const jumpLog = [];                        // debug: shown cards that moved
  let lastRows = new Set();
  let rowsRemoved = 0;

  function markDirty(why) { compactDirty = true; dirtyWhy.add(why); }
  function requestRepack(why) { repackNext = true; markDirty(why); }

  function isShown(cell) {
    const a = cell.matches(ITEM_SEL) ? cell : cell.querySelector(ITEM_SEL);
    if (a) return a.dataset.mplens === "show";
    return cell.dataset.mplensTile === "ok" || cell.dataset.mplensTile === "card";
  }

  // A pass measures every row on the page, so it costs more as the feed
  // grows; asked for many times in one frame (each card verdict, new row,
  // row resize, late listing dates), it runs once, before the frame is drawn.
  // A hidden tab draws no frames: there the timer runs it.
  let compactQueued = false;
  function compactIfDirty() {
    if (!compactDirty || compactQueued) return;
    compactQueued = true;
    const run = () => {
      if (!compactQueued) return;
      cancelAnimationFrame(frame); clearTimeout(timer);
      compactNow();
    };
    const frame = requestAnimationFrame(run), timer = setTimeout(run, 100);
  }

  // the pass itself, at once (a wake-up measures what moved right after it)
  function compactNow() {
    compactQueued = false;
    if (!compactDirty) return;
    compactDirty = false;
    const why = [...dirtyWhy].join(", ");
    dirtyWhy.clear();
    const t0 = DEBUG ? performance.now() : 0;
    try { compact(why); } catch (e) { applyShifts(new Map(), new Map()); }
    if (DEBUG) pushRing(recentPasses, { t: now(), ms: performance.now() - t0, why });
  }

  const shiftValue = (s) => s && (s.dx || s.dy) ? `${s.dx}px ${s.dy}px` : "";
  // where an element sits with nothing of ours applied (page coordinates)
  // Is what we remember drawing still what's on the element? If something
  // else (Facebook re-drawing a card) reset its style, measuring around a
  // shift that isn't there puts every slot in the wrong place: gaps that the
  // gradual passes never fill. Reading inline styles costs no layout.
  const layoutHealth = { staleShifts: 0, staleFillers: 0, wakes: [] };
  function stillDrawn(el, s) {
    const [tx = 0, ty = 0] = (el.style.getPropertyValue("translate") || "0 0").split(" ").map(parseFloat);
    if (tx !== s.dx || ty !== s.dy) return false;
    const scaled = s.sx !== 1 || s.sy !== 1;
    const sc = el.style.getPropertyValue("scale");
    if (!scaled) return !sc;
    const [a, b = a] = (sc || "").split(" ").map(parseFloat);
    return Math.abs(a - s.sx) < 1e-3 && Math.abs(b - s.sy) < 1e-3;
  }
  function naturalBox(el, sx, sy) {
    const r = el.getBoundingClientRect();
    let s = shifted.get(el);
    if (s && !stillDrawn(el, s)) {          // forget it: measure it as it is
      shifted.delete(el);
      layoutHealth.staleShifts++;
      s = null;
    }
    if (!s) return { x: r.left + sx, y: r.top + sy, w: r.width, h: r.height };
    // translate, then scale from the top left corner (transform-origin 0 0)
    return { x: r.left - s.dx + sx, y: r.top - s.dy + sy, w: r.width / s.sx, h: r.height / s.sy };
  }
  // draw `want` (element -> shift) and `wantFillers` (element -> shimmers),
  // touching only changes
  function applyShifts(want, wantFillers) {
    for (const [el, s] of shifted) {
      if (want.has(el)) continue;
      el.style.removeProperty("translate");
      if (s.sx !== 1 || s.sy !== 1) { el.style.removeProperty("scale"); el.style.removeProperty("transform-origin"); }
      shifted.delete(el);
    }
    for (const [el, s] of want) {
      const old = shifted.get(el);
      if (old && old.dx === s.dx && old.dy === s.dy && old.sx === s.sx && old.sy === s.sy) continue;
      if (!old || old.dx !== s.dx || old.dy !== s.dy) {
        if (s.dx || s.dy) el.style.setProperty("translate", shiftValue(s));
        else el.style.removeProperty("translate");
      }
      const scaled = s.sx !== 1 || s.sy !== 1, wasScaled = old && (old.sx !== 1 || old.sy !== 1);
      if (scaled) {
        el.style.setProperty("transform-origin", "0 0");
        el.style.setProperty("scale", `${s.sx.toFixed(4)} ${s.sy.toFixed(4)}`);
      } else if (wasScaled) {
        el.style.removeProperty("scale"); el.style.removeProperty("transform-origin");
      }
      shifted.set(el, s);
    }
    for (const el of fillers.keys()) {
      if (wantFillers.has(el)) continue;
      el.classList.remove("mplens-filler", "mplens-filler-live");
      fillers.delete(el);
    }
    for (const [el, live] of wantFillers) {
      if (fillers.get(el) === live && el.classList.contains("mplens-filler")) continue;
      if (fillers.has(el) && !el.classList.contains("mplens-filler")) { fillers.delete(el); layoutHealth.staleFillers++; }
      if (!fillers.has(el)) el.classList.add("mplens-filler");
      el.classList.toggle("mplens-filler-live", live);
      fillers.set(el, live);
    }
  }

  // A row's slots: its cards, and Facebook's empty spacer tiles. In a full
  // row the spacers wrap onto a line of no height (dropped as zero-sized);
  // a row Facebook ends early (the end of a batch) pads the rest of its line
  // with card-sized spacers, which are free slots, else that row stays half
  // empty in the middle of the feed (real page, Dec 10 2026: 4 listings and
  // 3 spacers, full rows below).
  function slotCells(row) {
    const out = [];
    for (const k of row.children) {
      if (k.tagName === "STYLE" || k.tagName === "SCRIPT") continue;
      if (k.classList.contains("mplens-hidden")) continue; // removed: no box
      out.push(k);
    }
    return out;
  }

  function compact(why) {
    const want = new Map(), wantFillers = new Map();
    try {
      layOut(why, want, wantFillers);
    } finally {
      for (const el of [...want.keys()]) if (!el.isConnected) want.delete(el);
      applyShifts(want, wantFillers);                // all writes, after all reads
    }
  }

  function layOut(why, want, wantFillers) {
    const before = shifted;                          // what's drawn now (debug: jumps)
    compactInfo = { why, groups: [], breaks: [], rowsRemoved };
    for (const [k, v] of placed) if (!k.isConnected || !v.isConnected) placed.delete(k);
    const fullRepack = repackNext;               // everything placed afresh, in reading order
    if (repackNext) { placed.clear(); repackNext = false; }
    if (!settings.enabled || settings.hideStyle !== "compact") return;
    const rows = [...document.querySelectorAll(".mplens-row")].filter((r) => r.isConnected);
    // does Facebook remove rows as you scroll? (debug report)
    for (const r of lastRows) if (!r.isConnected) rowsRemoved++;
    lastRows = new Set(rows);
    compactInfo.rowsRemoved = rowsRemoved;
    if (!rows.length) return;

    // reads: natural positions (our shifts subtracted)
    const sx = scrollX, sy = scrollY;
    const info = rows.map((row) => {
      const cells = slotCells(row).map((el) => {
        return { el, ...naturalBox(el, sx, sy), ghost: el.classList.contains("mplens-ghost"),
                 spacer: el.dataset.mplensTile === "empty" };
      }).filter((c) => c.w > 0 && c.h > 0);
      return { row, cells };
    }).filter((r) => r.cells.length);

    // rows join a group when their cards are the same size, they line up,
    // and nothing visible sits between them (e.g. a section heading)
    const groups = [];
    let group = null;
    for (const r of info) {
      const ref = group && group[group.length - 1];
      const why = !ref ? "first"
        : Math.abs(r.cells[0].w - ref.cells[0].w) > 2 ? "different card width"
        : Math.abs(r.cells[0].x - ref.cells[0].x) > 2 ? "different left edge"
        : blockerBetween(ref.row, r.row);
      if (why) {
        if (ref) compactInfo.breaks.push(why);
        group = [r];
        groups.push(group);
      } else {
        group.push(r);
      }
    }

    // what to draw (written by compact() once everything is measured)
    const draw = (el, dx, dy) => {
      const s = { dx: Math.round(dx), dy: Math.round(dy), sx: 1, sy: 1 };
      if (s.dx || s.dy) want.set(el, s);
      return shiftValue(s);
    };
    groups.forEach((g, gi) => {
      const slots = g.flatMap((r) => r.cells);
      const bySlot = new Map(slots.map((s) => [s.el, s]));
      const cards = slots.filter((c) => !c.ghost && !c.spacer);   // what gets drawn in a slot
      const taken = new Set();
      // Shown cards you can see keep their slot: nothing on screen moves.
      // Shown cards above the screen, out of sight, are packed upward in
      // reading order, so a card hidden after you scrolled past it (a late
      // city lookup, a re-check) leaves no hole to find when you scroll back.
      // Everything else (below the screen, still being checked, just shown)
      // fills the free slots on screen and below first, in reading order.
      const top = scrollY - VIEW_MARGIN, bottom = scrollY + innerHeight + VIEW_MARGIN;
      const onScreen = (s) => s.y < bottom && s.y + s.h > top;
      const above = (s) => s.y + s.h <= top;
      const passed = [];
      for (const c of cards) {
        const s = placed.get(c.el);
        const slot = s && bySlot.get(s);
        if (slot && isShown(c.el) && onScreen(slot) && !taken.has(s)) taken.add(s);
        else if (slot && isShown(c.el) && above(slot)) passed.push([c, slots.indexOf(slot)]);
        else placed.delete(c.el);
      }
      passed.sort((a, b) => a[1] - b[1]);
      const freeAbove = slots.filter((s) => above(s) && !taken.has(s.el));
      passed.forEach(([c], i) => {
        if (!freeAbove[i]) { placed.delete(c.el); return; }
        const s = freeAbove[i].el;
        taken.add(s);
        placed.set(c.el, s);
      });
      const free = slots.filter((s) => !taken.has(s.el));
      const ahead = free.filter((s) => s.y + s.h > top), behind = free.filter((s) => s.y + s.h <= top);
      // New cards fill slots on screen and below before the ones above it
      // (scrolled-past gaps are closed by the cards above). A full re-layout
      // fills them all strictly in reading order: with the "ahead first" order
      // while scrolled down, the last listings went into the top slots.
      const order = fullRepack ? free : ahead.concat(behind);
      let next = 0;
      const nextFree = () => {
        while (next < order.length && taken.has(order[next].el)) next++;
        return order[next++].el;
      };
      // Shown cards take the free slots first; cards still being checked go
      // only after the last shown one, in the loading band at the end. Placed
      // in page order with the rest, they took the holes before a match that
      // came later in the batch: the match was drawn further down (and on
      // screen it never moves), then most of them were hidden, leaving rows
      // of holes above it where each new batch flashed and vanished
      // (interests mode, ~1 in 20 shown; test/pending-holes.test.mjs).
      const assigned = new Map();
      for (const c of cards) {
        if (!placed.has(c.el) && !isShown(c.el)) continue;
        let s = placed.get(c.el);
        if (!s) { s = nextFree(); taken.add(s); placed.set(c.el, s); }
        assigned.set(c.el, s);
      }
      let lastShown = -1;
      slots.forEach((s, i) => { if (taken.has(s.el)) lastShown = i; });
      const band = slots.filter((s, i) => i > lastShown && !taken.has(s.el));
      let bi = 0;
      for (const c of cards) {
        if (assigned.has(c.el)) continue;
        while (bi < band.length && taken.has(band[bi].el)) bi++;
        const s = bi < band.length ? band[bi++].el : nextFree();
        taken.add(s);
        assigned.set(c.el, s);
      }
      let moved = 0, jumped = 0;
      for (const c of cards) {
        const s = assigned.get(c.el);
        const slot = bySlot.get(s);
        const value = draw(c.el, slot.x - c.x, slot.y - c.y);
        if (value) moved++;
        // debug: a shown card drawn somewhere new is a visible jump
        const prev = shiftValue(before.get(c.el));
        const xy = (v) => { const [a = 0, b = 0] = (v || "").split(" ").map(parseFloat); return `${a},${b}`; };
        if (DEBUG && isShown(c.el) && xy(prev) !== xy(value) && before.size) {
          jumped++;
          if (jumpLog.length < 200) {
            jumpLog.push({ t: now(), why, from: prev || "0", to: value || "0",
                           title: (c.el.querySelector(ITEM_SEL)?.__mplens?.title || "").slice(0, 40) });
          }
        }
      }
      const info = { rows: g.length, slots: slots.length, hidden: slots.length - cards.length, moved, jumped };
      // The empty slots after the last card are the band Facebook hasn't
      // filled yet. Each one belongs to a hidden card, so those cards are
      // moved there and drawn as loading placeholders (their content stays
      // hidden) instead of leaving black space.
      if (gi === groups.length - 1) {
        let lastTaken = -1;
        slots.forEach((s, i) => { if (taken.has(s.el)) lastTaken = i; });
        const trailing = slots.slice(lastTaken + 1);
        const ghosts = slots.filter((c) => c.ghost);
        trailing.forEach((slot, i) => {
          const ghost = ghosts[i];
          if (!ghost) return;
          draw(ghost.el, slot.x - ghost.x, slot.y - ghost.y);
          wantFillers.set(ghost.el, onScreen(slot));
          // the hidden card may be a different size from the slot: scale it,
          // visually only, so placeholders line up with the cards around them
          const sx = slot.w / ghost.w, sy = slot.h / ghost.h;
          if (Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01) {
            const s = want.get(ghost.el) || { dx: 0, dy: 0 };
            want.set(ghost.el, { dx: s.dx, dy: s.dy, sx: +sx.toFixed(4), sy: +sy.toFixed(4) });
          }
        });
        info.fillers = Math.min(trailing.length, ghosts.length);
      }
      if (gi === groups.length - 1) {
        const shown = cards.filter((c) => isShown(c.el)).map((c) => bySlot.get(placed.get(c.el))).filter(Boolean);
        info.tail = moveLoadMarker(slots, taken, shown, draw);
      }
      compactInfo.groups.push(info);
    });
  }

  // Packing visible cards upward collects every hidden card's space at the
  // end of the feed. Facebook loads the next batch when its load-more marker
  // (tagged by page-hooks.js) comes within 1000px of the screen, so with many
  // listings hidden the marker sits below a band of empty slots and loading
  // stalls until you scroll through it. The marker is drawn right below the
  // last visible card instead: the browser checks visibility where an
  // element is drawn, so Facebook keeps loading while you're near the real end.
  //
  // Look-ahead: Facebook delivers one batch at a time (~2 s, ~13 listings),
  // and with a strict filter (interests mode) few of them show, so the
  // screen fills slowly. Until the shown listings reach LOOKAHEAD_SCREENS
  // below the screen, the marker is drawn just inside Facebook's range, so
  // loading keeps going in the background while you look, building up a
  // reserve. It stops after LOOKAHEAD_MAX listings below the screen, in case
  // almost nothing matches (a tab left open shouldn't load forever).
  let feedPaused = false;                    // My picks is showing: Facebook's grid is hidden (picks.js)
  const LOOKAHEAD_SCREENS = 3;
  const LOOKAHEAD_MAX = 600;
  const FB_MARGIN = 1000;                    // Facebook's look-ahead for its marker
  function moveLoadMarker(slots, taken, shown, draw) {
    const used = slots.filter((s) => taken.has(s.el));
    const end = used.length ? Math.max(...used.map((s) => s.y + s.h)) : 0;
    const bottom = scrollY + innerHeight;
    const shownEnd = shown.length ? Math.max(...shown.map((s) => s.y + s.h)) : 0;
    const below = slots.filter((s) => s.y >= bottom).length;
    const ahead = !feedPaused && shownEnd < bottom + LOOKAHEAD_SCREENS * innerHeight && below < LOOKAHEAD_MAX;
    const markers = [...document.querySelectorAll("[data-mplens-sentinel]")].filter((m) => m.isConnected);
    for (const m of markers) {
      const y = naturalBox(m, scrollX, scrollY).y;
      let to = end && y > end ? end : y;
      if (ahead) to = Math.min(to, bottom + FB_MARGIN / 2);
      if (to !== y) draw(m, 0, to - y);
    }
    return { end: Math.round(end), shownEnd: Math.round(shownEnd), below, ahead, markers: markers.length };
  }

  function lca(a, b) {
    for (let n = a.parentElement; n; n = n.parentElement) if (n.contains(b)) return n;
    return null;
  }

  function takesSpace(el) {
    if (el.tagName === "STYLE" || el.tagName === "SCRIPT" || el.tagName === "TEMPLATE") return false;
    if (getComputedStyle(el).display === "contents") return [...el.children].some(takesSpace);
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }

  // null if nothing visible sits between rows a and b (a first), else why
  function blockerBetween(a, b) {
    const top = lca(a, b);
    if (!top) return "no common container";
    for (let n = a; ; n = n.parentElement) {
      for (let s = n.nextElementSibling; s && !s.contains(b); s = s.nextElementSibling) {
        if (takesSpace(s)) return "something visible between rows";
      }
      if (n.parentElement === top) break;
    }
    for (let n = b; n.parentElement !== top; n = n.parentElement) {
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) {
        if (takesSpace(s)) return "something visible between rows";
      }
    }
    return null;
  }

  // rows that change size (images loading, window resizing, Facebook
  // re-laying out) move the slots
  const rowWatch = new ResizeObserver(() => { markDirty("row resized"); compactIfDirty(); });
  // page-hooks.js tagged a new load marker: draw it below the last card
  // (at once: page-hooks.js reads where it's drawn right after; once a batch)
  document.addEventListener("mplens-marker", () => { markDirty("new load marker"); compactNow(); });
  // gaps that scroll onto the screen (above it, you scrolled back) are filled
  // once you stop scrolling
  let scrollTimer = null;
  addEventListener("scroll", () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => { markDirty("scroll"); compactIfDirty(); }, 150);
  }, { passive: true });
  window.addEventListener("resize", () => { requestRepack("window resized"); compactIfDirty(); });
  // After the laptop slept, the gradual passes had left gaps in the feed
  // that only a full re-layout fixed (it happened to come from a settings
  // change). So a wake-up gets one: noticed by this 30 s timer coming back
  // minutes late (a sleeping computer runs no timers; Chrome's throttling of
  // background tabs delays them a minute at most), or by Chrome resuming a
  // frozen tab. Cards on screen may shift once, as you come back.
  let wakeClock = Date.now();
  function wokeUp(why) {
    if (!ready) return;
    layoutHealth.wakes.push({ t: now(), why });
    if (layoutHealth.wakes.length > 10) layoutHealth.wakes.shift();
    // the scroll position stays, but a full re-layout can move what's on
    // screen: scroll by how far the listings in view moved (the median, so a
    // card pulled up from far below to fill a gap doesn't drag the page)
    const seen = onScreenCells();
    requestRepack("woke up");
    compactNow();
    const moves = seen.filter(({ cell }) => cell.isConnected && isShown(cell))
      .map(({ cell, top }) => cell.getBoundingClientRect().top - top).sort((a, b) => a - b);
    const median = moves.length ? moves[Math.floor(moves.length / 2)] : 0;
    if (Math.abs(median) >= 1) scrollBy(0, median);
  }
  // the shown listings you can see, and where they are on screen
  function onScreenCells() {
    const out = [];
    for (const a of document.querySelectorAll(ITEM_SEL + '[data-mplens="show"]')) {
      const c = cellFor(a);
      if (c.fallback) continue;
      const r = c.cell.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight && r.height > 0) out.push({ cell: c.cell, top: r.top });
    }
    return out;
  }
  setInterval(() => {
    const t = Date.now(), late = t - wakeClock - 30000;
    wakeClock = t;
    if (late > 3 * 60 * 1000) wokeUp(`slept ~${Math.round(late / 60000)} min`);
  }, 30000);
  document.addEventListener("resume", () => wokeUp("tab resumed"));

  function ensureCover(cell, reason) {
    let tile = cell.querySelector(":scope > .mplens-cover");
    if (!tile) {
      // the tile is positioned against the card; Facebook's cards are static
      // flex items, so making them relative doesn't move anything
      if (getComputedStyle(cell).position === "static") cell.classList.add("mplens-pos");
      const cs = getComputedStyle(cell);
      tile = document.createElement("div");
      tile.className = "mplens-cover";
      tile.style.inset = `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`;
      tile.innerHTML = '<span class="mplens-cover-title">Hidden</span>' +
        '<span class="mplens-cover-why"></span>' +
        '<button type="button" class="mplens-show">show</button>';
      cell.prepend(tile);
    }
    const why = reasonLabel(reason);
    const label = tile.querySelector(".mplens-cover-why");
    if (label.textContent !== why) label.textContent = why;
  }

  function revealFrom(btn, cellArg) {
    const cell = cellArg || btn.closest(".mplens-covered") || btn.closest(".mplens-ghost");
    if (!cell) return;
    markDirty("show");
    const anchor = cell.matches(ITEM_SEL) ? cell : cell.querySelector(ITEM_SEL);
    const id = anchor && listingId(anchor);
    if (id) {
      revealed.add(id);
      processAnchors(document.querySelectorAll(`a[href*="/marketplace/item/${id}"]`));
    } else {                                      // an ad tile
      cell.dataset.mplensRevealed = "1";
      checkTile(cell);
      compactIfDirty();
      scheduleBadge();
    }
  }

  /* ---------- ad tiles ----------
   * Facebook's ads sit in the listing rows as tiles with no listing link,
   * labelled with a line reading "Ad". A row is any container we've found
   * cards in; every other child of it gets checked here. Until a tile has been
   * checked, content.css keeps it transparent, like an unchecked card. */
  function checkRow(row) {
    if (!row.classList.contains("mplens-row")) {
      row.classList.add("mplens-row");            // before telling: My picks looks for the rows
      rowWatch.observe(row);
      markDirty("new row");
      tell(feedFns, row);
    }
    for (const child of row.children) {
      if (hasCard(child)) {
        if (child.dataset.mplensTile !== "card") child.dataset.mplensTile = "card";
      } else if (child.dataset.mplensTile === undefined || child.dataset.mplensTile === "empty") {
        checkTile(child);
      }
    }
  }

  function checkTile(tile) {
    if (!tile.isConnected || tile.tagName === "STYLE" || tile.tagName === "SCRIPT") return;
    if (hasCard(tile)) return;
    const inner = renderedText(tile, tile);
    if (inner === null) {                          // not rendered yet
      renderWatch.observe(tile);
      return;
    }
    const lines = inner.split("\n").map((l) => l.replace(ZERO_WIDTH, "").trim()).filter(Boolean);
    if (!lines.length && !tile.querySelector("img, video")) {
      // an empty spacer (Facebook pads every row with them): leave it gated,
      // it's invisible anyway, and check it again if content arrives
      tile.dataset.mplensTile = "empty";
      return;
    }
    tile.__mplensTitle = lines.find((l) => !/^\d+:\d+ \/ \d+:\d+$/.test(l) && !AD_LINE.test(l)) || "Ad";
    const adLabel = settings.enabled && settings.hideSponsored && lines.some((l) => AD_LINE.test(l));
    const isAd = adLabel && !tile.dataset.mplensRevealed;
    const revealedAd = adLabel && !!tile.dataset.mplensRevealed;
    tile.classList.toggle("mplens-revealed", revealedAd);
    if (revealedAd) ensureCardButtons(tile, false, true);
    // a covered ad stays "ok" for the gate: its cover has to be visible
    tile.dataset.mplensTile = isAd && settings.hideStyle !== "cover" ? "ad" : "ok";
    setHidden(tile, isAd, "ad", false);
    if (isAd) {
      tile.dataset.mplensWhy = "ad";
      if (DEBUG) perf.adTiles++;
    } else if (tile.dataset.mplensWhy) {
      delete tile.dataset.mplensWhy;
    }
  }

  // repack: lay every card out again from the top (settings changed: the hide
  // style may have). Otherwise cards on screen keep their place and only the
  // gaps are filled: a dismissal or a rescore must not move what you're reading.
  function fullPass(repack = false) {
    if (!ready) return;
    // tidy-grid marks are rebuilt from scratch; this all happens before the
    // next paint, so the layout doesn't jump
    document.querySelectorAll(".mplens-grid").forEach((g) => g.classList.remove("mplens-grid"));
    processAnchors(document.querySelectorAll(ITEM_SEL));
    // settings changed: re-check every tile already marked, ads included
    document.querySelectorAll(".mplens-row > [data-mplens-tile]").forEach((t) => {
      if (t.dataset.mplensTile !== "card") checkTile(t);
    });
    if (repack) requestRepack("settings changed");
    else markDirty("full pass");
    compactIfDirty();
  }

  /* ---------- manual dismissal ---------- */
  const X_ICON =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"></line><line x1="18" y1="6" x2="6" y2="18"></line></svg>';

  // × (dismiss) and, on a listing revealed with "show", "hide again". They
  // share one wrapper at the card's top-left.
  function ensureCardButtons(cell, dismiss, rehide) {
    if (!dismiss && !rehide) return;
    let wrap = cell.querySelector(":scope > .mplens-x-wrap");
    if (!wrap) {
      cell.classList.add("mplens-cell");
      wrap = document.createElement("div");
      wrap.className = "mplens-x-wrap";
      cell.prepend(wrap);
    }
    if (dismiss && !wrap.querySelector(".mplens-x")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mplens-x";
      btn.title = "Dismiss: never show this listing again";
      btn.setAttribute("aria-label", "Dismiss listing");
      btn.innerHTML = X_ICON;
      wrap.prepend(btn);
    }
    if (rehide && !wrap.querySelector(".mplens-rehide")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mplens-rehide";
      btn.title = "Cover this listing again";
      btn.textContent = "hide again";
      wrap.appendChild(btn);
    }
  }

  function rehideFrom(btn) {
    const cell = btn.closest(".mplens-revealed");
    if (!cell) return;
    markDirty("hide again");
    const anchor = cell.matches(ITEM_SEL) ? cell : cell.querySelector(ITEM_SEL);
    const id = anchor && listingId(anchor);
    if (id) {
      revealed.delete(id);
      processAnchors(document.querySelectorAll(`a[href*="/marketplace/item/${id}"]`));
    } else {                                      // an ad tile
      delete cell.dataset.mplensRevealed;
      checkTile(cell);
      compactIfDirty();
      scheduleBadge();
    }
  }

  function isOurs(n) {
    return n.nodeType === 1 &&
      (n.classList.contains("mplens-x-wrap") || n.classList.contains("mplens-cover") ||
       n.classList.contains("mplens-age") ||
       (n.id || "").startsWith("mplens-"));
  }

  // The × sits inside or next to Facebook's link; swallow every pointer event
  // on it before FB's own handlers (on its React root) can open the listing.
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "auxclick"]) {
    window.addEventListener(type, (e) => {
      const el = e.target instanceof Element && e.target.closest(".mplens-x, .mplens-cover, .mplens-rehide");
      if (!el) return;
      // also swallows clicks anywhere on a cover, so a covered card can't open
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type !== "click") return;
      if (el.matches(".mplens-x")) dismissFrom(el);
      else if (el.matches(".mplens-rehide")) rehideFrom(el);
      else if (e.target.closest(".mplens-show")) revealFrom(e.target);
    }, true);
  }

  function dismissFrom(btn) {
    markDirty("dismiss");
    const cell = btn.closest(".mplens-cell");
    if (!cell) return;
    const anchor = cell.matches(ITEM_SEL) ? cell : cell.querySelector(ITEM_SEL);
    const id = anchor && listingId(anchor);
    if (!id) return;
    const title = (anchor.__mplens && anchor.__mplens.title) || "";
    setDismissed(id, { t: Date.now(), title });
    const url = thumbnailUrl(anchor);
    if (url) sendExample("imageExampleAdd", { items: [{ id, image_url: url, title }] });
    processAnchors(document.querySelectorAll(`a[href*="/marketplace/item/${id}"]`));
    showToast(id);
  }

  function undismiss(id) {
    setDismissed(id, null);
    sendExample("imageExampleRemove", { ids: [id] });
    fullPass();
    tell(undismissFns, id);
  }
  // × on a listing of My picks (picks.js): the same from its data
  function dismissListing(l) {
    const title = l.title || "";
    setDismissed(l.id, { t: Date.now(), title });
    if (fbPhoto(l.photo)) sendExample("imageExampleAdd", { items: [{ id: l.id, image_url: l.photo, title }] });
    const anchors = document.querySelectorAll(`a[href*="/marketplace/item/${l.id}"]`);
    if (anchors.length) { markDirty("dismiss"); processAnchors(anchors); }
    showToast(l.id);
  }

  let toastEl = null, toastTimer = null;
  function showToast(id) {
    if (!document.body) return;
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.id = "mplens-toast";
      toastEl.innerHTML = '<span>Listing dismissed</span><button type="button">Undo</button>';
      toastEl.querySelector("button").addEventListener("click", (e) => {
        e.stopPropagation();
        const undoId = toastEl.dataset.id;
        hideToast();
        if (undoId) undismiss(undoId);
      });
      root.appendChild(toastEl);
    }
    toastEl.dataset.id = id;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 6000);
  }
  function hideToast() {
    if (!toastEl) return;
    toastEl.classList.remove("show");
    delete toastEl.dataset.id;
  }

  /* ---------- launcher + panel ---------- */
  let launcherEl = null, countEl = null, panelEl = null, hiddenPanelEl = null;

  // The pill can be dragged anywhere: where it starts (top right, under
  // Facebook's bar) it covered the × of Facebook's banners and of cards
  // scrolling under it. Its spot is kept on this machine, as distances from
  // the window's right and top edges, and kept inside the window.
  // the window without its scrollbars: what fixed positions are measured in
  const vw = () => document.documentElement.clientWidth || innerWidth;
  const vh = () => document.documentElement.clientHeight || innerHeight;
  let launcherPos = null;                     // { right, top } once moved
  // what was pressed: while the pill holds the pointer (for dragging) the
  // click is reported on the pill itself, not the part you clicked
  let launcherPressed = null;
  function placeLauncher() {
    if (!launcherEl) return;
    if (launcherPos) {
      const r = launcherEl.getBoundingClientRect();
      const right = Math.min(Math.max(launcherPos.right, 4), vw() - r.width - 4);
      const top = Math.min(Math.max(launcherPos.top, 4), vh() - r.height - 4);
      launcherEl.style.right = Math.round(right) + "px";
      launcherEl.style.top = Math.round(top) + "px";
    }
    placePanels();
  }
  // panels open next to the pill: below it, or above when it's low in the
  // window; lined up with its right edge, or its left when it's on the left
  function placePanels() {
    for (const p of [panelEl, hiddenPanelEl]) {
      for (const k of ["top", "bottom", "left", "right", "height", "maxHeight"]) p.style[k] = "";
    }
    if (!launcherPos) return;                   // the stylesheet's spot
    const r = launcherEl.getBoundingClientRect();
    const below = r.top + r.height / 2 < vh() / 2;
    const room = Math.max(160, below ? vh() - r.bottom - 20 : r.top - 20);
    for (const [p, tall, max] of [[panelEl, "height", 660], [hiddenPanelEl, "maxHeight", 620]]) {
      if (below) p.style.top = Math.round(r.bottom + 8) + "px";
      else { p.style.top = "auto"; p.style.bottom = Math.round(vh() - r.top + 8) + "px"; }
      if (r.left + r.width / 2 > vw() / 2) p.style.right = Math.max(4, Math.round(vw() - r.right)) + "px";
      else { p.style.right = "auto"; p.style.left = Math.max(4, Math.round(r.left)) + "px"; }
      p.style[tall] = Math.round(Math.min(max, room)) + "px";
    }
  }
  function makeDraggable() {
    let drag = null, dragged = false;
    launcherEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const r = launcherEl.getBoundingClientRect();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, right: vw() - r.right, top: r.top, moved: false };
      launcherPressed = e.target;
      // no native drag (it started one for a link and cancelled ours); the
      // click still comes
      e.preventDefault();
      launcherEl.setPointerCapture(e.pointerId);
    });
    launcherEl.addEventListener("dragstart", (e) => e.preventDefault());
    launcherEl.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 5) return;       // a click, so far
        drag.moved = true;
        launcherEl.classList.add("mplens-dragging");
        panelEl.classList.remove("open");
        hiddenPanelEl.classList.remove("open");
      }
      launcherPos = { right: drag.right - dx, top: drag.top + dy };
      placeLauncher();
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.moved) {
        launcherEl.classList.remove("mplens-dragging");
        const r = launcherEl.getBoundingClientRect();
        launcherPos = { right: Math.round(vw() - r.right), top: Math.round(r.top) };
        try { chrome.storage.local.set({ launcherPos }); } catch (err) {}
        dragged = true;                           // the click that follows isn't one
        setTimeout(() => { dragged = false; }, 0);
      }
      drag = null;
    };
    launcherEl.addEventListener("pointerup", end);
    launcherEl.addEventListener("pointercancel", end);
    launcherEl.addEventListener("click", (e) => {
      if (dragged) { dragged = false; e.stopImmediatePropagation(); }
    }, true);
    addEventListener("resize", placeLauncher);
    try {
      chrome.storage.local.get("launcherPos", (r) => {
        if (chrome.runtime.lastError || !r || !r.launcherPos) return;
        launcherPos = r.launcherPos;
        placeLauncher();
      });
    } catch (err) {}
  }

  function ensureUI() {
    if (launcherEl || !document.body) return;
    // launcher pill = entry point + live status, injected into the page
    launcherEl = document.createElement("button");
    launcherEl.id = "mplens-launcher";
    launcherEl.type = "button";
    launcherEl.title = "Marketplace Lens — filters";
    launcherEl.innerHTML =
      '<svg class="mplens-mark" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.5" cy="10.5" r="6.5"></circle><line x1="15.5" y1="15.5" x2="21" y2="21"></line></svg><span class="mplens-count"></span>' +
      // all filtering on/off from the page (the switch at the top of the
      // settings): quick to compare with Facebook as it is
      // My picks | Today's picks on the home page (picks.js: setPillPicks)
      '<span class="mplens-picks-pill" role="tablist" hidden><span role="tab" data-picks="mine" title="Facebook searches for what you\'re looking for (the list in the settings), with your filters">My picks</span>' +
      '<span role="tab" data-picks="fb" title="Facebook\'s own feed">Today\'s</span></span>' +
      '<span class="mplens-onoff" role="switch" title="Turn Marketplace Lens off (Facebook as it is) or on"><span></span></span>';
    countEl = launcherEl.querySelector(".mplens-count");

    // settings panel reuses the exact popup UI via an extension-origin iframe,
    // so it stays in sync with the toolbar popup automatically
    panelEl = document.createElement("div");
    panelEl.id = "mplens-panel";
    const frame = document.createElement("iframe");
    frame.src = chrome.runtime.getURL("popup.html");
    frame.setAttribute("title", "Marketplace Lens settings");
    panelEl.appendChild(frame);

    hiddenPanelEl = document.createElement("div");
    hiddenPanelEl.id = "mplens-hidden-panel";

    // the magnifier opens settings; the "n hidden" count opens the list of
    // what's hidden on this page
    launcherEl.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = launcherPressed && launcherEl.contains(launcherPressed) ? launcherPressed : e.target;
      launcherPressed = null;
      if (target.closest(".mplens-onoff")) {
        chrome.storage.sync.set({ enabled: !settings.enabled });
        return;
      }
      const pick = target.closest("[data-picks]");
      if (pick) {
        if (pillPicks) pillPicks.choose(pick.dataset.picks === "mine");
        return;
      }
      const onCount = target.closest(".mplens-count") &&
        ((pillCounts ? pillCounts.hidden : hiddenCells().length) > 0 || launcherEl.classList.contains("mplens-warn"));
      const [open, close] = onCount ? [hiddenPanelEl, panelEl] : [panelEl, hiddenPanelEl];
      close.classList.remove("open");
      placePanels();
      open.classList.toggle("open");
      if (open === hiddenPanelEl && open.classList.contains("open")) renderHiddenPanel();
    });
    document.addEventListener("click", (e) => {
      for (const p of [panelEl, hiddenPanelEl]) {
        if (p.classList.contains("open") && !p.contains(e.target) && !launcherEl.contains(e.target)) {
          p.classList.remove("open");
        }
      }
    });

    root.appendChild(panelEl);
    root.appendChild(hiddenPanelEl);
    root.appendChild(launcherEl);
    makeDraggable();
  }

  let badgeQueued = false;
  function scheduleBadge() {
    if (badgeQueued) return;
    badgeQueued = true;
    requestAnimationFrame(() => { badgeQueued = false; updateBadge(); });
  }

  function updateBadge() {
    ensureUI();
    if (!launcherEl) return;
    launcherEl.classList.toggle("mplens-off", !settings.enabled);
    launcherEl.querySelector(".mplens-onoff").setAttribute("aria-checked", String(!!settings.enabled));
    const picksPill = launcherEl.querySelector(".mplens-picks-pill");
    picksPill.hidden = !(settings.enabled && pillPicks);
    for (const t of picksPill.children) t.setAttribute("aria-selected", String(!!pillPicks && pillPicks.on === (t.dataset.picks === "mine")));
    if (hiddenPanelEl.classList.contains("open")) renderHiddenPanel();
    // My picks showing (picks.js): what it left out, not Facebook's hidden grid
    const n = !settings.enabled ? 0 : pillCounts ? pillCounts.hidden : document.querySelectorAll(HIDDEN_SEL).length;
    const working =
      settings.enabled && settings.radiusEnabled && !!center && pending.size > 0;
    launcherEl.classList.toggle("mplens-working", working);
    launcherEl.classList.toggle("mplens-active", settings.enabled && n > 0 && !working);

    const loadingModel = settings.enabled && settings.imageFilter && modelLoading();
    const warn = settings.enabled && settings.imageFilter && imgProblem && !loadingModel;
    launcherEl.classList.toggle("mplens-warn", !!warn);
    if (loadingModel) {
      launcherEl.classList.add("mplens-working");
      launcherEl.title = `Image filter: ${imgProblem.message}. Listings appear as soon as it's ready.`;
      countEl.textContent = "loading image model…";
      return;
    }
    launcherEl.title = warn ? `Image filter isn't working: ${imgProblem.message}. ${fixHint(imgProblem.code)}`
                            : "Marketplace Lens — filters";
    if (warn) { countEl.textContent = "⚠ image filter off"; return; }
    if (working) { countEl.textContent = "filtering…"; return; }
    if (!settings.enabled) { countEl.textContent = "Off"; return; }
    if (!settings.showBadge) { countEl.textContent = "Filters"; return; }
    const parts = [];
    if (settings.radiusEnabled && center) parts.push(`≤${settings.radiusMiles}mi`);
    if (recencyApplies()) parts.push(settings.recency <= 1 ? `${Math.round(settings.recency * 24)}h` : `${settings.recency}d`);
    const suffix = parts.length ? " · " + parts.join(" · ") : "";
    const fresh = pillCounts && pillCounts.fresh ? `${pillCounts.fresh} new · ` : "";
    countEl.textContent = `${fresh}${n} hidden${suffix}`;
  }

  /* ---------- "n hidden" list ---------- */
  function hiddenCells() {
    return [...document.querySelectorAll(HIDDEN_SEL)];
  }
  // My picks (picks.js) lists what it left out instead, and counts for the pill
  let hiddenSource = null;                 // () => [{ id, title, price, reason, thumb, show() }]
  let pillCounts = null;                   // { fresh, hidden }
  let pillPicks = null;           // My picks' switch in the pill (setPillPicks)

  function describeHidden(cell) {
    const anchor = cell.matches(ITEM_SEL) ? cell : cell.querySelector(ITEM_SEL);
    const img = cell.querySelector("img");
    const thumb = img ? (img.currentSrc || img.getAttribute("src") || "") : "";
    if (!anchor) {
      return { cell, id: null, title: cell.__mplensTitle || "Ad", price: "", reason: "ad", thumb };
    }
    const d = anchor.__mplens || {};
    const id = listingId(anchor);
    return { cell, id, title: d.title || (id && dismissed[id] && dismissed[id].title) || "Listing",
             price: d.priceText || "", reason: anchor.dataset.mplensWhy || "remembered", thumb };
  }

  function renderHiddenPanel() {
    const items = hiddenSource ? hiddenSource() : [];
    const seen = new Set();
    for (const cell of hiddenSource ? [] : hiddenCells()) {
      const it = describeHidden(cell);
      if (it.id && seen.has(it.id)) continue;
      if (it.id) seen.add(it.id);
      items.push(it);
    }
    const head = document.createElement("div");
    head.className = "mplens-hp-head";
    head.textContent = `Hidden on this page (${items.length})`;
    if (settings.imageFilter && imgProblem) {
      const w = document.createElement("div");
      w.className = "mplens-hp-warn";
      w.textContent = `Image filter isn't working: ${imgProblem.message}. ${fixHint(imgProblem.code)}`;
      head.append(w);
    }
    const list = document.createElement("div");
    list.className = "mplens-hp-list";
    for (const it of items) list.appendChild(hiddenRow(it));
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "mplens-hp-empty";
      empty.textContent = "Nothing is hidden on this page.";
      list.appendChild(empty);
    }
    const keepScroll = hiddenPanelEl.querySelector(".mplens-hp-list")?.scrollTop || 0;
    hiddenPanelEl.replaceChildren(head, list);
    list.scrollTop = keepScroll;
  }

  // Built with textContent only: titles come from the page.
  function hiddenRow(it) {
    const row = document.createElement("div");
    row.className = "mplens-hp-row";
    // not an <a href=/marketplace/item/…>: the extension would take its own
    // panel for listings
    const thumb = document.createElement("div");
    thumb.className = "mplens-hp-thumb";
    if (it.id) {
      thumb.classList.add("mplens-hp-link");
      thumb.title = "Open the listing in a new tab";
      thumb.addEventListener("click", (e) => {
        e.stopPropagation();
        window.open(`/marketplace/item/${it.id}/`, "_blank", "noopener");
      });
    }
    if (it.thumb) {
      const img = document.createElement("img");
      img.src = it.thumb;
      img.alt = "";
      img.loading = "lazy";
      thumb.appendChild(img);
    }
    const text = document.createElement("div");
    text.className = "mplens-hp-text";
    const title = document.createElement("div");
    title.className = "mplens-hp-title";
    title.textContent = it.title;
    title.title = it.title;
    const meta = document.createElement("div");
    meta.className = "mplens-hp-meta";
    meta.textContent = [it.price, reasonLabel(it.reason)].filter(Boolean).join(" · ");
    text.append(title, meta);
    const actions = document.createElement("div");
    actions.className = "mplens-hp-actions";
    const show = button("Show", "Show it on this page until you reload", () => {
      if (it.show) it.show();
      else revealFrom(it.cell.querySelector(".mplens-show") || it.cell, it.cell);
    });
    actions.appendChild(show);
    if (it.id) {
      actions.appendChild(button("Always", "Never hide this listing again", () => {
        const entry = { t: Date.now(), title: it.title };
        if (dismissed[it.id]) setDismissed(it.id, null);
        setAllowed(it.id, entry);
        if (it.show) { it.show(); return; }
        markDirty("always show");
        processAnchors(document.querySelectorAll(`a[href*="/marketplace/item/${it.id}"]`));
      }));
    }
    row.append(thumb, text, actions);
    return row;
  }

  function fixHint(code) {
    return {
      "no-access": "Click the extension's icon in Chrome's toolbar → Image filter → Test, and allow access.",
      "slow": "Listings are shown unfiltered until it answers in time.",
      "no-gpu": "In Chrome's Settings → System, turn on \"Use graphics acceleration when available\" and relaunch Chrome. Some older computers can't run it.",
      "no-gpu-memory": "Close programs that use the graphics chip heavily (games, local AI models, video editing): it tries again by itself. Listings are shown unfiltered meanwhile.",
      "no-runtime": "The extension's folder is incomplete: download it again (or run scripts/fetch-vendor.sh in a copy from git), then reload the extension.",
      "loading": "Listings are shown unfiltered until it's ready."
    }[code] || "Listings are shown unfiltered meanwhile.";
  }

  function button(label, tip, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.title = tip;
    b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
    return b;
  }

  chrome.runtime?.onMessage?.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "pageStatus") {
      sendResponse({ eligible: canApplyParams(), active: recencyActive(), search: onSearchPage() });
    }
    if (msg && msg.type === "debugReport") {
      const probe = readProbe();
      sendResponse({ url: location.pathname, sincePageLoadMs: now(), perf, image: imageTimingReport(),
                     feed: probe && { cycles: withOurWork(probe.cycles || []), sentinel: probe.sentinel,
                                      batches: probe.batches.slice(-25), net: probe.net.slice(-40),
                                      markerFires: probe.recentFires.slice(-30).map((f) => ({ t: f.t, sy: f.sy, tag: f.target && f.target.tag, h: f.target && f.target.h })) },
                     layout: compactInfo && { why: compactInfo.why, groups: compactInfo.groups.length, ...layoutHealth },
                     idle: idleReport(probe), decisions: decisionsReport(), fresh: freshReport(),
                     picks: (() => { try { return picksReport ? picksReport() : null; } catch (e) { return { failed: String(e) }; } })() });
    }
  });

  // debug: each listing on the page, in page order, with what the image
  // filter saw (photo's interest score, title's score) and what was decided:
  // the data to tune how photo and title combine
  function decisionsReport() {
    const out = [], seen = new Set();
    for (const a of document.querySelectorAll(ITEM_SEL)) {
      const id = listingId(a);
      if (!id || seen.has(id) || out.length >= 300) continue;
      seen.add(id);
      const v = imgVerdicts.get(id), r = v && v.state === "done" ? v.res : null;
      out.push({ title: ((v && v.title) || (a.__mplens && a.__mplens.title) || "").slice(0, 60),
                 photo: r ? r.interestShare : undefined, titleScore: r ? r.titleShare ?? (r.titlePending ? "pending" : undefined) : undefined,
                 block: r && r.blockShare ? r.blockShare : undefined,
                 state: (a.dataset.mplens || "?") + (a.dataset.mplensWhy ? " " + a.dataset.mplensWhy : "") });
    }
    return { judge: settings.interestJudge, threshold: settings.imageThreshold, titleVeto: { gpu: TITLE_VETO, int8: TITLE_VETO_INT8 },
             interests: activeInterests(), ownDescriptions: !!settings.interestsOwn,
             notThese: interestsApply() ? (settings.imageAvoid || []).length : 0, listings: out };
  }

  // debug: what kept the page busy in the last 30 s. Read it after leaving
  // the page alone for half a minute (once the feed has stopped loading):
  // anything large here is spent while nothing seems to happen.
  function idleReport(probe) {
    const since = now() - 30000, round = (x) => Math.round(x);
    const muts = recentMuts.filter((m) => m.t >= since), passes = recentPasses.filter((p) => p.t >= since);
    const kinds = {}, whys = {};
    for (const m of muts) for (const [k, n] of Object.entries(m.kinds)) kinds[k] = (kinds[k] || 0) + n;
    for (const p of passes) for (const w of p.why.split(", ")) whys[w] = (whys[w] || 0) + 1;
    const top = (o, n) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n));
    // every animation running, by name: where it is (in a hidden listing, a
    // shown one, elsewhere on the page), whether on screen, what it animates
    const anims = {};
    for (const a of document.getAnimations()) {
      if (a.playState !== "running") continue;
      const name = a.animationName || (a.transitionProperty ? "transition " + a.transitionProperty : "script");
      const g = anims[name] ||= { n: 0, inHiddenListing: 0, inShownListing: 0, elsewhere: 0, onScreen: 0, props: [] };
      g.n++;
      const el = a.effect && a.effect.target;
      if (el && el.closest) {
        const cell = el.closest(".mplens-row > *");
        if (cell && (cell.classList.contains("mplens-ghost") || cell.querySelector('[data-mplens^="hide"]'))) g.inHiddenListing++;
        else if (cell) g.inShownListing++;
        else g.elsewhere++;
        const r = el.getBoundingClientRect();
        if (r.bottom > 0 && r.top < innerHeight && r.width > 0) g.onScreen++;
        if (!g.example) g.example = `${el.tagName.toLowerCase()} ${Math.round(r.width)}×${Math.round(r.height)}`;
      }
      try {
        for (const kf of a.effect.getKeyframes()) for (const k of Object.keys(kf)) {
          if (!["offset", "easing", "composite", "computedOffset"].includes(k) && !g.props.includes(k)) g.props.push(k);
        }
      } catch (e) {}
    }
    return {
      seconds: 30,
      ours: { pageChangeCallbacks: muts.length, changes: muts.reduce((s, m) => s + m.records, 0),
              callbackMs: round(muts.reduce((s, m) => s + m.ms, 0)),
              layoutPasses: passes.length, layoutMs: round(passes.reduce((s, p) => s + p.ms, 0)),
              passReasons: top(whys, 8) },
      facebookChanges: top(kinds, 10),
      animationsRunning: anims,
      page: probe && probe.recent,
      hidden: document.hidden
    };
  }

  // debug: how much of each pause between Facebook's answer and its next
  // request this script spent in its page callbacks
  function withOurWork(cycles) {
    return cycles.map((c) => {
      if (c.nextRequest == null) return c;
      const from = c.at + c.requestMs, to = from + c.nextRequest;
      const ours = work.reduce((s, w) => s + Math.max(0, Math.min(w.t + w.ms, to) - Math.max(w.t, from)), 0);
      return { ...c, ourMs: Math.round(ours) };
    });
  }

  /* ---------- observe ---------- */
  // Collects only the cards a mutation touched: newly inserted ones, and
  // existing ones whose text, children or href changed.
  let lastHref = location.href;
  const observer = new MutationObserver((mutations) => {
    if (!DEBUG) return onMutations(mutations);
    const t0 = performance.now();
    if (perf.firstCardInDom === null && document.querySelector(ITEM_SEL)) perf.firstCardInDom = now();
    workDepth++;
    try { onMutations(mutations); } finally { workDepth--; }
    const dt = performance.now() - t0;
    perf.callbacks++;
    perf.records += mutations.length;
    const kinds = {};
    for (const m of mutations) { const k = mutationKind(m); kinds[k] = (kinds[k] || 0) + 1; }
    pushRing(recentMuts, { t: now(), ms: dt, records: mutations.length, kinds });
    perf.callbackMs += dt;
    if (dt > perf.slowestCallbackMs) perf.slowestCallbackMs = dt;
    noteWork(t0);
  });
  // card processing and layout passes started by anything else (image
  // verdicts, scrolling, resizes)
  processAnchors = timed(processAnchors);
  compactNow = timed(compactNow);

  function onMutations(mutations) {
    if (location.href !== lastHref) {             // FB SPA navigation
      lastHref = location.href;
      syncAway();
      if (ready) { reconcileUrl(); syncImageRulesForPage(); tell(pageFns); }
    }
    if (!ready) return;

    const batch = new Set(), tiles = new Set();
    for (const m of mutations) {
      if (m.target.nodeType === 1 && m.target.closest("#mplens-picks")) continue;   // My picks' own grid
      if (m.type === "childList") {
        let foreign = false;
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) { foreign = true; continue; }
          if (isOurs(n)) continue;
          foreign = true;
          if (n.parentElement && n.parentElement.classList.contains("mplens-row") && !hasCard(n)) tiles.add(n);
          if (n.matches(ITEM_SEL)) batch.add(n);
          else if (n.firstElementChild) n.querySelectorAll(ITEM_SEL).forEach((a) => batch.add(a));
        }
        for (const n of m.removedNodes) if (!isOurs(n)) foreign = true;
        if (!foreign) continue;                     // only our own × button moved
      }
      const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (!t) continue;
      const host = t.closest(ITEM_SEL);
      if (host) { batch.add(host); continue; }
      const tile = t.closest(".mplens-row > *");    // something changed inside a tile
      if (tile && !hasCard(tile)) tiles.add(tile);
    }
    if (batch.size) processAnchors(batch);
    if (tiles.size) { tiles.forEach(checkTile); compactIfDirty(); scheduleBadge(); }
  }

  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["href", "src"]
  });

  /* ---------- debug: page-structure report ----------
   * Saved to chrome.storage.local "debugReport" in debug mode, to work out
   * how Facebook lays out the grid and what its ad tiles look like. */
  // the page-context probe (page-hooks.js) answers this event synchronously
  function readProbe() {
    try {
      document.dispatchEvent(new CustomEvent("mplens-probe-request"));
      const raw = document.documentElement.dataset.mplensProbe;
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function saveStructureReport() {
    try {
      const grids = new Map();                     // grid container -> Set(cells)
      for (const a of document.querySelectorAll(ITEM_SEL)) {
        const c = cellFor(a);
        if (c.fallback || !c.cell.parentElement) continue;
        const g = c.cell.parentElement;
        if (!grids.has(g)) grids.set(g, new Set());
        grids.get(g).add(c.cell);
      }
      // measure Facebook's own layout: lift our tidy class just for the reads
      const tidied = [...document.querySelectorAll(".mplens-grid")];
      tidied.forEach((g) => g.classList.remove("mplens-grid"));

      const box = (el) => {
        const r = el.getBoundingClientRect();
        return [Math.round(r.x), Math.round(r.y + scrollY), Math.round(r.width), Math.round(r.height)];
      };
      const styleOf = (el) => {
        const cs = getComputedStyle(el);
        const o = {
          display: cs.display, position: cs.position, flex: cs.flex, flexWrap: cs.flexWrap,
          flexDirection: cs.flexDirection, gap: cs.gap, width: cs.width, maxWidth: cs.maxWidth,
          minWidth: cs.minWidth, padding: cs.padding, margin: cs.margin
        };
        if (cs.gridTemplateColumns !== "none") o.gridCols = cs.gridTemplateColumns;
        if (cs.transform !== "none") o.transform = cs.transform;
        if (el.getAttribute("style")) o.inline = el.getAttribute("style").slice(0, 200);
        return o;
      };
      const lines = (el) => (el.innerText || "").split("\n").map((l) => l.trim()).filter(Boolean);
      const gridSet = new Set(grids.keys());

      const report = {
        at: new Date().toISOString(),
        url: location.pathname + location.search,
        viewport: [innerWidth, innerHeight],
        settings: { enabled: settings.enabled, tidyGrid: settings.tidyGrid,
                    hideUnknownLocation: settings.hideUnknownLocation, radiusEnabled: settings.radiusEnabled },
        perf: { ...perf, paint: performance.getEntriesByType("paint").map((e) => [e.name, Math.round(e.startTime)]) },
        gridCount: grids.size,
        compact: compactInfo,
        probe: readProbe(),
        jumps: jumpLog.slice(-60),
        rowsInDom: document.querySelectorAll(".mplens-row").length,
        grids: [],
        ancestors: [],
        nonListingTiles: [],
        hidden: []
      };

      const gridList = [...grids.keys()];
      gridList.slice(0, 8).forEach((g) => {
        report.grids.push({
          box: box(g), style: styleOf(g), children: g.children.length,
          parentChildCount: g.parentElement ? g.parentElement.children.length : 0,
          siblingGrids: g.parentElement ? [...g.parentElement.children].filter((x) => gridSet.has(x)).length : 0,
          cells: [...g.children].map((k) => ({
            box: box(k), style: styleOf(k), hasListing: hasCard(k),
            hidden: k.classList.contains("mplens-hidden") || k.classList.contains("mplens-covered"),
            why: (k.querySelector("[data-mplens-why]") || {}).dataset?.mplensWhy,
            text: lines(k).slice(0, 4)
          }))
        });
      });

      // the chain above the first grid, to find the section that holds all rows
      let el = gridList[0];
      for (let i = 0; el && i < 7; i++, el = el.parentElement) {
        report.ancestors.push({
          level: i, tag: el.tagName, role: el.getAttribute("role"), children: el.children.length,
          gridChildren: [...el.children].filter((x) => gridSet.has(x)).length,
          box: box(el), style: styleOf(el)
        });
      }

      // what sits above the first visible row, level by level: decides
      // whether cards can be flowed across rows to close gaps
      report.section = [];
      const firstRow = gridList.find((g) => g.getBoundingClientRect().height > 0);
      let up = firstRow;
      for (let i = 0; up && up.parentElement && i < 9; i++) {
        const parent = up.parentElement;
        report.section.push({
          level: i + 1, tag: parent.tagName, box: box(parent), style: styleOf(parent),
          children: [...parent.children].slice(0, 14).map((k) => ({
            tag: k.tagName, onPath: k === up, rows: k.classList.contains("mplens-row") ? 1 : k.querySelectorAll(".mplens-row").length,
            box: box(k), display: getComputedStyle(k).display, kids: k.children.length,
            text: (k.textContent || "").replace(/\s+/g, " ").slice(0, 60)
          })),
          moreChildren: Math.max(0, parent.children.length - 14)
        });
        up = parent;
      }

      // grid children with no listing link: ad tiles, promos, spacers
      for (const g of gridList) {
        for (const k of g.children) {
          if (hasCard(k) || k.tagName === "STYLE" || !k.textContent.trim() ||
            report.nonListingTiles.length >= 6) continue;
          report.nonListingTiles.push({
            box: box(k), tile: k.dataset.mplensTile, text: lines(k).slice(0, 8), textContent: k.textContent.slice(0, 300),
            links: [...k.querySelectorAll("a[href]")].map((a) => a.getAttribute("href").slice(0, 160)).slice(0, 6),
            aria: [...k.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label")).slice(0, 10),
            html: k.outerHTML.slice(0, 6000)
          });
        }
      }

      for (const a of document.querySelectorAll("[data-mplens-why]")) {
        if (report.hidden.length >= 60) break;
        report.hidden.push({ why: a.dataset.mplensWhy, id: listingId(a), text: a.textContent.slice(0, 160) });
      }

      tidied.forEach((g) => g.classList.add("mplens-grid"));
      chrome.storage.local.set({ debugReport: report },
        () => console.log("[mplens] structure report saved (" + JSON.stringify(report).length + " bytes)"));
    } catch (e) {
      console.log("[mplens] structure report failed: " + e);
    }
  }

  /* ---------- what picks.js (My picks) uses of this script ---------- */
  const pageFns = [], settingsFns = [], recheckFns = [], feedFns = [], undismissFns = [];
  let picksReport = null;
  function tell(fns, ...args) {
    for (const fn of fns) { try { fn(...args); } catch (e) { if (DEBUG) console.log("[mplens] " + (e && e.stack || e)); } }
  }
  // A listing from a search's answer (fresh-request.js readAnswer), judged
  // by the same rules as Facebook's cards, from data instead of a card.
  // -> { state: "show" | "hide" | "pending", reason, wait }. Rejections
  // remembered from Facebook's own feed aren't consulted: the rules run
  // again, which costs nothing here and gives the hidden list the real
  // reason. A card of Facebook's is shown while the image filter is down or
  // its title hasn't been read, and hidden later if need be; a listing here
  // is drawn once and stays, so those are "pending" with wait "down" /
  // "title": the caller decides how long to wait before showing it anyway.
  function judgeListing(l) {
    const id = l.id;
    if (allowed[id]) return { state: "show", always: true };
    if (dismissed[id]) return { state: "hide", reason: "dismissed" };
    if (l.sold) return { state: "hide", reason: "sold" };
    if (l.t != null) listedAt.set(id, l.t);
    // Facebook's own "Ships to you": delivery without meeting in person
    const shipped = Array.isArray(l.delivery) && l.delivery.length > 0 && !l.delivery.includes("IN_PERSON");
    if (shipped && settings.localPickupOnly) return { state: "hide", reason: "shipped" };
    const d = { price: l.price, priceText: l.priceText || "", location: l.place || null, title: l.title || "", sponsored: false, shipped,
                text: [l.priceText, l.title, l.place].filter(Boolean).join(" · ").toLowerCase() };
    // evaluateRules, not evaluate: a search's answer has each listing's date
    // (or the listing has none), so nothing waits for one
    // (a rejection isn't remembered for Facebook's card of the same listing:
    // that card has more text for the keywords to match)
    const r = evaluateRules(d, id);
    if (r.hide) return { state: "hide", reason: r.reason };
    if (settings.hideNoPhoto && !fbPhoto(l.photo)) return { state: "hide", reason: "no-photo" };
    // the photo is checked while a place is still being looked up
    const img = settings.imageFilter ? imageCheckUrl(id, () => (fbPhoto(l.photo) ? l.photo : undefined), l.title || "") : SHOW;
    if (img.hide) return { state: "hide", reason: img.reason };
    if (r.pending) return { state: "pending" };
    if (img.pending) return { state: "pending", wait: imgProblem ? "down" : undefined };
    if (settings.imageFilter) {
      const v = imgVerdicts.get(id);
      if (v && v.state === "error") return { state: "pending", wait: "down" };
      if (v && v.state === "done" && v.res.titlePending) return { state: "pending", wait: "title" };
    }
    return { state: "show" };
  }
  // only Facebook's photo host: the extension may load nothing else
  function fbPhoto(url) {
    try {
      const u = new URL(url);
      return u.protocol === "https:" && u.hostname.endsWith(".fbcdn.net");
    } catch (e) { return false; }
  }
  globalThis.MPLENS_CORE = {
    settings: () => settings,
    onSettings: (fn) => { settingsFns.push(fn); },
    // called once the settings are loaded and the page is there, and on every address change
    onPage: (fn) => { pageFns.push(fn); },
    // fn(row): called when Facebook's grid gets a new row
    onFeed: (fn) => { feedFns.push(fn); },
    isHome: () => ready && !!settings.enabled && onHome(),
    ask: askFresh, hasRecipe: () => !!freshRecipe, way: () => freshWay, refused: freshRefused, budget: freshBudget,
    judge: judgeListing, fbPhoto,
    // the rules judge goes by, as one string: changed = judge again
    rulesKey: computeSig,
    // what the image filter saw of a listing (debug report)
    scoreOf(id) {
      const v = imgVerdicts.get(id), r = v && v.state === "done" ? v.res : null;
      return r ? { photo: r.interestShare, title: r.titleShare ?? (r.titlePending ? "pending" : undefined), block: r.blockShare } : null;
    },
    // My picks chosen or not on the home page: Facebook's address is left
    // alone while it is, and brought up to date when it no longer is
    picksChosen(v) { picksSelected = !!v; if (!picksSelected && ready) reconcileUrl(); },
    setReport(fn) { picksReport = fn; },
    // fn(ids | null): what judge would say for these listings (null: any) may have changed
    onRecheck: (fn) => { recheckFns.push(fn); },
    reasonLabel, ageLabel, drawAge: renderAge,
    // × on a listing (remembered, its photo an example, the Undo toast); fn(id) when Undo is clicked
    dismiss: dismissListing, onUndismiss: (fn) => { undismissFns.push(fn); },
    // while set, the hidden list shows fn()'s items and the pill these counts
    setHiddenSource(fn) { hiddenSource = fn || null; scheduleBadge(); },
    setPillCounts(c) { pillCounts = c || null; scheduleBadge(); },
    // the switch My picks | Today's picks in the pill: {on, choose(mine)} on the home page, else null
    setPillPicks(p) {
      const was = pillPicks;
      pillPicks = p || null;
      if (!was !== !pillPicks || (was && pillPicks && was.on !== pillPicks.on)) scheduleBadge();
    },
    // Facebook's own grid hidden: its load marker is no longer drawn closer;
    // shown again: everything is laid out afresh
    pauseFeed(on) {
      if (feedPaused === !!on) return;
      feedPaused = !!on;
      if (!feedPaused) fullPass(true);
    }
  };

  function onDomReady(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn, { once: true });
    else fn();
  }

  async function init() {
    try {
      await loadState();
    } catch (e) {
      root.classList.remove("mplens-gate");       // can't filter: don't hide anything
      return;
    }
    ready = true;
    ruleKeyHere = imageRuleKey();
    syncDebug();
    warmModel();
    fetchLearned();
    if (DEBUG) perf.ready = now();
    syncRootClasses();
    reconcileUrl();
    fullPass();
    onDomReady(() => { ensureUI(); scheduleBadge(); tell(pageFns); });
  }

  init();
})();
