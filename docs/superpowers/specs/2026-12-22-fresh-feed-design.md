# Fresh: a merged, newest-first feed from searches for your interests

## Why
The owner wants a page like Today's picks that loads quickly with their
interests, sorted by when each listing was posted. Two uses: a quick "anything
new?" check, and a longer browse. Today's picks can't do it: Facebook sends
~12 mostly old listings per ~2.5 s request, one request at a time, and
ignores its own date filter there. With "Listed within 24h" and interests
on, about 1 listing in 170 passes: one match every ~30 s (debug reports,
Dec 22 2026). Even 30 days is slow. The owner's idea: issue specific
searches for their interests and piece the results back together, sorted by
listing date.

## Goals / non-goals / anti-goals
- Goal: on the Marketplace home page, a **Fresh** view shows the listings
  from a few newest-first searches (the owner's search words), merged into
  one grid, newest first, with every existing filter applied. The answers
  arrive in under a second (first pages) to ~6 s (all pages); cards follow
  as their photos are checked (4 ms a photo on the owner's RTX 4090, ~45 ms
  on an Intel Arc laptop: a second or two more there).
- Goal: coming back later, it marks what's new since the last look.
- (Dec 22 2026: built first is **My picks**, the same grid fed by
  "Suggested" searches; Fresh, which the goals here describe, follows. See
  "My picks" below.)
- Non-goal: browsing a whole week or month. A newest-first search gives
  about 100 real results (roughly the last day for a broad word); older days
  can't be pieced together (measured below). Today's picks stays one click
  away for that.
- Non-goal: Fresh on category, search or item pages. Home page only.
- Anti-goal: requests to Facebook that the owner didn't cause. Fresh asks
  only when the owner opens it or clicks "Check again": never on a timer,
  never in a background tab, never from the extension's background page.
- Anti-goal: cards that move or vanish by themselves after they're drawn
  (the holes and flashing that 1.2.9 and 1.2.10 removed from Facebook's
  grid). Only the owner's own click moves cards: × closes up the grid, and
  Show in the hidden list puts a card back at its date.

## Measured (Dec 22 2026, the owner's logged-in page, a 250 mi radius)
Probes: `lab/interest-search-probe.js`, `lab/interest-search-depth-probe.js`.
- Facebook's own request `CometMarketplaceSearchContentPaginationQuery`
  (captured from a search page as it loads more) can be sent again from the
  page with the search text swapped (`variables.params.bqf.query`), the
  cursor set to null for the first page (`variables.cursor`), and
  `params.browse_request_params.commerce_search_sort_by` set to
  `"CREATION_TIME_DESCEND"` (added when the page's own sort is "Suggested",
  where the key is absent). 24 listings a page; the next page's cursor is
  `page_info.end_cursor` in the answer.
- Speed: five searches' first pages at once in 0.8 s (0.3–0.8 s each); a
  later page 0.6–2.7 s. Two searches read to their end (5 pages each, side
  by side): ~6 s. Parallel requests don't slow each other.
- Order: newest first held for 95/96 and 98/98 consecutive listings.
- Where it ends: "dirt bike" gave 97 listings and "mountain bike" 99, both
  reaching ~17 h back; then the answers "start over" with unrelated
  minutes-old listings (plumbers, water heaters): Facebook's padding. The
  padding is recognizable: a listing an hour or more newer than the one
  before it.
- On topic: by title, ~40% of each list is what the owner wants (dirt bikes,
  e-motos, gear; mountain bikes and parts). The rest is loosely related
  (quads, street bikes, cars; kids' and road bikes). "emtb" returns nearly
  the same list as "mountain bike"; "dirt bike parts" drifts into car parts
  and spam. Listings repeat across searches (97 shared pairs among 240).
- Facebook's category number (`marketplace_listing_category_id`) doesn't
  separate them: cars, quads and dirt bikes share one "vehicles" number.
- Dates: the request lists the days wanted
  (`commerce_search_and_rp_ctime_days`, day numbers since 1970 joined with
  ";", today first: 8 numbers for "7 days"). Asking for one older day
  returned the same ~40 close matches from the last 40 h, then that day's
  last hours of loosely related listings: older days are only partly
  reachable, so Fresh doesn't try.
- With Facebook's "Suggested" sort: 15 listings a search, all on topic,
  unordered, then an empty page. Not used.
- The request's variables (names): `count`, `cursor`, `scale`, `params.bqf`
  (`callsite`, `query`), `params.browse_request_params`
  (`commerce_enable_local_pickup`, `commerce_enable_shipping`,
  `commerce_search_and_rp_available`, `commerce_search_and_rp_category_id`,
  `commerce_search_and_rp_condition`, `commerce_search_and_rp_ctime_days`,
  `filter_location_latitude`, `filter_location_longitude`,
  `filter_price_lower_bound`, `filter_price_upper_bound`, `filter_radius_km`,
  `commerce_search_sort_by`), `params.custom_request_params`
  (`browse_context`, `contextual_filters`, `job_filters`, `referral_code`,
  `referral_ui_component`, `saved_search_strid`, `search_vertical`,
  `seo_url`, `serp_landing_settings.virtual_category_id`, `surface`,
  `virtual_contextual_filters`), and one `__relay_internal__pv__…` flag.
- A request's body parameters (names; step 1 of `lab/fresh-home-probe.js`):
  the recipe's five (`doc_id`, `variables`, `fb_api_req_friendly_name`,
  `fb_api_caller_class`, `server_timestamps`) and the session's: `av`,
  `__aaid`, `__user`, `__a`, `__req`, `__hs`, `dpr`, `__ccg`, `__rev`,
  `__s`, `__hsi`, `__dyn`, `__csr`, `__hsdp`, `__hblp`, `__sjsp`,
  `__comet_req`, `fb_dtsg`, `jazoest`, `lsd`, `__spin_r`, `__spin_b`,
  `__spin_t`, `__crn`. Headers: `Content-Type`, `X-FB-Friendly-Name`,
  `X-FB-Navigation-Chain`, `X-FB-LSD`, `X-ASBD-ID`, `X-FB-Entry-Nonce`.
- What a plain search sends in `browse_request_params` (no filter picked
  beyond "last 7 days"): `commerce_enable_local_pickup: true`,
  `commerce_enable_shipping: false`, `commerce_search_and_rp_available:
  true`, `commerce_search_and_rp_category_id: []`,
  `commerce_search_and_rp_condition: null`, `filter_price_lower_bound: 0`,
  `filter_price_upper_bound: 214748364700`, `filter_radius_km: 402` (the
  owner's 250 mi).
- Answers mention delivery (`delivery_types`, value `SHIPPING_ONSITE`,
  `__isMarketplaceListingWithDeliveryOptions`) and nothing about ads. In
  the two answers seen, listings sat at
  `data.marketplace_search.feed_units.edges[].node.listing` and the cursor
  in `…feed_units.page_info`.
- The probes read answers without a fixed path: an answer is one JSON
  document a line (a `for (;;);` prefix possible); a listing is any object
  with a numeric string `id` and `marketplace_listing_title`; the next
  cursor is any `page_info.end_cursor`. Fresh should read them the same way.
- Every listing in an answer carries: `id`, `marketplace_listing_title`,
  `creation_time`, `listing_price.formatted_amount` and `.amount`,
  `strikethrough_price`, `location.reverse_geocode.city` / `.state`,
  `primary_listing_photo.image.uri`, `is_sold`, `is_pending`, `is_hidden`,
  `marketplace_listing_category_id`, `marketplace_listing_seller.name`.

## Constraints
- The request only works from Facebook's page (its cookies and the tokens
  in the request body), so it's sent from `page-hooks.js` (MAIN world), as
  the probes did. The home page never makes a search request itself, so
  the shape of one has to be learned on a search page and kept.
- The tokens in a request body are per session: never store them. The
  repo is public and the debug report is pasted into chats: no tokens,
  cookies or location values in either. The recipe in `chrome.storage.local`
  may hold the search's location and radius (the settings already hold the
  owner's place); it stays on the machine.
- Facebook can change the request at any time. Fresh must fail visibly and
  usefully, not silently show nothing.
- The existing rules stay the single source of truth: distance, price,
  keywords, "Listed within", dismissals, "always show", repeats, and the
  photo / title checks (interests mode applies: Fresh is on the home page).

## Not yet known: asking from the home page (first step, go / no-go)
Both probes re-sent a whole request, headers included, on the search page it
came from, seconds later. Fresh has to ask from the home page, from a kept
recipe plus the session's tokens. `lab/fresh-home-probe.js` tests that on
the owner's page (paste on a search page, then on the home page):
- A: tokens from the page itself (Facebook's `DTSGInitialData`, `LSD`,
  `CurrentUserInitialData` modules through `window.require`), so no request
  of Facebook's is needed first; A2: the same plus what else the page can
  supply (`jazoest`, `__comet_req`, `dpr`, `__spin_*`, `__hsi`, `__hs`);
- B: tokens and headers from the next request Facebook makes on the home
  page, with the recipe's parameters (`doc_id`, `variables`,
  `fb_api_req_friendly_name`, `fb_api_caller_class`, `server_timestamps`)
  swapped in; C: the same without the headers.
