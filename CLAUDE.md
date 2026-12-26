# Marketplace Lens (fork): notes for coding sessions

Chrome MV3 extension that filters Facebook Marketplace. This fork adds
persistent dismissal (×), pre-render filtering, closing the gaps left by hidden
cards, and an **image filter** that scores listing photos with SigLIP 2
**in the browser** (`engine/`, WebGPU). It used to be able to use the owner's
GPU server instead; that mode was removed in 1.2.0 and `server/` is now only
the tooling that measures the model and builds `model/`. The README explains
the features; this file is the working context.

## How the owner uses it
- Browses with the image filter in **"Show only listings matching my
  interests"** mode (dirt bikes, mountain bikes, bike/moto parts, riding gear;
  the default list, which dropped pickups / off-road on 2026-12-11) plus the
  block categories. Wants dirt bikes, e-motos, mountain bikes, e-MTBs and
  their parts and gear, not street, cruiser or adventure motorcycles
  (`imageAvoid`, "Not these": lines the interests compete with; empty by
  default). Blocking junk category by
  category felt futile; treat interests mode as the main experience. Interests
  mode doesn't apply on search results (`?query=` or `/search/`): a "land
  cruiser" search showed mostly bikes, because Land Cruisers lost to the
  everyday subject "an suv or jeep". A search has no rule of its own:
  Facebook's results in the sort picked, with the other filters, except
  "Listed within" (`recencyApplies`): a search for an item wants it however
  old ("evoc pro bike bag", Dec 23 2026: the bags, 1 day to a week old, were
  hidden at 12 hours; Facebook's day limit on a search is loose). The day
  carried over into a search's address is taken off once per search per tab
  (sessionStorage `mplens-search-seen`); a day picked in Facebook's "Date
  listed" menu there stays. Tried and
  removed (Dec 2026): showing only title matches plus photo look-alikes
  (1.2.5–1.2.7; look-alikes let other brands through: on "husqvarna 250"
  every KTM, Gas Gas, Sherco and Husqvarna 125/300 scored 0.81–0.90 against
  the title matches' photos), then titles only (sorted newest first,
  Facebook's results barely contain the item: 940 hidden, none shown; on
  "Suggested" the matches run out after two screens and the look-ahead kept
  loading hundreds). Facebook's "Suggested" order alone was nearly as good.
  Photos can't tell brands or models apart, scoring against the search text
  fails ("stark varg" ~0 against every photo), and descriptions aren't in the
  feed data (and are where sellers stuff popular names). The engine still
  answers `like` → `likeness`, unused; `search-match.js` is in git history.
- Chrome loads the extension **unpacked from the clone**. Switching branches
  in that folder changes what Chrome runs (an extension reload then silently
  drops features). Do branch work in a separate git worktree and only update
  the loaded folder deliberately, with a tested version, then say to click ↻
  on the extension and reload Marketplace.
- Keeps all work under `~/workspace`. Commit when asked; push only when asked.
  The repo is public: never commit LAN addresses, usernames, tokens or
  `server/.env`. Machine-specific values go in gitignored `scripts/local.env`
  (`MPLENS_HOST=user@host` for the GPU box) or `server/.env` (`MPLENS_TOKEN`).

## Layout
- **One list** (`wanted.js`; Dec 26 2026, the owner found two lists
  confusing): "What I'm looking for" = `mySearches`. Each line is a My picks
  search and, in interests mode (`imageInterestsOn`), a photo description
  (`MPLENS_WANTED.interests`), in My picks and Today's picks. Lines are
  translated to built-in descriptions: of 10 dirt bikes / 10 mountain bikes,
  "a photo of a emtb" and "emoto" matched none and "husqvarna te250" one;
  translated 10 and 9, against 10 and 8 for the four old interest lines, and
  no pickups, sedans, sofas, dogs or houses (`lab/list-probe.mjs`). "mountain
  bike" alone also passes 8 of 10 dirt bikes. `imageInterests` is now only
  own descriptions under Advanced, used when `interestsOwn` is on. On update
  (`migrate`, once: `oneList`) the shipped interest lines are dropped and
  hand-written ones stay in use. "Interests" below means what the list gives.
  A title that is plainly clothing or a helmet is hidden when nothing of the
  kind is on the list (`wrongTitle`; Dec 26 2026: MTB shorts in My picks;
  why their photos passed isn't known: drawn shorts scored 0.02-0.15).
  Counting gear and helmet descriptions against photos took helmets from 3
  to 1 of 10 but lost a mountain bike (9 to 8), parts too lost more: not done.
  The settings save the list 2.5 s after typing stops, not 0.35: half a word
  read as a description could start the text model's download. Tests:
  `wanted` (plain node), `one-list` (the update), `engine`.
- `content.js` (isolated world) + `page-hooks.js` (MAIN world, document_start):
  filtering, gate/shimmer, × dismiss, hidden-listings panel, repeated-listing
  hiding, "close the gaps" layout (hidden cards become invisible ghosts; shown
  cards are moved with CSS `translate` into free slots). Layout rules: cards on
  screen never move; cards above the screen are packed upward out of sight;
  gaps fill from below; Facebook's card-sized spacer tiles (a row it ends
  early, at the end of a batch, depending on the window width) are free slots
  too (`test/partial-row.test.mjs`); the layout re-runs when scrolling stops; a full
  re-layout only on a settings change or resize (a dismissal or rescore that
  re-laid everything made the page jump). Cards still being checked go only
  after the last shown card: placed in page order with the others, they took
  the holes before a later match, which then sat further down for good, and
  each new batch flashed in the holes (date labels included) and vanished
  (owner's screen recording, Dec 22 2026; `test/pending-holes.test.mjs`). Look-ahead: Facebook's load marker
  is drawn just inside its 1000px range until shown cards reach 3 screens
  below the window (or 600 listings are loaded below it), so the feed keeps
  loading in the background while you look (`moveLoadMarker`). Placeholders
  (ghosts drawn in the empty slots at the end) shimmer only on screen: a CSS
  background animation restyles every frame, and hundreds of them below the
  screen kept an idle page busy ~28% of the time (`test/idle.test.mjs`).
  Animations inside hidden listings are paused (CSS): Facebook shimmers a
  listing until its photo loads, hidden listings' photos never load, and the
  real page had ~60 of those running forever (Dec 10 2026 debug report: our
  own idle work was 0 ms, yet 7-11 W vs 5-6 W). Compositor animations like
  these don't show up as main-thread time; the report's `idle.animationsRunning`
  shows where each runs.
  The layout remembers what it drew (`shifted`) instead of re-measuring; if
  something else resets a card's style, `naturalBox` notices (inline style
  differs) and measures it as it is, else passes leave gaps that never fill
  (`test/layout-heal.test.mjs`; seen after a laptop suspend, Dec 13 2026). A
  wake-up (30 s timer back minutes late, or Chrome's "resume") does a full
  re-layout, then scrolls by the median move of the cards that were in view
  (one card pulled up from far below mustn't drag the page). A full
  re-layout fills slots strictly in reading order; the incremental "on
  screen and below first" order, used for a full one while scrolled down,
  put the last listings in the top row. The debug report's `layout` counts
  stale shifts and wake-ups.
  A pass measures every row, so it costs more as the feed grows; asked for
  several times in a frame (card verdicts, new rows, row resizes, late
  dates) it runs once, in the next animation frame (or a 100 ms timer in a
  hidden tab); a wake-up and a new load marker run it at once (`compactNow`).
  On a mock feed of 840 listings (`lab/growth-profile.mjs`) this took the
  extension's time per listing from 1.7-1.9 ms to 1.0-1.2 ms (Dec 22 2026).
- **My picks** (`picks.js`, `picks-pool.js`, `picks-plan.js`,
  `fresh-request.js`; spec and
  plan in `docs/superpowers/`, 2026-12-22-fresh-feed): on the home page
  (`/marketplace`, `/marketplace/` or `/marketplace/<place id>/`, no
  `query`: Facebook's "Marketplace" link leads to the numeric one once a
  place was picked, and the switch was missing there, Dec 23 2026) a
  switch `My picks | Today's`
  in the pill (storage.local `picksOn`). My picks asks
  Facebook one search per line of `mySearches`, all at once, in Facebook's
  "Suggested" order (the first page; scrolling near the end asks each
  search's next page, like Facebook's own feed), pools
  them (one entry per id; nothing handed out until all have answered or 4 s)
  and draws them newest first in its own grid (`#mplens-picks`). The owner
  chose this over the date-sorted "Fresh" view after the measurements below;
  Fresh (newest-first searches merged, the spec's Design) is not built.
  - Which search next (`picks-plan.js`, one plan a word): with "Listed
    within" a day or less, newest first with the day list (4 pages at most),
    then newest first without one (4, or until most of a page is older than
    "Listed within"), then "Suggested" (7); one page of one of them a word
    each load, so an opening is still one request a word. Otherwise
    "Suggested" alone, without a cap (longer spans weren't measured).
  - Facebook's limit on searches (see Measured): `askFresh` counts every
    search sent, all tabs (storage.local `freshSent`, a day's times; Facebook's
    own search page's requests in `fbSent`). No limit of its own since
    Dec 26 2026 (it had 90, then 150 an hour, both reached by ordinary
    scrolling): the owner wants to find out where Facebook's is. Each
    refusal is kept with the counts for 10 min / 1 h / 2 h / 24 h before it
    and when it ended (`freshLimitLog`; debug report
    `fresh.refusedForTheLimit`): read it before setting a limit again.
    Other machines' searches aren't in it. "Rate limit exceeded", in an answer to My picks
    or to Facebook's own search page, sets `freshLimited`: nothing is sent
    until Facebook's search page gets listings again, or a day has passed;
    Check again tries one search. It isn't a refusal of the recipe. An
    opening within 15 minutes with the same words and "Listed within" uses
    the last answers (storage.local `picksRun`, with each word's place in
    its searches); while nothing may be sent, answers up to a day old
    (`test/picks-budget.test.mjs`).
  - Asking: on a search page `page-hooks.js` notes Facebook's search request
    (`CometMarketplaceSearchContentPaginationQuery`): the "recipe" = `doc_id`,
    `variables` and three more keys, no tokens (event `mplens-fresh-recipe` →
    storage.local `freshRecipe`; it holds the search area, so it never goes
    in a report). `content.js` `askFresh` → event `mplens-fresh-ask` →
    `page-hooks.js` builds the body (`fresh-request.js`: query, no cursor,
    sort removed for "Suggested"; day list = `recency` days, and with
    none set: none for "Suggested", 7 for newest first; price bounds and
    category cleared; always a plain search's `callsite`, no
    `saved_search_strid`: a recipe learned on a saved search's page asked
    as that saved search, and Facebook ignored the day list, Dec 23 2026:
    with 24h, 12 of 821 listings under a day old and the run stopped after
    5 dry loads at ~14 cards; as a plain search ~15 of 24 a page) and sends it with the session's parameters,
    which never leave that script: way **B** copies them (and the headers)
    from Facebook's latest GraphQL request on the page, waiting for one
    until 5 s after the page has loaded (asked as the page opens, it gave
    up before Facebook's first request); **A2** / **A** read the page's modules (`window.require`);
    **C** is B with plain headers. The way that worked is remembered
    (`freshWay`; on the real page B answered, the others are untested). With
    none remembered the first word is asked alone and the rest only if a way
    worked (a refused recipe costs 4 requests, not 4 a word). Every search
    of a run refused (`core.refused`): the recipe is forgotten, so nothing
    more is sent until a search page has taught a new one; a way that has
    worked is kept (the untried shapes aren't what to send to a Facebook
    that is refusing) and forgotten only if refused again with the new
    recipe (storage.local `freshDoubt`). "Nothing found" (an answer with
    `data` and no error) is not a refusal. At most 8 search words are asked
    (`MAX_WORDS`). `page-hooks.js` sends only from the home page's address,
    and only Facebook's search query (the recipe's friendly name).
  - Facebook is asked only when My picks is opened (the switch, or a visit
    with it selected, or the extension switched on there) with the tab in
    front, or on **Check again**: never on a timer, in a hidden tab, from
    another page, or because a setting changed. A run whose searches didn't
    all go out (the page left or the tab hidden meanwhile, no request of
    Facebook's to copy yet) is asked again when the page is next come to
    (`retry`). Away from the home page a run is frozen (`step` returns):
    on a search page the interests don't apply, and listings judged there
    were drawn for good (review, Dec 22 2026: 14 of 28 cards). Settings
    changed meanwhile are applied on return. A filter change
    judges again what is there (`rejudge`); changed search words (or a
    longer "Listed within") only mark the run stale ("click Check again"):
    the settings save while you type, and each save would have searched for
    half a word. While My picks is selected on the home page `reconcileUrl`
    leaves Facebook's address alone (its reload asked the searches again on
    every price change); switching to Today's picks brings it up to date.
  - `content.js` gives `picks.js` what it needs as `globalThis.MPLENS_CORE`
    (set at the end of its IIFE; both run in the isolated world):
    `judge(listing)` runs the card rules from a search's data
    (`evaluateRules`, then `imageCheckUrl` with the photo's address) →
    show / hide + reason / pending. A listing is drawn once every check has
    passed it and then stays until ×: nothing is shown and taken away, and
    drawn cards never move (late answers and late verdicts append; the queue
    is drawn in order up to the first listing still being checked). The
    listings behind that one are judged once straight away (`warm`), so
    their photos go for checking 8 a message: one at a time, 29 listings
    took 6 s with a filter answering in 0.2 s. Where a
    card of Facebook's is shown while the image filter is down or its title
    unread and hidden later, `judge` says pending with `wait: "down"` /
    `"title"`, and My picks draws it anyway after 10 s (`PHOTO_WAIT_MS`),
    saying "weren't checked" for the first kind.
  - Facebook's grid while My picks shows (root classes `mplens-picks-on`,
    and `mplens-picks-ready` once the first answer is in: way B needs
    Facebook's page to have made a request): `.mplens-row`, the load marker
    (`[data-mplens-sentinel]`) and the rows' common parent (`.mplens-fb-feed`)
    are `display: none`. The marker must be hidden itself: outside the rows'
    parent it sat below My picks' grid, came into range at the end of the
    page and Facebook loaded for ever (mock: 3 → 40 requests).
    `pauseFeed` stops `moveLoadMarker` drawing it closer.
    The end of the grid always says where things stand (`.mplens-picks-end`,
    `data-state` loading / more / done): blank, it looked the same loading,
    finished, or stopped by a changed list (Dec 26 2026).
    `#mplens-picks` goes first in the feed's column (`place`, `columnOf`:
    from a row up to the highest ancestor that isn't past `role="main"`,
    doesn't take in navigation or a search box, and isn't much wider than
    the rows), and while My picks shows everything else in that column is
    hidden (`.mplens-fb-feed > :not(#mplens-picks)`). Placed next to the
    rows' common parent, as first built, Facebook's "Today's picks"
    heading and its loading tiles stayed below the cards on the real page
    (owner's screenshot, Dec 22 2026). The debug report's `picks.place`
    says how the column was found (no text of the page). Later siblings
    of the column and of its ancestors up to `role="main"`
    (`.mplens-fb-path ~ …`) are hidden too if they hold no link, picture
    or control: Facebook's loading skeleton of its next section sat there.
    Also hidden: `[data-visualcompletion="loading-state"]` outside dialogs
    (how Facebook marks loading placeholders, as far as known; the
    skeleton still showed on the real page after the sibling rule). The
    report's `picks.below` lists large boxes still drawn below My picks
    (attributes, size, how many levels up they meet it).
    None of this
    unless `#mplens-picks` is in the page: it is placed by Facebook's rows
    (`place`, told of each new row after the row has its class), and a
    feed drawn late as one container once left the page blank.
  - The switch is in the pill (`core.setPillPicks({on, choose})` from
    `render`, null off the home page; content.js draws it and handles its
    clicks: the pill captures the pointer for dragging, so clicks inside it
    arrive at the pill). Above the listings scrolled away; a pinned bar was
    tried and dropped (Dec 22 2026): CSS sticky stuck to a container of
    Facebook's page that clips, 48px down over the first row, never to the
    window. The bar above the grid holds the status and Check again; on
    Today's picks `#mplens-picks` isn't shown at all.
  - The pill and the hidden list are My picks' while it shows
    (`setPillCounts`, `setHiddenSource`: "n new · m hidden", each left-out
    listing with its reason, Show / Always). × = `core.dismiss` (same
    storage, photo example, Undo toast); Undo puts the card back.
    "n new" counts listings posted since the last look: storage.local
    `picksLook = {t, mark}`; opening again within 10 minutes keeps `mark`.
    No "New since" line across the grid: with scroll loading each page is
    drawn below the last (newest first within itself), and the line landed
    in a later page, calling months-old listings new (Dec 22 2026). A card is a `div[role=link]` (a click opens a
    new tab), never an `<a href=/marketplace/item/…>`: `content.js` would
    take that for one of Facebook's cards. Facebook's text goes in with
    `textContent`; photos only from `*.fbcdn.net` (`core.fbPhoto`).
- Listing dates: Facebook's data has `creation_time` (Unix s) on every listing
  (cards don't show it). `page-hooks.js` reads it from the page's embedded JSON
  `<script>`s (watched only until 5 s after load) and from GraphQL answers
  containing "creation_time", while `showDates` or `recency` is on ("mplens-dates-on"),
  and passes `{id: time}` as JSON text in "mplens-dates" (event detail objects
  don't cross worlds). `content.js` draws `.mplens-age` at the photo's top
  right (`test/dates.test.mjs`; probe: `lab/listing-fields-probe.js`).
  "Listed within" (`recency`, days; 1/4/8/12 hours are stored as fractions
  of a day, and Facebook, which takes whole days, is asked for `fbDays()`
  = rounded up) uses them too: Facebook ignores
  `daysSinceListed` on Today's picks (Dec 22 2026: `?daysSinceListed=1`
  showed listings 13d-5mo old), so `evaluate` hides older ones itself
  ("age"; not on searches). Remembered rule rejections (`ruleCache`) keep
  their reason (`[time, reason]`), so the hidden list says "listed too long
  ago" rather than "filtered", and a search skips remembered "age" ones. Facebook draws listings as its answer streams in, and the dates
  are read once it's complete, so a card without its date stays pending
  until it arrives, at most 8 s (`DATE_WAIT_MS`; some listings have none):
  shown and then hidden, it left holes on screen (`test/recency.test.mjs`).
- The settings' image status line scrolls itself into view only for an
  answer to a click (Test, turning the filter on): the quiet check on
  opening (and its 1.5 s polls while a model downloads) made the panel open
  scrolled down (`test/settings-scroll.test.mjs`).
- `background.js`: geocoding (open-meteo, zippopotam), and image requests
  (messages to the offscreen page). Failure codes shown to the user:
  no-access, no-gpu, no-gpu-memory, no-runtime, loading, slow, error. Facebook's photo host
  (`https://*.fbcdn.net/*`) is a required host permission, so no permission
  prompt (Chrome can't show one from the in-page settings iframe); no-access
  only if the user limits the extension's site access. On update it deletes
  the old server settings (`imageServer`, `imageEngine`, `imageToken`).
- `engine/` + `offscreen.html`: the in-browser image service. SigLIP 2 base
  (ONNX, fp32, WebGPU) embeds photos; a linear adapter (`model/adapter.bin`)
  maps them into SigLIP 2 so400m's space, where they're scored exactly as
  `server/app.py` scores them. Built-in descriptions are precomputed
  (`model/texts.bin`); typed ones and listing titles use the base text model
  (int8 on wasm, the default; fp32 on WebGPU with storage.local
  `engineText: "gpu"`) plus `model/text-adapter.bin`, which was fitted on the
  int8 model's output: with fp32 through it (the default for a few hours on
  Dec 22 2026), the owner's typed interests scored ~0 against every photo and
  the feed came up empty. fp32 needs the adapter refitted on its output
  (`server/export_browser_model.py`, `OnnxText(SMALL_ID, "int8")`). Typed
  vectors are cached per model (`textKey`: "i8|" / "f32|").
  In interests mode a photo's share is its interests vs the everyday
  subjects (minus those overlapping an interest) plus the "not these" lines
  (`imageAvoid`, `interestRivals`): with a dirt bike interest, "a motorcycle
  or dirt bike" is dropped and street bikes passed (8-9 of 9 Commons photos,
  whatever the wording) until "not these" named them.
  Interests are judged per `interestJudge`: "photo" (default), "both"
  (experimental: the photo decides, and a passing photo's title below 0.01
  (fp32) / 0.001 (int8) hides it; a title ≥ 0.7 showing
  a listing whose photo failed was tried and dropped: it showed "Rogue Echo
  Bike" and "Original 1965 Rocky Mountain News"). "both" did well for the
  owner once the int8 text model was back. "title" (titles alone, no
  photos) did poorly and was removed on Dec 22 2026; a saved "title" becomes
  "photo" on update, and anything but "both" is sent as "photo". Titles are
  cached in memory only (`titleCache`, 5000). Until the text model has
  loaded, "both" lets the photo decide and re-checks later (`titlePending`).
  Photos are resized with a bit-exact port of
  Pillow's bilinear resize (`engine/preprocess.js`): the browser's own resize
  shifted embeddings enough to flip decisions. Examples, photo vectors and
  typed descriptions are stored in IndexedDB. Photos are prepared by a pool of
  workers (`engine/prep-worker.js`) and go to the GPU in batches of 8; a
  reloaded page's queued photos are dropped (requests carry tab + document
  id). The offscreen page answers "ping" before loading the engine, and the
  background starts it once for all requests (per-request restarts used to
  kill each other's half-loaded page: 27 s stalls after an extension reload).
- `vendor/` (gitignored, ~28 MB): Transformers.js + ONNX Runtime wasm.
  **A fresh clone needs `scripts/fetch-vendor.sh`** (npm), else the in-browser
  filter reports "no-runtime".
- `model/` (committed, ~8 MB): built from public data only by
  `scripts/export-browser-model.sh` (needs a GPU box with the server checkout).
- `server/`: FastAPI image service (`app.py`), no longer used by the
  extension, plus the experiment scripts that measure and build the browser
  model (`probe_*.py`, `compare_models.py`, `check_bench.py`, `export_browser_model.py`).
- Sharing: friends install from a GitHub Release (`INSTALL.md`, written for
  non-technical people, screenshots in `docs/install/` from
  `scripts/install-screenshots.mjs`). `scripts/package.sh` builds
  `dist/marketplace-lens.zip` (HEAD + `vendor/`); the asset name has no
  version so `releases/latest/download/marketplace-lens.zip` always works.
  Bump `manifest.json` "version" per release. The fork's default branch is
  `feature/in-browser-engine`.
- `lab/`: in-browser experiments (`bench.html` speed/correctness, `e2e.html`
  whole chain); `lab/fetch-photos.py` downloads Commons test photos to
  `lab/photos/` (gitignored).

- Settings are open in two places at once: the toolbar popup and the panel
  on the Marketplace page (the same popup.html in an iframe, loaded with the
  page). A save writes only the fields changed in that copy (`known`), each
  copy shows changes from the other at once (`fill`, except the box being
  typed in), and a pending save is flushed on leaving the box or closing.
  Saving every field from a copy opened earlier put back an interest deleted
  in the other (Dec 22 2026, `test/settings-sync.test.mjs`).
- Sorting is Facebook's own "Sort by" alone: the extension never writes or
  removes `sortBy` (its "Sort newest first" setting, and 1.2.5's removal of
  newest-first from new searches, fought the choice made in Facebook's menu;
  removed Dec 18 2026, `test/sort.test.mjs`). The old `sortNewest` setting is
  deleted on update.

- Listings without a photo are hidden (`hideNoPhoto`, on by default; reason
  "no-photo"): with nothing to judge, they passed the interests (a tyre in
  My picks, Dec 26 2026). My picks goes by Facebook's data; a card on
  Facebook's page waits 3 s for a late picture, and comes back if one
  arrives (`test/no-photo.test.mjs`). Mock cards need an `<img>`, or
  the option off (`fresh-home.html`, whose cards mustn't reach the filter).

## Tests
Headless Chrome over CDP (`test/cdp.mjs`, no dependencies), with an HTTPS mock
of www.facebook.com and of Facebook's photo host (`test/mock-server.mjs`,
`test/pages/*.html`). Run with node, e.g. `node test/holes.test.mjs`.
- `fresh-request`, `picks-pool`, `picks-plan` (plain node, no browser),
  `fresh-ask`, `picks`, `picks-edge`, `picks-budget` (mock search answers: `test/fresh-fixtures.mjs`; home page
  `test/pages/fresh-home.html` at `/marketplace?page=fresh-home`),
  `picks-engine` (the real model: needs `vendor/` and `lab/photos/`, else
  prints SKIP; passed on WebGPU here Dec 22 2026). `picks-edge` has the
  cases a review found: the feed drawn late as one row, leaving the page
  mid-run, a tab in the background (`Target.createTarget` with
  `background: true`, then another tab activated: `document.hidden` is
  true), a slow page. `b.evExt` (`test/cdp.mjs`) evaluates in the content
  scripts' world, e.g. to stand in for the image filter. These tests map
  every host to the mock (`chromeArgsNoNet`): turning the image filter on
  would otherwise start the model's download where WebGPU works.
- `holes`, `partial-row`, `load-marker`, `lookahead`, `load-cycles`, `idle`, `dates`, `recency`, `settings-scroll`, `pending-holes`, `layout-heal`, `sort`, `onoff`, `settings-sync`, `repeats`, `launcher-drag`, `widget-away`, `marketplace-address`,
  `engine-start`, `engine`, `engine-loading` (the last two need `vendor/` and
  `lab/photos/`, WebGPU flags below, and download the 372 MB model each run),
  `engine-gpu-memory` (WebGPU, `vendor/`, the model; simulates the graphics
  chip running out of memory). Headless Chromium on Linux: a page's first
  `requestAdapter()` can return null (later ones work).
- Env: `MPLENS_CHROME` (browser binary; default `/usr/bin/google-chrome-stable`;
  on a Mac `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`),
  `MPLENS_TEST_TMP` (temp dir), `MPLENS_CHROME_ARGS` (WebGPU in headless Chrome
  on Linux needed `--enable-unsafe-webgpu --enable-features=Vulkan
  --use-angle=vulkan`; untested on macOS), `MPLENS_ENGINE_DEVICE=wasm` (CPU,
  ~1 s a photo, when WebGPU isn't available headless).
- Tests can run side by side with a different `MPLENS_MOCK_PORT` each (one
  WebGPU test at a time).
- `node test/lab-headless.mjs "lab/e2e.html?auto&device=webgpu" out.json` runs a lab page.

## Debugging on the real page
Popup → Display → Debug mode, then **Copy debug report** (also shown in a text
box): the tab's image timings (wait per card, each request's round trip),
Facebook's GraphQL timing and load-more marker fires (`page-hooks.js` probe),
`feed.cycles` (each load-more broken down, in ms after Facebook's answer
finished: rows drawn, new marker added and whether in range, marker fired,
next request; `busyMs` main-thread long tasks and `ourMs` this extension's
callbacks in that pause), `idle` (the last 30 s: this extension's page-change
callbacks and layout passes with their reasons, the kinds of changes Facebook
made, animations running, animation frames, long tasks, requests; read it after
leaving the page alone for half a minute), `decisions` (each listing on the
page: title, photo interest score, title score, shown/hidden and why: for
tuning how photo and title combine), `image.firstResponses` (the page's
first 40 answers: a slow or failed start), `image.learned` (each
learned-categories answer, and whether it changed them, which rescores the
page), `image.shownThenHidden` (listings shown, then hidden without you
doing anything: each leaves a hole on screen until the next match fills it),
`picks` (My picks: each search's state, listing count, time, way and
whether Facebook offers a next page; what was drawn and left out by reason;
each listing with its age, decision and photo / title scores) and `fresh`
(the recipe's age, the remembered way and whether it was refused once; no
tokens, no search area),
and the engine's stats, recent requests and `loads` (how long each model
took to load, by step). Ask the owner for one rather than
guessing; mock pages behave differently from Facebook. In debug mode the page
also saves a structure report to `chrome.storage.local` (`debugReport`).

## Measured (December 2026)
- In-browser vs the server's model, 1,384 Marketplace photos: interests mode
  agrees 93.5%, block categories 99.1–99.6%; typed descriptions 89–98%. Most
  disagreements are borderline listings where the server is arguable too.
  An adapter fitted only on Marketplace photos failed on unseen kinds (31% on
  animals); COCO + Stanford Cars fixed that. eBay product photos didn't help.
- Speed: ~40–50 ms/photo fp32 on an Intel Arc laptop, 4 ms on an RTX 4090,
  ~20 ms on an M4 Pro (`lab/bench.html`, Chrome 146: 24 ms single, 19 ms in
  batches of 8); CPU (wasm) ~650–800 ms (single-threaded: the page isn't
  cross-origin isolated), so the in-browser mode requires WebGPU.
- fp16 and q4f16 run but compute wrong on both the Arc and the M4 Pro: on the
  M4 Pro their embeddings are far from fp32's (and close to each other's),
  while WebGPU fp32 matches CPU fp32 to 5 decimals. On the M4 Pro they'd only
  save ~6 ms/photo (12.5 vs 19 ms in batches of 8).
- The big model's int8 text half is too lossy (89% on interests).
- Listing titles (Dec 22 2026, 140 labelled titles, `lab/titles.json`,
  `lab/title-probe.mjs`): base text int8 on wasm ~150–205 ms a title and
  misses brand/model names ("Husqvarna tc250" 0.04); fp32 on WebGPU ~11 ms a
  title and knows far more (0.95; "Sherco se250" 0.98). fp32: < 0.01 hides 43
  of 61 non-interests and none of 65 interests; ≥ 0.7 shows 54 interests and
  no non-interest. Still unknown to it: many bicycle model names (Transition
  Sentinel 0.02, Pivot Switchblade 0.03, Yeti SB140 0.05) and "2023 Husqvarna
  250" (0.05). An interest like "a photo of a toyota land cruiser" makes every
  car title an interest (4Runner, Lexus, Subaru ~1). fp16/q4f16 compute wrong
  on these GPUs; int8 can't use WebGPU (ONNX Runtime lacks the ops).
- Typed interests vs the built-in ones (Dec 22 2026, lab/photos, cutoff
  0.5): the owner's three lines ("a photo of a dirt bike, mountain bike,
  emoto or eMTB" and the same with "parts" / "gear") with the int8 text
  model showed 7/10 dirt bikes, 5/10 mountain bikes, 0/10 helmets; with fp32
  through the int8-fitted adapter 0 of everything (medians 0.001). The
  default four lines (precomputed by the big model) showed 10/10, 8/10,
  7/10, nothing else. Short lines, one thing each, do better than lists;
  built-in lines (`meta.texts`) skip the small text model altogether.
- Graphics chip out of memory (Dec 10 2026, the RTX 4090 box: local LLMs
  held 21 of 24 GB, 0.5 GB free; the model needs ~0.8 GB of buffers): WebGPU
  makes the buffer invalid and reports the out-of-memory error only on the
  device's `uncapturederror` event, so ONNX Runtime failed later with
  "[Invalid Buffer] is invalid due to a previous error". After a failed load,
  ONNX Runtime's device is destroyed and a retry in the same page fails or
  hangs even with memory free, so the engine reports `no-gpu-memory` and the
  background closes the page; the next request starts a fresh one.
- On the real page the image filter answers in ~0.2–0.4 s; the limit is
  Facebook's feed: one "load more" request at a time, ~2 s each, ~13 listings
  each (its request asks for 5; asking for more is accepted and ignored, tried
  and removed). In interests mode on "Today's picks" ~1 in 20 matches, so the
  screen fills slowly; category and search pages fill much faster.
- Today's picks, debug report Dec 8 2026 (interests mode, not scrolling): only
  ~2 listings/s. Each load cycle ~6.3 s: the request ~2.9 s, then ~3.8 s
  (2–6.4 s) before Facebook asks again; rows are drawn in 2–3 steps over 1–3 s
  in that pause. `feed.cycles` showed it was mostly this extension: every
  layout pass took all offsets off and put them back (two forced full-page
  layouts), several times per batch, so the pause grew with the feed (~0.1 s
  at 100 listings, ~1.5 s at 450). Fixed (072aa96: measure around our own
  offsets, write only changes): pause 0.03–0.22 s, extension ≤14 ms per
  batch, ~6 listings/s; a 3-screen reserve filled in ~50 s. Facebook's ~2 s
  per request is now the whole limit for one feed.
- Parallel feed requests (`lab/feed-parallel-probe.js`): copies sent at the
  same moment return identical listings (same cursor: 12 each; no cursor: 31
  each), and take as long as one (~2–3 s), so Facebook doesn't slow them.
  Re-asking Facebook's cursor a moment later shared only 3 of 12 listings with
  its own answer; a fresh start (no cursor) gave 31, half already on the page.
- Facebook's Marketplace search, asked by the extension (Dec 22 2026, the
  owner's account, 250 mi radius; probes `lab/interest-search-*.js`,
  `lab/fresh-home-probe.js`, then a debug-mode test build):
  - Asking from the home page works (way B; 0.5-3.3 s a request; requests
    sent together take as long as one).
  - "Suggested" (no `commerce_search_sort_by`) with a day list of 8 days:
    15 listings a search, all on topic ("dirt bike": 15 dirt bikes, 7 h to
    9 days old, in no order of age); the second page came back empty. The
    first My picks showed 28 + 2 hidden = 2 × 15 for two words, "fewer
    than I expected". So "Suggested" is now asked without a day list
    unless "Listed within" is set. Once My picks paged past empty pages
    (`EMPTY_PAGES`), "Listed within 7 days" worked on the real page: 57
    listings at first, 320 after ~36 s of scrolling and still loading,
    none older than 7 days; about as many left out, nearly all "not one of
    your interests" (Facebook pads a dated search with caulking, Lego,
    cars, scooters). Facebook's own search page for
    "dirt bike" (default "Suggested") goes on for many screens (owner);
    My picks' next pages stopped after two or three: see Open ideas.
  - Newest first (`CREATION_TIME_DESCEND`): ~100 results (~17 h for "dirt
    bike"), ~40% on topic by title, then pages of unrelated brand-new
    listings (a listing ≥ 1 h newer than the one before marks the start).
    The owner: "newest first eventually returns totally unrelated listings
    … Suggested seems to stay relevant". A narrow word doesn't narrow it
    ("ktm": 72 listings in 16 h, with a 1979 Honda and car fender liners).
    The cap is a count, not a time: "dirt bike" at $4,000 and up gave 72
    on-topic listings back to 26 h without reaching the end (price bounds
    are in cents). Category ids don't separate dirt bikes from cars;
    single-day requests don't isolate that day.

  - The three searches compared at 24 h (Dec 24 2026, one run a word,
    title matches under 24 h old, 24 listings a page). "mountain bike":
    "Suggested" with the day list 25 in 12 pages (none after the 7th),
    newest first with it 29 in 4, newest first without it 33 in 3 (its
    pages: up to 17 h, 21 h, 26 h old); together 50. "dirt bike": newest
    first with the day list 27 in 4 pages, without it 24 (12, 9, 3, 0 a
    page), 9 in both. Without the day list the order skips many of the last
    hours' listings; with it, it is the other way round. "Suggested"
    without the day list, cut to 24 h here (Dec 23): 6 and 8 in 12 pages
    against 36 and 42 with it.
  - The limit (Dec 23 2026): "Rate limit exceeded" (HTTP 200, no listings)
    after an estimated 300-400 searches in about two hours, mostly probes;
    Facebook's own search page was refused too (and retries for ever), Today's
    picks wasn't; it lasted about 24 h. Keep probes to tens of requests.
  - A narrow word with nothing new ("husqvarna 250" at 24 h) gets other
    brands' bikes from Facebook, and they pass the interests: nothing
    compares a title with the search word.

## Open ideas (not started)
- My picks: a word in quotes (`"husqvarna" 250`) must be in the title.
- Fresh: newest-first searches merged by date as a third tab next to My
  picks (the spec's Design; price bands reach past the ~100-result cap).
- Why My picks' "Suggested" paging stopped after 2-3 pages (Dec 22 2026)
  while Facebook's own search page goes on: `readAnswer` used to take the
  last `page_info` anywhere in an answer (now: the results' own, by its
  path ending in `feed_units`; a first fix judged a later part's path by
  depth, misfiled the results' marker and fell back to one inside a
  listing: one page only). If it
  still stops, compare the debug report's `picks.searches[].morePages`
  (`pageInfos`, `sent`) with `fresh.facebooksOwnSearch` (Facebook's own
  search page's requests, recorded as the owner scrolls one). The owner
  doesn't want price ranges or other workarounds: the same searches,
  paged as Facebook pages them.
  Seen on the real page with Claude in Chrome (Dec 22 2026): Facebook's own
  "dirt bike" search page asks `count: 24`, `commerce_search_and_rp_ctime_days:
  null`, gets 24 listings a page with `page_info` at
  `marketplace_search.feed_units` and `has_next_page` true each time, and
  its first paging request came back with no listings and a next page: it
  just asks on. My picks stopped a search at its first empty page; now
  only after 3 in a row (`EMPTY_PAGES`), and no date limit is sent as null.
- fp16 only if a later ONNX Runtime / model export computes it correctly
  (startup self-check against a fixed test image); it would mainly halve the
  download, since fp32 is already fast enough.
- Public Marketplace-like text (product titles) for the text adapter;
  motorcycle-parts / trailer photos for the photo adapter.
- Learn interests from listings the user opens; export/import settings
  (unpacked extensions get a different ID per folder, so Chrome sync doesn't
  carry settings between machines).
- Dismissed examples and learned categories are per machine (IndexedDB).
