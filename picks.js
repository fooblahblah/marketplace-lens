/* Marketplace Lens — My picks
 * (docs/superpowers/specs/2026-12-22-fresh-feed-design.md, "My picks").
 *
 * On Marketplace's home page a switch sits above Facebook's grid:
 * "My picks | Today's picks". My picks asks Facebook one search per search
 * line of "What I'm looking for" (the mySearches setting), all at once (which search, and which
 * page of it next: picks-plan.js; Today's picks gives ~12 mostly unrelated
 * listings every ~2.5 s). The pooled listings (picks-pool.js) are drawn
 * newest first in a grid of this script's own, each one only after every filter has passed it
 * (MPLENS_CORE.judge in content.js), so nothing is shown and then taken
 * away, and a drawn card never moves. Facebook's own grid is hidden
 * meanwhile, and stops loading.
 *
 * Facebook is asked only when My picks is opened (the switch, or a visit
 * with My picks selected last time), with the tab in front; never on a
 * timer or in the background. Opened again within REUSE_MS it uses the
 * same answers, and content.js (askFresh) caps the searches an hour and
 * stops them once Facebook says the account is limited. The requests are
 * sent by page-hooks.js; the session's parameters never reach this script.
 *
 * Text from Facebook is drawn with textContent only; photos are loaded only
 * from Facebook's photo host. A card is a div, not a link to
 * /marketplace/item/…: content.js would take such a link for one of
 * Facebook's cards. */
