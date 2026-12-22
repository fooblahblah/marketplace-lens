/* Marketplace Lens — My picks
 * (docs/superpowers/specs/2026-12-22-fresh-feed-design.md, "My picks").
 *
 * On Marketplace's home page a switch sits above Facebook's grid:
 * "My picks | Today's picks". My picks asks Facebook one search per search
 * word (the "My searches" setting), all at once, in Facebook's own
 * "Suggested" order: about 15 on-topic listings a word, in a second or two
 * (Today's picks: ~12 mostly unrelated listings every ~2.5 s). The pooled
 * listings (picks-pool.js) are drawn newest first in a grid of this
 * script's own, each one only after every filter has passed it
 * (MPLENS_CORE.judge in content.js), so nothing is shown and then taken
 * away, and a drawn card never moves. Facebook's own grid is hidden
 * meanwhile, and stops loading.
 *
 * Facebook is asked only when My picks is opened (the switch, or a visit
 * with My picks selected last time), with the tab in front; never on a
 * timer or in the background. The requests are sent by page-hooks.js; the
 * session's parameters never reach this script.
 *
 * Text from Facebook is drawn with textContent only; photos are loaded only
 * from Facebook's photo host. A card is a div, not a link to
 * /marketplace/item/…: content.js would take such a link for one of
 * Facebook's cards. */
