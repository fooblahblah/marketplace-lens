/* Could a feed built from searches for your interests fill faster than
 * Today's picks? (Dec 22 2026: with "Listed within 24h" and interests on,
 * Today's picks gave ~1 match every 30 s: ~12 mostly old listings per ~2.5 s
 * request, one request at a time.)
 *
 * This probe captures one of Facebook's own search requests on a search
 * page, then sends it again for each of TERMS below, all at once, page 1 and
 * then page 2 (about 10 requests). For each search it reports how long it
 * took, how many listings came back, how old they are, whether they come
 * newest first, and their titles (to judge whether they stay on topic).
 *
 * Use:
 *  1. In the extension's settings set "Listed within" to 7 days (the page
 *     reloads with daysSinceListed=7 in its address).
 *  2. Search Marketplace for "dirt bike" from the search box, and pick
 *     Sort by → "Date listed: Newest first" in Facebook's filters.
 *  3. Open DevTools → Console, paste this file (Chrome may ask you to type
 *     "allow pasting" first), press Enter. Scroll down if nothing happens
 *     within a few seconds: it waits for Facebook to load more results.
 * The report is printed and copied to the clipboard. It holds counts,
 * timings, variable names (sort and date values only), listing titles and
 * ages: no tokens, cookies or location values.
 */
