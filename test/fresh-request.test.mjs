// fresh-request.js: what Fresh needs from one of Facebook's search requests
// (the "recipe": which query, which variables; never the session's tokens),
// how a search is built from it, and how an answer is read. No browser:
//   node test/fresh-request.test.mjs
await import("../fresh-request.js");
const F = globalThis.__mplensFreshRequest;
let ok = true;
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}: ${msg}`); if (!cond) ok = false; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const VARS = {
  count: 24, cursor: "abc", scale: 1,
  params: {
    bqf: { callsite: "COMMERCE_MKTPLACE_WWW", query: "dirt bike" },
    browse_request_params: {
      commerce_enable_local_pickup: true, commerce_enable_shipping: false, commerce_search_and_rp_available: false,
      commerce_search_and_rp_category_id: ["123"], commerce_search_and_rp_condition: "used",
      commerce_search_and_rp_ctime_days: "20700", filter_location_latitude: 40, filter_location_longitude: -105,
      filter_price_lower_bound: 100, filter_price_upper_bound: 50000, filter_radius_km: 402
    },
    custom_request_params: { surface: "SEARCH", search_vertical: "C2C" }
  }
};
const body = (over = {}) => new URLSearchParams({
  av: "1", __user: "1", __a: "1", fb_dtsg: "SECRET", jazoest: "25", lsd: "L", __spin_r: "9",
  fb_api_caller_class: "RelayModern", fb_api_req_friendly_name: "CometMarketplaceSearchContentPaginationQuery",
  server_timestamps: "true", variables: JSON.stringify(VARS), doc_id: "777", ...over
}).toString();

try {
  // --- recipeFrom ---
  const recipe = F.recipeFrom(body(), "/api/graphql/");
  check(recipe && same(Object.keys(recipe).sort(), ["doc_id", "fb_api_caller_class", "fb_api_req_friendly_name", "server_timestamps", "url", "variables"]),
        `a recipe is the five recipe keys and the address (${recipe && Object.keys(recipe).sort()})`);
  check(recipe && recipe.doc_id === "777" && recipe.url === "/api/graphql/" && recipe.variables === JSON.stringify(VARS), "…with the values as sent");
  check(recipe && !JSON.stringify(recipe).includes("SECRET"), "no token in it");
  check(F.recipeFrom(body({ fb_api_req_friendly_name: "MarketplaceCometBrowseFeedLightPaginationQuery" }), "/api/graphql/") === null, "another query: no recipe");
  const noDoc = new URLSearchParams(body()); noDoc.delete("doc_id");
  check(F.recipeFrom(noDoc.toString(), "/api/graphql/") === null, "no doc_id: no recipe");
  check(F.recipeFrom(body({ variables: "{not json" }), "/api/graphql/") === null, "variables that don't parse: no recipe");
  check(F.recipeFrom(body({ variables: JSON.stringify({ params: {} }) }), "/api/graphql/") === null, "variables without a search text: no recipe");

  // --- dayList ---
  const noon = Date.UTC(2026, 11, 22, 17);
  check(F.dayList(7, noon) === "20809;20808;20807;20806;20805;20804;20803;20802", `7 days: 8 day numbers, today first (${F.dayList(7, noon)})`);
  check(F.dayList(1, noon) === "20809;20808", `1 day: 2 day numbers (${F.dayList(1, noon)})`);

  // --- searchBody ---
  const sent = new URLSearchParams(F.searchBody(recipe, { fb_dtsg: "TOKEN2", lsd: "L2", doc_id: "wrong" },
                                               { query: "mountain bike", cursor: null, days: 7, nowMs: noon }));
  const v = JSON.parse(sent.get("variables")), brp = v.params.browse_request_params;
  check(v.params.bqf.query === "mountain bike" && v.cursor === null, "the search text and a null cursor are filled in");
  check(brp.commerce_search_sort_by === "CREATION_TIME_DESCEND", "newest first is added (the recipe's search was on Suggested)");
  check(brp.commerce_search_and_rp_ctime_days === "20809;20808;20807;20806;20805;20804;20803;20802", "the day list is today's");
  check(brp.filter_price_lower_bound === 0 && brp.filter_price_upper_bound === 214748364700 &&
        same(brp.commerce_search_and_rp_category_id, []) && brp.commerce_search_and_rp_condition === null &&
        brp.commerce_search_and_rp_available === true, "price, category, condition and availability are a plain search's");
  check(brp.filter_radius_km === 402 && brp.filter_location_latitude === 40 && brp.commerce_enable_shipping === false &&
        v.params.custom_request_params.surface === "SEARCH" && v.count === 24, "location, radius, delivery flags and the rest stay as captured");
  check(sent.get("fb_dtsg") === "TOKEN2" && sent.get("lsd") === "L2", "the session's parameters are sent");
  check(sent.get("doc_id") === "777" && sent.get("fb_api_req_friendly_name") === "CometMarketplaceSearchContentPaginationQuery",
        "the recipe's keys win over the session's");
  const page2 = JSON.parse(new URLSearchParams(F.searchBody(recipe, {}, { query: "x", cursor: "c1", days: 1, nowMs: noon })).get("variables"));
  check(page2.cursor === "c1" && page2.params.browse_request_params.commerce_search_and_rp_ctime_days === "20809;20808", "a later page: its cursor; 1 day: 2 numbers");
  check(JSON.parse(recipe.variables).cursor === "abc", "the recipe itself is not changed");
  // a recipe learned on a saved search's page (Dec 23 2026, the real page):
  // sent as it was, Facebook ignored the day list (24h: 12 of 821 listings
  // under a day old; a plain search's recipe: ~15 of 24 a page)
  const SAVED = JSON.parse(JSON.stringify(VARS));
  SAVED.params.bqf.callsite = "COMMERCE_MKTPLACE_SAVED_SEARCH_SERP";
  SAVED.params.custom_request_params.saved_search_strid = "10244800416334629";
  const savedRecipe = F.recipeFrom(body({ variables: JSON.stringify(SAVED) }), "/api/graphql/");
  const fromSaved = JSON.parse(new URLSearchParams(F.searchBody(savedRecipe, {}, { query: "emtb", cursor: null, days: 1, nowMs: noon })).get("variables"));
  check(fromSaved.params.bqf.callsite === "COMMERCE_MKTPLACE_WWW" && fromSaved.params.bqf.query === "emtb",
        `a saved search's recipe is sent as a plain search (callsite ${fromSaved.params.bqf.callsite})`);
  check(fromSaved.params.custom_request_params.saved_search_strid == null, "…without the saved search's id");
  check(fromSaved.params.custom_request_params.surface === "SEARCH", "…and the rest of custom_request_params as captured");
  // other sorts and a price band (the debug-mode test of how far back a search reaches)
  const band = JSON.parse(new URLSearchParams(F.searchBody(recipe, {}, { query: "x", cursor: null, days: 7, nowMs: noon, price: [400000, null] })).get("variables"))
    .params.browse_request_params;
  check(band.filter_price_lower_bound === 400000 && band.filter_price_upper_bound === 214748364700 && band.commerce_search_sort_by === "CREATION_TIME_DESCEND",
        "a price band: its lower bound, the plain upper bound, still newest first");
  const band2 = JSON.parse(new URLSearchParams(F.searchBody(recipe, {}, { query: "x", cursor: null, days: 7, nowMs: noon, price: [0, 50000] })).get("variables"))
    .params.browse_request_params;
  check(band2.filter_price_lower_bound === 0 && band2.filter_price_upper_bound === 50000, "…or an upper bound");
  const newestRecipe = { ...recipe, variables: JSON.stringify({ ...VARS, params: { ...VARS.params,
    browse_request_params: { ...VARS.params.browse_request_params, commerce_search_sort_by: "CREATION_TIME_DESCEND" } } }) };
  const sug = JSON.parse(new URLSearchParams(F.searchBody(newestRecipe, {}, { query: "x", cursor: null, days: 7, nowMs: noon, sort: "suggested" })).get("variables"))
    .params.browse_request_params;
  check(!("commerce_search_sort_by" in sug), "Facebook's Suggested order: no sort key at all, even when the recipe had one");
  const anyAge = JSON.parse(new URLSearchParams(F.searchBody(recipe, {}, { query: "x", cursor: null, days: null, nowMs: noon, sort: "suggested" })).get("variables"))
    .params.browse_request_params;
  check("commerce_search_and_rp_ctime_days" in anyAge && anyAge.commerce_search_and_rp_ctime_days === null,
        "no days asked: no date limit, sent as null as Facebook's own search page does, even when the recipe had one");

  // --- sessionFromPage ---
  const mods = { DTSGInitialData: { token: "ab" }, LSD: { token: "L" }, CurrentUserInitialData: { USER_ID: "42" },
                 SiteData: { client_revision: 9, __spin_r: 9, __spin_b: "trunk", __spin_t: 5, hsi: "77", haste_session: "h.1" } };
  const s = F.sessionFromPage((name) => { if (!(name in mods)) throw new Error("no " + name); return mods[name]; }, 2);
  check(s && same(Object.keys(s.A).sort(), ["__a", "__rev", "__user", "av", "fb_dtsg", "lsd"]) && s.A.fb_dtsg === "ab" &&
        s.A.av === "42" && s.A.__user === "42" && s.A.__rev === "9" && s.A.__a === "1", "way A: six parameters from the page's modules");
  check(s && s.A2.jazoest === "2195" && s.A2.__comet_req === "15" && s.A2.dpr === "2" && s.A2.__spin_r === "9" &&
        s.A2.__spin_b === "trunk" && s.A2.__spin_t === "5" && s.A2.__hsi === "77" && s.A2.__hs === "h.1" && s.A2.fb_dtsg === "ab",
        "way A2: the same plus jazoest, __comet_req, dpr and the site's spin values");
  check(F.sessionFromPage(() => { throw new Error("no modules"); }, 1) === null, "no modules on the page: null");
  check(F.sessionFromPage((name) => (name === "DTSGInitialData" ? {} : mods[name]), 1) === null, "no fb_dtsg: null");

  // --- sessionFromBody ---
  const sb = F.sessionFromBody(body());
  check(sb.fb_dtsg === "SECRET" && sb.__spin_r === "9" && sb.lsd === "L", "from one of Facebook's requests: its session parameters");
  check(!("doc_id" in sb) && !("variables" in sb) && !("fb_api_req_friendly_name" in sb) && !("fb_api_caller_class" in sb) &&
        !("server_timestamps" in sb), "…without the five recipe keys");

  // --- readAnswer ---
  const listing = (id, o = {}) => ({
    __typename: "GroupCommerceProductItem", id: String(id), marketplace_listing_title: "Bike " + id, creation_time: 1797900000 - id,
    listing_price: { amount: "2500.00", formatted_amount: "$2,500" }, strikethrough_price: null,
    location: { reverse_geocode: { city: "Golden", state: "CO" } },
    primary_listing_photo: { image: { uri: "https://scontent.xx.fbcdn.net/p/" + id + ".jpg" } },
    is_sold: false, is_pending: false, is_hidden: false, is_live: true, delivery_types: ["IN_PERSON"],
    marketplace_listing_category_id: "807311116002614", marketplace_listing_seller: { name: "Sam" }, ...o
  });
  const bare = { __typename: "GroupCommerceProductItem", id: "3", marketplace_listing_title: "No photo" };
  const page = "for (;;);" + JSON.stringify({ data: { marketplace_search: { feed_units: {
    edges: [{ node: { listing: listing(1) } }, { node: { listing: listing(2, { is_pending: true, delivery_types: ["SHIPPING_ONSITE"] }) } }, { node: { listing: bare } }],
    page_info: { end_cursor: "c1", has_next_page: true } } } } }) + "\n" +
    "not json at all\n" +
    JSON.stringify({ data: { node: { id: "3", marketplace_listing_title: "No photo", creation_time: 1797800000, is_sold: true } } });
  const a = F.readAnswer(page);
  check(same(a.listings.map((l) => l.id), ["1", "2", "3"]), `three listings in order, a second copy merged (${a.listings.map((l) => l.id)})`);
  check(same(a.listings[0], { id: "1", title: "Bike 1", t: 1797899999, price: 2500, priceText: "$2,500", place: "Golden, CO",
                              photo: "https://scontent.xx.fbcdn.net/p/1.jpg", sold: false, pending: false, delivery: ["IN_PERSON"],
                              category: "807311116002614", seller: "Sam" }), `every field read (${JSON.stringify(a.listings[0])})`);
  check(a.listings[1].pending === true && same(a.listings[1].delivery, ["SHIPPING_ONSITE"]), "pending and delivery read");
  const l3 = a.listings[2];
  check(l3.price === null && l3.priceText === "" && l3.place === "" && l3.photo === "" && same(l3.delivery, []) && l3.seller === "",
        "no price, place or photo: null and empty strings");
  check(l3.t === 1797800000 && l3.sold === true, "a later copy fills what the first lacked");
  check(a.endCursor === "c1" && a.hasNext === true && a.errors.length === 0, "the next page's cursor");
  // the results' own page_info counts, not another one nested deeper or later
  const nested = F.readAnswer(JSON.stringify({ data: { marketplace_search: { feed_units: {
    edges: [{ node: { listing: listing(1, { photos: { page_info: { end_cursor: "photo-c", has_next_page: false } } }) } }],
    page_info: { end_cursor: "c1", has_next_page: true } } } } }) + "\n" +
    JSON.stringify({ data: { viewer: { suggestions: { edges: [], page_info: { end_cursor: null, has_next_page: false } } } } }));
  check(nested.endCursor === "c1" && nested.hasNext === true, `a page_info nested in a listing or after the results doesn't count (${nested.endCursor}, ${nested.hasNext})`);
  // …also when Facebook sends it in a later part of the answer, by path
  const deferred = F.readAnswer(JSON.stringify({ data: { marketplace_search: { feed_units: { edges: [{ node: { listing: listing(1) } }] } } } }) + "\n" +
    JSON.stringify({ label: "x", path: ["marketplace_search", "feed_units"], data: { page_info: { end_cursor: "c2", has_next_page: true } } }) + "\n" +
    JSON.stringify({ data: { other: { page_info: { end_cursor: null, has_next_page: false } } } }));
  check(deferred.endCursor === "c2" && deferred.hasNext === true, `the results' page_info sent later by path (${deferred.endCursor}, ${deferred.hasNext})`);
  // the results' page_info sent later, after another one inside a listing
  const later = F.readAnswer(JSON.stringify({ data: { marketplace_search: { feed_units: { edges: [{ node: { listing: listing(1, {
      photos: { page_info: { end_cursor: null, has_next_page: false } } }) } }] } } } }) + "\n" +
    JSON.stringify({ label: "x", path: ["marketplace_search", "feed_units"], data: { page_info: { end_cursor: "c3", has_next_page: true } } }));
  check(later.endCursor === "c3" && later.hasNext === true && later.pageInfos.find((p) => p.used).where === "results, sent later",
        `the results' page_info sent later wins over one inside a listing sent first (${later.endCursor}, ${later.hasNext}; ${JSON.stringify(later.pageInfos)})`);
  check(Array.isArray(nested.pageInfos) && nested.pageInfos.length === 3 && nested.pageInfos[0].used, `every page_info seen is listed for the debug report (${JSON.stringify(nested.pageInfos)})`);
  // what a request asked, for the debug report: no place
  const shape = F.shapeOf(JSON.stringify({ count: 24, cursor: "abcdef", params: { bqf: { query: "dirt bike" },
    browse_request_params: { filter_location_latitude: 39.7, filter_location_longitude: -105, filter_radius_km: 402, commerce_search_sort_by: null } } }));
  check(!/39\.7|-105|402/.test(JSON.stringify(shape)) && shape.count === 24 && shape.cursor === "(6 characters)" && shape.params.bqf.query === "dirt bike",
        `a request's variables without the place, the cursor's length only (${JSON.stringify(shape)})`);
  const err = F.readAnswer('{"error":1357004,"errorSummary":"Sorry, something went wrong","errorDescription":"Please try again"}');
  check(err.listings.length === 0 && err.errors[0] === "Sorry, something went wrong" && err.endCursor === null && err.hasNext === false,
        `an error document: no listings, its summary (${err.errors[0]})`);
  const gql = F.readAnswer(JSON.stringify({ errors: [{ message: "x".repeat(300) }] }));
  check(gql.errors[0].length === 120, "a GraphQL error message, cut to 120 characters");
  const html = F.readAnswer("<!DOCTYPE html><html><body>Log in</body></html>");
  check(html.listings.length === 0 && html.errors.length === 0, "a web page instead of an answer: no listings, no exception");
  // "Facebook answered: nothing found" is not "Facebook refused the request"
  const none = F.readAnswer(JSON.stringify({ data: { marketplace_search: { feed_units: { edges: [], page_info: { end_cursor: null, has_next_page: false } } } } }));
  check(none.listings.length === 0 && none.answered === true, "an answer with no listings in it still counts as answered");
  check(a.answered === true && err.answered === false && gql.answered === false && html.answered === false,
        "an answer with listings is answered; an error document, a GraphQL error and a web page are not");
  check(F.readAnswer(JSON.stringify({ errors: [{ message: "no" }], data: { marketplace_search: null } })).answered === false, "data next to an error: not answered");
  check(F.readAnswer("").listings.length === 0 && F.readAnswer(null).listings.length === 0, "an empty answer: no listings");
} catch (e) {
  console.error("FAILED:", e.stack || e.message);
  ok = false;
}
process.exit(ok ? 0 : 1);
