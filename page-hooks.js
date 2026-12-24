/* Marketplace Lens — page hooks (runs in the page's own JS context)
 *
 * Facebook loads more listings when a zero-height marker after the feed comes
 * within 1000px of the screen (it watches it with an IntersectionObserver).
 * With "Close the gaps", hidden listings leave empty slots above that marker,
 * which can push it out of range so loading stalls. This script wraps
 * IntersectionObserver to tag that marker (data-mplens-sentinel: an empty,
 * zero-height element outside the listings, watched with a 1000px margin);
 * content.js then draws it right below the last visible listing.
 *
 * It must run in the page's context (manifest "world": "MAIN"), before the
 * page's own scripts: the content script's isolated world can't see the
 * page's observers. Wrapping them costs next to nothing.
 *
 * In debug mode (popup → Display → Debug mode) it also records, for the debug
 * report: every observer the page creates (rootMargin, what it watches, when
 * it fires), each batch of new listings, listings removed, scroll listeners,
 * and the timing of the page's GraphQL requests (start, duration, query name:
 * how long Facebook takes to deliver the next listings). Recording starts when content.js sends "mplens-probe-on" (the
 * extension's settings can't be read this early, and Facebook clears its own
 * localStorage, so no flag can live there). content.js asks for the summary
 * with "mplens-probe-request" and reads it from <html data-mplens-probe>.
 * Nothing leaves the browser.
 *
 * Fresh (fresh-request.js, loaded just before this file): on a search page
 * it notes the shape of Facebook's own search request (the "recipe": which
 * query and variables, no tokens) and hands it to content.js; when
 * content.js asks ("mplens-fresh-ask"), it sends that search itself with
 * other words, newest first, and passes the listings back
 * ("mplens-fresh-answer"). The session's parameters such a request needs
 * are read here when it is sent and never leave this script.
 */
