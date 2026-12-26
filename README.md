# Marketplace Lens

A Chrome/Brave extension that **enforces filters on Facebook Marketplace desktop web** — the location filter that FB largely ignores on desktop, plus keyword and price rules. It works entirely in your own browser: it reads the listing cards already on the page and hides the ones that don't match your rules. Nothing is sent anywhere.

**Installing it?** Follow **[INSTALL.md](INSTALL.md)**: step by step, with pictures, no technical knowledge needed. Or just [download the latest version](https://github.com/fooblahblah/marketplace-lens/releases/latest/download/marketplace-lens.zip).

## Install (unpacked)

- **From a release** (what most people want): [INSTALL.md](INSTALL.md). The zip on the [Releases page](https://github.com/fooblahblah/marketplace-lens/releases) has everything, including the in-browser image filter's runtime.
- **From a git clone:** run `scripts/fetch-vendor.sh` (needs npm; fetches `vendor/`, the in-browser image filter's runtime, which isn't in git), then in `chrome://extensions` turn on **Developer mode** and **Load unpacked** the clone's folder.
- **Making a release:** `scripts/package.sh` builds `dist/marketplace-lens.zip` from the committed files plus `vendor/`; attach it to a GitHub Release under that name, so the download link above always gets the newest one. `node scripts/install-screenshots.mjs <unzipped folder>` remakes the pictures in INSTALL.md.

## Two ways to open settings

- The **toolbar icon** opens the popup.
- A **launcher pill** sits at the **top-right** of every Marketplace page, just under Facebook's nav bar — click the magnifier to open the same settings panel right there in the page, or the "n hidden" count for the list of what's hidden. It reads "Filters" at rest, shows the hidden count when active, and spins "filtering…" while geocoding. **Drag it** anywhere if it covers something; it stays there (per computer). The **switch** at its right end turns Marketplace Lens off and on (Facebook as it is, for comparing); the pill says "Off" meanwhile.

While the strict radius is geocoding cities, the pill spins and reads **"filtering…"**, then settles to the hidden count — so you can always tell it's working rather than stuck. City lookups run in parallel (up to 5 at once) and are cached, so the first filter on a new area is quick and repeats are instant.

## My picks (a faster home page)

Facebook's "Today's picks" loads about a dozen mostly unrelated listings every few seconds. **My picks** is a second view of Marketplace's home page, picked with the switch in the extension's pill (top right) while you're on the home page: `My picks | Today's` (your choice is remembered). Above the listings: how many there are, when they were checked, and **Check again**.

- It runs each line of **What I'm looking for** (in the settings; one per line, e.g. `dirt bike`, `mountain bike`, `ktm 300`) as a Facebook search, all at once, and shows the results together, newest first. Scrolling near the end asks Facebook for each search's next page, as its own feed does. If "Listed within" is set, only listings that recent are shown. The answers take a second or two; with the image filter on, the photos are then checked before anything is drawn. Up to 8 searches are used.
- Every filter applies before a listing is drawn, including the image filter, so nothing appears and then vanishes. What was left out is in the pill's "hidden" list, with the reason and a Show button.
- The pill counts the listings posted since you last looked ("n new").
- × dismisses a listing as on Facebook's grid. A click opens the listing in a new tab.
- Facebook is asked when you open My picks, click **Check again**, or scroll near the end: one request per search (the very first time, up to four for the first search while it finds out what Facebook accepts). Never on a timer or in the background. If Facebook refuses the searches, nothing more is sent until you have run a search on Facebook yourself again. Changing a filter judges again what is already there; changing your searches waits for Check again.
- Facebook limits how many searches an account can make; go over it and all searching stops working, Facebook's own search page included, for about a day. So My picks uses the same answers again when you come back within 15 minutes (Check again asks anew), counts the searches it sends (hover over the line above the listings), and stops as soon as Facebook says "Rate limit exceeded". It starts again once a search page on Facebook shows listings.
- The first time, My picks needs to have seen one Facebook search: search for anything from Marketplace's search box, scroll once, then go back to the home page. (It learns what Facebook's search request looks like from that, and keeps it in this browser.)

It uses Facebook's own "Suggested" order. With "Listed within" at 24 hours or less, each search is asked in two more ways first: newest first among the last day's listings, and newest first among all of them. Each way finds recent listings the others miss (in one test, 50 mountain bikes instead of 25). Facebook fills up all of these with loosely related listings when it runs short of matches, so a search for one brand also brings others; your filters decide what is shown.

## Filtering vs. re-querying (how it works)

The extension uses **both** approaches, each where it's strongest:

- **Server-side re-query** (Facebook narrows results before they load): **Recency**, **local-pickup-only**, and **price** are written into Facebook's own search URL params (`daysSinceListed`, `deliveryMethod=local_pick_up`, `minPrice`/`maxPrice`). When you change these, the page reloads and FB returns a freshly-filtered result set — so junk isn't just hidden, it's never fetched. Sorting is left to Facebook's own **Sort by** menu, which the extension never changes. This is applied on search and category pages, and re-applied automatically when you click into a new category.
- **Client-side sieve** (hides already-loaded cards): **Radius** and **keywords** stay client-side on purpose. Radius especially — FB's server-side radius is the loose, unreliable thing you're trying to escape, so we ignore it and enforce a strict distance ourselves on what loads.

### Why location can't be a clean server-side re-query

Unlike recency/price/sort, Facebook's **web app** doesn't take a dependable location URL param:

- Appending `latitude`/`longitude`/`radius` to facebook.com is unreliable — the web app tends to override geo query params with your **account's saved location**.
- Actually switching the search *city* requires Facebook's internal location ID (obtained only via its private GraphQL API with auth tokens) — reverse-engineering that is brittle and against FB's terms, so this extension doesn't.
- And FB's radius is the loose one to begin with — re-querying with it wouldn't enforce anything strictly.

So strict client-side radius is the *correct* primary tool for location, not a fallback. As an opt-in best-effort, **"Also steer Facebook's search to this center"** appends your geocoded center + a padded radius to the search URL: when FB honors it you load less out-of-area junk; when it doesn't, the strict radius still enforces. It never strips FB's own geo params.

So: FB does the coarse server-side narrowing it's good at; we do the strict enforcement it's bad at.

## Filters

- **Location → Show only these / Always hide these** — text whitelist / blacklist, one per line (case-insensitive substring).
- **Hide listings that ship** — drops cards that say "Ships to you" instead of a city (on by default).
- **Hide group posts and listings with no city** — drops cards whose city/state can't be read. Posts from Facebook groups show the group's name where the city would be, so they fall under this one; turn it off to see them.
- **Radius (strict mile cutoff)** — set a center (US ZIP or `City, ST`) and a miles value; each city is geocoded once, cached, and anything past the cutoff is hidden. The hard radius FB won't enforce on desktop.
- **Recency → Listed within** — Any time / 1, 4, 8, 12 or 24 hours / 7 days / 30 days. Re-queries Facebook server-side by setting `daysSinceListed` and reloading (Facebook takes whole days, so the hour choices ask it for a day), and also hides older listings itself by when each was posted (Facebook ignores `daysSinceListed` on **Today's picks**). A listing whose date isn't in Facebook's data stays. Works on any results surface — **Today's picks**, a **category**, or a **search** — but not on item pages. The popup's status line tells you live whether it's *active on this page*, *will apply here*, or *needs a results page*. (FB has no "older than N". Cards show no date, but Facebook's data behind them does: see **listing dates** below.)
- **Local pickup only** — server-side, via FB's own params (also search/category pages). There's no sort setting: Facebook's own **Sort by** menu does it, and the extension leaves your choice there alone (an earlier "Sort newest first" setting duplicated it and fought it on searches).
- **Keywords → Must include / Exclude** — matched against the whole card text.
- **Price Min / Max** — pushed to FB server-side *and* enforced locally as a backstop.
- **Display → Hidden listings** — **Close the gaps** (default): hidden listings disappear and the rest close up, with no gaps and without touching Facebook's own layout (cards are moved visually; Facebook keeps loading more as you near the end). **Cover with a tile** keeps a hidden listing's slot and lays a plain tile over it naming the reason, with a **show** link. **Remove** takes the listing out entirely, which leaves gaps at the ends of rows: Facebook's feed is made of separate row containers that can't be reflowed.
- **Display → Debug mode** — logs timings to the console and saves a diagnostic report in the extension's local storage every 20 seconds. Off by default.
- **The "n hidden" count** on the launcher pill opens a list of what's hidden on the page, with thumbnails, price and reason. **Show** reveals a listing until you reload; **Always** never hides it again (it also undoes a dismissal). Clear the always-shown list in the popup.
- **Display → Tidy layout** — collapses the gaps left behind when cards are hidden (helps most on the masonry home feed). Best-effort layout override; toggle off if any page looks wrong.
- **Display → Badge** — bottom-right counter showing hidden count, radius, and recency window when active.
- **Hidden listings → Hide sponsored listings** — hides Facebook's ad tiles (the tiles in the listing rows labelled "Ad") and any listing card labelled "Sponsored".
- **Hidden listings → ×** — hover a listing and click × to dismiss it for good. An **Undo** toast appears for a few seconds. **Restore all** brings every dismissed listing back.

- **Listing dates** (Display → *Show when each listing was posted*, on by default) — how long ago each listing was posted, at the top right of its photo (*20m*, *5h*, *3d*, *2w*, *4mo*, *1y*; under a day old is highlighted; hover for the date and time). Facebook doesn't show it on the cards, but every listing in its data has a `creation_time`: `page-hooks.js` reads it from the listings embedded in the page and from each "load more" answer.

Changes save automatically. Server-side ones reload the page; client-side ones apply live.

## How the radius works

FB doesn't expose per-listing GPS in the feed, so the extension geocodes the **city/state text** on each card:

- Places are looked up via **Open-Meteo** geocoding; US ZIP centers via **Zippopotam**. Both are free and need no API key.
- Every lookup is **cached** in local storage, so after the first scroll through an area there are essentially no further network calls. A short queue keeps requests polite.
- Distance is a haversine from your center to the **city centroid**. So the cutoff is enforced at city granularity — a town whose center is 18 mi out is hidden under a 15 mi radius even if its edge is closer. For most "keep it local" use this is exactly what you want; if you need a town that straddles your line, nudge the radius up a couple miles or whitelist it by text.
- While a card's city is being geocoded, the card stays invisible (its space is kept, so the grid doesn't jump), then appears or collapses. Cached cities are instant. If a lookup fails (network trouble), the card is shown and the lookup retried a minute later.

## Image filter (on your own computer)

Some listings only stand out by their photo. Turn on **Hide listings by their photo** and the extension scores each listing's thumbnail on your own computer's graphics chip, against descriptions ("a photo of a woman in a bikini or swimsuit") and against listings you've dismissed. Nothing is installed and no photo leaves your computer. Every × teaches it: photos like the ones you dismiss get hidden too.

Click **Test** once: the image model (SigLIP 2 base, 372 MB) downloads from Hugging Face and is cached. Descriptions you type yourself need its text half too (283 MB, downloaded the first time one is used); the built-in ones don't. **Judge interests by** is photo only by default; "photo and title" (experimental) also reads the title of a listing whose photo passed, and hides it if the title is clearly something else. (A "title only" choice was tried and removed: titles alone did poorly.) The text model can run in full precision on the graphics chip (storage.local `engineText: "gpu"`, 1.1 GB), which reads titles far better, but its adapter (`model/text-adapter.bin`) was fitted on the 8-bit model and typed interests came out wrong through it: it needs refitting first. Cards stay invisible until scored (typically well under a second); if the filter can't run, cards are shown and it's retried 30 seconds later. Each hidden card's scores are in its `data-mplens-img` attribute, for tuning the two thresholds.

Pick what to hide with the **Hide photos of** checkboxes: *women posing or modelling clothes*, *animals and pets*, *houses and property*. Each is a set of descriptions measured on real listings. Add your own under **Also hide photos of** (one per line, e.g. "a photo of baked goods"). **Show only what I'm looking for** turns it around: a listing's photo must look like something on your **What I'm looking for** list, or it's hidden as "not what you're looking for". The list is written as searches, which the photo model mostly doesn't know ("emtb", "husqvarna te250"), so the extension translates each line (`wanted.js`) and the settings show into what: "husqvarna te250 → photos that look like a dirt bike". It can't tell brands apart. A name it can't place is marked. Under **Advanced** you can write your own photo descriptions instead, and **Not these** lists things that look like it but aren't: they compete with the list, so with "dirt bike" on it, "a photo of a street motorcycle", "a photo of a cruiser motorcycle" and "a photo of a scooter" keep those out (without them they pass as dirt bikes). The list doesn't apply on search results: there you get Facebook's results in the sort you pick, with your other filters. (Earlier versions kept only listings named like the search, or whose photo looked like one; Facebook's own "Suggested" order did as well, and the rule hid nearly everything sorted newest first.) **Match at least** sets how sure it must be (0–1). **Also hide what I keep dismissing** learns categories from your × clicks: every photo seen is labelled with an everyday subject (a dog, a cabin, collectibles…) and when you've dismissed at least 3 photos of a subject (or a group, like animals) and they're a third or more of those you've seen, that subject becomes a learned category, listed in the popup with its evidence and a switch. Subjects you browse for never qualify, because you keep far more of them than you dismiss. Listings you dismiss with × also count directly: a listing whose photo is at least **Like a dismissed one** similar to one you dismissed is hidden too, which mainly catches the same listing posted again.

It needs WebGPU: current Chrome on most laptops and desktops with a graphics chip from the last several years, and Macs with Apple silicon. If Chrome's **Settings → System → Use graphics acceleration when available** is off, turn it on and relaunch. Without WebGPU the popup says so: running the model on the CPU would take about a second per photo. Measured: ~50 ms per photo on an Intel Arc laptop chip, ~20 ms on an M4 Pro, ~4 ms on an RTX 4090.

### How the model was made

The browser runs SigLIP 2 *base*, translated into the terms of the much larger SigLIP 2 *so400m* by an "adapter" fitted on public photos (COCO, Stanford Cars; nothing from anyone's browsing). Earlier versions sent photos to a GPU server running so400m itself; on 1,384 Marketplace photos the browser agreed with it 93.5% of the time in "show only my interests" mode and 99.1–99.6% on the built-in categories (89–98% with descriptions you type). That server ([`server/`](server/README.md)) is now only the tool that measures the model and rebuilds `model/` (`server/probe_*.py`, `scripts/export-browser-model.sh`, which need a machine with an NVIDIA GPU); the extension doesn't use it. The model runtime (`vendor/`, ~28 MB) isn't in git: run `scripts/fetch-vendor.sh` after cloning.

**Hide listings without a photo** (under Hidden listings, on by default) works with or without the image filter.

## No flash of unwanted listings

The content script runs at `document_start` and immediately puts a gate class on the page. While it is up, `content.css` keeps every listing card transparent until the script has checked that card, so cards your filters reject are never painted. A `MutationObserver` checks only the cards Facebook inserts or changes, instead of rescanning the whole page.

## Remembered hidden listings

Two lists are kept in `chrome.storage.local` (this browser only), separately:

- **Dismissed** — listings you removed with ×. They stay hidden whatever your filters say, until you restore them.
- **Remembered from filters** — IDs of listings your filters rejected, so they are hidden instantly next time without waiting on a city lookup. The list is tagged with your current filter rules and discarded as soon as any rule (or the radius center) changes. Entries expire after 7 days, so a listing whose price later drops gets re-checked. Listings hidden only because their location couldn't be read are never remembered, since the card may simply not have finished loading.

Both counts, with buttons to clear each, are in the **Hidden listings** section of the settings.

## How the rest works / limitations

- It finds listing cards via their `/marketplace/item/` links, reads the visible text, and parses price / title / location, then hides cards (collapsing the grid cell) that fail your rules.
- Location matching is **text-based on the city/state shown on the card**, not true GPS-radius. FB doesn't expose per-listing coordinates in the feed, so a whitelist of towns is the reliable lever. For a strict radius, list every nearby town you'll accept.
- Location parsing is tuned for `City, ST` / `City, Country` formats. Unusual formats may read as "unknown."
- Facebook's HTML changes often. If a future FB update breaks parsing, the selectors in `content.js` (the `ITEM_SEL` constant and `parseCard`) are where to adjust.

## Files

| File | Role |
|------|------|
| `manifest.json` | Extension config (MV3) |
| `content.js` | Reads cards + applies filters on the page |
| `content.css` | Hides filtered cards + styles the badge |
| `page-hooks.js` | Runs in the page's own context: keeps Facebook loading when hidden cards leave gaps; sends My picks' searches |
| `fresh-request.js` | Builds a Marketplace search request from a learned one and reads its answer |
| `picks.js`, `picks-pool.js`, `picks-plan.js` | My picks: the home page's switch and grid; pooling the searches' answers; which page of which search to ask next |
| `background.js` | Service worker: geocoding (caches city → lat/lon) and image filter requests |
| `engine/`, `offscreen.html` | The image filter: the model on this computer's graphics chip |
| `model/`, `vendor/` | The image filter's adapter files, and its runtime (`vendor/`: `scripts/fetch-vendor.sh`) |
| `popup.html/.css/.js` | The filter control panel |
| `icons/` | Toolbar icons |
| `server/` | Tools that measured and built `model/` (not used by the extension) |