(() => {
  "use strict";
  const core = globalThis.MPLENS_CORE;
  const createPool = globalThis.MPLENS_PICKS_POOL && globalThis.MPLENS_PICKS_POOL.createPool;
  if (!core || !createPool) return;

  const root = document.documentElement;
  const CARD_W = 242;                // a card's least width when Facebook's can't be measured
  const POOL_WAIT_MS = 4000;         // a search not answered by then goes after what is drawn
  // A card is drawn once its photo has been checked. If the image filter
  // isn't working (or a title can't be read yet), a listing waits this long
  // and is then drawn anyway, with a line saying so: an empty page would be
  // worse, and a drawn card is never taken away again.
  const PHOTO_WAIT_MS = 10000;
  // "New since": listings posted after the last look. Opening My picks again
  // within this long is the same look (a reload, a trip to a listing and back).
  const LOOK_KEEP_MS = 10 * 60 * 1000;

  let on = false;                    // My picks selected (chrome.storage.local "picksOn")
  let loaded = false;
  let run = null;                    // the searches asked and what came of them
  let runSeq = 0;
  let feedRoot = null;               // what holds Facebook's rows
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
  const tabs = mk("div", "mplens-picks-tabs");
  tabs.setAttribute("role", "tablist");
  const tabMine = mk("button", "", "My picks"), tabFb = mk("button", "", "Today's picks");
  for (const [b, v] of [[tabMine, true], [tabFb, false]]) {
    b.type = "button";
    b.setAttribute("role", "tab");
    b.addEventListener("click", (e) => { e.stopPropagation(); choose(v); });
    tabs.append(b);
  }
  tabMine.title = "Listings from your own searches (My searches in the settings), with your filters";
  tabFb.title = "Facebook's own feed";
  const statusEl = mk("div", "mplens-picks-status");
  const againEl = mk("button", "mplens-picks-again", "Check again");
  againEl.type = "button";
  againEl.title = "Ask Facebook for your searches again";
  againEl.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!on || !run || !run.done || !core.isHome()) return;
    start(true);
    render();
  });
  bar.append(tabs, statusEl, againEl);
  const noteEl = mk("div", "mplens-picks-note");
  const gridEl = mk("div", "mplens-picks-grid");
  el.append(bar, noteEl, gridEl);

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
    for (const t of core.settings().mySearches || []) {
      const w = String(t || "").trim().replace(/\s+/g, " ");
      if (w && !out.some((x) => x.toLowerCase() === w.toLowerCase())) out.push(w);
    }
    return out;
  };

  // again: "Check again". What is drawn stays until the new answers' first
  // card is ready, so the page is never empty in between.
  function start(again = false) {
    const terms = searchWords();
    const now = Date.now();
    const mark = again && run ? run.mark : look ? (now - look.t < LOOK_KEEP_MS ? look.mark ?? null : look.t) : null;
    const r = run = { id: ++runSeq, terms, pool: null, queue: [], next: 0, cards: 0, leftOut: [], repeats: new Set(),
                      ready: false, done: false, at: now, answers: [], problem: null,
                      waitSince: 0, unchecked: 0, cleared: !again, mark, newDrawn: 0, sinceEl: null };
    if (!again) gridEl.replaceChildren();
    if (!terms.length) { r.problem = "no-words"; r.ready = r.done = true; clearOld(r); return; }
    if (!core.hasRecipe()) { r.problem = "no-recipe"; r.ready = r.done = true; clearOld(r); return; }
    look = { t: now, mark };
    try { chrome.storage.local.set({ picksLook: look }); } catch (e) {}
    r.pool = createPool({ terms, waitMs: POOL_WAIT_MS });
    setTimeout(() => step(r), POOL_WAIT_MS + 50);
    askAll(r);
  }

  async function askAll(r) {
    const one = async (term) => {
      const t0 = performance.now();
      const a = await core.ask({ query: term, sort: "suggested" });
      if (run !== r) return a;                    // left, switched off or asked again meanwhile: dropped
      r.answers.push({ term, ms: Math.round(performance.now() - t0), way: a.way, tried: a.tried, hasNext: !!a.hasNext });
      r.pool.add(term, { listings: a.listings, error: a.error });
      r.ready = true;
      step(r);
      return a;
    };
    let rest = r.terms;
    if (!core.way()) {
      // which way of getting the session's parameters works isn't known yet:
      // one search finds out (it may take several requests), and if none
      // does, the others aren't sent at all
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
    const st = r.pool.status();
    // Facebook answered every search, and none with a result or "nothing found"
    if (!st.some((s) => s.state === "ok" || s.state === "empty") &&
        r.answers.some((a) => (a.tried || []).some((t) => t.status != null))) core.refused();
    step(r);
  }

  /* ---------- drawing ---------- */
  // what's been answered and can be drawn joins the queue; the queue is
  // drawn in order up to the first listing still being checked
  function step(r) {
    if (run !== r) return;
    if (r.pool) for (const l of r.pool.take()) r.queue.push(l);
    advance(r);
    if (r.done && r.next >= r.queue.length) clearOld(r);     // nothing (more) to draw
    render();
  }
  function clearOld(r) {
    if (r.cleared) return;
    r.cleared = true;
    gridEl.replaceChildren();
  }
  const isNew = (r, l) => r.mark != null && l.t != null && l.t * 1000 > r.mark;
  function stamp(ms) {
    const d = new Date(ms), time = clock(ms);
    return d.toDateString() === new Date().toDateString() ? time
      : d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + ", " + time;
  }
  // where a card goes that wasn't drawn in its turn (Show in the hidden
  // list, Undo): before the first drawn listing older than it
  function insertByDate(card, l, r) {
    const cards = [...gridEl.querySelectorAll(".mplens-pick")];
    const older = l.t == null ? null : cards.find((c) => c.__l.t == null || c.__l.t < l.t);
    if (!older) {
      const w = gridEl.querySelector(".mplens-pick-wait");
      if (w) w.before(card); else gridEl.append(card);
    } else if (isNew(r, l) && older.previousElementSibling === r.sinceEl && r.sinceEl) r.sinceEl.before(card);
    else older.before(card);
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
    const i = r ? r.leftOut.findIndex((x) => x.l.id === id && x.card) : -1;
    if (i < 0) return;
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
        if (j.wait === "down") r.unchecked++;
        j = { state: "show" };
      } else r.waitSince = 0;
      const key = repeatKey(l);
      // a seller's repost under another ID: the first one drawn stays
      if (j.state === "show" && s.hideRepeats && key && r.repeats.has(key)) j = { state: "hide", reason: "repeat" };
      r.next++;
      if (j.state !== "show") { r.leftOut.push({ l, reason: j.reason }); continue; }
      if (key) r.repeats.add(key);
      clearOld(r);
      for (const w of gridEl.querySelectorAll(".mplens-pick-wait")) { onScreen.unobserve(w); w.remove(); }
      // the first listing from before the last look: a line above it
      if (isNew(r, l)) r.newDrawn++;
      else if (r.mark != null && r.newDrawn && !r.sinceEl) {
        r.sinceEl = mk("div", "mplens-picks-since", "\u2191 New since " + stamp(r.mark));
        gridEl.append(r.sinceEl);
      }
      const card = makeCard(l);
      card.__run = r.id;
      gridEl.append(card);
      r.cards++;
    }
  }

  const clock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).toLowerCase();
  function render() {
    const home = core.isHome();
    tabMine.setAttribute("aria-selected", String(on));
    tabFb.setAttribute("aria-selected", String(!on));
    const r = run, showing = home && on && !!r;
    root.classList.toggle("mplens-picks-on", home && on);
    // Facebook's grid goes once the first answer is in: the searches copy
    // the session's parameters from one of Facebook's own requests on the
    // page, so its page has to have got going first
    root.classList.toggle("mplens-picks-ready", showing && r.ready);
    core.pauseFeed(showing && r.ready);
    // the pill and the hidden list are about My picks while it shows
    const fresh = showing && r.mark != null ? [...gridEl.querySelectorAll(".mplens-pick")].filter((c) => isNew(r, c.__l)).length : 0;
    const pill = showing ? JSON.stringify({ fresh, hidden: r.leftOut.length }) : "";
    if (pill !== pillShown) {
      pillShown = pill;
      core.setHiddenSource(showing ? hiddenItems : null);
      core.setPillCounts(showing ? JSON.parse(pill) : null);
    }
    againEl.hidden = !showing;
    if (!showing) { statusEl.textContent = ""; return; }
    againEl.disabled = !r.done;

    const st = r.pool ? r.pool.status() : [];
    const waiting = !r.done || r.next < r.queue.length;
    const failed = st.filter((s) => s.state === "error").map((s) => `"${s.term}"`);
    let status;
    if (r.problem) status = "";
    else if (!r.ready) status = r.terms.length === 1 ? "Asking 1 search…" : `Asking ${r.terms.length} searches…`;
    else {
      status = `${r.cards} listing${r.cards === 1 ? "" : "s"}`;
      const out = st.filter((s) => s.state === "waiting").map((s) => `"${s.term}"`);
      status += out.length ? ` · still asking ${out.join(", ")}` : ` · checked ${clock(r.at)}`;
      if (failed.length) status += ` · ${failed.join(", ")} didn't answer`;
      if (r.unchecked) status = `The image filter isn't working: ${r.unchecked === r.cards ? "these" : r.unchecked} listings weren't checked · ` + status;
    }
    statusEl.textContent = status;
    statusEl.title = status;

    // nothing to show: say why, with Facebook's own searches to fall back on
    let note = "", links = [];
    if (r.problem === "no-words") note = "Add search words under My searches in the settings.";
    else if (r.problem === "no-recipe") {
      note = "My picks needs to see one Facebook search first: open one of these, scroll once, then come back.";
      links = r.terms;
    } else if (!waiting && !r.cards) {
      const err = st.find((s) => s.error);
      if (r.leftOut.length) note = `None of the ${r.leftOut.length} listings found passed your filters.`;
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

  /* ---------- where it sits: just before Facebook's grid ---------- */
  function commonParent(a, b) {
    let n = a;
    while (n && !n.contains(b)) n = n.parentElement;
    return n;
  }
  function place() {
    const rows = [...document.querySelectorAll(".mplens-row")];
    if (!rows.length) return el.isConnected;
    let top = rows[0];
    for (const r of rows) top = commonParent(top, r) || top;
    // never something that holds more than the listings
    const wide = top === document.body || top === root || top.contains(el) ||
                 !!top.querySelector('[role="navigation"], [role="banner"], [role="search"], input');
    let before = top;
    if (wide) {
      before = rows[0];
      while (before.parentElement && before.parentElement !== top) before = before.parentElement;
    }
    const mark = wide ? null : top;
    if (feedRoot !== mark) {
      if (feedRoot) feedRoot.classList.remove("mplens-fb-feed");
      feedRoot = mark;
      if (mark) mark.classList.add("mplens-fb-feed");
    }
    if (el.nextElementSibling !== before || !el.isConnected) {
      // a card as wide as Facebook's, measured while its grid is still drawn
      const cell = rows[0].firstElementChild;
      const w = cell ? Math.round(cell.getBoundingClientRect().width) : 0;
      if (w >= 120) gridEl.style.setProperty("--mplens-pick-w", Math.min(w, 400) - 8 + "px");
      else if (!gridEl.style.getPropertyValue("--mplens-pick-w")) gridEl.style.setProperty("--mplens-pick-w", CARD_W + "px");
      before.before(el);
    }
    return true;
  }
  function detach() {
    if (pillShown) { pillShown = ""; core.setHiddenSource(null); core.setPillCounts(null); }
    if (el.isConnected) el.remove();
    if (feedRoot) { feedRoot.classList.remove("mplens-fb-feed"); feedRoot = null; }
    root.classList.remove("mplens-picks-on", "mplens-picks-ready");
    core.pauseFeed(false);
  }

  /* ---------- on / off ---------- */
  function sync() {
    if (!loaded) return;
    if (!core.isHome()) { detach(); return; }
    // asked only with the tab in front (page-hooks.js sends nothing otherwise)
    if (on && !run && !document.hidden) start();
    place();
    render();
  }
  function choose(v) {
    if (on === v) return;
    on = v;
    try { chrome.storage.local.set({ picksOn: v }); } catch (e) {}
    sync();
  }

  core.onPage(sync);
  core.onSettings(sync);
  core.onFeed(() => { if (loaded && core.isHome()) { place(); if (!el.isConnected) return; render(); } });
  core.onRecheck(() => { if (run) step(run); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  chrome.storage.local.get(["picksOn", "picksLook"]).then((o) => {
    on = !!o.picksOn;
    if (o.picksLook && typeof o.picksLook.t === "number") look = o.picksLook;
    loaded = true;
    sync();
  }, () => { loaded = true; });
})();