(() => {
  "use strict";
  const TERMS = ["dirt bike", "mountain bike", "electric dirt bike", "emtb", "dirt bike parts"];
  const now = () => Math.round(performance.now());
  const pageQuery = (new URLSearchParams(location.search).get("query") || "").trim().toLowerCase();
  if (!pageQuery) { console.warn("search probe: open a Marketplace search first (the address needs ?query=)"); return; }

  // GraphQL answers can be several JSON documents, one a line
  function docs(text) {
    const out = [];
    for (const line of String(text).split("\n")) {
      const s = line.replace(/^for \(;;\);/, "").trim();
      if (!s) continue;
      try { out.push(JSON.parse(s)); } catch (e) { /* not JSON */ }
    }
    return out;
  }
  // listings in an answer, in order: id -> {title, t}; the cursor for the next page
  function listings(text) {
    const byId = new Map();
    let cursor = null, hasNext = null;
    const walk = (v) => {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (typeof v.id === "string" && /^\d+$/.test(v.id) &&
          ("marketplace_listing_title" in v || v.__typename === "GroupCommerceProductItem")) {
        const l = byId.get(v.id) || { title: null, t: null };
        if (typeof v.marketplace_listing_title === "string") l.title = v.marketplace_listing_title;
        if (typeof v.creation_time === "number") l.t = v.creation_time;
        byId.set(v.id, l);
      }
      if (v.page_info && typeof v.page_info === "object") {
        if (typeof v.page_info.end_cursor === "string") cursor = v.page_info.end_cursor;
        if (typeof v.page_info.has_next_page === "boolean") hasNext = v.page_info.has_next_page;
      }
      for (const k in v) walk(v[k]);
    };
    docs(text).forEach(walk);
    return { byId, cursor, hasNext };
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

  // every string in the variables equal to the page's search text
  function queryPaths(vars) {
    const paths = [];
    const walk = (v, path) => {
      if (!v || typeof v !== "object") return;
      for (const k in v) {
        if (typeof v[k] === "string" && v[k].trim().toLowerCase() === pageQuery) paths.push(path.concat(k));
        else walk(v[k], path.concat(k));
      }
    };
    walk(vars, []);
    return paths;
  }
  function cursorPaths(vars) {
    const paths = [];
    const walk = (v, path) => {
      if (!v || typeof v !== "object") return;
      for (const k in v) {
        if (/^(cursor|after)$/i.test(k)) paths.push(path.concat(k));
        else walk(v[k], path.concat(k));
      }
    };
    walk(vars, []);
    return paths;
  }
  const setAt = (o, path, val) => { let x = o; for (const k of path.slice(0, -1)) x = x[k]; x[path[path.length - 1]] = val; };
  // sort- and date-like variables, with values (never location)
  function sortAndDate(vars) {
    const out = {};
    const walk = (v, path) => {
      if (!v || typeof v !== "object") return;
      for (const k in v) {
        const p = path ? path + "." + k : k;
        if (/sort|days|creation|listed|recency/i.test(k) && !/lat|lon|location|radius/i.test(k) &&
            (v[k] === null || typeof v[k] !== "object")) out[p] = v[k];
        else walk(v[k], p);
      }
    };
    walk(vars, "");
    return out;
  }
  function variableNames(vars) {
    const names = [];
    const walk = (v, path) => {
      if (!v || typeof v !== "object" || Array.isArray(v)) return;
      for (const k in v) { names.push(path + k); walk(v[k], path + k + "."); }
    };
    walk(vars, "");
    return names;
  }

  // capture Facebook's next search request (its variables hold the search text)
  const X = XMLHttpRequest.prototype;
  const orig = { open: X.open, setRequestHeader: X.setRequestHeader, send: X.send };
  const origFetch = window.fetch;
  let done = false;
  function stop() { Object.assign(X, orig); window.fetch = origFetch; }
  function answered(req, body, ms, text) {
    if (done || body == null) return;
    const vars = varsOf(body);
    if (!vars || !queryPaths(vars).length || !listings(text).byId.size) return;
    done = true;
    stop();
    run(req, body, vars, ms, text).catch((e) => console.error("search probe failed:", e));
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
      const t0 = now(), text = bodyText(body);
      this.addEventListener("load", () => {
        let answer = "";
        try { if (!this.responseType || this.responseType === "text") answer = this.responseText; } catch (e) { /* unreadable */ }
        answered(p, text, now() - t0, answer);
      });
    }
    return orig.send.call(this, body);
  };
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const res = origFetch.apply(this, arguments);
    if (!done && /graphql/.test(url)) {
      const t0 = now(), headers = {};
      try { new Headers(init && init.headers).forEach((v, k) => { headers[k] = v; }); } catch (e) { /* none */ }
      res.then((r) => r.clone().text()).then((t) => answered({ url, headers }, bodyText(init && init.body), now() - t0, t), () => {});
    }
    return res;
  };
  console.log(`search probe: waiting for Facebook's next "${pageQuery}" request — scroll down if nothing happens`);

  async function send(req, body) {
    const t0 = now();
    try {
      const headers = { ...req.headers };
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      }
      const r = await fetch(req.url, { method: "POST", body, headers, credentials: "include" });
      const text = await r.text();
      return { status: r.status, ms: now() - t0, ...listings(text) };
    } catch (e) {
      return { status: "failed: " + e.message, ms: now() - t0, byId: new Map(), cursor: null, hasNext: null };
    }
  }

  function bodyFor(body, vars, term, cursor) {
    const v = JSON.parse(JSON.stringify(vars));
    for (const p of queryPaths(v)) setAt(v, p, term);
    for (const p of cursorPaths(v)) setAt(v, p, cursor);
    const params = new URLSearchParams(body);
    params.set("variables", JSON.stringify(v));
    return params.toString();
  }

  const hours = (t) => (t == null ? null : Math.round((Date.now() / 1000 - t) / 360) / 10);
  function describe(r) {
    const items = [...r.byId.values()];
    const ages = items.map((l) => hours(l.t)).filter((h) => h != null).sort((a, b) => a - b);
    const pick = (q) => (ages.length ? ages[Math.min(ages.length - 1, Math.floor(q * ages.length))] : null);
    const times = items.map((l) => l.t).filter((t) => t != null);
    let ordered = 0;
    for (let i = 1; i < times.length; i++) if (times[i] <= times[i - 1]) ordered++;
    return {
      status: r.status, ms: r.ms, listings: items.length, withDate: ages.length,
      ageHours: { min: pick(0), median: pick(0.5), max: ages.length ? ages[ages.length - 1] : null },
      within24h: ages.filter((h) => h <= 24).length, within7d: ages.filter((h) => h <= 168).length,
      newestFirst: times.length > 1 ? `${ordered}/${times.length - 1}` : null,
      nextPage: r.hasNext, titles: items.map((l) => `${l.t == null ? "?" : hours(l.t) + "h"} ${(l.title || "").slice(0, 60)}`)
    };
  }

  async function run(req, body, vars, ms, text) {
    const params = new URLSearchParams(body);
    console.log(`search probe: captured ${params.get("fb_api_req_friendly_name")} — sending ${TERMS.length} searches, 2 pages each…`);
    const t0 = now();
    const first = await Promise.all(TERMS.map((term) => send(req, bodyFor(body, vars, term, null))));
    const firstDone = now() - t0;
    const second = await Promise.all(TERMS.map((term, i) =>
      first[i].cursor ? send(req, bodyFor(body, vars, term, first[i].cursor)) : Promise.resolve(null)));
    const allDone = now() - t0;

    const union = new Map();
    const perTerm = TERMS.map((term, i) => {
      const ids = new Set([...first[i].byId.keys(), ...(second[i] ? second[i].byId.keys() : [])]);
      for (const [id, l] of [...first[i].byId, ...(second[i] ? second[i].byId : [])]) union.set(id, l);
      return { term, ids, page1: describe(first[i]), page2: second[i] ? describe(second[i]) : "no cursor for a 2nd page" };
    });
    const ages = [...union.values()].map((l) => hours(l.t)).filter((h) => h != null);
    const result = {
      query: params.get("fb_api_req_friendly_name"),
      pageUrlParams: { sortBy: new URLSearchParams(location.search).get("sortBy"),
                       daysSinceListed: new URLSearchParams(location.search).get("daysSinceListed") },
      sortAndDateVariables: sortAndDate(vars),
      searchTextAt: queryPaths(vars).map((p) => p.join(".")),
      cursorAt: cursorPaths(vars).map((p) => p.join(".")),
      variableNames: variableNames(vars),
      facebooksOwn: { ms, ...describe({ status: 200, ms, ...listings(text) }) },
      timing: { allFirstPagesMs: firstDone, bothPagesMs: allDone },
      merged: { unique: union.size, within24h: ages.filter((h) => h <= 24).length, within7d: ages.filter((h) => h <= 168).length,
                sharedBetweenTerms: perTerm.reduce((n, a, i) => n + perTerm.slice(i + 1).reduce((m, b) => m + [...a.ids].filter((x) => b.ids.has(x)).length, 0), 0) },
      perTerm: perTerm.map(({ term, page1, page2 }) => ({ term, page1, page2 }))
    };
    console.table(perTerm.map(({ term, page1, page2 }) => ({
      term, p1ms: page1.ms, p1: page1.listings, p1median_h: page1.ageHours.median, p1newestFirst: page1.newestFirst,
      p2ms: page2.ms, p2: page2.listings, p2median_h: page2.ageHours && page2.ageHours.median })));
    const json = JSON.stringify(result, null, 1);
    try { copy(json); console.log("search probe: report copied to the clipboard — paste it back"); }
    catch (e) { console.log(json); }
  }
})();
