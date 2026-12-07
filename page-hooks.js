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
  let scrollListeners = 0;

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
        }
        if (rec) {
          rec.targets++;
          if (rec.sample.length < 4) rec.sample.push(new WeakRef(target));
        }
        return super.observe(target);
      }
    };
  }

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
  function netDone(t0, name, status, info) {
    net.push({ t: t0, ms: now() - t0, name: name.slice(0, 60), status, ...(info ? { count: info } : {}) });
    if (net.length > 150) net.shift();
  }
  // Bigger feed batches (experiment, popup → "Listings per load"): Facebook's
  // "load more" request (a GraphQL query named Marketplace…Pagination…) asks
  // for a number of listings ("count" in its variables); multiply it by the
  // setting content.js puts on <html data-mplens-feed-batch>. If Facebook
  // answers a modified request with an error, stop for this page.
  let batchOff = false;
  const feedInfo = { seen: 0, rewritten: 0, failed: 0, lastCount: null, variableKeys: null };
  const FEED_QUERY = /^Marketplace\w*(Feed|Search)\w*Pagination/;
  function findCount(o, depth = 0) {
    if (!o || typeof o !== "object" || depth > 4) return null;
    if (typeof o.count === "number") return o;
    for (const k of Object.keys(o)) { const f = findCount(o[k], depth + 1); if (f) return f; }
    return null;
  }
  // body -> { body, info } (info: null if not the feed's request)
  function biggerBatch(body) {
    try {
      const isForm = body instanceof FormData;
      const params = isForm ? null : new URLSearchParams(body instanceof URLSearchParams ? body.toString() : typeof body === "string" ? body : "");
      const get = (k) => (isForm ? body.get(k) : params.get(k));
      const name = String(get("fb_api_req_friendly_name") || "");
      if (!FEED_QUERY.test(name)) return { body, info: null };
      feedInfo.seen++;
      const vars = JSON.parse(String(get("variables") || "null"));
      if (!feedInfo.variableKeys && vars) feedInfo.variableKeys = Object.keys(vars).slice(0, 40);
      const holder = findCount(vars);
      const info = { from: holder ? holder.count : null, to: holder ? holder.count : null };
      feedInfo.lastCount = info.from;
      const mult = Number(document.documentElement.dataset.mplensFeedBatch || 1);
      if (!holder || batchOff || !(mult > 1)) return { body, info };
      holder.count = Math.min(Math.round(holder.count * mult), 200);
      info.to = holder.count;
      feedInfo.rewritten++;
      const v = JSON.stringify(vars);
      if (isForm) { body.set("variables", v); return { body, info }; }
      params.set("variables", v);
      return { body: typeof body === "string" ? params.toString() : params, info };
    } catch (e) {
      return { body, info: null };
    }
  }
  function feedAnswered(info, status, text) {
    if (!info || info.to === info.from) return;
    if (status !== 200 || /^\s*\{\s*"errors"/.test(text || "")) {
      batchOff = true;               // Facebook didn't take it: leave its requests alone
      feedInfo.failed++;
    }
  }

  const nativeOpen = XMLHttpRequest.prototype.open, nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__mplensUrl = String(url);
    return nativeOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (/graphql/.test(this.__mplensUrl || "")) {
      const r = biggerBatch(body);
      body = r.body;
      const t0 = now(), name = queryName(body);
      if (active || r.info) {
        this.addEventListener("loadend", () => {
          if (active) netDone(t0, name, this.status, r.info);
          let head = "";
          try { head = (this.responseType === "" || this.responseType === "text") ? this.responseText.slice(0, 200) : ""; } catch (e) {}
          feedAnswered(r.info, this.status, head);
        }, { once: true });
      }
    }
    return nativeSend.call(this, body);
  };
  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (!/graphql/.test(url)) return nativeFetch.apply(this, arguments);
    const r = init && init.body ? biggerBatch(init.body) : { body: undefined, info: null };
    const args = r.info && r.body !== init.body ? [input, { ...init, body: r.body }] : arguments;
    const p = nativeFetch.apply(this, args);
    const t0 = now(), name = queryName(r.body !== undefined ? r.body : init && init.body);
    p.then((res) => {
      if (active) netDone(t0, name, res.status, r.info);
      if (r.info && r.info.to !== r.info.from) {
        res.clone().text().then((t) => feedAnswered(r.info, res.status, t.slice(0, 200)), () => {});
      }
    }, () => { if (active) netDone(t0, name, "failed", r.info); feedAnswered(r.info, 0, ""); });
    return p;
  };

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

  document.addEventListener("mplens-probe-on", () => {
    if (active) return;
    active = true;
    count = document.querySelectorAll(ITEM).length;
    counter.observe(document.documentElement, { childList: true, subtree: true });
  });

  document.addEventListener("mplens-probe-request", () => {
    // observers that fired shortly before a batch arrived are load-more candidates
    const before = {};
    for (const b of batches) {
      for (const f of fires) {
        if (f.t <= b.t && b.t - f.t < 4000) before[f.id] = (before[f.id] || 0) + 1;
      }
    }
    const summary = {
      at: now(), scrollListeners, batches, removals, net, feedInfo: { ...feedInfo, off: batchOff },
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