(() => {
  "use strict";
  let active = false;

  const ITEM = 'a[href*="/marketplace/item/"]';
  const now = () => Math.round(performance.now());
  const observers = [];             // one record per IntersectionObserver
  const fires = [];                 // intersections that started
  const batches = [];               // listing count increases
  const removals = [];              // listing count decreases
  const sentinel = [];              // load marker: added / in range / out of range
  const longTasks = [];             // main thread busy >50 ms (any script)
  const frames = [];                // requestAnimationFrame callbacks run (any script)
  let scrollListeners = 0;
  const ring = (arr, max, rec) => { arr.push(rec); if (arr.length > max) arr.shift(); };
  // where the load marker is drawn, relative to the window: Facebook loads
  // when it's within 1000px
  function markerPos(el) {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), inRange: r.top < innerHeight + 1000 && r.bottom > -1000 };
  }

  function describe(el) {
    if (!(el instanceof Element)) return String(el);
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      y: Math.round(r.top + scrollY), h: Math.round(r.height), w: Math.round(r.width),
      items: el.matches(ITEM) ? 1 : el.querySelectorAll(ITEM).length,
      inRow: !!el.closest(".mplens-row"),
      containsRow: !!el.querySelector(".mplens-row"),
      vc: el.getAttribute("data-visualcompletion"),
      role: el.getAttribute("role"),
      kids: el.children.length,
      text: (el.textContent || "").trim().slice(0, 30)
    };
  }

  // Facebook's load-more marker: an empty, zero-height element outside the
  // listing rows (measured when Facebook starts watching it)
  function isLoadMarker(el) {
    if (!(el instanceof Element) || el.closest(ITEM) || el.querySelector(ITEM)) return false;
    return el.getBoundingClientRect().height === 0 && el.children.length === 0;
  }

  const NativeIO = window.IntersectionObserver;
  if (NativeIO) {
    window.IntersectionObserver = class extends NativeIO {
      constructor(callback, options = {}) {
        const rec = {
          id: observers.length + 1,
          rootMargin: options.rootMargin || "0px",
          threshold: options.threshold ?? 0,
          root: options.root ? describe(options.root) : null,
          targets: 0, fires: 0, sample: []
        };
        super((entries, observer) => {
          for (const e of entries) {
            if (active && e.target.hasAttribute && e.target.hasAttribute("data-mplens-sentinel")) {
              ring(sentinel, 400, { t: now(), ev: e.isIntersecting ? "in" : "out", top: Math.round(e.boundingClientRect.top) });
            }
            if (!e.isIntersecting || !active) continue;
            rec.fires++;
            if (fires.length < 600) {
              fires.push({ t: now(), id: rec.id, sy: Math.round(scrollY), target: describe(e.target) });
            }
          }
          return callback(entries, observer);
        }, options);
        this.__mplens = rec;
        if (observers.length < 400) observers.push(rec);
      }
      observe(target) {
        const rec = this.__mplens;
        if (rec && /1000px/.test(rec.rootMargin) && isLoadMarker(target)) {
          target.setAttribute("data-mplens-sentinel", "");
          // Facebook adds a new marker a moment after the rows it belongs to,
          // after content.js's last layout pass: ask for another so the new
          // marker gets drawn below the last visible card
          document.dispatchEvent(new CustomEvent("mplens-marker"));
          // content.js has drawn it by now (the event is handled synchronously)
          if (active) ring(sentinel, 400, { t: now(), ev: "added", ...markerPos(target) });
        }
        if (rec) {
          rec.targets++;
          if (rec.sample.length < 4) rec.sample.push(new WeakRef(target));
        }
        return super.observe(target);
      }
    };
  }

  // animation frames the page asks for: a page that keeps asking redraws
  // all the time, which costs power even when nothing seems to happen
  const nativeRaf = window.requestAnimationFrame;
  window.requestAnimationFrame = function (cb) {
    if (!active || typeof cb !== "function") return nativeRaf.call(this, cb);
    return nativeRaf.call(this, (ts) => { ring(frames, 4000, now()); return cb(ts); });
  };

  // how many scroll listeners the page adds (a scroll-position-based loader
  // would show up here)
  const nativeAdd = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (type === "scroll" && (this === window || this === document)) scrollListeners++;
    return nativeAdd.call(this, type, listener, options);
  };

  // the page's GraphQL requests: when each starts and how long it takes
  const net = [];
  function queryName(body) {
    try {
      if (body instanceof FormData) return String(body.get("fb_api_req_friendly_name") || "");
      const s = body instanceof URLSearchParams ? body.toString() : typeof body === "string" ? body : "";
      const m = /fb_api_req_friendly_name=([^&]+)/.exec(s);
      return m ? decodeURIComponent(m[1]) : "";
    } catch (e) { return ""; }
  }
  function netDone(t0, name, status, firstByte) {
    net.push({ t: t0, ms: now() - t0, fb: firstByte == null ? null : firstByte - t0, name: name.slice(0, 60), status });
    if (net.length > 150) net.shift();
  }
  const nativeOpen = XMLHttpRequest.prototype.open, nativeSend = XMLHttpRequest.prototype.send;
  const nativeSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__mplensUrl = String(url);
    this.__mplensHeaders = {};
    return nativeOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this.__mplensHeaders) this.__mplensHeaders[name] = String(value);
    return nativeSetHeader.call(this, name, value);
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (/graphql/.test(this.__mplensUrl || "")) {
      const text = noteRequest(this.__mplensUrl, body, this.__mplensHeaders);
      if (isSearch(text)) {
        this.addEventListener("load", () => {
          try { if (!this.responseType || this.responseType === "text") sendRecipe(this.__mplensUrl, text, this.responseText); } catch (e) {}
        }, { once: true });
      }
    }
    if (datesOn && /graphql/.test(this.__mplensUrl || "")) {
      this.addEventListener("load", () => {
        try { if (!this.responseType || this.responseType === "text") sendDates(this.responseText); } catch (e) {}
      }, { once: true });
    }
    if (active && /graphql/.test(this.__mplensUrl || "")) {
      const t0 = now(), name = queryName(body);
      let first = null;                              // first bytes of the answer
      this.addEventListener("progress", () => { if (first == null) first = now(); });
      this.addEventListener("loadend", () => netDone(t0, name, this.status, first), { once: true });
    }
    return nativeSend.call(this, body);
  };
  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const p = nativeFetch.apply(this, arguments);
    if (/graphql/.test(url)) {
      let headers = {};
      try { new Headers(init && init.headers).forEach((v, k) => { headers[k] = v; }); } catch (e) { headers = {}; }
      const text = noteRequest(url, init && init.body, headers);
      if (isSearch(text)) p.then((r) => r.clone().text()).then((answer) => sendRecipe(url, text, answer), () => {});
    }
    if (datesOn && /graphql/.test(url)) {
      p.then((r) => r.clone().text()).then(sendDates, () => {});
    }
    if (active && /graphql/.test(url)) {
      const t0 = now(), name = queryName(init && init.body);
      // headers arrive first; the body may stream after
      p.then((r) => { const first = now(); return r.clone().arrayBuffer().then(() => netDone(t0, name, r.status, first)); })
       .catch(() => netDone(t0, name, "failed"));
    }
    return p;
  };

  /* ---------- Fresh: Facebook's search request, learned and sent ----------
   * See fresh-request.js. Facebook's latest GraphQL request on this page is
   * kept in memory (way B below copies the session's parameters from it);
   * nothing of it is stored or passed on. */
  const FR = window.__mplensFreshRequest || null;
  try { delete window.__mplensFreshRequest; } catch (e) {}
  let lastRequest = null;                  // { url, body, headers }
  let donorWaiters = [];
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
  // returns the body as text (null if it can't be read as form fields)
  function noteRequest(url, body, headers) {
    const text = bodyText(body);
    if (text == null) return null;
    lastRequest = { url: String(url), body: text, headers: headers || {} };
    const waiting = donorWaiters;
    donorWaiters = [];
    for (const fn of waiting) fn();
    return text;
  }
  const isSearch = (text) => !!FR && !!text && text.indexOf(FR.SEARCH_QUERY) >= 0;
  // one of Facebook's own searches was answered with listings: its recipe
  function sendRecipe(url, text, answer) {
    // how Facebook's own search page asks for its pages, and what it gets
    // (debug report: no tokens, no place)
    try {
      const a = FR.readAnswer(answer || "");
      document.dispatchEvent(new CustomEvent("mplens-fresh-own", { detail: JSON.stringify({
        listings: a.listings.length, hasNext: a.hasNext, pageInfos: a.pageInfos, errors: a.errors.slice(0, 1),
        sent: FR.shapeOf(new URLSearchParams(text).get("variables")) }) }));
    } catch (e) {}
    if (!answer || answer.indexOf('"marketplace_listing_title"') < 0) return;
    const recipe = FR.recipeFrom(text, url);
    if (recipe) document.dispatchEvent(new CustomEvent("mplens-fresh-recipe", { detail: JSON.stringify(recipe) }));
  }
  // The wait is counted from when the page has loaded: a search asked as
  // the page opens gave up before Facebook had made its first request.
  const LOAD_WAIT_MS = 30000;
  function pageLoaded() {
    if (document.readyState === "complete") return Promise.resolve();
    return new Promise((done) => {
      const timer = setTimeout(done, LOAD_WAIT_MS);
      window.addEventListener("load", () => { clearTimeout(timer); done(); }, { once: true });
    });
  }
  async function waitForRequest(ms) {
    if (lastRequest) return lastRequest;
    await pageLoaded();
    if (lastRequest) return lastRequest;
    return new Promise((done) => {
      const timer = setTimeout(() => done(null), ms);
      donorWaiters.push(() => { clearTimeout(timer); done(lastRequest); });
    });
  }
  // Where the session's parameters come from. B: copied from Facebook's
  // latest request on this page, with its headers: the closest to a request
  // of Facebook's own, so tried first. A2, A: the page's own modules (no
  // request of Facebook's needed first; A the bare minimum). C: as B, plain
  // headers.
  const WAYS = ["B", "A2", "A", "C"];
  const DONOR_WAIT_MS = 5000;              // after loading; the page makes several requests as it loads
  // moved(): the tab was hidden or the page left since the ask began
  async function tryWay(way, ask, moved) {
    const t0 = now();
    const fail = (error, status = null) => ({ status, ms: now() - t0, answer: null, error });
    if (moved()) return fail("left the page");
    let url;
    try { url = new URL(ask.recipe.url, location.origin); } catch (e) { return fail("bad address in the recipe"); }
    // only ever Facebook's own GraphQL address on this site
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/graphql")) return fail("bad address in the recipe");
    const name = ask.recipe.fb_api_req_friendly_name;
    let session, headers = { "Content-Type": "application/x-www-form-urlencoded" };
    if (way === "A" || way === "A2") {
      const s = typeof window.require === "function" ? FR.sessionFromPage(window.require, window.devicePixelRatio) : null;
      if (!s) return fail("no session parameters in the page's modules");
      session = s[way];
      if (session.lsd) headers["X-FB-LSD"] = session.lsd;
      headers["X-FB-Friendly-Name"] = name;
    } else {
      const donor = way === "B" ? await waitForRequest(DONOR_WAIT_MS) : lastRequest;
      if (moved()) return fail("left the page");
      if (!donor) return fail("no request of Facebook's on this page to copy from");
      session = FR.sessionFromBody(donor.body);
      if (way === "B") {
        headers = {};
        for (const k of Object.keys(donor.headers)) headers[k] = /friendly-name/i.test(k) ? name : donor.headers[k];
        if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["Content-Type"] = "application/x-www-form-urlencoded";
      }
    }
    try {
      const body = FR.searchBody(ask.recipe, session, { query: ask.query, cursor: ask.cursor, days: ask.days, nowMs: Date.now(),
                                                        sort: ask.sort, price: ask.price });
      const res = await nativeFetch.call(window, url.href, { method: "POST", body, headers, credentials: "include" });
      const answer = FR.readAnswer(await res.text());
      answer.sent = FR.shapeOf(new URLSearchParams(body).get("variables"));
      // answered with nothing found: not a failure of this way
      const error = answer.listings.length || (res.ok && answer.answered) ? null
        : answer.errors[0] || (res.ok ? "no listings in the answer" : "status " + res.status);
      return { status: res.status, ms: now() - t0, answer, error };
    } catch (e) {
      return fail("the request failed: " + String(e && e.message || e).slice(0, 80));
    }
  }
  async function freshAsk(ask) {
    const tried = [];
    const out = { reqId: ask.reqId, way: null, tried, listings: [], endCursor: null, hasNext: false, empty: false, error: null };
    if (!FR || !ask.recipe) { out.error = "no recipe"; return out; }
    // only ever Facebook's search, as learned from one of its own
    if (ask.recipe.fb_api_req_friendly_name !== FR.SEARCH_QUERY) { out.error = "no recipe"; return out; }
    // sent only from Marketplace's home page, in a tab on screen (a way may
    // wait for a request of Facebook's before it sends)
    const moved = () => document.hidden || !/^\/marketplace(?:\/\d+)?\/?$/.test(location.pathname) ||
                        new URLSearchParams(location.search).has("query");
    if (moved()) { out.error = "left the page"; return out; }
    for (const way of WAYS.includes(ask.way) ? [ask.way] : WAYS) {
      const r = await tryWay(way, ask, moved);
      tried.push({ way, status: r.status, ms: r.ms, listings: r.answer ? r.answer.listings.length : 0, error: r.error });
      // Facebook answered, with listings or with none found: this way works
      if (r.answer && !r.error) {
        return { ...out, way, listings: r.answer.listings, endCursor: r.answer.endCursor, hasNext: r.answer.hasNext,
                 empty: !r.answer.listings.length, error: null, pageInfos: r.answer.pageInfos, sent: r.answer.sent };
      }
      out.error = r.error;
      // (nor are the other ways tried on an account Facebook is limiting)
      if (r.error === "left the page" || /rate limit/i.test(r.error)) break;
    }
    return out;
  }
  document.addEventListener("mplens-fresh-ask", (e) => {
    let ask;
    try { ask = JSON.parse(e.detail); } catch (err) { return; }
    if (!ask || typeof ask.reqId !== "string") return;
    freshAsk(ask).then((out) => document.dispatchEvent(new CustomEvent("mplens-fresh-answer", { detail: JSON.stringify(out) })));
  });

  /* ---------- when each listing was posted ----------
   * The cards don't show it, but Facebook's data has it: every listing in the
   * page's embedded data and in its "load more" answers carries creation_time
   * (Unix seconds). Read from those and passed to content.js as JSON text (an
   * event's detail object doesn't cross from this world to the extension's).
   * Only while content.js says the option is on ("mplens-dates-on"). */
  let datesOn = false;
  function listingDates(root, out) {
    const walk = (v) => {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) { for (const x of v) walk(x); return; }
      if (typeof v.creation_time === "number" && typeof v.id === "string" && /^\d+$/.test(v.id)) out[v.id] = v.creation_time;
      for (const k in v) walk(v[k]);
    };
    walk(root);
    return out;
  }
  function sendDates(text) {
    if (!text || text.indexOf("creation_time") < 0) return;
    const out = {};
    for (const line of String(text).split("\n")) {
      const s = line.replace(/^for \(;;\);/, "").trim();
      if (!s || s.indexOf("creation_time") < 0) continue;
      try { listingDates(JSON.parse(s), out); } catch (e) { /* not JSON */ }
    }
    if (Object.keys(out).length) document.dispatchEvent(new CustomEvent("mplens-dates", { detail: JSON.stringify(out) }));
  }
  // the first listings come in the page itself, in JSON <script>s, some added
  // while the page builds
  const seenScripts = new WeakSet();
  function scanScripts(root) {
    for (const s of root.querySelectorAll ? root.querySelectorAll('script[type="application/json"]') : []) {
      if (seenScripts.has(s)) continue;
      seenScripts.add(s);
      sendDates(s.textContent);
    }
  }
  // (only added <script>s are looked at, and only until shortly after the
  // page has loaded: later listings come in "load more" answers)
  const scriptWatch = new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) {
      if (n.nodeName === "SCRIPT" && n.type === "application/json" && !seenScripts.has(n)) {
        seenScripts.add(n);
        sendDates(n.textContent);
      }
    }
  });
  let scriptWatchEnded = false;
  addEventListener("load", () => {
    if (datesOn) scanScripts(document);
    setTimeout(() => { scriptWatchEnded = true; scriptWatch.disconnect(); if (datesOn) scanScripts(document); }, 5000);
  }, { once: true });
  document.addEventListener("mplens-dates-on", () => {
    if (datesOn) return;
    datesOn = true;
    scanScripts(document);
    if (!scriptWatchEnded) scriptWatch.observe(document.documentElement, { childList: true, subtree: true });
  });
  document.addEventListener("mplens-dates-off", () => { datesOn = false; scriptWatch.disconnect(); });

  // listing count over time (from activation on)
  let count = 0, queued = false;
  const counter = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const n = document.querySelectorAll(ITEM).length;
      if (n === count) return;
      const rec = { t: now(), from: count, to: n, sy: Math.round(scrollY),
                    docH: document.documentElement.scrollHeight, innerH: innerHeight };
      (n > count ? batches : removals).push(rec);
      if (batches.length > 200) batches.shift();
      if (removals.length > 200) removals.shift();
      count = n;
    });
  });

  let longTaskObserver = null;
  document.addEventListener("mplens-probe-on", () => {
    if (active) return;
    active = true;
    try {
      longTaskObserver = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) ring(longTasks, 600, { t: Math.round(e.startTime), ms: Math.round(e.duration) });
      });
      longTaskObserver.observe({ type: "longtask", buffered: true });
    } catch (e) { /* not supported */ }
    count = document.querySelectorAll(ITEM).length;
    counter.observe(document.documentElement, { childList: true, subtree: true });
  });

  // One entry per "load more": Facebook's request, the rows it drew, the new
  // load marker, the marker coming into range, and the next request. Where
  // the time between one answer and the next request goes.
  function loadCycles() {
    const reqs = net.filter((n) => /PaginationQuery/.test(n.name)).sort((a, b) => a.t - b.t);
    const busy = (from, to) => longTasks.reduce((s, l) => s + Math.max(0, Math.min(l.t + l.ms, to) - Math.max(l.t, from)), 0);
    const out = [];
    for (let i = 0; i < reqs.length; i++) {
      const r = reqs[i], end = r.t + r.ms, next = reqs[i + 1] ? reqs[i + 1].t : null;
      const until = next ?? Infinity;
      const rows = batches.filter((b) => b.t >= r.t && b.t < until);
      const lastRow = rows.length ? rows[rows.length - 1].t : null;
      // the marker Facebook watched last before its next request: after this
      // request started, up to and including the next one's start (they can
      // fall in the same millisecond)
      const added = sentinel.filter((e) => e.ev === "added" && e.t > r.t && e.t <= until);
      const marker = added[added.length - 1] || null;
      const fire = marker && sentinel.find((e) => e.ev === "in" && e.t >= marker.t && e.t <= until);
      const rel = (t) => t == null ? null : t - end;    // ms after the answer finished
      out.push({
        at: r.t, requestMs: r.ms, firstByteMs: r.fb,
        listings: rows.reduce((s, b) => s + b.to - b.from, 0),
        rowSteps: rows.length,
        firstRows: rel(rows.length ? rows[0].t : null), lastRows: rel(lastRow),
        markerAdded: rel(marker && marker.t), markerInRange: marker ? marker.inRange : null, markerTop: marker ? marker.top : null,
        markerFired: rel(fire && fire.t),
        nextRequest: rel(next),
        busyMs: next == null ? null : Math.round(busy(end, next))
      });
    }
    return out.slice(-30);
  }

  document.addEventListener("mplens-probe-request", () => {
    // observers that fired shortly before a batch arrived are load-more candidates
    const before = {};
    for (const b of batches) {
      for (const f of fires) {
        if (f.t <= b.t && b.t - f.t < 4000) before[f.id] = (before[f.id] || 0) + 1;
      }
    }
    // the last 30 s: what kept the page busy while (maybe) nothing happened
    const since = now() - 30000;
    const lastLong = longTasks.filter((l) => l.t >= since);
    const recent = {
      frames: frames.filter((t) => t >= since).length,
      longTasks: lastLong.length, longTaskMs: lastLong.reduce((s, l) => s + l.ms, 0),
      requests: net.filter((n) => n.t >= since).reduce((o, n) => { const k = n.name.slice(0, 50) || "?"; o[k] = (o[k] || 0) + 1; return o; }, {}),
      listingsAdded: batches.filter((b) => b.t >= since).reduce((s, b) => s + b.to - b.from, 0)
    };
    const summary = {
      at: now(), recent, scrollListeners, batches, removals, net, sentinel: sentinel.slice(-60), cycles: loadCycles(),
      observers: observers.map((o) => ({
        ...o, firedBeforeBatches: before[o.id] || 0,
        sample: o.sample.map((ref) => { const el = ref.deref(); return el ? describe(el) : "gone"; })
      })),
      // the most recent intersections, excluding obvious image/card observers
      recentFires: fires.filter((f) => !f.target.inRow).slice(-60)
    };
    document.documentElement.dataset.mplensProbe = JSON.stringify(summary);
  });
})();
