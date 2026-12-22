/* Can a search be asked from the Marketplace HOME page, built from a recipe
 * learned earlier on a search page plus this session's own tokens? (The
 * Fresh feed, docs/superpowers/specs/2026-12-22-fresh-feed-design.md, rests
 * on this; the two earlier probes only re-sent a whole request on the search
 * page it came from.)
 *
 * One paste, then one click (a second paste only after a reload):
 *  1. On a Marketplace SEARCH page (search "dirt bike" from the search box;
 *     any sort). It waits for Facebook's next search request, keeps its
 *     recipe (query id and variables, no tokens) in this site's localStorage,
 *     and prints a short report. Scroll if nothing happens.
 *  2. Click "Browse all" in the left menu (Today's picks): the probe carries
 *     on there by itself. (After a reload of facebook.com/marketplace, paste
 *     the file again there.) Don't search for anything there: the
 *     probe itself asks for "mountain bike" ("dirt bike" if step 1 was a
 *     mountain bike search), newest first, these ways:
 *       A. tokens from the page itself (no request of Facebook's needed);
 *          A2: the same plus the other parameters the page can supply;
 *       B. tokens and headers from the next request Facebook makes here
 *          (scroll so the feed loads more), with the recipe's query swapped in;
 *       C. as B, without Facebook's request headers.
 *     Then it deletes the recipe from localStorage.
 * Each paste copies a report to the clipboard; paste both back. They hold
 * names of parameters and headers, counts, timings, listing titles and ages,
 * and the non-location filter values of the search: no token values,
 * cookies, user id or location.
 */