It also records the body parameter and header names, the search's
non-location filter values (what a "plain" search sends), and whether the
answer says anything about delivery or ads.
Step 1 ran on the owner's page (Dec 22 2026; its findings are under
"Measured"). Step 2, the test itself, never produced a report: pasting a
probe twice across pages was too fiddly, and the owner asked for it to be
automated. So the test moves into the build:
**the first build step is the go / no-go.** It adds only the plumbing:
`page-hooks.js` keeps the recipe whenever the owner's own search loads
more, and on the home page asks one search, once per page load, in debug
mode only, in a tab on screen; the debug report's `fresh` section says
which way worked (status, listing count, newest-first count, time; no
tokens). The ways are tried B, A2, A, C until one returns listings: B
first, because it is the closest to a request of Facebook's own (review,
Dec 22 2026: a bare request from the owner's session might look unlike
the page's). B waits up to 5 s for a request of Facebook's to copy.
If that search answers, the same test measures how far back searches reach
(the owner's choice, Dec 22 2026; at most nine more requests): a narrow
word ("ktm") and a price band of the first search ($4,000 and up), newest
first, each until Facebook's padding, two days back or three pages; and
the first search in Facebook's "Suggested" order, up to three pages. Is
the ~100-result cap a count (then narrower searches reach further back) or
a time? How many listings does "Suggested" really give (a probe got 15 and
an empty second page)? The owner's idea for a second view rests on the
last: a fast page like Today's picks from several "Suggested" searches in
parallel, on topic but in no order of date, probably separate from Fresh. The owner then only searches once as
usual, opens Today's picks and copies the debug report. Nothing else of
Fresh is built before that report shows a way that works. The way that
works is the one Fresh uses.
**If none of A-C works, this design stops here** and approach B (below) is
built instead. If only B/C work, Fresh needs one request of Facebook's on
the page before it can ask (the home page makes several as it loads; its
feed's first "load more" comes ~5 s in), so Facebook's grid is hidden only
after that. How long a recipe lasts (a later session, a Facebook deploy) is
unknown and can't be probed in a day: a failing recipe is forgotten and
learned again (see "When asking fails").

## Measured by the test build (Dec 22 2026, the owner's debug report)
- **Asking from the home page works.** "dirt bike", newest first: 24
  listings in 0.85 s, 22/23 in order, with the session's parameters copied
  from one of Facebook's own requests on the page (way B). B answered
  first, so A2, A and C are untested. Requests took 0.5-3.3 s each.
- **"Suggested" gives 15 listings a search, all on topic.** "dirt bike":
  15 dirt bikes, 6.8 h to 8.9 days old (an 8-number day list), $750 to
  $10,000, in no order of age. The second page came back empty, as in the
  earlier probe, though Facebook's own search page loaded 12 pages of 24 in
  the same report: why is unknown (the reader takes the last `page_info` in
  an answer; the feed's own may be another).
- **A narrow word doesn't narrow a newest-first search.** "ktm": 72
  listings in 3 pages covering 16.4 h, among them "1979 Honda 1990",
  "E Ride Pro", "q50 front fender liners": sorted by date, Facebook treats
  the word as a loose category.
- **A price band reaches further back.** "dirt bike" at $4,000 and up
  (bounds are in cents: lowest price returned $4,000): 72 listings in 3
  pages, 71/71 in order, back to 25.8 h without reaching the padding, on
  topic ("2026 Yamaha YZ450F", "2025 Stark Varg EX"). The unbanded search
  ended at 17 h, so the cap is a count (about 100 a search), not a time:
  each band gets its own.

## My picks: the page built first (the owner's choice, Dec 22 2026)
After the measurements the owner asked for "a much faster today's picks
type page that loads fast by doing multiple searches in parallel for 'dirt
bike', 'mountain bike', 'emoto', etc."; sorting by date isn't required
("that's fine with me"), and it is separate from Fresh. Chosen: **My picks
first, Fresh afterwards as another tab on the same grid.**

- **What:** the home page's switch reads `My picks | Today's picks` (Fresh
  joins it later). My picks runs one "Suggested" search per search word,
  all at once, and shows the pooled results: about 15 on-topic listings a
  word, up to about nine days old, in a second or two. One request per
  word each time it is opened or "Check again" is clicked.
- **Order (my call):** one card per listing, newest first. The whole set
  is small and arrives together, so date order costs only waiting for the
  slowest search (a search not answered within 4 s goes after what is
  drawn; drawn cards never move).
- **Search words (my call):** one setting, "My searches", one per line,
  default `dirt bike` and `mountain bike`. Specific words (brands, models,
  "emoto") work here, unlike in newest-first searches.
- **Everything else is the Design below, unchanged:** every rule applies
  before a card is drawn; a card waits for its photo check; once drawn it
  stays until ×, and × closes up the grid; left-out listings are in the
  hidden list and the pill; "new since" the last look; "Check again";
  what happens when asking fails; the card; a click opens a new tab; the
  debug report (section `picks`). What doesn't apply: Facebook's padding,
  reading several pages, and drawing only what no slower search can
  precede (there is one page a word, in no order).
- **Asking:** way B, so My picks needs one request of Facebook's on the
  page first (the home page makes several as it loads): Facebook's grid is
  hidden once the first answer is in.
- **As built (Dec 22 2026), where it differs from the above:**
  - A settings change never asks Facebook: new filters judge again what is
    there; changed search words (or a longer "Listed within") mark the page
    "click Check again". The settings save while you type, and each save
    would have searched for half a word.
  - While My picks is selected, the extension doesn't write its filters
    into Facebook's address on the home page (that reload asked the
    searches again); switching to Today's picks does.
  - With no way of getting the session's parameters remembered, the first
    search word is asked alone, and the others only if it was answered.
  - Facebook's rows and its load marker are hidden by their own selectors
    as well as through their common parent: a marker left drawn below My
    picks came into range at the end of the page and Facebook loaded on.
  - A listing whose photo can't be checked (filter not working) or whose
    title can't be read yet is drawn after 10 s anyway; the first kind is
    counted in "weren't checked".
  - After the owner's first look (28 listings for two words; Facebook's
    heading and loading tiles left below the cards): "Suggested" is asked
    without a date limit unless "Listed within" is set; scrolling near the
    end asks each search's next page (first a Show more button; the owner:
    "make it feel like today's picks"); My picks goes first in the feed's own
    column, and everything else in that column is hidden while it shows.
  - After a review of the first build: at most 8 search words are asked;
    nothing is judged or sent away from the home page (a run cut short is
    asked again on return); a refusal by Facebook forgets the recipe, not
    the way that had worked, so nothing more is sent until a search page
    has been seen again; the wait for a request of Facebook's to copy is
    counted from when the page has loaded; the photos of all listings go
    for checking together.
- **To find out while building:** whether "Suggested" can be read past 15
  (the debug report says how many pages each search gave); whether a price
  band gives a "Suggested" search another 15.
- **Fresh, later:** the Design below as written (newest-first searches,
  merged, about the last day), now with price bands as a way further back,
  and with broad words only. It gets its own plan when My picks works.

## Approaches considered
- **A. A merged feed drawn by the extension** (chosen by the owner). The
  extension sends the searches itself, merges them and draws its own cards.
  Fastest, one page, sorted by date; the most work, and it depends on the
  shape of Facebook's request.
- **B. One-click newest-first searches drawn by Facebook.** A button per
  search word opens Facebook's own search, with interests mode applied there
  and loading stopped at the padding. Small and robust, but one word per
  page, nothing merged, and it loads at Facebook's pace (a page of 24 every
  1–3 s). Kept as A's fallback: a plain link per search word.
- **C. B now, A later.** Rejected by the owner in favour of A directly.

## Design

### What the owner decided
- **Where:** a switch at the top of the Marketplace home page,
  `Fresh | Today's picks`. Fresh takes the place of Facebook's grid; the
  switch remembers the last choice.
- **New since last look:** a line across the grid, "New since 9:40 am",
  with newer listings above it and earlier ones below; the extension's pill
  shows the count of new matches.
- **Clicking a card** opens the listing in a new tab; Fresh stays as it was.
- **After ×** the grid closes up: every later card slides one place
  forward, so the order stays by date and there's no hole.

### My calls (the owner heard the first three and didn't object; the rest are mine)
- **Search words:** a new setting, "Fresh searches", one search per line,
  default `dirt bike` and `mountain bike`. Separate from the interest lines
  (those describe photos; these are typed into Facebook's search).
- **Filters:** every existing rule applies, decided from the listing's data
  before a card is drawn; listings that fail are left out (no ghosts, no
  gaps). × on a Fresh card dismisses exactly as on Facebook's cards (same
  store, same learning from the photo). "Hide sponsored" has nothing to
  do: the answers hold no ad units, and only listings become cards. "Hide
  ships to you" reads the listing's `delivery_types`: seen on a "dirt
  bike" page of 24 were `IN_PERSON` (22), `IN_PERSON+DOOR_PICKUP` (1) and
  `IN_PERSON+PUBLIC_MEETUP+DOOR_PICKUP+DOOR_DROPOFF` (1); `SHIPPING_ONSITE`
  appeared in an earlier answer. A listing with a shipping value and no
  `IN_PERSON` counts as shipped.
- **A card is drawn only with a final verdict:** its photo checked (and its
  title, when "Judge interests by" is "photo and title"). If the image
  filter is loading or not working, Fresh waits up to 10 s, then draws the
  cards unchecked with a line saying so ("never hold a card hostage").
- **Once drawn, a card stays** until the owner removes it with ×. Verdicts
  that change later (look-alikes of a new dismissal, learned categories, a
  late title check, the filter coming back) apply at the next "Check again"
  or visit, not to cards on screen.
- **The request's other filters** aren't taken from the page the recipe was
  learned on: price bounds, category, condition and availability are set to
  what a plain search sends (values from the home-page probe); the
  extension's own price and "pickup only" settings apply as rules on the
  data, as everywhere. Location and radius stay as captured: Facebook's own
  location at the last search. Every search page visited replaces the
  recipe, so a location changed in Facebook takes effect after the next
  search; the extension's distance rule applies on top either way.
- **Left-out listings can be seen and rescued:** the pill shows
  "N new · M hidden"; the hidden-listings panel lists what Fresh left out,
  from the data (title, price, why), with the same Show and Always buttons.
  Show draws the card at its place by date (the owner's own action, so
  later cards may shift).
- **Depth:** each search is read until the padding starts, the listings get
  older than "Listed within" (when set), or 6 pages, whichever comes first.
- **First time:** the page opens on Today's picks until the owner clicks
  Fresh once; after that the last choice is used.
- **Learning the request:** whenever Facebook sends a search request on any
  Marketplace search page, the extension keeps its recipe (query id,
  variable shape, non-token parameters) in `chrome.storage.local`, replacing
  the last one. To ask, it takes the session tokens from a request Facebook
  made on the current page and the recipe's variables with the search text,
  cursor, sort and day list filled in (day list computed: today's day number
  back as far as "Listed within", 7 days when that's "any time"). With no
  recipe yet, Fresh says so and links to a search; the recipe is learned as
  that page loads more.
- **Streaming without moving cards:** pages arrive at different times, and
  one search's second page can be newer than another's first. A card is
  drawn only once nothing newer can still arrive: up to the oldest listing
  that every still-loading search has reached. Past that point Fresh shows
  placeholders until the slower search catches up.
- **Duplicates:** one card per listing id; the existing repeat rule (same
  title, price and place) applies too.
- **Sold and pending:** sold listings are left out; pending ones show with
  a small "Pending" tag.
- **"Last look":** stored when Fresh is opened. A visit less than 10
  minutes after the last one keeps the earlier mark, so a reload doesn't
  wipe out "new".
- **Check again:** a button reloads the searches. Nothing reloads by itself.
- **While Fresh is on,** Facebook's grid is hidden (`display: none`, so its
  load marker is out of range and it stops loading) and the extension's
  look-ahead does nothing.
- **When asking fails** (no recipe, an error status, an answer with no
  listings on the first page): Fresh shows what went wrong and a plain link
  per search word to Facebook's own newest-first search; a failed recipe is
  forgotten so the next search page teaches a new one.
- **Card:** photo, price, title, place, the age label, ×; the same size as
  Facebook's cards on the page.
- **Debug report:** a `fresh` section: per search word the pages read, each
  page's time and listing count, why reading stopped, how many passed each
  rule; no tokens or location values.

### Left to the builder
- How Fresh cards reuse the rule code: calling `evaluate` and the image
  queue with data built from the answer (preferred: no DOM parsing), or
  drawing cards the existing card pipeline recognizes.
- Where the switch and grid attach in Facebook's page, and how the grid
  sizes its columns to match.
- The split between `page-hooks.js` (capture, send) and `content.js`
  (merge, rules, draw), and the events between them (JSON text, as for the
  listing dates).
- Which of Facebook's requests on the home page supplies the session
  tokens, and which body parameters count as tokens.
- Mock-server support for a search request that answers by its variables
  (search text, cursor, sort), with padding after the real results.

## Tests (headless Chrome, mock Facebook, as the existing ones)
- Two searches merged: newest first, one card per id, the padding left out.
- A slow second search: cards never move or disappear once drawn.
- Every rule applies (distance, price, keyword, dismissed, "Listed within",
  a photo that isn't an interest); × dismisses, the card goes and the grid
  closes up in date order.
- "New since" line and the pill's count on a second visit; a reload within
  10 minutes keeps the mark.
- A card isn't drawn before its photo verdict; with the image filter
  failing, cards appear unchecked after the wait, with the notice.
- A dismissal's look-alikes stay on screen until "Check again".
- The hidden panel lists the left-out listings; Show draws the card at its
  date; Always keeps it on the next check.
- A recipe learned on a search with a price cap or category asks without
  them.
- No recipe / failing request: the message and the links, no blank page.
- The recipe is learned on a mock search page and holds no tokens.
- Switch: remembers the choice; Today's picks comes back untouched;
  Facebook's grid doesn't load while Fresh is on.
- Cards open in a new tab.
