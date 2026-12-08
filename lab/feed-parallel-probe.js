/* Can Today's picks be loaded faster by asking for several batches at once?
 *
 * Facebook pages through its feed one batch at a time: each answer carries the
 * cursor for the next. This probe captures Facebook's next load-more request
 * and replays it in parallel:
 *   A. 3 copies of the same request (same cursor): same listings each time?
 *   B. 3 copies with the cursor removed (fresh start): different listings?
 * and compares the listings each returns with each other and with the page.
 * If B (or A) returns new listings each time, parallel feeds could fill the
 * screen faster; if they all repeat, the feed can't be sped up this way.
 *
 * Use: open https://www.facebook.com/marketplace/ (Today's picks), open
 * DevTools → Console, paste this file (Chrome may ask you to type
 * "allow pasting" first), press Enter, then scroll down until the feed loads
 * more. The result is printed and copied to the clipboard. It sends 6
 * requests. It reports only counts, timings, query/variable names and
 * listing ids: no tokens, cookies or location values.
 */
(() => {
  "use strict";
  const now = () => Math.round(performance.now());

  // listing ids in a GraphQL answer (may be several JSON documents, one a line)
  function listingIds(text) {
    const ids = new Set();
    const walk = (v) => {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) { v.forEach(walk); return; }
      if (typeof v.id === "string" && /^\d+$/.test(v.id) &&
          ("marketplace_listing_title" in v || v.__typename === "GroupCommerceProductItem")) ids.add(v.id);
      for (const k in v) walk(v[k]);
    };
    for (const line of String(text).split("\n")) {
      const s = line.replace(/^for \(;;\);/, "").trim();
      if (!s) continue;
      try { walk(JSON.parse(s)); } catch (e) { /* not JSON */ }
    }
    return ids;
  }

  const pageIds = () => new Set([...document.querySelectorAll('a[href*="/marketplace/item/"]')]
    .map((a) => (/\/marketplace\/item\/(\d+)/.exec(a.href) || [])[1]).filter(Boolean));

  // a request body as form-encoded text (Facebook may send a string,
  // URLSearchParams or FormData); null if it can't be replayed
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
  const bodyKind = (b) => b == null ? "none" : typeof b === "string" ? "string" : (b.constructor && b.constructor.name) || typeof b;

  // capture the next GraphQL request whose answer contains listings, from
  // XMLHttpRequest or fetch; every GraphQL request seen is logged
  const X = XMLHttpRequest.prototype;
  const orig = { open: X.open, setRequestHeader: X.setRequestHeader, send: X.send };
  const origFetch = window.fetch;
  let done = false, seen = 0;
  function stop() { Object.assign(X, orig); window.fetch = origFetch; }
  function answered(p, body, t0, text, via) {
    if (done) return;
    const name = new URLSearchParams(body || "").get("fb_api_req_friendly_name") || "?";
    const ids = listingIds(text);
    if (++seen <= 40) {
      console.log(`feed probe: saw ${name} via ${via} (body: ${p.kind}, answer: ${text.length} bytes, ` +
                  `listings: ${ids.size}, "marketplace_listing_title": ${(text.match(/marketplace_listing_title/g) || []).length})`);
    }
    if (!ids.size || body == null) return;
    done = true;
    stop();
    run({ ...p, body, ms: now() - t0, ids });
  }
  X.open = function (method, url, ...rest) {
    this.__p = { method, url: String(url), headers: {} };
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
      p.kind = bodyKind(body);
      this.addEventListener("load", () => {
        let answer = "";
        try {
          const t = this.responseType;
          answer = !t || t === "text" ? this.responseText
            : t === "json" ? JSON.stringify(this.response)
            : t === "arraybuffer" ? new TextDecoder().decode(this.response) : "";
        } catch (e) { /* unreadable */ }
        answered(p, text, t0, answer, "XHR/" + (this.responseType || "text"));
      });
    }
    return orig.send.call(this, body);
  };
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const res = origFetch.apply(this, arguments);
    if (!done && /graphql/.test(url)) {
      const t0 = now(), body = init && init.body;
      const headers = {};
      try { new Headers(init && init.headers).forEach((v, k) => { headers[k] = v; }); } catch (e) { /* none */ }
      const p = { method: "POST", url, headers, kind: bodyKind(body) };
      res.then((r) => r.clone().text()).then((t) => answered(p, bodyText(body), t0, t, "fetch"), () => {});
    }
    return res;
  };
  console.log("feed probe: waiting — scroll down until Facebook loads more listings");

  async function send(req, body) {
    const t0 = now();
    try {
      const headers = { ...req.headers };
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      }
      const r = await fetch(req.url, { method: "POST", body, headers, credentials: "include" });
      const text = await r.text();
      return { status: r.status, ms: now() - t0, ids: listingIds(text), bytes: text.length };
    } catch (e) {
      return { status: "failed: " + e.message, ms: now() - t0, ids: new Set(), bytes: 0 };
    }
  }

  // the request's variables with every cursor set to null
  function withoutCursor(body) {
    const params = new URLSearchParams(body);
    let found = [];
    try {
      const vars = JSON.parse(params.get("variables") || "{}");
      const strip = (v, path) => {
        if (!v || typeof v !== "object") return;
        for (const k in v) {
          if (/^(cursor|after)$/i.test(k) && v[k] != null) { v[k] = null; found.push(path + k); }
          else strip(v[k], path + k + ".");
        }
      };
      strip(vars, "");
      params.set("variables", JSON.stringify(vars));
    } catch (e) { /* no JSON variables */ }
    return { body: params.toString(), found };
  }

  function variableNames(body) {
    try {
      const names = [];
      const walk = (v, path) => {
        if (!v || typeof v !== "object" || Array.isArray(v)) return;
        for (const k in v) { names.push(path + k); walk(v[k], path + k + "."); }
      };
      walk(JSON.parse(new URLSearchParams(body).get("variables") || "{}"), "");
      return names;
    } catch (e) { return []; }
  }

  const overlap = (a, b) => [...a].filter((x) => b.has(x)).length;

  async function run(orig) {
    const params = new URLSearchParams(orig.body);
    const fresh = withoutCursor(orig.body);
    console.log("feed probe: captured", params.get("fb_api_req_friendly_name"), "— sending 6 requests…");
    const onPage = pageIds();
    const [A, B] = await Promise.all([
      Promise.all([0, 1, 2].map(() => send(orig, orig.body))),
      Promise.all([0, 1, 2].map(() => send(orig, fresh.body)))
    ]);
    const describe = (list) => list.map((r, i) => ({
      status: r.status, ms: r.ms, listings: r.ids.size,
      sameAsFacebooksAnswer: overlap(r.ids, orig.ids),
      alreadyOnPage: overlap(r.ids, onPage),
      sharedWithOtherCopies: overlap(r.ids, new Set(list.filter((_, j) => j !== i).flatMap((o) => [...o.ids])))
    }));
    const union = (list) => new Set(list.flatMap((r) => [...r.ids]));
    const newOf = (list) => [...union(list)].filter((x) => !onPage.has(x) && !orig.ids.has(x)).length;
    const result = {
      query: params.get("fb_api_req_friendly_name"),
      variableNames: variableNames(orig.body),
      cursorsRemoved: fresh.found,
      listingsOnPage: onPage.size,
      facebooksAnswer: { ms: orig.ms, listings: orig.ids.size },
      A_sameCursor: { copies: describe(A), newListingsInAll: newOf(A) },
      B_noCursor: { copies: describe(B), newListingsInAll: newOf(B) },
      sampleIds: { facebook: [...orig.ids].slice(0, 5), A0: [...A[0].ids].slice(0, 5), B0: [...B[0].ids].slice(0, 5) }
    };
    console.log("feed probe result:", result);
    console.table([
      { request: "Facebook's own", ms: orig.ms, listings: orig.ids.size },
      ...A.map((r, i) => ({ request: `A${i} same cursor`, ms: r.ms, listings: r.ids.size,
                            new: [...r.ids].filter((x) => !onPage.has(x) && !orig.ids.has(x)).length })),
      ...B.map((r, i) => ({ request: `B${i} no cursor`, ms: r.ms, listings: r.ids.size,
                            new: [...r.ids].filter((x) => !onPage.has(x) && !orig.ids.has(x)).length }))
    ]);
    const json = JSON.stringify(result, null, 1);
    try { copy(json); console.log("feed probe: result copied to the clipboard"); }
    catch (e) { console.log(json); }
  }
})();