(() => {
  "use strict";
  const core = globalThis.MPLENS_CORE;
  const createPool = globalThis.MPLENS_PICKS_POOL && globalThis.MPLENS_PICKS_POOL.createPool;
  const { createPlan } = globalThis.MPLENS_PICKS_PLAN || {};
  if (!core || !createPool || !createPlan) return;

  const root = document.documentElement;
  const CARD_W = 242;                // a card's least width when Facebook's can't be measured
  const POOL_WAIT_MS = 4000;         // a search not answered by then goes after what is drawn
  // A card is drawn once its photo has been checked. If the image filter
  // isn't working (or a title can't be read yet), a listing waits this long
  // and is then drawn anyway, with a line saying so: an empty page would be
  // worse, and a drawn card is never taken away again.
  const PHOTO_WAIT_MS = 10000;
  // "n new" in the pill: listings posted after the last look. Opening My
  // picks again within this long is the same look (a reload, a trip to a
  // listing and back). There is no line across the grid: with scroll
  // loading each page is drawn below the last, and a line placed in a later
  // page called months-old listings new (owner's screenshot, Dec 22 2026).
  const LOOK_KEEP_MS = 10 * 60 * 1000;
  // Each search word is a request to Facebook, all sent together: no more
  // than this many (the first ones in the list).
  const MAX_WORDS = 8;
  // More as the end of the grid comes within this of the screen, like
  // Facebook's own feed: one request for each search that has more.
  const MORE_AHEAD_PX = 1500;
  // this many loads in a row that drew nothing (all filtered out): wait for a click
  const DRY_LOADS = 5;
  // Opened again this soon (a reload, another tab): the last answers, not
  // new searches. While none may be sent, older ones do too (a day at most).
  const REUSE_MS = 15 * 60 * 1000, KEEP_MS = 24 * 3600 * 1000;

  let on = false;                    // My picks selected (chrome.storage.local "picksOn")
  let loaded = false;
  let run = null;                    // the searches asked and what came of them
  let runSeq = 0;
  let feedRoot = null;               // what holds Facebook's rows
  let placedTop = null;              // the feed's column when this was last placed
  let placeInfo = null;              // how that column was found (debug report)
  let pathEls = [];                  // the column and the ancestors whose later, empty siblings are hidden
  // settings the listings are judged by, besides core.rulesKey(): a change
  // means judging again what is there (no request)
  const JUDGE_KEYS = ["hideRepeats", "hideNoPhoto", "localPickupOnly", "imageFilter", "imageCategories", "imagePrompts", "imageLearn",
                      "imageLearnedOff", "imageInterestsOn", "imageAvoid", "interestJudge",
                      "imageThreshold", "imageSimilarity"];
  const judgeSig = () => { const s = core.settings(); return core.rulesKey() + JSON.stringify([JUDGE_KEYS.map((k) => s[k]), s.imageInterestsOn ? MPLENS_WANTED.interests(s) : null]); };
  let saved = null;                  // the last run's answers, any tab's (storage.local "picksRun")
  let look = null;                   // { t: when My picks was last opened, mark: what "new" is counted from } ("picksLook")
  let pillShown = "";

  /* ---------- the elements ---------- */
  const mk = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const el = mk("div");
  el.id = "mplens-picks";
  const bar = mk("div", "mplens-picks-bar");
  // The switch My picks | Today's is in the pill (content.js setPillPicks):
  // above the listings it scrolled away (owner, Dec 22 2026).
  const statusEl = mk("div", "mplens-picks-status");
  const againEl = mk("button", "mplens-picks-again", "Check again");
  againEl.type = "button";
  againEl.title = "Ask Facebook for your searches again";
  againEl.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!on || !run || !run.done || !core.isHome()) return;
    if (usedUp()) run.refusedAgain = true;               // (render says so)
    else start(true);
    render();
  });
  bar.append(statusEl, againEl);
  const noteEl = mk("div", "mplens-picks-note");
  const gridEl = mk("div", "mplens-picks-grid");
  // the end of the grid: coming near it asks for more (moreNear); the
  // button only after several loads in a row drew nothing
  const endEl = mk("div", "mplens-picks-end");
  endEl.setAttribute("role", "status");
  const endText = mk("span");
  const moreEl = mk("button", "mplens-picks-more", "Show more");
  moreEl.type = "button";
  moreEl.hidden = true;
  moreEl.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!on || !run || !run.done || run.moreBusy || !core.isHome()) return;
    run.dry = 0;
    askMore(run);
  });
  endEl.append(endText, moreEl);
  el.append(bar, noteEl, gridEl, endEl);
  new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) moreNear(); },
                           { rootMargin: `0px 0px ${MORE_AHEAD_PX}px 0px` }).observe(endEl);

  function openListing(e) {
    const c = e.target instanceof Element && e.target.closest(".mplens-pick");
    if (!c || !/^\d+$/.test(c.dataset.id || "")) return;
    e.preventDefault();
    e.stopPropagation();
    window.open(`/marketplace/item/${c.dataset.id}/`, "_blank", "noopener");
  }
  const onX = (e) => e.target instanceof Element && e.target.closest(".mplens-pick-x");
  gridEl.addEventListener("click", (e) => {
    const x = onX(e);
    if (!x) { openListing(e); return; }
    e.preventDefault();
    e.stopPropagation();
    dismissCard(x.closest(".mplens-pick"));
  });
  gridEl.addEventListener("auxclick", (e) => { if (e.button === 1 && !onX(e)) openListing(e); });
  gridEl.addEventListener("keydown", (e) => { if (e.key === "Enter" && !onX(e)) openListing(e); });

  // placeholders shimmer only while on screen (the animation restyles every frame)
  const onScreen = new IntersectionObserver((entries) => {
    for (const e of entries) e.target.classList.toggle("mplens-pick-live", e.isIntersecting);
  });

  /* ---------- a listing's card ---------- */
  function makeCard(l) {
    const c = mk("div", "mplens-pick");
    c.setAttribute("role", "link");
    c.tabIndex = 0;
    c.dataset.id = l.id;
    const photo = mk("div", "mplens-pick-photo");
    if (l.photo && core.fbPhoto(l.photo)) {
      const img = mk("img");
      img.loading = "lazy";
      img.alt = "";
      img.src = l.photo;
      photo.append(img);
    }
    if (l.t != null) {
      const age = mk("div", "mplens-age");
      age.dataset.t = String(l.t);
      core.drawAge(age);
      photo.append(age);
    }
    if (l.pending) photo.append(mk("span", "mplens-pick-tag", "Pending"));
    const x = mk("button", "mplens-pick-x", "\u00d7");
    x.type = "button";
    x.title = "Hide this listing for good";
    x.setAttribute("aria-label", "Dismiss this listing");
    photo.append(x);
    c.__l = l;
    c.append(photo,
             mk("div", "mplens-pick-price", l.priceText || (l.price === 0 ? "Free" : "")),
             mk("div", "mplens-pick-title", l.title || "Listing"),
             mk("div", "mplens-pick-place", l.place || ""));
    c.title = l.title || "";
    return c;
  }

  /* ---------- asking ---------- */
  const searchWords = () => {
    const out = [];
    for (const t of MPLENS_WANTED.searches(core.settings())) {
      const w = String(t || "").trim().replace(/\s+/g, " ");
      if (w && !out.some((x) => x.toLowerCase() === w.toLowerCase())) out.push(w);
    }
    return out;
  };

  // the hour's searches are used up (while Facebook is limiting the account
  // Check again may still try one)
  const usedUp = () => { const b = core.budget(); return !b.left && !b.limited; };

  // The last answers instead of new ones, all of them newest first; the
  // searches go on from the page they had got to.
  function reuse(r) {
    const s = saved, age = s ? Date.now() - s.at : -1, mayAsk = core.budget().left > 0;
    if (!s || !Array.isArray(s.answers) || !Array.isArray(s.listings) || age < 0 || (s.partial && mayAsk) ||
        age > (mayAsk ? REUSE_MS : KEEP_MS) || s.days !== r.days || s.terms.join("\n") !== r.terms.join("\n")) return false;
    r.at = s.at;
    r.retry = !!s.partial;
    r.reused = true;
    r.pool = createPool({ terms: r.terms, waitMs: 0 });
    for (const term of r.terms) {
      const a = s.answers.find((x) => x.term === term) || { plan: null, error: "not asked" };
      const plan = createPlan({ recency: r.days, state: a.plan });
      if (!a.plan) plan.stop();
      r.answers.push({ term, plan, ms: null, way: null, tried: [], error: a.error || null, pageInfos: null, sent: null, pages: [] });
      r.pool.add(term, { listings: s.listings.filter((l) => l.terms.includes(term)), error: a.error });
    }
    r.ready = r.done = true;
    step(r);
    return true;
  }
  // for the next opening (partial: some of its searches were never sent)
  function keep(r) {
    if (!core.isHome() || !r.pool.status().some((s) => s.state === "ok" || s.state === "empty")) return;
    saved = { at: r.at, partial: r.retry, terms: r.terms, days: r.days, listings: r.queue,
              answers: r.answers.map((a) => ({ term: a.term, error: a.error, plan: a.plan.state() })) };
    try { chrome.storage.local.set({ picksRun: saved }); } catch (e) {}
  }

  // again: "Check again". What is drawn stays until the new answers' first
  // card is ready, so the page is never empty in between.
  function start(again = false) {
    const words = searchWords(), terms = words.slice(0, MAX_WORDS);
    const now = Date.now();
    const mark = again && run ? run.mark : look ? (now - look.t < LOOK_KEEP_MS ? look.mark ?? null : look.t) : null;
    const before = run;
    const r = run = { id: ++runSeq, terms, pool: null, queue: [], next: 0, cards: 0, leftOut: [], repeats: new Set(),
                      ready: false, done: false, at: now, answers: [], problem: null,
                      waitSince: 0, warm: 0, cleared: !again, mark,
                      words: words.length, retry: false, moreBusy: false, dry: 0, drawnAtLoad: -1, loads: 0,
                      sig: judgeSig(), days: core.settings().recency || 0, stale: false };
    if (!again) gridEl.replaceChildren();
    if (!terms.length) { r.problem = "no-words"; r.ready = r.done = true; clearOld(r); return; }
    if (!core.hasRecipe()) { r.problem = "no-recipe"; r.ready = r.done = true; clearOld(r); return; }
    look = { t: now, mark };
    try { chrome.storage.local.set({ picksLook: look }); } catch (e) {}
    if (!again && reuse(r)) return;
    const b = core.budget();
    if (!b.left && !(again && b.limited)) { r.problem = b.limited ? "limited" : "hour"; r.ready = r.done = true; clearOld(r); return; }
    r.pool = createPool({ terms, waitMs: POOL_WAIT_MS });
    setTimeout(() => step(r), POOL_WAIT_MS + 50);
    askAll(r, b.limited ? before : null);
  }

  // before: the run to go back to if Facebook is still limiting the account
  async function askAll(r, before) {
    const trying = core.budget().limited > 0;
    const one = async (term) => {
      const t0 = performance.now(), plan = createPlan({ recency: r.days });
      // nothing is sent once the page has been left or the tab hidden
      const a = core.isHome() && !document.hidden ? await core.ask({ query: term, ...plan.ask(), probe: trying })
        : { way: null, tried: [], listings: [], error: "left the page" };
      if (run !== r) return a;                    // switched off or asked again meanwhile: dropped
      if (a.error) plan.stop(); else plan.got(a);
      r.answers.push({ term, plan, ms: Math.round(performance.now() - t0), way: a.way, tried: a.tried, error: a.error || null,
                       pageInfos: a.pageInfos || null, sent: a.sent || null,
                       pages: [] });
      r.pool.add(term, { listings: a.listings, error: a.error });
      r.ready = true;
      step(r);
      return a;
    };
    let rest = r.terms;
    if (!core.way() || trying) {
      // which way of getting the session's parameters works isn't known yet
      // (or whether Facebook answers searches again): one search finds out
      // (it may take several requests), and if none does, the others aren't
      // sent at all
      const first = await one(r.terms[0]);
      if (run !== r) return;
      rest = r.terms.slice(1);
      if (!first.way) {
        for (const t of rest) r.pool.add(t, { listings: [], error: first.error || "not asked" });
        rest = [];
      }
    }
    await Promise.all(rest.map(one));
    if (run !== r) return;
    r.done = true;
    // A search that was never sent (the page left or the tab hidden
    // meanwhile, no request of Facebook's to copy from yet): the searches
    // are asked again when the page is next come to.
    r.retry = r.answers.some((a) => a.error && !(a.tried || []).some((t) => t.status != null));
    const st = r.pool.status(), limited = core.budget().limited;
    const none = !st.some((s) => s.state === "ok" || s.state === "empty");
    // still limited: what was there stays
    if (none && limited && before && before.cards) { run = before; before.stale = r.stale || before.stale; render(); return; }
    // Facebook answered every search, and none with a result or "nothing
    // found" (a limited account isn't the recipe's fault)
    if (none && !limited && r.answers.some((a) => (a.tried || []).some((t) => t.status != null))) core.refused();
    step(r);
    keep(r);
  }

  const anyMore = (r) => r.answers.some((a) => a.plan.ask());
  // More: the next page of each search that has one. What comes is drawn
  // after what is there, newest first among itself; a listing already had
  // isn't taken again.
  async function askMore(r) {
    const next = r.answers.filter((a) => a.plan.ask()).slice(0, core.budget().left);
    if (!next.length) { render(); return; }
    // loads in a row that drew nothing
    if (r.loads) r.dry = r.cards === r.drawnAtLoad ? r.dry + 1 : 0;
    if (r.dry >= DRY_LOADS) { render(); return; }
    r.drawnAtLoad = r.cards;
    r.loads++;
    r.moreBusy = true;
    render();
    const have = new Set(r.queue.map((l) => l.id)), found = [];
    await Promise.all(next.map(async (a) => {
      if (!core.isHome() || document.hidden) return;
      const t0 = performance.now(), what = a.plan.ask();
      const b = await core.ask({ query: a.term, ...what });
      if (run !== r || b.error === "left the page") return;
      a.plan.got(b);
      a.pages.push({ source: what.source, ms: Math.round(performance.now() - t0), listings: b.listings.length, new: b.listings.filter((l) => !have.has(l.id)).length,
                     hasNext: !!b.hasNext, error: b.error || null, pageInfos: b.pageInfos || null, sent: a.pages.length ? undefined : b.sent || null });
      for (const l of b.listings) if (!have.has(l.id)) { have.add(l.id); found.push({ ...l, terms: [a.term] }); }
    }));
    if (run !== r) return;
    r.moreBusy = false;
    found.sort((x, y) => (y.t == null ? -Infinity : y.t) - (x.t == null ? -Infinity : x.t));
    for (const l of found) r.queue.push(l);
    step(r);
    keep(r);
  }
  // the end of the grid is near the screen (or still is, after a load)
  function moreNear() {
    const r = run;
    // (search words changed: more waits for Check again)
    if (!on || !r || !r.done || r.problem || r.stale || !r.cleared || r.moreBusy || r.next < r.queue.length) return;
    if (!core.isHome() || document.hidden || !el.isConnected || !anyMore(r) || r.dry >= DRY_LOADS || !core.budget().left) return;
    if (endEl.getBoundingClientRect().top > innerHeight + MORE_AHEAD_PX) return;
    askMore(r);
  }

  /* ---------- drawing ---------- */
  // what's been answered and can be drawn joins the queue; the queue is
  // drawn in order up to the first listing still being checked
  function step(r) {
    // Only on the home page: elsewhere other rules apply (on a search page
    // the interests don't), and a card drawn by those would stay.
    if (run !== r || !core.isHome()) return;
    if (r.pool) for (const l of r.pool.take()) r.queue.push(l);
    advance(r);
    if (r.done && r.next >= r.queue.length) clearOld(r);     // nothing (more) to draw
    render();
  }
  // The filters changed: everything this run has is judged and drawn again.
  // (Cards move: like the full re-layout of Facebook's grid on a settings change.)
  function rejudge(r) {
    r.next = 0; r.cards = 0; r.leftOut = []; r.repeats = new Set();
    r.waitSince = 0; r.warm = 0; r.cleared = true;
    gridEl.replaceChildren();
    step(r);
  }
  function clearOld(r) {
    if (r.cleared) return;
    r.cleared = true;
    gridEl.replaceChildren();
  }
  const isNew = (r, l) => r.mark != null && l.t != null && l.t * 1000 > r.mark;
  // where a card goes that wasn't drawn in its turn (Show in the hidden
  // list, Undo): before the first drawn listing older than it
  function insertByDate(card, l, r) {
    const cards = [...gridEl.querySelectorAll(".mplens-pick")];
    const older = l.t == null ? null : cards.find((c) => c.__l.t == null || c.__l.t < l.t);
    if (!older) {
      const w = gridEl.querySelector(".mplens-pick-wait");
      if (w) w.before(card); else gridEl.append(card);
    } else older.before(card);
  }
  function dismissCard(c) {
    const l = c && c.__l;
    if (!l) return;
    const r = run, next = c.nextElementSibling;
    c.remove();                                        // the later cards close up
    if (r && c.__run === r.id) {
      r.cards--;
      r.leftOut.push({ l, reason: "dismissed", card: c, next });
    }
    core.dismiss(l);
    render();
  }
  core.onUndismiss((id) => {
    const r = run;
    const i = r ? r.leftOut.findIndex((x) => x.l.id === id && x.reason === "dismissed") : -1;
    if (i < 0) return;
    // judged again since the × (a filter changed): its card is gone, so everything is drawn again
    if (!r.leftOut[i].card) { rejudge(r); return; }
    const [x] = r.leftOut.splice(i, 1);
    if (x.next && x.next.parentElement === gridEl) x.next.before(x.card); else insertByDate(x.card, x.l, r);
    r.cards++;
    render();
  });
  // Show (or Always) in the hidden list
  function showLeftOut(r, x) {
    const i = r === run ? r.leftOut.indexOf(x) : -1;
    if (i < 0) return;
    r.leftOut.splice(i, 1);
    const card = x.card || makeCard(x.l);
    card.__run = r.id;
    insertByDate(card, x.l, r);
    r.cards++;
    render();
  }
  const hiddenItems = () => (!run ? [] : run.leftOut.slice()
    .sort((a, b) => (b.l.t == null ? -Infinity : b.l.t) - (a.l.t == null ? -Infinity : a.l.t))
    .map((x) => ({ id: x.l.id, title: x.l.title || "Listing", price: x.l.priceText || "", reason: x.reason,
                   thumb: x.l.photo && core.fbPhoto(x.l.photo) ? x.l.photo : "", show: () => showLeftOut(run, x) })));
  const repeatKey = (l) => (l.title && l.title.length >= 4 && l.price != null
    ? [l.title.toLowerCase().replace(/\s+/g, " ").trim(), l.price, (l.place || "").toLowerCase()].join("|") : null);
  function advance(r) {
    const s = core.settings();
    while (r.next < r.queue.length) {
      const l = r.queue[r.next];
      let j = core.judge(l);
      if (j.state === "pending") {
        if (!j.wait) { r.waitSince = 0; break; }
        // the image filter is down, or the title can't be read yet
        if (!r.waitSince) { r.waitSince = Date.now(); setTimeout(() => step(r), PHOTO_WAIT_MS + 50); }
        if (Date.now() - r.waitSince < PHOTO_WAIT_MS) break;
        j = { state: "show", unchecked: j.wait === "down" };
      } else r.waitSince = 0;
      const key = repeatKey(l);
      // a seller's repost under another ID: the first one drawn stays
      if (j.state === "show" && !j.always && s.hideRepeats && key && r.repeats.has(key)) j = { state: "hide", reason: "repeat" };
      r.next++;
      if (j.state !== "show") { r.leftOut.push({ l, reason: j.reason }); continue; }
      if (key) r.repeats.add(key);
      clearOld(r);
      for (const w of gridEl.querySelectorAll(".mplens-pick-wait")) { onScreen.unobserve(w); w.remove(); }
      const card = makeCard(l);
      card.__run = r.id;
      if (j.unchecked) card.dataset.unchecked = "1";
      gridEl.append(card);
      r.cards++;
    }
    // The listings behind the one being waited for are judged once now, so
    // their photos go for checking together (8 a message), not one listing
    // at a time as the queue is drawn.
    for (let i = Math.max(r.next + 1, r.warm); i < r.queue.length; i++) core.judge(r.queue[i]);
    r.warm = r.queue.length;
  }

  const clock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).toLowerCase();
  function render() {
    const home = core.isHome();
    core.setPillPicks(home ? { on, choose } : null);
    const r = run, showing = home && on && !!r;
    root.classList.toggle("mplens-picks-on", home && on);
    // Facebook's grid goes once the first answer is in: the searches copy
    // the session's parameters from one of Facebook's own requests on the
    // page, so its page has to have got going first
    // (and never unless this is in the page: with nowhere to put it yet,
    // hiding Facebook's grid would leave the page blank)
    const over = showing && r.ready && el.isConnected;
    root.classList.toggle("mplens-picks-ready", over);
    core.pauseFeed(over);
    // the pill and the hidden list are about My picks while it shows
    const fresh = showing && r.mark != null ? [...gridEl.querySelectorAll(".mplens-pick")].filter((c) => isNew(r, c.__l)).length : 0;
    const pill = showing ? JSON.stringify({ fresh, hidden: r.leftOut.length }) : "";
    if (pill !== pillShown) {
      pillShown = pill;
      core.setHiddenSource(showing ? hiddenItems : null);
      core.setPillCounts(showing ? JSON.parse(pill) : null);
    }
    againEl.hidden = !showing;
    if (!showing) { statusEl.textContent = ""; endEl.hidden = true; return; }
    // (Facebook's page may write the column's classes anew)
    if (feedRoot && !feedRoot.classList.contains("mplens-fb-feed")) feedRoot.classList.add("mplens-fb-feed");
    for (const n of pathEls) if (!n.classList.contains("mplens-fb-path")) n.classList.add("mplens-fb-path");
    againEl.disabled = !r.done || r.moreBusy;

    const st = r.pool ? r.pool.status() : [];
    const waiting = !r.done || r.next < r.queue.length || r.moreBusy;
    const more = r.done && !r.problem && r.cleared && anyMore(r);
    const budget = core.budget(), hourText = `My picks makes at most ${budget.cap} searches an hour, to stay clear of Facebook's limit`;
    endEl.hidden = !(r.done && !r.problem && r.cleared && r.cards > 0);
    moreEl.hidden = !(more && !r.stale && !budget.limited && (r.dry >= DRY_LOADS || !budget.left));
    moreEl.disabled = waiting;
    // the end always says which it is: loading, stopped and why, or finished
    // (blank while loading and after the list changed: "unclear whether
    // there's more", owner, Dec 26 2026)
    const state = waiting ? "loading" : more ? "more" : "done";
    if (endEl.dataset.state !== state) endEl.dataset.state = state;
    const total = `${r.cards} shown` + (r.leftOut.length ? `, ${r.leftOut.length} hidden by your filters` : "");
    const say = waiting ? (r.moreBusy ? "Loading more from Facebook…" : "Checking new listings…")
      : more ? (r.stale ? "Your searches changed: click Check again (top of the page) to go on." : budget.limited ? "Facebook is limiting searches on your account, so My picks has stopped asking for more. This can last a day."
        : !budget.left ? `${hourText}. More after ${clock(budget.again)}.`
        : r.dry >= DRY_LOADS ? "Nothing new passed your filters lately. Facebook has more." : "Scroll for more")
      : (r.answers.some((a) => a.plan.capped()) ? "That's as far as My picks looks for these searches."
        : "That's everything Facebook has for your searches.") + ` ${total}.`;
    if (endText.textContent !== say) endText.textContent = say;
    const failed = st.filter((s) => s.state === "error").map((s) => `"${s.term}"`);
    let status;
    const unchecked = gridEl.querySelectorAll(".mplens-pick[data-unchecked]").length;
    if (r.problem) status = "";
    else if (!r.cleared) status = "Checking again…";        // the last answers' cards are still shown
    else if (!r.ready) status = r.terms.length === 1 ? "Asking 1 search…" : `Asking ${r.terms.length} searches…`;
    else {
      status = `${r.cards} listing${r.cards === 1 ? "" : "s"}`;
      const out = st.filter((s) => s.state === "waiting").map((s) => `"${s.term}"`);
      status += out.length ? ` · still asking ${out.join(", ")}` : ` · checked ${clock(r.at)}`;
      if (failed.length) status += ` · ${failed.join(", ")} didn't answer`;
      if (r.words > r.terms.length) status += ` · the first ${r.terms.length} of your ${r.words} searches`;
      if (unchecked) {
        const which = unchecked === 1 ? "1 listing wasn't" : (unchecked === r.cards ? "these" : unchecked) + " listings weren't";
        status = `The image filter isn't working: ${which} checked · ` + status;
      }
    }
    if (!r.problem && r.done && budget.limited) status = "Facebook is limiting searches on your account · " + status;
    else if (!r.problem && r.refusedAgain && !budget.left) status = `${hourText}: Check again after ${clock(budget.again)} · ` + status;
    // search words (or how far back to look) changed: Facebook is asked only on a click
    if (r.stale) status = "Your searches changed: click Check again" + (status ? " · " + status : "");
    againEl.classList.toggle("mplens-picks-stale", r.stale);
    statusEl.textContent = status;
    statusEl.title = status;

    // nothing to show: say why, with Facebook's own searches to fall back on
    let note = "", links = [];
    const limitedNote = "Facebook is limiting searches on your account, so My picks isn't asking for now. This can last a day. " +
      "Once one of these shows listings, scroll it once and come back (or click Check again to try one search).";
    if (r.problem && r.stale) note = "Your searches changed: click Check again.";
    else if (r.problem === "no-words") note = "Add search words under What I'm looking for in the settings.";
    else if (r.problem === "no-recipe") {
      note = "My picks needs to see one Facebook search first: open one of these, scroll once, then come back.";
      links = r.terms;
    } else if (r.problem === "limited") { note = limitedNote; links = r.terms; }
    else if (r.problem === "hour") { note = `${hourText}. Check again after ${clock(budget.again)}.`; links = r.terms; }
    else if (!waiting && !r.cards) {
      const err = st.find((s) => s.error);
      if (r.leftOut.length) note = `None of the ${r.leftOut.length} listings found passed your filters.`;
      else if (failed.length === st.length && budget.limited) note = limitedNote;
      else if (failed.length === st.length) note = `My picks couldn't get listings from Facebook${err ? ` (${err.error})` : ""}.`;
      else note = "No listings for your searches.";
      links = r.terms;
    }
    noteEl.replaceChildren();
    noteEl.hidden = !note;
    if (note) {
      noteEl.append(mk("div", "", note));
      for (const t of links) {
        const a = mk("a", "", `Search "${t}"`);
        a.href = "/marketplace/search?query=" + encodeURIComponent(t);
        noteEl.append(a);
      }
    }

    if (!waiting) queueMicrotask(moreNear);
    // a row of placeholders after the last card while more may come
    const have = gridEl.querySelectorAll(".mplens-pick-wait");
    const cols = Math.max(1, getComputedStyle(gridEl).gridTemplateColumns.split(" ").filter(Boolean).length);
    const want = waiting && r.ready && r.cleared && el.isConnected ? cols - (r.cards % cols) : 0;
    if (have.length !== want) {
      for (const w of have) { onScreen.unobserve(w); w.remove(); }
      for (let i = 0; i < want; i++) {
        const w = mk("div", "mplens-pick-wait");
        gridEl.append(w);
        onScreen.observe(w);
      }
    }
  }

  /* ---------- where it sits: first in the column of Facebook's feed ---------- */
  // The feed's column: from a row up to the highest thing that is still only
  // the feed: not past Facebook's main region, not into anything that holds
  // navigation or a search box, not into anything much wider than the rows
  // (the step that takes in the rail at the side).
  const CHROME = '[role="navigation"], [role="banner"], [role="search"], input, textarea';
  const WIDER_PX = 200;
  function columnOf(row) {
    let top = row.parentElement || row, stop;
    const base = top.getBoundingClientRect().width;
    const chain = [];
    for (;;) {
      const p = top.parentElement;
      chain.push({ tag: top.tagName, role: top.getAttribute("role"), w: Math.round(top.getBoundingClientRect().width), kids: top.children.length });
      if (!p || p === document.body || p === root) { stop = "body"; break; }
      if (top.getAttribute("role") === "main") { stop = "main"; break; }
      if (p.querySelector(CHROME)) { stop = "navigation"; break; }
      if (base > 0 && p.getBoundingClientRect().width > base + WIDER_PX) { stop = "wider"; break; }
      top = p;
    }
    return { top, stop, chain };
  }
  // This goes first in that column, and while My picks shows, everything
  // else in it is hidden (content.css): Facebook's rows, and the heading,
  // loading tiles and load marker around them. (First placed next to the
  // rows' common parent: on the real page "Today's picks" and Facebook's
  // loading tiles stayed below the cards, Dec 22 2026.)
  function place() {
    const rows = [...document.querySelectorAll(".mplens-row")];
    if (!rows.length) return el.isConnected;
    // measured with Facebook's grid drawn
    const hid = root.classList.contains("mplens-picks-ready");
    if (hid) root.classList.remove("mplens-picks-ready");
    let pick = null;
    const left = new Set(rows);
    for (const r of rows) {
      if (!left.has(r)) continue;
      const c = columnOf(r);
      c.n = 0;
      for (const x of rows) if (c.top.contains(x)) { c.n++; left.delete(x); }
      if (!pick || c.n > pick.n) pick = c;
      if (pick.n * 2 >= rows.length) break;           // where most of the rows are
    }
    const top = pick.top;
    if (el.parentElement !== top || top.firstElementChild !== el) {
      // a card as wide as Facebook's
      const cell = rows.find((r) => top.contains(r)).firstElementChild;
      const w = cell ? Math.round(cell.getBoundingClientRect().width) : 0;
      if (w >= 120) gridEl.style.setProperty("--mplens-pick-w", Math.min(w, 400) - 8 + "px");
      else if (!gridEl.style.getPropertyValue("--mplens-pick-w")) gridEl.style.setProperty("--mplens-pick-w", CARD_W + "px");
      top.prepend(el);
    }
    if (hid) root.classList.add("mplens-picks-ready");
    placedTop = top;
    if (feedRoot !== top) {
      if (feedRoot) feedRoot.classList.remove("mplens-fb-feed");
      feedRoot = top;
    }
    top.classList.add("mplens-fb-feed");
    // Facebook's next section after the feed's (on the real page a loading
    // skeleton of it stayed under My picks): later siblings of the column
    // and of its ancestors, up to the main region, are hidden too if they
    // hold no link, picture or control (content.css)
    const path = [];
    for (let n = top, i = 0; n && i < 6; i++) {
      const p = n.parentElement;
      if (!p || p === document.body || p === root || n.getAttribute("role") === "main") break;
      path.push(n);
      if (p.getAttribute("role") === "main") break;
      n = p;
    }
    for (const n of pathEls) if (!path.includes(n)) n.classList.remove("mplens-fb-path");
    for (const n of path) n.classList.add("mplens-fb-path");
    pathEls = path;
    placeInfo = { rows: rows.length, inColumn: pick.n, stop: pick.stop, chain: pick.chain };
    return true;
  }
  function detach() {
    if (pillShown) { pillShown = ""; core.setHiddenSource(null); core.setPillCounts(null); }
    if (el.isConnected) el.remove();
    if (feedRoot) { feedRoot.classList.remove("mplens-fb-feed"); feedRoot = null; }
    placedTop = null;
    for (const n of pathEls) n.classList.remove("mplens-fb-path");
    pathEls = [];
    root.classList.remove("mplens-picks-on", "mplens-picks-ready");
    core.pauseFeed(false);
  }

  /* ---------- on / off ---------- */
  // arrived: the page was opened or come back to (not a settings change)
  function sync(arrived = false) {
    if (!loaded) return;
    if (!core.isHome()) { detach(); return; }
    // asked only with the tab in front (page-hooks.js sends nothing otherwise)
    if (on && !document.hidden) {
      // what stopped the last try is gone: a search has been seen since, or search words added
      const unstuck = arrived && run && ((run.problem === "no-recipe" && core.hasRecipe()) || (run.problem === "no-words" && searchWords().length) ||
        ((run.problem === "limited" || run.problem === "hour") && core.budget().left > 0));
      if (!run || unstuck) start();
      // some of its searches were never sent: asked again, what is drawn staying meanwhile
      else if (arrived && run.done && run.retry && core.budget().left > 0) start(true);
    }
    // settings may have changed while another page was open
    if (arrived && run) settingsNow(run);
    place();
    // what was answered or checked while another page was open is drawn now
    if (on && run) step(run); else render();
  }
  function choose(v) {
    if (on === v) return;
    on = v;
    try { chrome.storage.local.set({ picksOn: v }); } catch (e) {}
    core.picksChosen(v);              // Today's picks: Facebook's address gets the filters (may reload)
    sync(true);
  }
  // A setting changed. Facebook is never asked because of one: new filters
  // judge again what is there; new search words wait for Check again.
  function settingsNow(r) {
    const words = searchWords();
    if (!words.length) { if (r.problem !== "no-words") start(); return; }
    // (0: no limit on a listing's age)
    const span = (days) => days || Infinity;
    r.stale = words.slice(0, MAX_WORDS).join("\n") !== r.terms.join("\n") || span(core.settings().recency) > span(r.days);
    const sig = judgeSig();
    if (sig !== r.sig) { r.sig = sig; if (r.pool) rejudge(r); }
  }
  function onSettings() {
    if (loaded && run && core.isHome()) settingsNow(run);
    sync();
  }

  /* ---------- debug report ("picks") ---------- */
  core.setReport(() => {
    const r = run;
    const out = { on, look: look && { mark: look.mark ?? null, minutesAgo: Math.round((Date.now() - look.t) / 60000) }, run: null };
    if (!r) return out;
    const st = r.pool ? r.pool.status() : [];
    const left = {}, why = new Map();
    for (const x of r.leftOut) { left[x.reason] = (left[x.reason] || 0) + 1; why.set(x.l.id, x.reason); }
    const drawn = new Set([...gridEl.querySelectorAll(".mplens-pick")].map((c) => c.dataset.id));
    return Object.assign(out, {
      run: { secondsAgo: Math.round((Date.now() - r.at) / 1000), problem: r.problem, ready: r.ready, done: r.done, stale: r.stale, markSet: r.mark != null },
      searches: st.map((s) => {
        const a = r.answers.find((x) => x.term === s.term) || {};
        return { term: s.term, state: s.state, listings: s.listings, error: s.error, ms: a.ms ?? null, way: a.way ?? null,
                 hasNext: a.plan ? !!a.plan.ask() : null, next: a.plan ? (a.plan.ask() || {}).source ?? null : null, pageInfos: a.pageInfos ?? null, sent: a.sent ?? null, morePages: a.pages || [], tried: (a.tried || []).map((t) => ({ way: t.way, status: t.status, ms: t.ms, listings: t.listings, error: t.error })) };
      }),
      drawn: r.cards, leftOut: left, unchecked: gridEl.querySelectorAll(".mplens-pick[data-unchecked]").length,
      searchWords: r.words, reused: !!r.reused, retry: r.retry, days: r.days, loads: r.loads, dry: r.dry,
      // what is still drawn below My picks: large boxes, outermost only (no
      // text of the page; Facebook's own labels such as "Loading...")
      below: (() => {
        if (!el.isConnected) return null;
        const end = el.getBoundingClientRect().bottom, out = [], chain = [];
        for (let n = el; n; n = n.parentElement) chain.push(n);
        const look = (n) => {
          for (const k of n.children) {
            if (k === el || out.length >= 8) continue;
            const b = k.getBoundingClientRect();
            if (!b.width || !b.height || b.bottom <= end) { if (k.contains(el) || b.bottom > end) look(k); continue; }
            if (b.top < end - 4) { look(k); continue; }
            if (b.width < 200 || b.height < 40 || !k.checkVisibility()) continue;
            const attrs = {};
            for (const a of k.attributes) if (/^(role|aria-label|aria-busy|data-visualcompletion|data-pagelet|data-testid)$/.test(a.name)) attrs[a.name] = a.value.slice(0, 40);
            const common = chain.find((c) => c.contains(k));
            out.push({ tag: k.tagName, attrs, box: [Math.round(b.left), Math.round(b.top - end), Math.round(b.width), Math.round(b.height)],
                       levelsUpFromPicks: chain.indexOf(common), text: (k.innerText || "").trim().length,
                       links: k.querySelectorAll("a[href]").length, imgs: k.querySelectorAll("img, svg, video").length,
                       loadingInside: k.querySelectorAll('[data-visualcompletion="loading-state"], [role="progressbar"]').length });
          }
        };
        look(document.body);
        return out;
      })(),
      // where this sits in Facebook's page (no text of the page)
      place: placeInfo && { ...placeInfo, inPage: el.isConnected, first: !!feedRoot && feedRoot.firstElementChild === el,
        children: feedRoot ? [...feedRoot.children].slice(0, 12).map((k) => ({
          tag: k.tagName, role: k.getAttribute("role"), me: k === el, kids: k.children.length,
          rows: k.querySelectorAll(".mplens-row").length + (k.classList.contains("mplens-row") ? 1 : 0),
          headings: k.querySelectorAll('h1, h2, h3, [role="heading"]').length, shown: k.checkVisibility() })) : [] },
      listings: r.queue.slice(0, 300).map((l) => ({
        title: String(l.title || "").slice(0, 60), terms: l.terms, hoursOld: l.t == null ? null : Math.round((Date.now() / 1000 - l.t) / 360) / 10,
        state: drawn.has(l.id) ? "show" : why.has(l.id) ? "hide " + why.get(l.id) : "waiting", ...(core.scoreOf(l.id) || {}) }))
    });
  });

  core.onPage(() => sync(true));
  core.onSettings(onSettings);
  core.onFeed((row) => {
    if (!loaded || !core.isHome()) return;
    // a row inside what this was placed by changes nothing (Today's picks
    // adds hundreds of rows: nothing is measured for those)
    if (row && placedTop && placedTop !== row && placedTop.contains(row) && el.isConnected) return;
    place();
    if (el.isConnected) render();
  });
  // ids null: every listing's verdict may have changed (photos go for checking again)
  core.onRecheck((ids) => { if (!run) return; if (!ids) run.warm = 0; step(run); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(true); });
  chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && changes.picksRun) saved = changes.picksRun.newValue || null; });
  chrome.storage.local.get(["picksOn", "picksLook", "picksRun"]).then((o) => {
    on = !!o.picksOn;
    saved = o.picksRun || null;
    if (o.picksLook && typeof o.picksLook.t === "number") look = o.picksLook;
    loaded = true;
    sync(true);
  }, () => { loaded = true; });
})();
