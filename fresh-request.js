/* Marketplace Lens — Fresh: Facebook's search request, taken apart and put
 * back together (docs/superpowers/specs/2026-12-22-fresh-feed-design.md).
 *
 * Runs in the page's world, before page-hooks.js, which takes this object
 * and removes the global. No DOM and no browser state in here, so
 * test/fresh-request.test.mjs runs it in plain node.
 *
 * A "recipe" is what one of Facebook's own search requests says about WHAT
 * is asked (which stored query, which variables). Everything else in a
 * request body belongs to the session (tokens, user id, build numbers) and
 * is never part of a recipe: a recipe is kept in chrome.storage.local, the
 * session's parameters only in the page's memory.
 */
(() => {
  "use strict";
  const SEARCH_QUERY = "CometMarketplaceSearchContentPaginationQuery";
  const NEWEST = "CREATION_TIME_DESCEND";
  const RECIPE_KEYS = ["doc_id", "variables", "fb_api_req_friendly_name", "fb_api_caller_class", "server_timestamps"];
  // what a search with no filter picked sends (probe, Dec 22 2026)
  const PRICE_MAX = 214748364700;
  // what Facebook's own search page sends (a saved search's page sends
  // COMMERCE_MKTPLACE_SAVED_SEARCH_SERP)
  const PLAIN_CALLSITE = "COMMERCE_MKTPLACE_WWW";

  function recipeFrom(bodyText, url) {
    const p = new URLSearchParams(String(bodyText || ""));
    if (p.get("fb_api_req_friendly_name") !== SEARCH_QUERY || !p.get("doc_id")) return null;
    let vars;
    try { vars = JSON.parse(p.get("variables") || ""); } catch (e) { return null; }
    if (!vars || !vars.params || !vars.params.bqf || typeof vars.params.bqf.query !== "string") return null;
    const recipe = { url: String(url || "/api/graphql/") };
    for (const k of RECIPE_KEYS) if (p.has(k)) recipe[k] = p.get(k);
    return recipe;
  }

  // Facebook names the days it wants: day numbers since 1970, today first
  // ("last 7 days" is 8 numbers)
  function dayList(days, nowMs) {
    const today = Math.floor(nowMs / 86400000);
    const out = [];
    for (let i = 0; i <= days; i++) out.push(today - i);
    return out.join(";");
  }

  // The recipe's search with other words, newest first, without the filters
  // of the search it was learned on. Location, radius and the delivery
  // flags stay: they're Facebook's own idea of where the owner is.
  // ask.sort "suggested": Facebook's own order (it sends no sort key for
  // it). ask.price [low, high]: a price band, in cents; null = no bound.
  function searchBody(recipe, session, ask) {
    const vars = JSON.parse(recipe.variables);
    vars.cursor = ask.cursor;
    vars.params.bqf.query = ask.query;
    // A recipe learned on a saved search's page asks as that saved search:
    // Facebook then ignored the day list (Dec 23 2026: with 24h, 12 of 821
    // listings were under a day old; ~15 of 24 a page as a plain search).
    vars.params.bqf.callsite = PLAIN_CALLSITE;
    const crp = vars.params.custom_request_params;
    if (crp && "saved_search_strid" in crp) crp.saved_search_strid = null;
    const brp = vars.params.browse_request_params || (vars.params.browse_request_params = {});
    if (ask.sort === "suggested") delete brp.commerce_search_sort_by;
    else brp.commerce_search_sort_by = NEWEST;
    // ask.days null: listings of any age, sent as null as Facebook's own
    // search page does (the recipe's search may have had a limit)
    brp.commerce_search_and_rp_ctime_days = ask.days == null ? null : dayList(ask.days, ask.nowMs);
    const [low, high] = ask.price || [];
    brp.filter_price_lower_bound = low || 0;
    brp.filter_price_upper_bound = high || PRICE_MAX;
    brp.commerce_search_and_rp_category_id = [];
    brp.commerce_search_and_rp_condition = null;
    brp.commerce_search_and_rp_available = true;
    const p = new URLSearchParams(session);
    for (const k of RECIPE_KEYS) if (k in recipe) p.set(k, recipe[k]);
    p.set("variables", JSON.stringify(vars));
    return p.toString();
  }

  // The session's parameters from the page's own modules (Facebook's
  // `require`): no request of Facebook's is needed first. A: the least that
  // might do; A2: also what else the page can supply.
  function sessionFromPage(req, dpr) {
    const mod = (name) => { try { return req(name) || null; } catch (e) { return null; } };
    const dtsg = mod("DTSGInitialData");
    if (!dtsg || !dtsg.token) return null;
    const lsd = mod("LSD"), user = mod("CurrentUserInitialData"), site = mod("SiteData");
    const A = { fb_dtsg: String(dtsg.token) };
    if (lsd && lsd.token) A.lsd = String(lsd.token);
    if (user && user.USER_ID) { A.av = String(user.USER_ID); A.__user = String(user.USER_ID); }
    if (site && site.client_revision != null) A.__rev = String(site.client_revision);
    A.__a = "1";
    const A2 = { ...A, __comet_req: "15", dpr: String(dpr || 1),
                 jazoest: "2" + [...A.fb_dtsg].reduce((n, c) => n + c.charCodeAt(0), 0) };
    if (site) {
      for (const k of ["__spin_r", "__spin_b", "__spin_t"]) if (site[k] != null) A2[k] = String(site[k]);
      if (site.hsi != null) A2.__hsi = String(site.hsi);
      if (site.haste_session != null) A2.__hs = String(site.haste_session);
    }
    return { A, A2 };
  }

  // …or from one of Facebook's own requests on this page
  function sessionFromBody(bodyText) {
    const out = {};
    for (const [k, v] of new URLSearchParams(String(bodyText || ""))) if (!RECIPE_KEYS.includes(k)) out[k] = v;
    return out;
  }

  // An answer is one JSON document a line. A listing is any object with a
  // numeric id and a title, wherever it sits (Facebook moves things); the
  // same listing can come again as a partial copy.
  function readAnswer(text) {
    const raw = new Map();                     // id -> the listing's fields, first value seen of each
    const errors = [];
    let answered = false;
    // Every page_info seen, and where. The one that counts is the results'
    // own: next to edges holding listings, or sent later for the path
    // ending in "feed_units"; else the first one. (The last one seen used
    // to count: one nested in a listing, or after the results, said "no
    // next page" for the whole search.)
    const pageInfos = [];
    const isListing = (v) => !!v && typeof v === "object" && typeof v.id === "string" && /^\d+$/.test(v.id) && typeof v.marketplace_listing_title === "string";
    const holdsListings = (edges) => Array.isArray(edges) && edges.some((e) => {
      const n = e && e.node;
      return !!n && (isListing(n) || isListing(n.listing) || Object.values(n).some(isListing));
    });
    // path: where v sits in the answer's data ("marketplace_search.feed_units"),
    // a later part's own path included
    const walk = (v, path) => {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) { for (const x of v) walk(x, path + ".#"); return; }
      if (isListing(v)) {
        const have = raw.get(v.id);
        if (!have) raw.set(v.id, { ...v });
        else for (const k in v) if (have[k] == null) have[k] = v[k];
      }
      if (v.page_info && typeof v.page_info === "object" && pageInfos.length < 20) {
        const where = holdsListings(v.edges) ? "results" : /(^|\.)feed_units$/.test(path) ? "results, sent later" : "other";
        pageInfos.push({ where, hasNext: !!v.page_info.has_next_page,
                         cursor: typeof v.page_info.end_cursor === "string" ? v.page_info.end_cursor : null });
      }
      for (const k in v) walk(v[k], path ? path + "." + k : k);
    };
    for (const line of String(text || "").split("\n")) {
      const s = line.replace(/^for \(;;\);/, "").trim();
      if (!s || s[0] !== "{") continue;
      let doc;
      try { doc = JSON.parse(s); } catch (e) { continue; }
      const err = doc.errorSummary || (Array.isArray(doc.errors) && doc.errors[0] && doc.errors[0].message) || doc.error;
      if (err) errors.push(String(err).slice(0, 120));
      // Facebook's data, without an error: an answer, even with nothing found
      else if (doc.data && typeof doc.data === "object") answered = true;
      // a later part of an answer says where its data goes
      const docPath = Array.isArray(doc.path) ? doc.path.join(".") : "";
      if (doc.data) walk(doc.data, docPath);
      for (const k in doc) if (k !== "data") walk(doc[k], "?" + k);
    }
    const use = pageInfos.find((p) => p.where !== "other") || pageInfos[0] || null;
    if (use) use.used = true;
    const endCursor = use ? use.cursor : null, hasNext = !!use && use.hasNext;
    const str = (v) => (typeof v === "string" ? v : "");
    const listings = [...raw.values()].map((v) => {
      const price = v.listing_price || {}, geo = (v.location && v.location.reverse_geocode) || {};
      const amount = price.amount == null || price.amount === "" ? NaN : Number(price.amount);
      return {
        id: v.id,
        title: v.marketplace_listing_title,
        t: typeof v.creation_time === "number" ? v.creation_time : null,
        price: Number.isFinite(amount) ? amount : null,
        priceText: str(price.formatted_amount),
        place: geo.city && geo.state ? `${geo.city}, ${geo.state}` : "",
        photo: str(v.primary_listing_photo && v.primary_listing_photo.image && v.primary_listing_photo.image.uri),
        sold: !!v.is_sold,
        pending: !!v.is_pending,
        delivery: Array.isArray(v.delivery_types) ? v.delivery_types.map(String) : [],
        category: v.marketplace_listing_category_id == null ? "" : String(v.marketplace_listing_category_id),
        seller: str(v.marketplace_listing_seller && v.marketplace_listing_seller.name)
      };
    });
    return { listings, endCursor, hasNext, errors, answered,
             pageInfos: pageInfos.map((p) => ({ where: p.where, hasNext: p.hasNext, cursorLength: p.cursor ? p.cursor.length : 0, used: !!p.used })) };
  }

  // A request's variables for the debug report: the place left out, the
  // cursor's length only
  const PLACE_KEY = /lat|long|location|radius|city|geo|place|zip/i;
  function shapeOf(variables) {
    let v;
    try { v = JSON.parse(variables); } catch (e) { return null; }
    const clean = (x, key) => {
      if (key && PLACE_KEY.test(key)) return "(place)";
      if (key === "cursor") return typeof x === "string" ? `(${x.length} characters)` : x;
      if (Array.isArray(x)) return x.map((y) => clean(y));
      if (x && typeof x === "object") { const o = {}; for (const k in x) o[k] = clean(x[k], k); return o; }
      return x;
    };
    return clean(v);
  }

  globalThis.__mplensFreshRequest = { SEARCH_QUERY, NEWEST, RECIPE_KEYS, recipeFrom, dayList, searchBody, shapeOf,
                                      sessionFromPage, sessionFromBody, readAnswer };
})();
