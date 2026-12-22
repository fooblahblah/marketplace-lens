/* How far back does a newest-first Marketplace search go, and can each day
 * be asked for separately? (Follow-up to lab/interest-search-probe.js, Dec 22
 * 2026: five searches at once answered in 0.8 s, newest first, ~1/3 on topic;
 * but a few pages in, Facebook's own "dirt bike" answer turned into unrelated
 * brand-new listings after a 17-hour-old one.)
 *
 * It captures one of Facebook's own search requests, then:
 *  A. pages through TERMS from the start, up to MAX_PAGES each, and finds
 *     where the results "start over" (a listing much newer than the one
 *     before it: Facebook's padding after the real results end);
 *  B. asks for single days (1, 3 and 6 days ago) on their own, 2 pages each,
 *     to see whether older days come back when asked for one at a time;
 *  C. lists the field names of one listing (is there a price, a place and a
 *     photo to draw a card from?).
 * About 25 requests.
 *
 * Every request it sends asks for newest first, whatever the page's own
 * "Sort by" is (the first run of this probe was on "Suggested": 15 listings
 * a search, all on topic, unordered, then nothing; single days ignored).
 *
 * Use: "Listed within" 7 days, search "dirt bike", paste this in the
 * Console, scroll if nothing happens. The report is copied to the clipboard: counts, timings,
 * field and variable names, listing titles and ages; no tokens, cookies or
 * location values.
 */
