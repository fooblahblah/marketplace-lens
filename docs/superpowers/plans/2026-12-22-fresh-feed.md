# Fresh feed Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Marketplace home page, a "Fresh" view that runs a few newest-first searches itself, merges them newest first, applies every existing filter, and draws its own grid.

**Architecture:** `page-hooks.js` (page's world) learns the shape of Facebook's search request on search pages and sends searches on request; two pure modules hold the logic that needs no browser (`fresh-request.js`: build requests, read answers; `fresh-merge.js`: merge, padding, what is safe to draw). `content.js` exposes its rules through a small object (`MPLENS_CORE`); a new `fresh.js` owns the view. **Phase 1 (Tasks 0-2) is a go / no-go test build; Phase 2 (Tasks 3-8) is built only after the owner's debug report shows that asking from the home page works.**

**Tech Stack:** Chrome MV3 extension, plain JS, no build step. Tests: plain `node` for the pure modules; headless Chromium over CDP (`test/cdp.mjs`) with the HTTPS mock of Facebook (`test/mock-server.mjs`) for the rest.

**Spec:** `docs/superpowers/specs/2026-12-22-fresh-feed-design.md`

## Global Constraints

- Work only in the worktree `~/workspace/marketplace-lens-fresh` (branch `feature/fresh-feed`). Never switch branches or edit code in `~/workspace/marketplace-lens`: Chrome runs that folder. It is updated only in Tasks 2 and 8, by a fast-forward merge of tested commits, after asking the owner.
- Commit per task in the worktree; do not push. The repo is public: no LAN addresses, usernames or tokens. End commit messages with the two attribution lines from the session.
- Session tokens (every request-body parameter outside `RECIPE_KEYS`, and all request headers) stay in `page-hooks.js` memory: never in an event, `chrome.storage`, the debug report or a log.
- The extension asks Facebook only when the owner opens Fresh or clicks "Check again" (Phase 1: one test per home-page load, debug mode only, at most ten requests). Never on a timer, in a hidden tab, or from `background.js`.
- Text from Facebook (titles, places, prices, seller names) is drawn with `textContent` only; a photo is drawn only if its address is `https://` on a `fbcdn.net` host.
- Fresh exists only on the home page: `location.pathname` matches `/^\/marketplace\/?$/` and the address has no `query` parameter.
- Fresh's nodes live under one element with id `mplens-fresh` (ids starting `mplens-` are already skipped by `isOurs`); a card is **not** an `<a href="…/marketplace/item/…">` (the card pipeline would adopt it): it is a `div[role=link]` that opens `/marketplace/item/<id>/` with `window.open(…, "_blank", "noopener")`.
- Values from the spec: search depth 6 pages; padding = a listing 3600 s or more newer than the one before it in the same search; photo wait 10 s; "last look" kept for visits within 10 minutes; default searches `dirt bike`, `mountain bike`; day list = `recency` days (7 when "any time"), today first.
- Run browser tests as `MPLENS_CHROME=/usr/bin/chromium node test/<name>.test.mjs`. Scratch trees go under `~/.cache/claude-scratch/fresh-<purpose>/`, removed with `claude-clean`; `rm` is not available.

## Review Focus

Inputs the spec implies that are most likely to bite; each has a test in the task named.
1. A listing with no photo, no price or no place: the card is still drawn (blank photo box, no price line) and the rules treat it as Facebook's cards without them are treated (Task 4).
2. Facebook answers a later page with status 200 and an error document, or a login page: that search stops as "error", what is drawn stays, the other search continues (Tasks 3, 4).
3. Leaving the home page for a search or a category without a reload, and coming back: nothing of Fresh shows elsewhere, late answers are dropped, and Fresh comes back with what it had, without asking again (Task 4).
4. The extension switched off (pill toggle) or "Fresh searches" emptied while Fresh is on: Facebook's grid returns untouched; with no search words Fresh says so and sends nothing (Tasks 4, 7).
5. A title containing markup (`<img src=x onerror=…>`) or a photo address on another host: shown as text; no photo requested (Task 4).

---

## Phase 1: go / no-go

### Task 0: Worktree and documents

**Files:** Create (commit): `docs/superpowers/specs/2026-12-22-fresh-feed-design.md`, `docs/superpowers/plans/2026-12-22-fresh-feed.md`, `lab/interest-search-probe.js`, `lab/interest-search-depth-probe.js`, `lab/fresh-home-probe.js` (all exist untracked in `~/workspace/marketplace-lens`).

- [ ] **Step 1:** In `~/workspace/marketplace-lens` (branch `feature/in-browser-engine`), `git add` exactly those five files and commit "Fresh feed: design, plan and probes". Documents and lab scripts only: nothing Chrome runs changes. Leave `lab/search-dates-probe.js` untracked.
- [ ] **Step 2:** `git worktree add ~/workspace/marketplace-lens-fresh -b feature/fresh-feed feature/in-browser-engine`.
- [ ] **Step 3:** In the worktree run `MPLENS_CHROME=/usr/bin/chromium node test/dates.test.mjs`. Expected: every line `PASS`, exit 0.

### Task 1: `fresh-request.js`: build a search, read an answer

**Files:**
- Create: `fresh-request.js`, `test/fresh-request.test.mjs`

**Interfaces:**
- Produces: a classic script (no imports) that sets `globalThis.__mplensFreshRequest` to an object with:
  - `SEARCH_QUERY = "CometMarketplaceSearchContentPaginationQuery"`, `NEWEST = "CREATION_TIME_DESCEND"`, `RECIPE_KEYS = ["doc_id", "variables", "fb_api_req_friendly_name", "fb_api_caller_class", "server_timestamps"]`
  - `recipeFrom(bodyText: string, url: string): Recipe | null`. `Recipe = { url, doc_id, variables, fb_api_req_friendly_name, fb_api_caller_class, server_timestamps }` (all strings, `variables` as sent). `null` unless the body's friendly name is `SEARCH_QUERY`, it has a `doc_id`, and `variables` parses with a string `params.bqf.query`.
  - `dayList(days: number, nowMs: number): string`: `days + 1` day numbers (`Math.floor(nowMs / 86400000)` and the days before it) joined with `;`, today first.
  - `searchBody(recipe: Recipe, session: Record<string, string>, ask: { query: string, cursor: string | null, days: number, nowMs: number }): string`: a form-encoded body: `session`, then the recipe's keys over it, with `variables` changed as below.
  - `sessionFromPage(req: (name: string) => any, dpr: number): { A: Record<string, string>, A2: Record<string, string> } | null`: `A` = `fb_dtsg`, `lsd`, `av`, `__user`, `__rev`, `__a: "1"` from Facebook's modules `DTSGInitialData.token`, `LSD.token`, `CurrentUserInitialData.USER_ID`, `SiteData.client_revision`; `A2` = `A` plus `__comet_req: "15"`, `dpr`, `jazoest` (`"2"` + the sum of `fb_dtsg`'s character codes) and, when `SiteData` has them, `__spin_r`, `__spin_b`, `__spin_t`, `__hsi` (`hsi`), `__hs` (`haste_session`). `null` when `req` throws or there is no `fb_dtsg`.
  - `sessionFromBody(bodyText: string): Record<string, string>`: every parameter of one of Facebook's own request bodies except `RECIPE_KEYS`.
  - `readAnswer(text: string): { listings: Listing[], endCursor: string | null, hasNext: boolean, errors: string[] }`.
  - `Listing = { id: string, title: string, t: number | null, price: number | null, priceText: string, place: string, photo: string, sold: boolean, pending: boolean, delivery: string[], category: string, seller: string }`.
