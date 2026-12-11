/* Does Facebook's feed data say when each listing was posted?
 *
 * The cards don't show a date. This probe looks at the data behind them: the
 * listings already embedded in the page, and the next "load more" answer.
 * For each listing it collects the field names (no values), and the values of
 * fields that look like dates: names with time/date/creat/listed/age/new/just
 * in them, and numbers that look like Unix timestamps (2020-2030).
 *
 * Use: on https://www.facebook.com/marketplace/ (Today's picks), DevTools →
 * Console, paste this (Chrome may ask you to type "allow pasting" first),
 * Enter, then scroll until more listings load. The result is printed and
 * copied to the clipboard. It sends no requests. It reports field names,
 * how many listings have each, and date-like values: nothing about you, the
 * sellers or their listings beyond that.
 */
(() => {
  "use strict";
  const TS_S = [1577836800, 1893456000];             // 2020-01-01 .. 2030-01-01, seconds
  const NAME = /time|date|creat|listed|age$|^age|new|just|fresh|recent|updated/i;

  // listings in some JSON: objects with an id and a listing title
  function listings(root) {
    const out = [];
    const walk = (v) => {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (typeof v.id === "string" && /^\d+$/.test(v.id) &&
          ("marketplace_listing_title" in v || v.__typename === "GroupCommerceProductItem")) out.push(v);
      for (const k in v) walk(v[k]);
    };
    walk(root);
    return out;
  }
  // a listing's fields, as paths (depth 3), and its date-like values
  function describe(obj, path = "", depth = 0, fields = new Set(), dates = []) {
    for (const k in obj) {
      const v = obj[k], p = path ? path + "." + k : k;
      fields.add(p);
      const tsLike = typeof v === "number" && ((v >= TS_S[0] && v <= TS_S[1]) || (v >= TS_S[0] * 1000 && v <= TS_S[1] * 1000));
      if (tsLike || (NAME.test(k) && (typeof v !== "object" || v === null))) {
        dates.push({ path: p, value: v, ...(tsLike ? { asDate: new Date(v > 1e11 ? v : v * 1000).toISOString() } : {}) });
      }
      if (v && typeof v === "object" && !Array.isArray(v) && depth < 3) describe(v, p, depth + 1, fields, dates);
    }
    return { fields, dates };
  }
  function parseLines(text) {
    const docs = [];
    for (const line of String(text).split("\n")) {
      const s = line.replace(/^for \(;;\);/, "").trim();
      if (!s) continue;
      try { docs.push(JSON.parse(s)); } catch (e) { /* not JSON */ }
    }
    return docs;
  }
  function summarize(source, found) {
    const counts = {}, dateFields = {};
    for (const l of found) {
      const { fields, dates } = describe(l);
      for (const f of fields) counts[f] = (counts[f] || 0) + 1;
      for (const d of dates) (dateFields[d.path] ||= []).length < 4 && dateFields[d.path].push(d.asDate || d.value);
    }
    return { source, listings: found.length, dateLikeFields: dateFields, allFields: counts };
  }

  const results = [];
  // 1. listings embedded in the page when it loaded
  const embedded = [];
  for (const s of document.querySelectorAll('script[type="application/json"]')) {
    try { embedded.push(...listings(JSON.parse(s.textContent))); } catch (e) {}
  }
  results.push(summarize("embedded in the page", embedded));
  console.log(`listing probe: ${embedded.length} listings embedded in the page; now scroll until more load`);

  // 2. the next "load more" answer
  const X = XMLHttpRequest.prototype, origSend = X.send, origFetch = window.fetch;
  let done = false;
  function finish(text, via) {
    if (done) return;
    const found = parseLines(text).flatMap(listings);
    if (!found.length) return;
    done = true;
    X.send = origSend; window.fetch = origFetch;
    results.push(summarize("load-more answer (" + via + ")", found));
    const json = JSON.stringify(results, null, 1);
    console.log("listing probe result:", results);
    try { copy(json); console.log("listing probe: result copied to the clipboard"); }
    catch (e) { console.log(json); }
  }
  X.send = function (body) {
    this.addEventListener("load", () => {
      try { if (!this.responseType || this.responseType === "text") finish(this.responseText, "XHR"); } catch (e) {}
    });
    return origSend.call(this, body);
  };
  window.fetch = function (input, init) {
    const res = origFetch.apply(this, arguments);
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (/graphql/.test(url)) res.then((r) => r.clone().text()).then((t) => finish(t, "fetch"), () => {});
    return res;
  };
})();