(() => {
  "use strict";
  const TERMS = ["dirt bike", "mountain bike"];
  const MAX_PAGES = 8;
  const now = () => Math.round(performance.now());
  const pageQuery = (new URLSearchParams(location.search).get("query") || "").trim().toLowerCase();
  if (!pageQuery) { console.warn("depth probe: open a Marketplace search first (the address needs ?query=)"); return; }

  function docs(text) {
    const out = [];
    for (const line of String(text).split("\n")) {
      const s = line.replace(/^for \(;;\);/, "").trim();
      if (!s) continue;
      try { out.push(JSON.parse(s)); } catch (e) { /* not JSON */ }
    }
    return out;
  }
  // listings in an answer, in order; the cursor for the next page; one listing's object
  function listings(text) {
    const byId = new Map();
    let cursor = null, hasNext = null, sample = null;
    const walk = (v) => {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (typeof v.id === "string" && /^\d+$/.test(v.id) &&
          ("marketplace_listing_title" in v || v.__typename === "GroupCommerceProductItem")) {
        const l = byId.get(v.id) || { title: null, t: null, cat: null };
        if (typeof v.marketplace_listing_category_id === "string") l.cat = v.marketplace_listing_category_id;
        if (typeof v.marketplace_listing_title === "string") l.title = v.marketplace_listing_title;
        if (typeof v.creation_time === "number") l.t = v.creation_time;
        byId.set(v.id, l);
        if (!sample && "marketplace_listing_title" in v) sample = v;
      }
      if (v.page_info && typeof v.page_info === "object") {
        if (typeof v.page_info.end_cursor === "string") cursor = v.page_info.end_cursor;
        if (typeof v.page_info.has_next_page === "boolean") hasNext = v.page_info.has_next_page;
      }
      for (const k in v) walk(v[k]);
    };
    docs(text).forEach(walk);
    return { items: [...byId.values()], cursor, hasNext, sample };
  }
  // field names of a listing (no values), with the kind of each leaf
  function fieldNames(o, path = "", out = [], depth = 0) {
    if (!o || typeof o !== "object" || depth > 5) return out;
    if (Array.isArray(o)) { if (o.length) fieldNames(o[0], path + "[]", out, depth + 1); return out; }
    for (const k in o) {
      const v = o[k], p = path ? path + "." + k : k;
      if (v && typeof v === "object") fieldNames(v, p, out, depth + 1);
      else out.push(`${p}: ${v === null ? "null" : typeof v}`);
    }
    return out;
  }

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
  const varsOf = (body) => { try { return JSON.parse(new URLSearchParams(body).get("variables") || "{}"); } catch (e) { return null; } };
  function pathsWhere(vars, test) {
    const paths = [];
    const walk = (v, path) => {
      if (!v || typeof v !== "object") return;
      for (const k in v) {
        if (test(k, v[k])) paths.push(path.concat(k));
        else walk(v[k], path.concat(k));
      }
    };
    walk(vars, []);
    return paths;
  }
  const queryPaths = (vars) => pathsWhere(vars, (k, v) => typeof v === "string" && v.trim().toLowerCase() === pageQuery);
  const cursorPaths = (vars) => pathsWhere(vars, (k) => /^(cursor|after)$/i.test(k));
  const dayPaths = (vars) => pathsWhere(vars, (k, v) => /ctime_days/i.test(k) && typeof v === "string");
  const sortPaths = (vars) => pathsWhere(vars, (k) => /^commerce_search_sort_by$/i.test(k));
  const NEWEST = "CREATION_TIME_DESCEND";
  const getAt = (o, path) => path.reduce((x, k) => (x == null ? x : x[k]), o);
  const setAt = (o, path, val) => { let x = o; for (const k of path.slice(0, -1)) x = x[k]; x[path[path.length - 1]] = val; };

  const X = XMLHttpRequest.prototype;
  const orig = { open: X.open, setRequestHeader: X.setRequestHeader, send: X.send };
  const origFetch = window.fetch;
  let done = false;
  function stop() { Object.assign(X, orig); window.fetch = origFetch; }
  function answered(req, body, text) {
    if (done || body == null) return;
    const vars = varsOf(body);
    if (!vars || !queryPaths(vars).length || !listings(text).items.length) return;
    done = true;
    stop();
    run(req, body, vars, text).catch((e) => console.error("depth probe failed:", e));
  }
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
        answered(p, text, answer);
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
      res.then((r) => r.clone().text()).then((t) => answered({ url, headers }, bodyText(init && init.body), t), () => {});
    }
    return res;
  };
  console.log(`depth probe: waiting for Facebook's next "${pageQuery}" request — scroll down if nothing happens`);

  async function send(req, body) {
    const t0 = now();
    try {
      const headers = { ...req.headers };
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      }
      const r = await fetch(req.url, { method: "POST", body, headers, credentials: "include" });
      return { status: r.status, ms: now() - t0, ...listings(await r.text()) };
    } catch (e) {
      return { status: "failed: " + e.message, ms: now() - t0, items: [], cursor: null, hasNext: null, sample: null };
    }
  }
  function bodyFor(body, vars, term, cursor, days) {
    const v = JSON.parse(JSON.stringify(vars));
    for (const p of queryPaths(v)) setAt(v, p, term);
    for (const p of cursorPaths(v)) setAt(v, p, cursor);
    const sp = sortPaths(v);
    if (sp.length) for (const p of sp) setAt(v, p, NEWEST);
    else if (v.params && v.params.browse_request_params) v.params.browse_request_params.commerce_search_sort_by = NEWEST;
    if (days != null) for (const p of dayPaths(v)) setAt(v, p, days);
    const params = new URLSearchParams(body);
    params.set("variables", JSON.stringify(v));
    return params.toString();
  }

  const hours = (t) => (t == null ? null : Math.round((Date.now() / 1000 - t) / 360) / 10);
  const label = (l) => `${l.t == null ? "?" : hours(l.t) + "h"} ${(l.title || "").slice(0, 50)}`;

  // page through one search; where do the results start over?
  async function walkPages(req, body, vars, term, days, maxPages) {
    const pages = [], all = [];
    let cursor = null, restart = null, empty = 0;
    for (let p = 0; p < maxPages; p++) {
      const r = await send(req, bodyFor(body, vars, term, cursor, days));
      for (const l of r.items) {
        const prev = all[all.length - 1];
        // an hour or more newer than the listing before it: the results started over
        if (restart == null && prev && prev.t != null && l.t != null && l.t - prev.t > 3600) restart = all.length;
        all.push(l);
      }
      const ages = r.items.map((l) => hours(l.t)).filter((h) => h != null);
      pages.push({ page: p + 1, status: r.status, ms: r.ms, listings: r.items.length,
                   ageHours: ages.length ? [Math.min(...ages), Math.max(...ages)] : null, nextPage: r.hasNext,
                   first: r.items.slice(0, 2).map(label), last: r.items.slice(-2).map(label) });
      if (r.sample && !walkPages.sample) walkPages.sample = r.sample;
      cursor = r.cursor;
      if (!r.items.length) empty++;
      if (!cursor || r.hasNext === false || empty > 1 || (restart != null && all.length - restart > 30)) break;
    }
    const real = restart == null ? all : all.slice(0, restart);
    const realAges = real.map((l) => hours(l.t)).filter((h) => h != null);
    const cats = {};
    for (const l of real) cats[l.cat || "?"] = (cats[l.cat || "?"] || 0) + 1;
    let ordered = 0, pairs = 0;
    for (let i = 1; i < real.length; i++) if (real[i].t != null && real[i - 1].t != null) { pairs++; if (real[i].t <= real[i - 1].t) ordered++; }
    return {
      term, days: days == null ? "as the page asked" : days, pages,
      total: all.length,
      beforeRestart: real.length,
      newestFirst: `${ordered}/${pairs}`,
      categoriesBeforeRestart: cats,
      titlesBeforeRestart: real.map((l) => `${l.cat || "?"} ${label(l)}`),
      oldestBeforeRestartHours: realAges.length ? Math.max(...realAges) : null,
      restartAt: restart,
      aroundRestart: restart == null ? null : all.slice(Math.max(0, restart - 3), restart + 5).map(label)
    };
  }

  async function run(req, body, vars, text) {
    const params = new URLSearchParams(body);
    const dp = dayPaths(vars);
    const dayList = dp.length ? String(getAt(vars, dp[0])).split(";").filter(Boolean) : [];
    console.log(`depth probe: captured ${params.get("fb_api_req_friendly_name")} — about 25 requests, a minute or so…`);
    const t0 = now();
    // A. depth, the terms side by side
    const depth = await Promise.all(TERMS.map((term) => walkPages(req, body, vars, term, null, MAX_PAGES)));
    // B. single days, for the first term
    const pick = [1, 3, 6].filter((i) => i < dayList.length);
    const singleDays = await Promise.all(pick.map((i) =>
      walkPages(req, body, vars, TERMS[0], dayList[i], 2).then((r) => ({ daysAgo: i, ...r }))));
    const sample = walkPages.sample || listings(text).sample;
    const result = {
      query: params.get("fb_api_req_friendly_name"),
      count: vars.count,
      pagesOwnSort: sortPaths(vars).map((p) => getAt(vars, p)), sentWithSort: NEWEST,
      pageUrlSortBy: new URLSearchParams(location.search).get("sortBy"),
      dayVariable: dp.map((p) => p.join(".")), dayList,
      totalMs: now() - t0,
      A_depth: depth,
      B_singleDays: singleDays,
      C_listingFields: sample ? fieldNames(sample) : "no listing found"
    };
    console.table(depth.map((d) => ({ term: d.term, pages: d.pages.length, total: d.total, beforeRestart: d.beforeRestart,
                                      oldestHours: d.oldestBeforeRestartHours, restartAt: d.restartAt })));
    console.table(singleDays.map((d) => ({ daysAgo: d.daysAgo, total: d.total, beforeRestart: d.beforeRestart,
                                           oldestHours: d.oldestBeforeRestartHours, restartAt: d.restartAt })));
    const json = JSON.stringify(result, null, 1);
    try { copy(json); console.log("depth probe: report copied to the clipboard — paste it back"); }
    catch (e) { console.log(json); }
  }
})();