- `variables` changes in `searchBody`: `cursor = ask.cursor`; `params.bqf.query = ask.query`; in `params.browse_request_params`: `commerce_search_sort_by = NEWEST` (added when absent), `commerce_search_and_rp_ctime_days = dayList(ask.days, ask.nowMs)`, `filter_price_lower_bound = 0`, `filter_price_upper_bound = 214748364700`, `commerce_search_and_rp_category_id = []`, `commerce_search_and_rp_condition = null`, `commerce_search_and_rp_available = true`. Everything else (location, radius, pickup and shipping flags, `custom_request_params`) stays as captured.
- `readAnswer`: one JSON document per line, an optional `for (;;);` prefix; lines that don't parse are skipped. A listing is any object with a digit-only string `id` and a string `marketplace_listing_title`; copies of one id are merged (a later copy fills fields the first lacks), order of first appearance kept. Fields: `t` = `creation_time`; `price` = `Number(listing_price.amount)` or `null`; `priceText` = `listing_price.formatted_amount`; `place` = `"<city>, <state>"` from `location.reverse_geocode` (`""` when either is missing); `photo` = `primary_listing_photo.image.uri`; `sold`/`pending` = `is_sold`/`is_pending`; `delivery` = `delivery_types`; `category` = `marketplace_listing_category_id`; `seller` = `marketplace_listing_seller.name`. `endCursor`/`hasNext` = the last `page_info` found. `errors` = each document's `errorSummary`, `errors[0].message` or `error`, cut to 120 characters.

- [ ] **Step 1: Write `test/fresh-request.test.mjs`** (plain node: `await import("../fresh-request.js")`, then `globalThis.__mplensFreshRequest`; the same `check(cond, msg)` / exit-code pattern as the other tests). Assertions:
  - `recipeFrom` on a body with tokens (`fb_dtsg=SECRET`, `lsd=L`, `av=1`) and the five recipe keys returns exactly those five keys plus `url`; `JSON.stringify(recipe)` doesn't contain `SECRET`. `null` for friendly name `MarketplaceCometBrowseFeedLightPaginationQuery`, for a missing `doc_id`, and for unparsable `variables`.
  - `dayList(7, Date.UTC(2026, 11, 22, 17))` is `"20809;20808;20807;20806;20805;20804;20803;20802"`; `dayList(1, …)` is `"20809;20808"`.
  - `searchBody` with a recipe captured on a "Suggested" search with a price cap (`filter_price_upper_bound: 50000`, `commerce_search_and_rp_category_id: ["123"]`, no sort key, `filter_radius_km: 402`, `filter_location_latitude: 40`): the result's `variables` has `query` = the asked one, `cursor: null`, the sort, the day list, the plain price bounds, `[]` category, radius 402 and latitude 40 unchanged; `fb_dtsg` comes from `session`; `doc_id` from the recipe even when `session` has another.
  - `sessionFromPage` with a fake `req`: `A` has the six names; `A2.jazoest` for `fb_dtsg = "ab"` is `"2195"`; `null` when `req` throws.
  - `sessionFromBody` drops the five recipe keys and keeps `fb_dtsg`, `__spin_r`.
  - `readAnswer` on two lines (a `for (;;);`-prefixed page of 3 listings at `data.marketplace_search.feed_units.edges[].node.listing` with `page_info { end_cursor: "c1", has_next_page: true }`, then a partial copy of one id): 3 listings in order with every field above; a listing without `listing_price`, `location` and photo gives `price: null`, `place: ""`, `photo: ""`; `endCursor "c1"`, `hasNext true`. On `{"error":1357004,"errorSummary":"Sorry, something went wrong"}`: no listings, `errors[0]` = that summary. On `<!DOCTYPE html>…`: no listings, no throw.
