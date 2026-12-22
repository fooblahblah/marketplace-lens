/* Marketplace Lens — My picks: the searches' answers, pooled
 * (docs/superpowers/specs/2026-12-22-fresh-feed-design.md, "My picks").
 *
 * My picks asks one search per search word, all at once. Their listings are
 * drawn newest first, so nothing is handed out until every search has
 * answered, or WAIT_MS have passed: a slow search mustn't hold the page.
 * What arrives after that is handed out on its own, to be drawn after what
 * is already there (drawn cards never move). One entry per listing: the
 * same one often comes back for several words.
 *
 * No DOM and no browser state: test/picks-pool.test.mjs runs it in node.
 */
(() => {
  "use strict";
  const WAIT_MS = 4000;

  function createPool({ terms, nowMs = () => Date.now(), waitMs = WAIT_MS }) {
    const since = nowMs();
    const searches = new Map(terms.map((term) => [term, { term, listings: 0, state: "waiting", error: null }]));
    const byId = new Map();              // id -> listing (with .terms)
    let fresh = [];                      // not handed out yet

    function add(term, answer) {
      const s = searches.get(term);
      if (!s || s.state !== "waiting") return;
      const listings = (answer && Array.isArray(answer.listings)) ? answer.listings : [];
      s.listings = listings.length;
      s.error = listings.length ? null : (answer && answer.error) || null;
      s.state = listings.length ? "ok" : s.error ? "error" : "empty";
      for (const l of listings) {
        const have = byId.get(l.id);
        if (have) { if (!have.terms.includes(term)) have.terms.push(term); continue; }
        const entry = { ...l, terms: [term] };
        byId.set(l.id, entry);
        fresh.push(entry);
      }
    }
    const done = () => [...searches.values()].every((s) => s.state !== "waiting");
    function take() {
      if (!done() && nowMs() - since < waitMs) return [];
      const out = fresh;
      fresh = [];
      // newest first; a listing without a date last (sort is stable)
      return out.sort((a, b) => (b.t == null ? -Infinity : b.t) - (a.t == null ? -Infinity : a.t));
    }
    const status = () => [...searches.values()].map((s) => ({ ...s }));
    return { add, take, status, done };
  }

  globalThis.MPLENS_PICKS_POOL = { createPool, WAIT_MS };
})();
