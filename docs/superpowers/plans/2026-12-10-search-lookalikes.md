# Search look-alikes Implementation Plan

> **Superseded (Dec 18 2026): the search rule was removed.** First the
> look-alike step: on a "husqvarna 250" search, every KTM, Gas Gas, Sherco
> and Husqvarna 125/300 scored 0.81-0.90 against the title matches' photos
> and was shown (a photo can't tell one brand or model from another). Then
> titles only: sorted newest first it hid everything (940 hidden, none
> shown), and on "Suggested" the matches ran out after two screens while
> the feed kept loading. Facebook's "Suggested" order alone did nearly as
> well, so a search now shows Facebook's results with the other filters.
> See CLAUDE.md.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a Marketplace search (interests mode on), show listings whose title has the search words, plus listings whose photo looks like one of those; hide the rest as "not like your search".

**Architecture:** A small pure module (`search-match.js`) turns the URL into search words and matches titles. The content script sends the ids of title-matching listings ("seeds") with each `imageScore` request; the engine returns each photo's best similarity to a seed photo (`likeness`). The content script hides non-matching listings below `LIKE_MIN`, and re-checks earlier verdicts when new seeds arrive.

**Tech Stack:** Chrome MV3 extension, plain JS, Transformers.js/ONNX Runtime WebGPU (unchanged), headless Chrome tests over CDP (`test/cdp.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-10-search-lookalikes-design.md`

## Global Constraints

- Work only in the worktree `~/workspace/marketplace-lens-search` (branch `feature/search-lookalikes`); never switch branches in `~/workspace/marketplace-lens` (Chrome loads it).
- Commit per task in the worktree; do not push. The repo is public: no LAN addresses, usernames, tokens.
- Cutoff: `LIKE_MIN = 0.7` (a constant in `content.js`, not a setting).
- Hidden reason key `"not-like-search"`, label `"not like your search"`.
- The rule applies only when: image filter on, `imageInterestsOn` on, on a search page, and the search has at least one word. Otherwise behaviour is exactly as today (interests stay off on searches).
- A title match is never hidden by this rule; block categories, dismissed-photo similarity and every non-image filter still apply to it.
- No seeds yet (no title match among scored listings) → listings are shown.
- Scratch trees go under `~/.cache/claude-scratch/<issue>-<purpose>/`, never `/tmp`.
- Headless engine tests on this machine: `MPLENS_CHROME=/usr/bin/chromium MPLENS_CHROME_ARGS="--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan"`; they need `vendor/` (`scripts/fetch-vendor.sh`) and `lab/photos/` (`python3 lab/fetch-photos.py lab/photos`; Commons rate-limits: on HTTP 429 wait a minute and rerun).

## Review Focus

1. A query with case, punctuation or extra spaces ("  Land-Cruiser ") must match "LANDCRUISER 80 series" — test in Task 1.
2. A query that is only filler words or symbols ("for", "&") or empty → no words → today's behaviour — test in Task 1.
3. Accented text ("Café racer" vs query "cafe") must match — test in Task 1.
4. Switching from one search to another without a reload (pushState) must judge against the new words and drop the old seeds — test in Task 3.
5. A title match whose photo is in a hidden category (a dog titled "Toyota Tacoma") is still hidden by that category — test in Task 3.

---

### Task 1: Search words and title matching (`search-match.js`)

**Files:**
- Create: `search-match.js`
- Modify: `manifest.json` (content script list: `["image-categories.js", "search-match.js", "content.js"]`)
- Test: `test/search-match.test.mjs` (plain node, no browser: load the file with `node:vm` into a context with `globalThis`, `URL`)

**Interfaces:**
- Produces: `globalThis.MPLENS_SEARCH = { searchWords(href: string): string[], titleMatches(title: string, words: string[]): boolean }`

- [ ] **Step 1: Write the failing test** (`check(ok, what)` printing PASS/FAIL like the other tests, exit 1 on failure)

```js
const S = globalThis.MPLENS_SEARCH;   // after vm.runInContext(readFileSync("search-match.js"))
const W = (q) => S.searchWords("https://www.facebook.com/marketplace/boulder/search/?query=" + encodeURIComponent(q));
eq(W("stark varg"), ["stark", "varg"]);
eq(W("  Land-Cruiser "), ["land", "cruiser"]);
eq(W("tires for tacoma"), ["tires", "tacoma"]);       // filler words dropped
eq(W("for"), []); eq(W("&"), []); eq(W(""), []);
eq(S.searchWords("https://www.facebook.com/marketplace/boulder/search/"), []);   // no ?query=
eq(S.searchWords("https://www.facebook.com/marketplace/category/vehicles?query=ktm"), ["ktm"]);
ok(S.titleMatches("2024 Stark Varg MX 80hp", W("stark varg")));
ok(!S.titleMatches("Talaria xxx/x3", W("stark varg")));
ok(!S.titleMatches("Vintage plates", W("stark varg")));
ok(S.titleMatches("LANDCRUISER 80 series", W("  Land-Cruiser ")));   // joined in the title
ok(S.titleMatches("Toyota Land Cruiser", W("landcruiser")));         // joined in the query
ok(S.titleMatches("Floral plates", W("plate")));                     // word start
ok(!S.titleMatches("Template set", W("plate")));                     // not inside a word
ok(S.titleMatches("Café racer", W("cafe")));                         // accents folded
ok(S.titleMatches("Talaria xxx/x3", W("x3")));
ok(!S.titleMatches("", W("varg")));
ok(!S.titleMatches("anything", []));                                 // no words: no match
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node test/search-match.test.mjs`
Expected: fails (search-match.js doesn't exist).

- [ ] **Step 3: Implement `search-match.js`**

`"use strict"`, sets `globalThis.MPLENS_SEARCH`. Normalising (titles and queries alike): `normalize("NFD")`, drop `\p{M}`, lowercase, split on `[^\p{L}\p{N}]+` (u flag), drop empty tokens. `searchWords(href)`: the `query` URL parameter (none → `[]`), normalised, minus `FILLER = ["a","an","the","for","and","or","with","of","in","on","to"]`. `titleMatches(title, words)`: false if `words` is empty. Candidates = the title's tokens plus each adjacent pair joined (`t[i] + t[i+1]`). Every word must be satisfied: word `w[i]` is satisfied if some candidate starts with `w[i]`, or if it belongs to an adjacent query pair (`w[i-1]+w[i]` or `w[i]+w[i+1]`) that some candidate starts with.

- [ ] **Step 4: Add it to the manifest** before `content.js` (see Files).

- [ ] **Step 5: Run the test**

Run: `node test/search-match.test.mjs`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add search-match.js manifest.json test/search-match.test.mjs
git commit -m "Search words and title matching for search pages"
```

### Task 2: The engine scores likeness to seed photos

**Files:**
- Modify: `engine/engine.js` (`score`, ~line 510)
- Modify: `background.js:251-253` (pass `like` through)
- Test: `test/engine.test.mjs` (block 1, right after the model loads and examples are cleared)

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: message `{ type: "imageScore", items, prompts, interests, threshold, like: string[] }` → each result gains `likeness: number` (rounded to 4 places, the best cosine between its photo and any seed photo) when at least one seed has a vector; absent otherwise. Seeds are listing ids; a seed's vector comes from this request's photos or the stored ones; unknown ids are skipped.

- [ ] **Step 1: Fetch test photos if missing** (`ls lab/photos/manifest.json || python3 lab/fetch-photos.py lab/photos`).

- [ ] **Step 2: Write the failing test** in `test/engine.test.mjs` (popup session, same `ask` helper):

```js
const photo = (f) => ({ id: "p-" + f, image_url: "https://scontent.xx.fbcdn.net/photos/" + f + ".jpg", title: f });
const sc = await ask(b, pop.sessionId, { type: "imageScore", prompts: [], interests: [],
  items: ["pickup-00", "pickup-01", "pickup-02", "sofa-00", "house-00"].map(photo), like: ["p-pickup-00", "p-nope"] });
const L = Object.fromEntries(sc.results.map((r) => [r.id.slice(2), r.likeness]));
check(L["pickup-00"] > 0.99, `a seed is like itself (${L["pickup-00"]})`);
check(L["pickup-01"] >= 0.7 && L["pickup-02"] >= 0.7, `pickups are like the pickup seed (${L["pickup-01"]}, ${L["pickup-02"]})`);
check(L["sofa-00"] < 0.7 && L["house-00"] < 0.7, `sofa and house aren't (${L["sofa-00"]}, ${L["house-00"]})`);
const none = await ask(b, pop.sessionId, { type: "imageScore", prompts: [], interests: [], items: [photo("sofa-00")], like: [] });
check(none.results[0].likeness === undefined, "no seeds: no likeness");
```

If a pickup/sofa pair measures on the wrong side of 0.7, report the numbers instead of changing the cutoff.

- [ ] **Step 3: Run it to make sure it fails**

Run: `MPLENS_CHROME=/usr/bin/chromium MPLENS_CHROME_ARGS="--enable-unsafe-webgpu --enable-features=Vulkan --use-angle=vulkan" node test/engine.test.mjs`
Expected: the likeness checks FAIL (likeness undefined); the rest as before.

- [ ] **Step 4: Implement**: `score({ items, prompts = [], interests = [], neutral = null, from = null, like = [] }, forced)`: after `ensure`, `likeV = like.map((id) => vecs.get(id) || photos.get(id)?.v).filter(Boolean)`; per result, if `likeV.length`, `r.likeness = round4(max dot(v, s))`. `background.js`: add `like: msg.like || []` to the `score` body.

- [ ] **Step 5: Run the engine test**: all PASS.

- [ ] **Step 6: Commit**

```bash
git add engine/engine.js background.js test/engine.test.mjs
git commit -m "Engine: score each photo's likeness to given seed photos"
```

### Task 3: The search rule in the content script, plus docs

**Files:**
- Modify: `content.js` — `imageVerdict` (~694), `imageCheck` (~659), `sendImages` (~745), the search helpers (~829-854), the storage listener (~381), `REASONS` (~1059), `imageTimingReport` (~714), start-up (~2259)
- Create: `test/pages/search-cards.html` (same markup as `engine-cards.html`)
- Test: `test/engine.test.mjs` (block 1, replacing the current "a search" section)
- Modify: `README.md`, `popup.html` (the interests note), `CLAUDE.md` (owner section + Tests list)

**Interfaces:**
- Consumes: `MPLENS_SEARCH.searchWords`, `MPLENS_SEARCH.titleMatches` (Task 1); `like` / `likeness` (Task 2).
- Produces (inside `content.js`): `LIKE_MIN = 0.7`; `searchRule(): string[]` (the words when the rule applies, else `[]`); `searchSeeds: Set<string>` (ids of title-matching listings with a done verdict).

- [ ] **Step 1: Write the mock page** `test/pages/search-cards.html`: ids `3000000000000001…`, title line as the longest text line:
  - pickup-00, pickup-06 titled "Toyota Tacoma 4x4" (seeds)
  - pickup-01, pickup-02, pickup-08 titled "Truck for sale"
  - sofa-00..02, house-00, house-01, house-03 titled "For sale"
  - dog-02 titled "Toyota Tacoma dog" (title match in a hidden category)

- [ ] **Step 2: Write the failing tests** (replace the "a search" section; settings already have `imageInterestsOn: true` and `animals`):

```js
// a. no title matches on the page: everything shown, categories still apply
await nav(server.url("engine-cards") + "?query=zzzz"); sc = await settle();
check(tally(sc, "sofa", /^show/) === 3 && tally(sc, "house", /^show/) === 3, "search without title matches: shown");
check(tally(sc, "dog", /animals/) >= 2, "search: dogs still hidden by the animals category");
// b. title matches and look-alikes
await nav(server.url("search-cards") + "?query=toyota%20tacoma"); sc = await settle();
check(tally(sc, "pickup-00", /^show/) + tally(sc, "pickup-06", /^show/) === 2, "title matches shown");
check(tally(sc, "pickup", /^show/) >= 4, "look-alike pickups shown (2+ of the 3 untitled)");
check(tally(sc, "sofa", /not-like-search/) + tally(sc, "house", /not-like-search/) >= 5, "unrelated hidden as not like your search (5+ of 6)");
check(tally(sc, "dog", /animals/) === 1, "a title match in a hidden category is still hidden");
// c. a seed arriving later: fallback-shown cards are checked again
await nav(server.url("search-cards") + "?query=ford%20ranger"); sc = await settle();
check(tally(sc, "sofa", /^show/) === 3, "no seeds yet: sofas shown");
await page.ev(`document.querySelector(".row").insertAdjacentHTML("beforeend", '<div class="c"><a href="/marketplace/item/3000000000000099/"><img src="https://scontent.xx.fbcdn.net/photos/pickup-09.jpg" width="200" height="200"><div>$30</div><div>Ford Ranger XLT clean</div><div>Denver, CO</div></a></div>')`);
sc = await settle();
check(tally(sc, "sofa", /not-like-search/) >= 2, "after the first seed: sofas hidden (2+ of 3)");
// d. another search without a reload: old seeds dropped
await page.ev(`history.pushState({}, "", location.pathname + "?query=zzzz"); document.body.append(document.createElement("i"))`); sc = await settle();
check(tally(sc, "sofa", /^show/) === 3, "new search, no title matches: shown again");
// e. back on the feed: interests apply again (keep the existing check)
// f. interests mode off: a search hides nothing by this rule
```

(`nav` = `Page.navigate` + settle; `cards()` reads the photo from the `<img>` src file name rather than the text line, since titles no longer equal the photo name — adjust `cards()` to `photo: a.querySelector("img").src.split("/").pop().replace(".jpg", "")`. For f: set `imageInterestsOn: false`, revisit b's URL, assert `tally(sc, "sofa", /not-like-search/) === 0`, then set it back.)

- [ ] **Step 3: Run it to make sure it fails**: b, c (after the seed) FAIL.

- [ ] **Step 4: Implement**
  - `searchRule()`: `settings.imageFilter && settings.imageInterestsOn && onSearchPage() ? MPLENS_SEARCH.searchWords(location.href) : []`.
  - `imageVerdict(res, title)`: after the dismissed-similarity check and the interests check, if `searchRule()` has words, the title doesn't match, `res.likeness != null` and `res.likeness < LIKE_MIN` → `{ hide: true, reason: "not-like-search" }`. Callers pass `v.title`.
  - `sendImages`: with words, `like = [...searchSeeds, ...ids of items whose title matches]`; else `[]`. On results, each title-matching item with a good result joins `searchSeeds`; if the set grew, `scheduleSearchRecheck()`.
  - `scheduleSearchRecheck()` (debounced 250 ms): for every done verdict whose title doesn't match and whose `res.likeness` is `undefined` or `< LIKE_MIN`, set `stale = true`; then `reprocessIds` those ids (the existing stale path re-scores while keeping the current verdict on screen).
  - Page changes: replace `interestsAppliedHere`/`syncInterestsForPage` with a rule key `` `${interestsApply()}|${searchRule().join(" ")}` `` (`ruleKeyHere`, `syncImageRulesForPage`); on change: `searchSeeds.clear()`, `imgVerdicts.clear()`, `fullPass()`. Keep the storage listener and start-up setting the key.
  - `REASONS["not-like-search"] = "not like your search"`.
  - Debug report: `imageTimingReport().search = { words, seeds: searchSeeds.size, cards }`, `cards` = up to 80 done verdicts `{ title: first 40 chars, match, likeness }`.

- [ ] **Step 5: Run all affected tests**

Run (engine flags as above): `node test/search-match.test.mjs && node test/engine.test.mjs && node test/holes.test.mjs && node test/partial-row.test.mjs && node test/repeats.test.mjs && node test/engine-start.test.mjs`
Expected: all PASS.

- [ ] **Step 6: Docs**
  - README (interests paragraph): replace "It doesn't apply on search results, where what you searched for decides." with: on a search, it shows listings whose title has your search words, plus listings whose photo looks like one of those; the rest are hidden as "not like your search". If nothing on the page has the words in its title, everything is shown.
  - `popup.html` note: "Not on search results: there, what you searched for decides." → "On search results, your search takes their place: listings named like your search and ones that look like them."
  - CLAUDE.md: the owner paragraph gets the new rule and the measurement (photo vs search text doesn't work: "stark varg"/"talaria" score ~0; photo vs photo with a 0.7 cutoff separates e-motos from plates); Tests list gains `search-match`.

- [ ] **Step 7: Commit**

```bash
git add content.js test/pages/search-cards.html test/engine.test.mjs README.md popup.html CLAUDE.md
git commit -m "On a search, show the title matches and listings that look like them"
```