- [ ] **Step 2:** `node test/fresh-request.test.mjs`. Expected: fails (module not found).
- [ ] **Step 3: Implement `fresh-request.js`** per Interfaces. No DOM, `chrome` or `window` use; `URLSearchParams` and `JSON` only.
- [ ] **Step 4:** `node test/fresh-request.test.mjs`. Expected: all `PASS`, exit 0.
- [ ] **Step 5:** Commit "Fresh: build a search request and read its answer".

### Task 2: Learn the recipe, ask once from the home page, report it

**Files:**
- Modify: `manifest.json` (MAIN-world script list: `["fresh-request.js", "page-hooks.js"]`), `page-hooks.js` (network wrappers near lines 148-180; new section at the end), `content.js` (`DEFAULTS`; storage load in `loadState`; `debugReport` answer near line 2292; `init`)
- Create: `test/fresh-fixtures.mjs`, `test/pages/fresh-search.html`, `test/pages/fresh-home.html`, `test/fresh-ask.test.mjs`
- Modify: `test/mock-server.mjs`

**Interfaces:**
- Consumes: `__mplensFreshRequest` (Task 1). `page-hooks.js` takes it into a local constant and deletes the global.
- Produces (document `CustomEvent`s, `detail` always JSON text):
  - `mplens-fresh-recipe` (page → extension): a `Recipe`. Sent when one of Facebook's own `SEARCH_QUERY` requests finishes and its answer text contains `"marketplace_listing_title"`.
  - `mplens-fresh-ask` (extension → page): `{ reqId: string, recipe: Recipe, query: string, cursor: string | null, days: number, way: "A" | "A2" | "B" | "C" | null }`.
  - `mplens-fresh-answer` (page → extension): `{ reqId, way: string | null, tried: [{ way, status, ms, listings: number, error: string | null }], listings: Listing[], endCursor, hasNext, error: string | null }`.
  - Ways: A / A2 = `sessionFromPage(window.require, devicePixelRatio)`; B = `sessionFromBody` of the latest GraphQL request Facebook made on this page, sent with that request's headers (`X-FB-Friendly-Name` set to the recipe's); C = as B with only `Content-Type`. `way: null` tries B, A2, A, C in that order until one returns at least one listing (B first: the closest to a request of Facebook's own); B waits up to 5 s for a request of Facebook's if none has been seen, C uses one only if there is one. A given `way` is tried alone. Before each way, and after B's wait, nothing is sent if the tab is hidden or the page has left the address the ask began on (`error: "left the page"`). An ask may also carry `sort: "suggested"` and `price: [low, high]` (cents) for the debug-mode test. Requests are `fetch(recipe.url, { method: "POST", credentials: "include" })` through the **native** fetch saved before the wrappers, so they don't count as Facebook's.
  - `page-hooks.js` keeps the latest GraphQL request (body text, headers) in memory whether or not debug is on; this adds a `setRequestHeader` wrapper next to the `open`/`send` ones.
  - `content.js`: `DEFAULTS.freshSearches = ["dirt bike", "mountain bike"]`; storage.local `freshRecipe = { ...Recipe, at: <ms> }`, written on every `mplens-fresh-recipe`; storage.local `freshWay` = the way that last worked. Function `askFresh({ query, cursor }): Promise<answer>` (sends the event with a fresh `reqId`, `days = settings.recency || 7`, `way = freshWay || null`; resolves on the matching answer or after 90 s with `error: "no answer"`; stores `freshWay` when the answer has listings; on a plain first page (`cursor === null`, no `sort` or `price`) that Facebook answered with no listings (some `tried` entry has a status) removes `freshRecipe` and `freshWay`).
  - Debug report: `fresh: { recipe: null | { ageMinutes, query: <friendly name> }, way, test: null | { query, tried, listings, newestFirst: "<n>/<m>", ages: [first, last] in hours } }`. In debug mode, on the home page, once per page load and only when a recipe is stored, `content.js` calls `askFresh({ query: settings.freshSearches[0], cursor: null })` 2 s after the page has loaded (or after arriving there without a reload) and keeps the result for `test`; when it didn't run, `test` is `{ notRun: "<why>" }`. If it answered, `test.reach` gets three measurements of how far back searches reach (at most nine more requests; see the spec): `{ what, query, pages: [{ ms, listings }], kept, stopped, newestFirst, ages, prices, titles }`. (Task 4 removes this automatic ask and the measurements.)
- Mock (`test/mock-server.mjs` + `test/fresh-fixtures.mjs`): a POST to `/api/graphql` whose friendly name is `SEARCH_QUERY` and that has no `mock_response` is answered by `searchAnswer(params)` from the fixtures; every such request is pushed to `server.searches` (`{ query, cursor, sort, days, priceMax, category, hasToken }`). `searchAnswer`: `{"error":1357004,"errorSummary":"Sorry, something went wrong"}` unless `fb_dtsg === "TESTTOKEN"` and `doc_id === "777"`. Otherwise 24 listings a page from `FIXTURES[query]` (cursor `null` → first page, `"p<n>"` → page n), each fixture a list of `{ id, title, ageS, price, place, photo, sold, pending, delivery }`, turned into Facebook-shaped listings at `data.marketplace_search.feed_units.edges[].node.listing`, `creation_time = now - ageS`. After a term's real listings the pages continue with padding (ids `99xxxx`, titles `"Plumber <n>"`, ages 60-600 s). A term `"slow bike"` answers after 1500 ms; `"broken bike"` answers page 2 with the error document; `"nothing"` has no real listings.
  - `FIXTURES["dirt bike"]`: 30 listings, ages 600 s to 17 h, strictly older each; ids `1001`-`1030`. `FIXTURES["mountain bike"]`: 30 listings, ids `2001`-`2030`, ages interleaved with the first list, except that its fifth listing is id `1005` again (the same listing in both searches). Later tasks add fixtures to this file.
- `test/pages/fresh-search.html` (served at `/marketplace/category/fresh-search?query=dirt+bike`): makes one `SEARCH_QUERY` XHR as Facebook does (body with `fb_dtsg=TESTTOKEN`, `lsd`, `__user`, `doc_id=777`, the five recipe keys, variables with `cursor: "abc"`, a price cap and no sort key), 300 ms after load.
- `test/pages/fresh-home.html` (served at `/marketplace?page=fresh-home`): a feed of 2 rows like `test/pages/dates.html`; defines `window.require` returning the four modules (token `TESTTOKEN`) unless the address has `noRequire`; makes a `MarketplaceCometBrowseFeedLightPaginationQuery` XHR (body with `fb_dtsg=TESTTOKEN`) 1 s after load, with `mock_response` holding 3 more listings.

- [ ] **Step 1: Write `test/fresh-ask.test.mjs`** (reads the debug report as `test/idle.test.mjs` does, or with `chrome.tabs.sendMessage(tabId, { type: "debugReport" })` from the popup page). Assertions:
  - After `fresh-search`: storage.local `freshRecipe` has exactly the five recipe keys, `url` and `at`; its JSON has no `TESTTOKEN`.
  - Debug off, `fresh-home` for 4 s: `server.searches` holds nothing sent from it.
  - Debug on, `fresh-home`: within 5 s exactly one search was sent, with `query "dirt bike"`, `cursor null`, sort `CREATION_TIME_DESCEND`, the plain price bound and an empty category (the search page's price cap is gone), `hasToken true`; the debug report's `fresh.test` has `tried[0]` = way `A`, status 200, 24 listings, `newestFirst "23/23"`; `fresh.way` is `"A"`; the report's JSON has no `TESTTOKEN`.
  - Debug on, `fresh-home&noRequire=1`: `tried` shows A and A2 with an error and no listings, then B with 24; `freshWay` is `"B"`.
  - With `freshRecipe.doc_id` overwritten to `"000"`: `tried` has four entries, none with listings; afterwards `freshRecipe` and `freshWay` are gone.
- [ ] **Step 2:** Run it. Expected: fails at the first assertion (no `freshRecipe`).
- [ ] **Step 3:** Add the fixtures, the mock-server branch and the two pages.
- [ ] **Step 4:** Implement the `page-hooks.js` part (recipe capture, latest-request memory, `mplens-fresh-ask` handler).
- [ ] **Step 5:** Implement the `content.js` part (`freshSearches` default, `freshRecipe` storage, `askFresh`, the debug-mode ask, the report's `fresh` section).
- [ ] **Step 6:** Run `test/fresh-ask.test.mjs` and `test/fresh-request.test.mjs`. Expected: all `PASS`.
- [ ] **Step 7:** Run the 18 page tests (`holes partial-row load-marker lookahead load-cycles idle pending-holes layout-heal repeats recency dates settings-scroll sort onoff settings-sync launcher-drag widget-away marketplace-address`). Expected: each exits 0.
- [ ] **Step 8:** Commit "Fresh: learn Facebook's search request; test asking from the home page (debug mode)".
- [ ] **Step 9: Owner gate.** Ask the owner (AskUserQuestion) whether to install. On yes: `git -C ~/workspace/marketplace-lens merge --ff-only feature/fresh-feed`, then tell them: click ↻ on the extension; with Debug mode on, search for anything from the search box and scroll once; open Today's picks, wait ten seconds, Copy debug report, paste it. **Stop here until that report arrives.** Read `fresh` in it:

| `fresh` says | Then |
|---|---|
| `recipe: null` | The capture didn't see Facebook's request: fix Task 2 from the report's `feed.net` names, re-install. |
| a way with listings and `newestFirst` near full | Go: Phase 2. Note the way. |
| only B or C works | Go, with Task 4's "donor first" step. |
| nothing works | Stop. Tell the owner; approach B of the spec (one-click searches) needs its own plan. |

---

## Phase 2: the feed (only after "go")

### Task 3: `fresh-merge.js`: merge, padding, what is safe to draw

**Files:**
- Create: `fresh-merge.js`, `test/fresh-merge.test.mjs`

**Interfaces:**
- Produces: a classic script setting `globalThis.MPLENS_FRESH_MERGE = { createMerge, PADDING_JUMP_S: 3600 }`.
- `createMerge({ terms: string[], maxPages = 6, recencyDays = 0, nowMs }): Merge`
  - `Merge.addPage(term, { listings, endCursor, hasNext, error }): { more: boolean, cursor: string | null }`: takes one answered page; `more` says whether to ask this term's next page (with `cursor`).
  - `Merge.take(): Listing[]`: the listings now safe to draw, newest first, each returned once, each with `terms: string[]` (the searches it came from).
  - `Merge.status(): [{ term, pages, kept, stopped: null | "padding" | "age" | "pages" | "end" | "error" }]`, `Merge.done(): boolean`.
- Rules: within a term, a listing whose `t` is `PADDING_JUMP_S` or more above the previous kept listing's `t` stops the term as `"padding"`; it and everything after it are dropped. A listing older than `recencyDays` (when set) stops the term as `"age"`. A page with `error` or no listings stops it as `"error"` / `"end"`; `hasNext` false as `"end"`; the `maxPages`-th page as `"pages"`. A listing without `t` is kept at the previous one's time. One entry per `id`: the first seen stays, later ones only add their term.
- Safe to draw: a term still loading has "reached" the `t` of its last kept listing (`Infinity` before its first page). `take()` returns pooled listings with `t >=` the highest "reached" among terms still loading; once every term has stopped, all of them. A listing that arrives newer than something already taken is returned on a later `take()` (the view appends it; drawn cards never move).

- [ ] **Step 1: Write `test/fresh-merge.test.mjs`** (plain node). Assertions:
  - Two terms, one page each, both `hasNext: false`: `take()` is every listing newest first, a shared id once with both terms.
  - Term A's first page (ages 1-10 h) arrives; term B hasn't answered: `take()` is empty. B's first page (ages 2-5 h, `hasNext` true) arrives: `take()` returns only listings 5 h old or newer. B stops: the rest come out.
  - Padding: a page whose 10th listing is 2 h newer than the 9th keeps 9, `stopped "padding"`, `more false`. A 20-minute inversion keeps both.
  - `recencyDays: 1`: a 30 h listing stops the term as `"age"`; it isn't returned.
  - Six pages with `hasNext` true: the sixth returns `more false`, `stopped "pages"`.
  - `error` on page 2: `stopped "error"`, page 1's listings still returned; the other term is unaffected.
  - A listing without `t` doesn't throw and keeps its place.
- [ ] **Step 2:** Run it. Expected: fails (module not found).
- [ ] **Step 3:** Implement `fresh-merge.js`.
- [ ] **Step 4:** Run it. Expected: all `PASS`.
- [ ] **Step 5:** Commit "Fresh: merge searches newest first, stop at Facebook's padding".

### Task 4: The Fresh view: switch, grid, cards, rules without photos

**Files:**
- Create: `fresh.js`, `test/fresh.test.mjs`
- Modify: `manifest.json` (isolated-world list: `["image-categories.js", "fresh-merge.js", "content.js", "fresh.js"]`), `content.js` (core object at the end of the IIFE; `moveLoadMarker`; `onMutations` page-change branch; `REASONS`; remove Task 2's automatic debug ask), `content.css`, `test/fresh-fixtures.mjs`

**Interfaces:**
- Consumes: `askFresh` (Task 2), `MPLENS_FRESH_MERGE` (Task 3).
- Produces `globalThis.MPLENS_CORE` (set by `content.js`, read by `fresh.js`):
  - `settings(): object` (the live settings), `onSettings(fn)`, `onPage(fn)` (called after `init` and on every address change), `isHome(): boolean` (the Global Constraints test, and `settings.enabled`).
  - `ask({ query, cursor }): Promise<answer>` (= `askFresh`), `hasRecipe(): boolean`.
  - `judge(l: Listing): { state: "show" | "hide" | "pending", reason?: string, filterDown?: boolean }`: the card pipeline's decision from data. Order: `allowed[id]` → show; `dismissed[id]` → hide `"dismissed"`; `l.sold` → hide `"sold"`; then `evaluate(d, id)` with `listedAt.set(id, l.t)` first and `d = { price, priceText, location: l.place || null, title, sponsored: false, shipped, text }`, where `shipped` = `l.delivery` non-empty and without `"IN_PERSON"`, and `text` = price text, title and place joined with `" · "`, lower-cased; a hide that is `cacheable` is remembered as today. Remembered rejections (`rejected`) are **not** consulted: the rules run again from the data, which costs nothing and gives the hidden list the real reason. With `settings.localPickupOnly`, a `shipped` listing is hidden as `"shipped"` even when `hideShipped` is off. Photos: Task 5.
  - `onRecheck(fn(ids: string[] | null))`: called when a place lookup or photo answer changes what `judge` would say for those ids (`null`: everything).
  - `reasonLabel(reason)`, `ageLabel(t)`, `pauseFeed(on: boolean)` (while on, `moveLoadMarker` never draws the marker closer: `ahead` is false).
  - `REASONS.sold = "sold"`.
- `fresh.js` owns: storage.local `freshOn` (boolean, the switch's last choice; absent = Today's picks); element `#mplens-fresh` (bar + grid) inserted before Facebook's feed root; root class `mplens-fresh-on`. Feed root = the lowest common ancestor of every `.mplens-row` and every `[data-mplens-sentinel]` on the page, marked with class `mplens-fb-feed`; CSS hides it with `display: none !important` under `html.mplens-fresh-on`, and until it's found, keeps every Facebook card transparent.
- Bar: two buttons `Fresh` / `Today's picks` (`role="tab"`, `aria-selected`), shown on the home page whether Fresh is on or not; a status text (`Checking 2 searches…`, `34 listings · checked 10:42 am`); `Check again` (Task 6 wires it).
- Flow on opening Fresh (switch click, or page load with `freshOn`): `terms` = `freshSearches` trimmed, blanks and repeats dropped. No terms → message "Add search words under Fresh searches in the settings", nothing sent. No recipe → message + link (below). Else one `createMerge`, `ask` each term's first page at once, then each term's next page while `addPage` says `more`; after every page `take()` → the draw queue. Answers for a run that is no longer current (left the page, switched off, checked again) are dropped.
- Draw queue: taken listings in order; a pointer moves past each listing whose `judge` state is final: `show` → append a card; `hide` → `leftOut.push({ l, reason })`; it stops at the first `pending` and continues on `onRecheck`. With `settings.hideRepeats`, a listing whose title (4+ characters, lower-cased, spaces collapsed), price and place equal an earlier one's in this run is left out as `"repeat"`. While the run isn't done or the pointer is waiting, one row of placeholder tiles follows the last card (shimmer only while on screen).
- Card (`div.mplens-fresh-card[role=link][tabindex=0][data-id]`): photo box (an `<img loading="lazy">` only for an `https://…fbcdn.net/` address), the age label (`ageLabel(l.t)`, top right, when `settings.showDates`), price text, title, place, a `Pending` tag when `l.pending`. Click, Enter and middle-click open `/marketplace/item/<id>/` in a new tab. Grid: `display: grid; grid-template-columns: repeat(auto-fill, minmax(<w>px, 1fr)); gap: 8px`, `<w>` = the width of the first Facebook card cell measured before the feed is hidden, else 242.
- Failure (no recipe; an answer with no listings on a term's first page, from every term; `error: "no answer"`): the grid shows what went wrong in one line and, per term, a link `Search "<term>" newest first` to `/marketplace/search?query=<term>&sortBy=creation_time_descend` (a real `<a>`, same tab). With no recipe the line reads "Fresh needs to see one Facebook search first: open one of these, scroll once, then come back."
- Leaving home (address change): `#mplens-fresh` is detached and `mplens-fresh-on` removed; coming back re-attaches the same grid without asking again. `settings.enabled` false: the same as leaving.
- "Donor first" (only if the Task 2 report showed way B or C): the feed root is hidden only once `ask` has answered for the first time; until then Facebook's grid stays as it is, under the bar.
- Fixtures added: `"odd bike"` (a listing with no photo, price or place; one titled `<img src=x onerror="window.pwned=1">`; one whose photo is on `https://example.com/x.jpg`; one sold; one pending; one with `delivery: ["SHIPPING_ONSITE"]`; two with the same title, price and place under different ids); `"far bike"` (places Denver, CO and Salt Lake City, UT; prices 50 and 5000; a title with "parts").

- [ ] **Step 1: Write `test/fresh.test.mjs`.** Set the recipe first by visiting `fresh-search`. Helpers read `#mplens-fresh .mplens-fresh-card` ids in order. Assertions:
  - `fresh-home` first time: the bar is there, `Today's picks` selected, Facebook's cards visible, no search sent.
  - Click `Fresh`: within 5 s the cards are the union of both fixtures minus padding, newest first, id `1005` once; no id `99xxxx`; `server.searches` shows both terms' pages 1 and 2 and no third page; Facebook's feed root has `display: none`; no new `BrowseFeed` request in the next 3 s.
  - Reload: Fresh is on without a click. Click `Today's picks`, reload: off, Facebook's cards shown.
  - `freshSearches: ["dirt bike", "slow bike"]`: record every card's position whenever a card is added (a MutationObserver in the page); at the end no recorded card ever changed position or disappeared, and the order is newest first except cards appended later.
  - `freshSearches: ["odd bike"]`: the no-photo listing has a card with a title and no `<img>`; `window.pwned` is undefined and the markup title is visible as text; no request went to `example.com` (no `<img>` for it); the sold one has no card; the pending one has the tag; the shipped one has no card while `hideShipped` is on; one of the two look-alikes has a card.
  - `freshSearches: ["far bike"]` with `priceMax: 1000`, `keywordsExclude: ["parts"]`, `locationBlock: ["salt lake"]`: only the listings passing all three have cards. With `recency: 1` and a 30 h fixture listing: no card, and the request's day list had 2 numbers.
  - `freshSearches: ["dirt bike", "broken bike"]`: dirt bike cards are drawn; the status names the search that failed; the page isn't blank.
  - `freshSearches: []`: the "Add search words" message; `server.searches` unchanged.
  - Recipe removed from storage: the "needs to see one Facebook search" line and a link per term; nothing sent. `freshSearches: ["nothing"]`: the failure line and links; afterwards `freshRecipe` is gone.
  - A card click opens a new target whose address ends `/marketplace/item/<id>/` (CDP `Target.getTargets`); the page's own address is unchanged.
  - With Fresh on, `history.pushState` to `/marketplace/category/dates` + a DOM change: `#mplens-fresh` is not in the document; back to `/marketplace?page=fresh-home`: the same cards, and `server.searches` did not grow.
  - Pill toggle off (`chrome.storage.sync.set({ enabled: false })`): `#mplens-fresh` gone, Facebook's cards visible; on again: Fresh back.
- [ ] **Step 2:** Run it. Expected: fails at "the bar is there".
- [ ] **Step 3:** Add the fixtures. Implement `MPLENS_CORE` in `content.js` (reusing `evaluate`, `listedAt`, `rememberRejection`, `reasonLabel`, `ageLabel` as they are) and `pauseFeed`; remove Task 2's automatic debug ask and its `test` field.
- [ ] **Step 4:** Implement `fresh.js` and the CSS.
- [ ] **Step 5:** Run `test/fresh.test.mjs`, `test/fresh-ask.test.mjs` (drop its automatic-ask assertions; keep the recipe and way ones, driven through the Fresh switch), and the 18 page tests. Expected: all pass.
- [ ] **Step 6:** Commit "Fresh: merged newest-first feed on the home page".

### Task 5: Photo and title checks before a card is drawn

**Files:**
- Modify: `content.js` (`imageCheck` near line 793, `reprocessIds` near 1048, `MPLENS_CORE.judge`), `fresh.js`, `test/fresh.test.mjs`
- Create: `test/fresh-engine.test.mjs`

**Interfaces:**
- `content.js`: split `imageCheck(anchor, id, d)` into the anchor part and `imageCheckUrl(id, url: string | null | undefined, title): verdict` (everything after the address is known); `imageCheck` calls it with `thumbnailUrl(anchor)`. Behaviour for Facebook's cards unchanged.
- `judge(l)` after the rules pass: with `settings.imageFilter`, `imageCheckUrl(id, l.photo || undefined, l.title)`; `PENDING` → `{ state: "pending", filterDown: <the filter has a problem or is loading> }`. When the pipeline would show a card only because the filter is down (`imgDownUntil`, verdict state `"error"`), `judge` returns `{ state: "pending", filterDown: true }` instead. A title still to be read (`titlePending`) is `pending`.
- `reprocessIds(ids)` also calls the `onRecheck` listeners with `ids`; a learned-categories change, a rescore after a dismissal and a settings change call them with `null`.
- `fresh.js`: `PHOTO_WAIT_MS = 10000`. When the queue's head has been `pending` with `filterDown` for that long, every `filterDown` pending is drawn as shown, and the bar says "The image filter isn't working: these listings weren't checked." A card once drawn is never removed or re-judged by an `onRecheck`; only the queue's undrawn part is.

- [ ] **Step 1: Add to `test/fresh.test.mjs`:** with `imageFilter: true` and no model (the mock has no `vendor/` model files: the filter reports a problem): for 8 s after opening Fresh there is no card; by 13 s the cards are there and the bar holds "weren't checked". With `imageFilter: false`: cards within 5 s, no notice.
- [ ] **Step 2: Write `test/fresh-engine.test.mjs`** (needs `vendor/`, `lab/photos/` from `lab/fetch-photos.py`, and the WebGPU flags or `MPLENS_ENGINE_DEVICE=wasm`, as `test/engine.test.mjs`; start the mock with `photosDir`). Fixture `"photo bike"`: six listings whose photos are `https://scontent.xx.fbcdn.net/photos/<file>` for two dirt bikes, two mountain bikes, a sofa and a cat from `lab/photos/`. With interests mode on: the four bikes have cards, the sofa and the cat don't, and no card was in the grid before its photo answer (record additions against the image answers' times in the debug report). If `lab/photos/` is missing the test prints `SKIP` and exits 0.
- [ ] **Step 3:** Run both. Expected: the new assertions fail (cards appear at once, unchecked).
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run `fresh`, `fresh-engine` (or note it skipped), `holes`, `pending-holes`, `recency`, `repeats`. Expected: pass.
- [ ] **Step 6:** Commit "Fresh: a card is drawn once its photo is checked".

### Task 6: ×, the hidden list, the pill, "new since", Check again

**Files:**
- Modify: `content.js` (`dismissFrom` near 1924, `undismiss`, `updateBadge` near 2132, `renderHiddenPanel` / `hiddenRow` near 2184, `MPLENS_CORE`), `fresh.js`, `content.css`, `test/fresh.test.mjs`

**Interfaces:**
- `MPLENS_CORE` additions:
  - `dismiss(l)`: what `dismissFrom` does from data (`setDismissed`, the photo example with `l.photo`, the toast). Undo in the toast calls the `onUndismiss(fn(id))` listeners as well as its usual work.
  - `always(l)`: `setAllowed`, and removes a dismissal.
  - `setHiddenSource(fn | null)`: when set, the hidden panel lists `fn()`'s items (`{ id, title, price, reason, thumb, show() }`) instead of the page's hidden cells; its Show button calls `it.show()`, its Always button `always` then `it.show()`.
  - `setPillCounts({ fresh: number, hidden: number } | null)`: when set, the pill's count reads `<fresh> new · <hidden> hidden` plus the usual suffix (`fresh` omitted when 0: `<hidden> hidden`).
- `fresh.js`:
  - × on each card (when `settings.showDismiss`): `dismiss(l)`, the card is removed, the grid closes up (flow layout does it). Undo re-inserts the card at its place by date.
  - Hidden source: `leftOut` in date order. `show()` draws that listing's card at its place by date (before the first drawn card older than it) and takes it out of `leftOut`.
  - "Last look": storage.local `freshLook = { t, mark }`. On opening Fresh: `mark` = the stored `mark` when `now - t < 600000`, else the stored `t` (none on the first visit ever); then store `{ t: now, mark }`. Cards with `l.t * 1000 > mark` are new. A full-width line `New since <time>` (`9:40 am`; with the date, `Dec 21, 9:40 am`, when not today) sits after the last new card when there is at least one new and one older card. `setPillCounts({ fresh: <new cards drawn>, hidden: leftOut.length })` after every change; `null` when Fresh is off.
  - `Check again`: starts a new run (same `mark`), clears the grid when the new run's first cards are ready, so the page is never blank in between.

- [ ] **Step 1: Add to `test/fresh.test.mjs`:**
  - Click × on the third card: it's gone, the fourth card now has the third's position, the order is still newest first, `chrome.storage.local` `dismissed` has its id. Undo in the toast: it is third again.
  - The pill reads `… hidden` with the count of left-out listings; opening the hidden panel lists them with reasons (`sold`, `ships to you`, …); Show on one draws its card between its date neighbours; Always then a reload + Fresh: it has a card.
  - First visit: no "New since" line. Set `freshLook` to `{ t: now - 2 h, mark: now - 2 h }` and reload: the line sits after the last card younger than 2 h, and the pill starts with that count + ` new`. Reload again at once: the line hasn't moved (`mark` kept). Set `t` 11 minutes back and reload: `mark` is now that `t`.
  - `Check again`: `server.searches` grows by the terms' pages; the grid is never empty while it runs (sample every 100 ms); nothing is sent without the click during a 5 s wait.
  - With `test/fresh-engine.test.mjs` available: after × on one dirt bike the other bikes stay on screen (no card removed for 5 s).
- [ ] **Step 2:** Run. Expected: the new assertions fail.
- [ ] **Step 3:** Implement the `content.js` parts, then `fresh.js`.
- [ ] **Step 4:** Run `fresh`, `onoff`, `repeats`, `widget-away`, `launcher-drag`. Expected: pass.
- [ ] **Step 5:** Commit "Fresh: dismiss, hidden list, new since last look, Check again".

### Task 7: Settings, debug report, documents

**Files:**
- Modify: `popup.html` (a field after the interests block), `popup.js` (`DEFAULTS`, `LINE_FIELDS`), `content.js` (debug report), `fresh.js`, `README.md`, `CLAUDE.md`, `PRIVACY.md`, `test/fresh.test.mjs`, `test/settings-sync.test.mjs`

**Interfaces:**
- Popup: `<textarea id="freshSearches" rows="2">` labelled "Fresh searches (one per line)", note: "On Marketplace's home page, Fresh runs these searches newest first and merges them. Your filters and interests apply." `freshSearches` joins `LINE_FIELDS` and `popup.js` `DEFAULTS`.
- A change to `freshSearches`, or to any `RULE_KEYS` setting or image setting, while Fresh is on starts a new run.
- Debug report `fresh`: `{ on, way, recipe: null | { ageMinutes }, look: { mark }, searches: [{ term, pages: [{ ms, listings }], kept, stopped }], drawn, leftOut: { <reason>: n }, unchecked: boolean, lastError }`. No tokens, no location values, no request bodies.
- `PRIVACY.md`: under network requests, a paragraph: on Marketplace's home page, when you open Fresh or click Check again, the extension sends Facebook's own search request from the page, with your Facebook session, for each of your Fresh searches; nothing goes anywhere else; the request's shape (including the search location Facebook used) is kept in this browser only.
- `README.md`: a "Fresh" section (what it is, that it covers about the last day per search word, how it first learns from one search). `CLAUDE.md`: a Layout paragraph (files, events, storage keys, the padding rule, why cards wait and never move), `fresh-request`, `fresh-merge`, `fresh-ask`, `fresh` (and `fresh-engine`) in the test list, the probes under Measured, and "One-click searches for each interest" removed from Open ideas.

- [ ] **Step 1: Add assertions:** `test/fresh.test.mjs`: changing `freshSearches` in storage while Fresh is on sends the new term's search and redraws; setting it to `[]` while on shows the "Add search words" message and sends nothing; the debug report's `fresh.searches` has a `stopped` reason per term and its JSON has no `TESTTOKEN` and no `filter_location`. `test/settings-sync.test.mjs`: `freshSearches` typed in one settings copy appears in the other.
- [ ] **Step 2:** Run. Expected: fail.
- [ ] **Step 3:** Implement and write the documents.
- [ ] **Step 4:** Run `fresh`, `fresh-ask`, `settings-sync`, `settings-scroll`. Expected: pass.
- [ ] **Step 5:** Commit "Fresh: searches setting, debug report, documents".

### Task 8: Whole-branch check and install

- [ ] **Step 1:** Run `fresh-request`, `fresh-merge`, `fresh-ask`, `fresh` and the 18 page tests; run `fresh-engine`, `engine-start` if `vendor/` and `lab/photos/` are present. Expected: every one exits 0. Paste the summary lines into the report to the owner.
- [ ] **Step 2:** Ask the owner (AskUserQuestion) whether to install. On yes: `git -C ~/workspace/marketplace-lens merge --ff-only feature/fresh-feed`; tell them to click ↻ on the extension, reload Marketplace, click Fresh, and send a debug report after using it (and `feed.cycles` shows whether Facebook's grid stopped loading while Fresh was on).
- [ ] **Step 3:** No version bump, push or release here: those happen when the owner asks for a release.