(() => {
  "use strict";
  const KEY = "mplensFreshProbeRecipe";
  let TERM = "mountain bike";                  // "dirt bike" when the recipe came from a mountain bike search
  const NEWEST = "CREATION_TIME_DESCEND";
  // the body parameters that say WHAT is asked; everything else is the session's
  const RECIPE_KEYS = ["doc_id", "variables", "fb_api_req_friendly_name", "fb_api_caller_class", "server_timestamps"];
  // the Console's copy() exists only while the pasted text runs: keep it for later
  const copyNow = typeof copy === "function" ? copy : null;
  const now = () => Math.round(performance.now());
  const pageQuery = (new URLSearchParams(location.search).get("query") || "").trim().toLowerCase();

  function docs(text) {
    const out = [];
    for (const line of String(text).split("\n")) {
      const s = line.replace(/^for \(;;\);/, "").trim();
      if (!s) continue;
      try { out.push(JSON.parse(s)); } catch (e) { /* not JSON */ }
    }
    return out;
  }
  function listings(text) {
    const byId = new Map(), errors = [];
    const walk = (v) => {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (typeof v.id === "string" && /^\d+$/.test(v.id) &&
          ("marketplace_listing_title" in v || v.__typename === "GroupCommerceProductItem")) {
        const l = byId.get(v.id) || { title: null, t: null, subs: null };
        if (typeof v.marketplace_listing_title === "string") l.title = v.marketplace_listing_title;
        if (typeof v.creation_time === "number") l.t = v.creation_time;
        if (Array.isArray(v.delivery_types)) l.delivery = v.delivery_types;
        if (Array.isArray(v.custom_sub_titles_with_rendering_flags)) l.subs = v.custom_sub_titles_with_rendering_flags.map((s) => s && s.subtitle);
        byId.set(v.id, l);
      }
      for (const k in v) walk(v[k]);
    };
    for (const d of docs(text)) {
      if (d && (d.error || d.errors)) errors.push(String(d.errorSummary || (d.errors && d.errors[0] && d.errors[0].message) || d.error).slice(0, 120));
      walk(d);
    }
    return { items: [...byId.values()], errors };
  }
  const hours = (t) => (t == null ? null : Math.round((Date.now() / 1000 - t) / 360) / 10);
  const label = (l) => `${l.t == null ? "?" : hours(l.t) + "h"} ${(l.title || "").slice(0, 50)}`;

  function bodyText(body) {
    if (typeof body === "string") return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (body instanceof FormData) {
      const p = new URLSearchParams();
      for (const [k, v] of body) { if (typeof v !== "string") return null; p.append(k, v); }
      return p.toString();
    }
    return null;
  }
  const paramNames = (body) => [...new URLSearchParams(body).keys()];
  // path from an answer's root to its first listing and to page_info (names only)
  function pathTo(text, test) {
    let found = null;
    const walk = (v, path) => {
      if (found || !v || typeof v !== "object") return;
      if (test(v)) { found = path; return; }
      if (Array.isArray(v)) { if (v.length) walk(v[0], path + "[]"); return; }
      for (const k in v) walk(v[k], path ? path + "." + k : k);
    };
    for (const d of docs(text)) walk(d, "");
    return found;
  }
  // how many listings carry each delivery_types value ("none": the field is absent)
  function tally(items) {
    const n = {};
    for (const l of items) { const k = l.delivery ? l.delivery.join("+") || "empty" : "none"; n[k] = (n[k] || 0) + 1; }
    return n;
  }
  function report(obj, name) {
    const json = JSON.stringify(obj, null, 1);
    try { copyNow(json); console.log(`${name}: report copied to the clipboard — paste it back`); }
    catch (e) { console.log(`${name}: couldn't copy; the report is the next line — right-click it, "Copy string contents"`); console.log(json); }
  }

  // Facebook's next GraphQL request that passes `want`, with its answer
  function capture(want, then) {
    const X = XMLHttpRequest.prototype;
    const orig = { open: X.open, setRequestHeader: X.setRequestHeader, send: X.send };
    const origFetch = window.fetch;
    let done = false;
    const got = (req, body, text) => {
      if (done || body == null || !want(body, text)) return;
      done = true;
      Object.assign(X, orig); window.fetch = origFetch;
      Promise.resolve(then(req, body, text)).catch((e) => console.error("fresh probe failed:", e));
    };
    X.open = function (method, url, ...rest) {
      this.__p = { url: String(url), headers: {} };
      return orig.open.call(this, method, url, ...rest);
    };
    X.setRequestHeader = function (k, v) {
      if (this.__p) this.__p.headers[k] = v;
      return orig.setRequestHeader.call(this, k, v);
    };
    X.send = function (body) {
      const p = this.__p;
      if (!done && p && /graphql/.test(p.url)) {
        const text = bodyText(body);
        this.addEventListener("load", () => {
          let answer = "";
          try { if (!this.responseType || this.responseType === "text") answer = this.responseText; } catch (e) { /* unreadable */ }
          got(p, text, answer);
        });
      }
      return orig.send.call(this, body);
    };
    window.fetch = function (input, init) {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      const res = origFetch.apply(this, arguments);
      if (!done && /graphql/.test(url)) {
        const headers = {};
        try { new Headers(init && init.headers).forEach((v, k) => { headers[k] = v; }); } catch (e) { /* none */ }
        res.then((r) => r.clone().text()).then((t) => got({ url, headers }, bodyText(init && init.body), t), () => {});
      }
      return res;
    };
  }

  /* ---------- paste 1: on a search page, keep the recipe ---------- */
  if (pageQuery) {
    if (localStorage.getItem(KEY)) {
      console.warn("fresh probe: a recipe is already kept, and this is still a SEARCH page. For step 2, open the Marketplace home page " +
        "(Today's picks; the address has no ?query=) and paste there. Don't search for anything yourself: the probe does the searching. " +
        "(Keeping this page's recipe again meanwhile.)");
    }
    console.log(`fresh probe (1/2): waiting for Facebook's next "${pageQuery}" request — scroll down if nothing happens`);
    capture((body, text) => {
      let vars; try { vars = JSON.parse(new URLSearchParams(body).get("variables") || "{}"); } catch (e) { return false; }
      return JSON.stringify(vars).toLowerCase().includes(JSON.stringify(pageQuery).slice(1, -1)) && listings(text).items.length > 0;
    }, (req, body, text) => {
      const params = new URLSearchParams(body);
      const recipe = { url: req.url, at: Date.now() };
      for (const k of RECIPE_KEYS) if (params.has(k)) recipe[k] = params.get(k);
      localStorage.setItem(KEY, JSON.stringify(recipe));
      const vars = JSON.parse(recipe.variables);
      const brp = (vars.params && vars.params.browse_request_params) || {};
      const filters = {};
      for (const k in brp) if (!/lat|lon|location/i.test(k)) filters[k] = brp[k];
      const got = listings(text);
      report({
        step: "1 of 2: recipe kept",
        query: recipe.fb_api_req_friendly_name,
        recipeKeysFound: RECIPE_KEYS.filter((k) => k in recipe),
        bodyParameterNames: paramNames(body),
        headerNames: Object.keys(req.headers),
        searchFilterValues: filters,
        customRequestParamNames: Object.keys((vars.params && vars.params.custom_request_params) || {}),
        answer: { listings: got.items.length, pathToFirstListing: pathTo(text, (v) => typeof v.marketplace_listing_title === "string"),
                  pathToPageInfo: pathTo(text, (v) => v.page_info && typeof v.page_info === "object"),
                  subtitlesOfFirst5: got.items.slice(0, 5).map((l) => l.subs),
                  deliveryTypes: tally(got.items),
                  keysAboutDelivery: [...new Set(text.match(/"[a-z_]*(ship|deliver)[a-z_]*"/gi) || [])].slice(0, 12),
                  keysAboutAds: [...new Set(text.match(/"[a-z_]*(sponsor|\bad_|is_ad)[a-z_]*"/gi) || [])].slice(0, 12) }
      }, "fresh probe (1/2)");
      console.log('fresh probe (1/2): now click "Browse all" in the left menu (Today\'s picks). The probe carries on there by itself. ' +
        "(If the page gets reloaded, paste this file again on Today's picks instead.)");
      // Facebook changes pages without reloading, so this pasted probe is still running there
      const wait = setInterval(() => {
        if (new URLSearchParams(location.search).get("query") || /\/search/.test(location.pathname)) return;
        if (!/^\/marketplace/.test(location.pathname)) return;
        clearInterval(wait);
        console.log("fresh probe (2/2): on " + location.pathname + ", asking…");
        setTimeout(runHome, 1500);
      }, 500);
    });
    return;
  }
  runHome();

  /* ---------- paste 2: on the home page, ask with the recipe ---------- */
  function runHome() {
  let recipe = null;
  try { recipe = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) { /* none */ }
  if (!recipe || !recipe.doc_id || !recipe.variables) {
    console.warn("fresh probe: no recipe yet — paste this on a Marketplace search page first (the address needs ?query=)");
    return;
  }
  function recipeVars(cursor) {
    const v = JSON.parse(recipe.variables);
    v.cursor = cursor;
    if (v.params && v.params.bqf) v.params.bqf.query = TERM;
    if (v.params && v.params.browse_request_params) v.params.browse_request_params.commerce_search_sort_by = NEWEST;
    return JSON.stringify(v);
  }
  function withRecipe(params) {
    for (const k of RECIPE_KEYS) if (k in recipe) params.set(k, recipe[k]);
    params.set("variables", recipeVars(null));
    return params;
  }
  async function ask(name, url, body, headers) {
    const t0 = now();
    try {
      const h = { ...headers };
      for (const k of Object.keys(h)) if (/friendly-name/i.test(k)) h[k] = recipe.fb_api_req_friendly_name;
      if (!Object.keys(h).some((k) => k.toLowerCase() === "content-type")) h["Content-Type"] = "application/x-www-form-urlencoded";
      const r = await fetch(url, { method: "POST", body: body.toString(), headers: h, credentials: "include" });
      const text = await r.text();
      const got = listings(text);
      const times = got.items.map((l) => l.t).filter((t) => t != null);
      let ordered = 0;
      for (let i = 1; i < times.length; i++) if (times[i] <= times[i - 1]) ordered++;
      return { way: name, status: r.status, ms: now() - t0, bytes: text.length, listings: got.items.length,
               newestFirst: times.length > 1 ? `${ordered}/${times.length - 1}` : null, errors: got.errors.slice(0, 3),
               deliveryTypes: tally(got.items),
               titles: got.items.slice(0, 6).map(label) };
    } catch (e) {
      return { way: name, status: "failed: " + e.message, ms: now() - t0 };
    }
  }
  // tokens from the page itself: Facebook's own modules (values never reported)
  function pageTokens() {
    const out = {}, why = {};
    const mod = (name) => { try { return window.require(name); } catch (e) { why[name] = String(e.message || e).slice(0, 60); return null; } };
    if (typeof window.require !== "function") return { tokens: null, why: { require: "not a function" } };
    const dtsg = mod("DTSGInitialData"), lsd = mod("LSD"), user = mod("CurrentUserInitialData"), site = mod("SiteData");
    if (dtsg && dtsg.token) out.fb_dtsg = dtsg.token;
    if (lsd && lsd.token) out.lsd = lsd.token;
    if (user && user.USER_ID) { out.av = user.USER_ID; out.__user = user.USER_ID; }
    if (site && site.client_revision) out.__rev = String(site.client_revision);
    out.__a = "1";
    // the rest of what Facebook's own requests send that the page can supply
    const more = { ...out, __comet_req: "15", dpr: String(window.devicePixelRatio || 1) };
    if (out.fb_dtsg) more.jazoest = "2" + [...out.fb_dtsg].reduce((n, c) => n + c.charCodeAt(0), 0);
    if (site) {
      for (const k of ["__spin_r", "__spin_b", "__spin_t"]) if (site[k] != null) more[k] = String(site[k]);
      if (site.hsi != null) more.__hsi = String(site.hsi);
      if (site.haste_session != null) more.__hs = String(site.haste_session);
    }
    return { tokens: out, more, why };
  }

  (async () => {
    let recipeTerm = "";
    try { recipeTerm = String(JSON.parse(recipe.variables).params.bqf.query || ""); } catch (e) { /* unknown */ }
    if (/mountain/i.test(recipeTerm)) TERM = "dirt bike";      // ask for something the recipe's own search wasn't
    const result = { step: "2 of 2: asked from " + location.pathname, term: TERM, recipeTerm, recipeAgeMinutes: Math.round((Date.now() - recipe.at) / 60000), ways: [] };
    // A. the page's own tokens, no request of Facebook's
    const pt = pageTokens();
    result.pageTokens = { found: pt.tokens ? Object.keys(pt.tokens) : null, moreFound: pt.more ? Object.keys(pt.more) : null, problems: pt.why };
    if (pt.tokens && pt.tokens.fb_dtsg) {
      const headers = pt.tokens.lsd ? { "X-FB-LSD": pt.tokens.lsd, "X-FB-Friendly-Name": recipe.fb_api_req_friendly_name } : {};
      result.ways.push(await ask("A: tokens from the page itself", recipe.url || "/api/graphql/", withRecipe(new URLSearchParams(pt.tokens)), headers));
      result.ways.push(await ask("A2: as A, plus the page's other parameters", recipe.url || "/api/graphql/", withRecipe(new URLSearchParams(pt.more)), headers));
    } else {
      result.ways.push({ way: "A: tokens from the page itself", status: "not tried: no token found on the page" });
    }
    // the part that matters most, at once: B and C need a request of Facebook's
    const table = () => console.table(result.ways.map((w) => ({ way: w.way, status: w.status, ms: w.ms, listings: w.listings, newestFirst: w.newestFirst })));
    table();
    report(result, "fresh probe (2/2, first part)");
    console.log("fresh probe (2/2): waiting up to 60 s for Facebook's next request here, for ways B and C — scroll down so the feed loads more");
    let finished = false;
    const giveUp = setTimeout(() => {
      if (finished) return;
      finished = true;
      result.note = "Facebook made no request here in 60 s: ways B and C not tried";
      console.warn("fresh probe (2/2): " + result.note + ". The first part's report is enough to paste back; the recipe is kept, so pasting again retries.");
      report(result, "fresh probe (2/2)");
    }, 60000);
    // B, C. tokens from the next request Facebook makes on this page
    capture(() => true, async (req, body) => {
      if (finished) return;
      finished = true;
      clearTimeout(giveUp);
      const donor = new URLSearchParams(body);
      result.donor = { query: donor.get("fb_api_req_friendly_name"), bodyParameterNames: paramNames(body), headerNames: Object.keys(req.headers) };
      result.ways.push(await ask("B: Facebook's request here, recipe swapped in, its headers", req.url, withRecipe(new URLSearchParams(body)), req.headers));
      result.ways.push(await ask("C: as B, no headers", req.url, withRecipe(new URLSearchParams(body)), {}));
      localStorage.removeItem(KEY);
      table();
      report(result, "fresh probe (2/2)");
    });
  })();
  }
})();
