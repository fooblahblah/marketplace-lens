# On a search, show what you searched for and things that look like it

> **Superseded (Dec 18 2026): the search rule was removed.** First the
> look-alike step: on a "husqvarna 250" search, every KTM, Gas Gas, Sherco
> and Husqvarna 125/300 scored 0.81-0.90 against the title matches' photos
> and was shown (a photo can't tell one brand or model from another). Then
> titles only: sorted newest first it hid everything (940 hidden, none
> shown), and on "Suggested" the matches ran out after two screens while
> the feed kept loading. Facebook's "Suggested" order alone did nearly as
> well, so a search now shows Facebook's results with the other filters.
> See CLAUDE.md.

## Why
1.2.2 turned "show only my interests" off on search pages. With it on, a
"land cruiser" search had hidden the Land Cruisers: they lost to the everyday
subject "an suv or jeep". With it off, a "stark varg" search shows everything
Facebook sends back, mostly plates and china. Facebook's search is loose.
The owner wants a search to show what they searched for and things related to
it. Matching their interests isn't enough: an unrelated mountain bike in a
"stark varg" search is noise too.

## Goals / non-goals
- Goal: on a search, listings whose **title** has the search words always
  show (unless another filter hides them). Other listings show only if their
  **photo looks like** one of those title matches.
- Goal: if no listing loaded so far has the search words in its title, show
  everything, minus the other filters (as today).
- Non-goal: interests mode on searches. It stays off there, as in 1.2.2.
- Non-goal: recognizing a search from the search text alone (measured below:
  it doesn't work).
- Anti-goal: hiding the thing you searched for. A title match is never hidden
  by this rule.

## Measured (Dec 10 2026, Commons photos, in-browser model, RTX 4090)
- **Photo vs search text** (the typed-description path: base text model +
  adapter): "stark varg" and "talaria" score ~0 against every photo ("talaria"
  is slightly closer to plates). "land cruiser" ranks Land Cruisers only
  slightly above Jeeps and Tacomas (0.064–0.095 vs up to 0.064). Ruled out.
- **Photo vs photo** (the best cosine to a seed photo):

  | Seed | e-motos | gas dirt bikes | road/mtb | Land Cruisers | SUVs/pickups | plates |
  |---|---|---|---|---|---|---|
  | Stark Varg (1 photo) | 0.71–0.85 | 0.63–0.76 | 0.55–0.74 | 0.53–0.63 | 0.56–0.69 | 0.42–0.50 |
  | 3 Land Cruisers | 0.55–0.70 | 0.56–0.65 | 0.55–0.67 | 0.76–0.85 | 0.68–0.81 | 0.41–0.54 |

  A cutoff around 0.7 keeps the related listings and always drops the plates.
  Commons photos are cleaner than Marketplace snapshots, so the cutoff needs
  checking on real searches (debug report).

## Approaches considered
1. **Title words + look-alikes** (picked): the title matches are the examples,
   and other listings are compared with their photos. Related items show,
   unrelated ones don't. Look-alikes can be decided a moment later than title
   matches.
2. Title words only: predictable, but hides related listings whose titles
   don't name the search (a Talaria in a "stark varg" search).
3. Title words + interests: brings back unrelated listings that happen to
   match the owner's interests.
4. Photo vs search text: ruled out by the measurement above.

## Design
- **Search words**: from `?query=`. Lowercase. Split on spaces and
  punctuation. A title matches if it contains every word, each as the start of
  a word ("plate" matches "plates"). Adjacent words also match written
  together ("land cruiser" matches "Landcruiser"). A search page without
  `?query=` (a bare `/search/` path) gets today's behavior.
- **Seeds**: listings on the page whose title matches and whose photo has a
  vector. The content script sends their ids with each `imageScore` request
  (new field `like: [ids]`). The engine adds `likeness` to each result: the
  best cosine between the photo and any seed photo, including seeds in the
  same request.
- **When it applies** (builder's call): the image filter on and **"Show only
  listings matching my interests" on**. That mode means "show only what I'm
  after": your interests on a feed, your search on a search. With the mode
  off, a search shows everything Facebook sends back, minus the other
  filters, as today.
- **Verdict on a search page with a query**: a title match is shown (other
  filters still apply). Otherwise, if there are seeds and `likeness < 0.7`,
  the listing is hidden with the reason "not like your search" (shown in the
  hidden-listings panel like the other reasons). With no seeds yet, it's
  shown.
- **Seeds arriving later**: when the set of seeds grows, cards that were
  decided against the old set (no seeds, or a lower best likeness) are
  checked again. Their photos are cached, so this is quick. The existing
  layout rules decide how changes on screen are drawn.
- **Moving between a feed and a search, or to a different search, without a
  reload**: verdicts are recomputed, as 1.2.2 already does for interests.
- **Debug report**: each card's likeness and the seed count, for tuning the
  cutoff.

## Left to the builder
- Whether the cutoff is a constant or a setting. Start with a constant (0.7);
  make it a setting only if real searches need it.
- Exact word splitting and stop words (keep it minimal).
- Tests: a mock search page with titled listings over the test photos
  (`lab/photos`, fetched by `lab/fetch-photos.py`), checking that title
  matches show, look-alikes show, and unrelated photos are hidden; the
  no-match fallback; and a seed arriving in a later batch.
