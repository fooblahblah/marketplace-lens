/* Marketplace Lens — My picks: what to ask Facebook next, for one search word.
 *
 * "Listed within" a day or less: three searches, one after another. Newest
 * first with the day list, newest first of any age, then Facebook's own
 * "Suggested" order. Measured on the owner's account (Dec 24 2026, "mountain
 * bike", title matches under 24 h old): "Suggested" with the day list found
 * 25 in 12 pages, none after the 7th; newest first with it 29 in 4 pages;
 * newest first of any age 33 in 3 pages; together 50. The first is strong on
 * the last hours (it turns to unrelated listings after ~100 results), the
 * second on 12-24 h.
 *
 * Otherwise "Suggested" alone, for as long as Facebook has a next page.
 *
 * No DOM and no browser state: test/picks-plan.test.mjs runs it in node.
 */
(() => {
  "use strict";
  // Facebook's own search page got a page with no listings that still said
  // there was a next one, and asked on (Dec 22 2026): a search stops only
  // after this many such pages in a row
  const EMPTY_PAGES = 3;
  const RATE_LIMIT = /rate limit/i;
  // sort null: newest first. days null: no day list; left out: the usual one
  // (content.js askFresh). max: pages.
  const WITHIN_A_DAY = [
    { source: "newest", ask: { sort: null }, max: 4 },
    { source: "anyAge", ask: { sort: null, days: null }, max: 4 },
    { source: "suggested", ask: { sort: "suggested" }, max: 7 }
  ];
  const USUAL = [{ source: "suggested", ask: { sort: "suggested" }, max: Infinity }];

  // recency: "Listed within", in days (0: any). state: another plan's state().
  function createPlan({ recency = 0, nowMs = () => Date.now(), state = null }) {
    const steps = recency > 0 && recency <= 1 ? WITHIN_A_DAY : USUAL;
    let { at = 0, cursor = null, pages = 0, empty = 0, capped = false } = state || {};

    function ask() {
      const s = steps[at];
      return s ? { source: s.source, ...s.ask, cursor } : null;
    }
    function nextStep() { at++; cursor = null; pages = 0; empty = 0; }
    function stop() { at = steps.length; }
    // newest first: once most of a page is older than "Listed within", the
    // next pages are older still
    function past(listings) {
      const ages = listings.filter((l) => l.t != null).map((l) => nowMs() / 1000 - l.t).sort((a, b) => a - b);
      return ages.length > 0 && ages[ages.length >> 1] > recency * 86400;
    }
    // Facebook's answer to ask()
    function got(a) {
      const s = steps[at];
      if (!s) return;
      if (a.error) {
        // never sent, or not now: the same page is what's next
        if (!a.unsent && !RATE_LIMIT.test(a.error)) stop();
        return;
      }
      pages++;
      empty = a.listings.length ? 0 : empty + 1;
      const more = !!a.hasNext && !!a.endCursor && empty < EMPTY_PAGES;
      if (!more || (s.source !== "suggested" && past(a.listings))) { nextStep(); return; }
      if (pages >= s.max) { capped = true; nextStep(); return; }
      cursor = a.endCursor;
    }
    return { ask, got, stop, capped: () => capped, state: () => ({ at, cursor, pages, empty, capped }) };
  }

  globalThis.MPLENS_PICKS_PLAN = { createPlan };
})();
