// What the mock Facebook answers to a Marketplace search request (My picks
// and Fresh: test/fresh-ask.test.mjs, test/picks.test.mjs). Like Facebook:
// in its own "Suggested" order (no sort asked) a search gives 15 listings
// in no order of age and nothing after them; newest first, 24 listings a
// page, and after a search's real results the pages go on with unrelated
// brand-new listings ("padding"). A request without the test session's
// token or with another query id gets Facebook's error document.
export const SEARCH_QUERY = "CometMarketplaceSearchContentPaginationQuery";
export const TOKEN = "TESTTOKEN", DOC_ID = "777";
const PAGE = 24;

const mk = (id, title, ageS, o = {}) => ({
  id: String(id), title, ageS, price: 1000 + (id % 50) * 10, place: "Denver, CO",
  photo: `https://scontent.xx.fbcdn.net/photos/${id}.jpg`, sold: false, pending: false, delivery: ["IN_PERSON"], ...o
});
// 30 listings each, 10 minutes to about 17 hours old; the two lists' ages
// interleave, and one listing (1005) is in both
const dirt = Array.from({ length: 30 }, (_, i) => mk(1001 + i, `Dirt bike ${i + 1}`, 600 + i * 2100));
const mountain = Array.from({ length: 30 }, (_, i) => (i === 4 ? dirt[4] : mk(2001 + i, `Mountain bike ${i + 1}`, 1500 + i * 2100)));
// a narrow word: 40 listings over six days; a price band of "dirt bike"
// ("<words> $": asked with a lower price bound): 60 listings over 40 hours
const ktm = Array.from({ length: 40 }, (_, i) => mk(3001 + i, `KTM ${i + 1}`, 600 + i * 13277));
const dirtDear = Array.from({ length: 60 }, (_, i) => mk(4001 + i, `Dirt bike, dear ${i + 1}`, 3600 + i * 2380, { price: 4000 + i * 50 }));
// My picks (test/picks.test.mjs)
const emoto = Array.from({ length: 15 }, (_, i) => mk(5001 + i, `Emoto ${i + 1}`, 900 + i * 2100));
const slow = Array.from({ length: 6 }, (_, i) => mk(6001 + i, `Slow bike ${i + 1}`, 300 + i * 5000));
const PHOTO = (id) => `https://scontent.xx.fbcdn.net/photos/${id}.jpg`;
const odd = [
  mk(7001, "Plain bike", 1000),
  mk(7002, "No photo, price or place", 2000, { photo: null, price: null, place: null }),
  mk(7003, '<img src=x onerror="window.pwned=1">', 3000),
  mk(7004, "Photo from elsewhere", 4000, { photo: "https://example.com/x.jpg" }),
  mk(7005, "Sold bike", 5000, { sold: true }),
  mk(7006, "Pending bike", 6000, { pending: true }),
  mk(7007, "Shipped bike", 7000, { delivery: ["SHIPPING_ONSITE"] }),
  mk(7008, "Twin bike", 8000, { price: 500 }),
  mk(7009, "Twin bike", 9000, { price: 500 }),
  mk(7010, "No date", 0, { noDate: true })
];
const far = [
  mk(7101, "Near and cheap", 1000, { price: 50 }),
  mk(7102, "Near and dear", 2000, { price: 5000 }),
  mk(7103, "Far and cheap", 3000, { price: 50, place: "Salt Lake City, UT" }),
  mk(7104, "Bike parts", 4000, { price: 50 }),
  mk(7105, "Old and cheap", 30 * 3600, { price: 50 })
];
// test/picks-engine.test.mjs: real photos from lab/photos (served by the mock photo host)
const photoBike = ["dirtbike-00", "dirtbike-01", "mtb-00", "mtb-01", "sofa-00", "dog-00"]
  .map((f, i) => mk(7201 + i, "Thing " + (i + 1), 1000 + i * 1000, { photo: PHOTO(f) }));
// a search Facebook gives more than one page of in its "Suggested" order
// (asked without a date limit): 40 listings, 1 hour to 40 days old
const deep = Array.from({ length: 40 }, (_, i) => mk(7201 + i, `Deep bike ${i + 1}`, 3600 + i * 88000));
// "gappy bike": a page of 15, then an empty page that still says there is
// a next one (Facebook's own search page got one, Dec 22 2026), then 10 more
const gappy = Array.from({ length: 25 }, (_, i) => mk(7401 + i, `Gappy bike ${i + 1}`, 3600 + i * 7000));
// "day bike", for "Listed within 24 hours": its three searches give different
// listings. Newest first with the day list: 30 from the last 15 hours, then
// padding; newest first of any age: 48 from 13 to 36.5 hours old, no end;
// "Suggested": 10, one of them from each of the others.
const dayNew = Array.from({ length: 30 }, (_, i) => mk(8101 + i, `Day bike ${i + 1}`, 600 + i * 1800));
const dayAny = Array.from({ length: 48 }, (_, i) => mk(8201 + i, `Any day bike ${i + 1}`, 13 * 3600 + 300 + i * 1800));
const daySuggested = [dayNew[3], dayAny[2], ...Array.from({ length: 8 }, (_, i) => mk(8301 + i, `Suggested day bike ${i + 1}`, 2000 + i * 9000))];
const PAGED = new Set(["deep bike"]);
export const FIXTURES = { "dirt bike": dirt, "deep bike": deep, "gappy bike": gappy, "mountain bike": mountain, "ktm": ktm, "dirt bike $": dirtDear,
                          "emoto": emoto, "slow bike": slow, "odd bike": odd, "far bike": far, "photo bike": photoBike, "nothing": [],
                          "day bike": [...dayNew, ...dayAny, ...daySuggested.slice(2)] };
// how long the mock waits before answering a search
export const SEARCH_DELAY_MS = { "slow bike": 6000 };

const padding = (k) => mk(990000 + k, `Plumber ${k}`, 60 + (k % 10) * 60, { place: "Aurora, CO" });
// what Facebook answered (with a 200) once the account had searched too much (Dec 23 2026)
export const RATE_LIMITED = JSON.stringify({ errors: [{ message: "Rate limit exceeded", severity: "CRITICAL", code: 1675004 }], extensions: { is_final: true } });
const ERROR = JSON.stringify({ error: 1357004, errorSummary: "Sorry, something went wrong", errorDescription: "Please try again" });

function fbListing(f, nowS) {
  const [city, state] = f.place ? f.place.split(", ") : [];
  const l = { __typename: "GroupCommerceProductItem", id: f.id, marketplace_listing_title: f.title, creation_time: f.noDate ? null : nowS - f.ageS,
              is_sold: f.sold, is_pending: f.pending, is_hidden: false, is_live: true, delivery_types: f.delivery,
              marketplace_listing_category_id: "807311116002614", marketplace_listing_seller: { name: "Seller " + f.id } };
  if (f.price != null) l.listing_price = { amount: f.price.toFixed(2), formatted_amount: "$" + f.price.toLocaleString("en-US") };
  if (city) l.location = { reverse_geocode: { city, state } };
  if (f.photo) l.primary_listing_photo = { image: { uri: f.photo } };
  return l;
}

// what the test wants to know about a search request (no token values)
export function describeSearch(params) {
  let vars = {};
  try { vars = JSON.parse(params.get("variables") || "{}"); } catch (e) { /* not JSON */ }
  const brp = (vars.params && vars.params.browse_request_params) || {};
  return { query: vars.params && vars.params.bqf ? vars.params.bqf.query : null, cursor: vars.cursor ?? null,
           sort: brp.commerce_search_sort_by ?? null, days: brp.commerce_search_and_rp_ctime_days ?? null,
           priceMin: brp.filter_price_lower_bound ?? null, priceMax: brp.filter_price_upper_bound ?? null, category: brp.commerce_search_and_rp_category_id ?? null,
           hasToken: params.get("fb_dtsg") === TOKEN };
}

export function searchAnswer(params) {
  if (params.get("fb_dtsg") !== TOKEN || params.get("doc_id") !== DOC_ID) return ERROR;
  const { query, cursor, sort, priceMin, days } = describeSearch(params);
  if (query === "broken bike") return ERROR;
  const m = /^p(\d+)$/.exec(cursor || "");
  const page = m ? Number(m[1]) : 0;
  const nowS = Math.round(Date.now() / 1000);
  // Facebook's own "Suggested" order (no sort asked): 15 listings in no
  // order of age, and nothing after them
  if (query === "day bike") {
    const list = sort == null ? daySuggested : days == null ? dayAny : dayNew;
    const edges = Array.from({ length: PAGE }, (_, i) => page * PAGE + i)
      .map((k) => list[k] || (list === dayNew ? padding(k) : null)).filter(Boolean).map((f) => ({ node: { listing: fbListing(f, nowS) } }));
    const more = sort != null;
    return JSON.stringify({ data: { marketplace_search: { feed_units: { edges, page_info: { end_cursor: more ? "p" + (page + 1) : null, has_next_page: more } } } } });
  }
  if (sort == null && query === "gappy bike") {
    const pages = [gappy.slice(0, 15), [], gappy.slice(15)];
    const edges = (pages[page] || []).map((f) => ({ node: { listing: fbListing(f, nowS) } }));
    const more = page < 2;
    return JSON.stringify({ data: { marketplace_search: { feed_units: { edges, page_info: { end_cursor: more ? "p" + (page + 1) : null, has_next_page: more } } } } });
  }
  if (sort == null && PAGED.has(query) && days == null) {
    const all = FIXTURES[query], edges = all.slice(page * PAGE, (page + 1) * PAGE).reverse().map((f) => ({ node: { listing: fbListing(f, nowS) } }));
    const more = (page + 1) * PAGE < all.length;
    return JSON.stringify({ data: { marketplace_search: { feed_units: { edges, page_info: { end_cursor: more ? "p" + (page + 1) : null, has_next_page: more } } } } });
  }
  if (sort == null) {
    const edges = page ? [] : (FIXTURES[query] || []).slice(0, 15).reverse().map((f) => ({ node: { listing: fbListing(f, nowS) } }));
    return JSON.stringify({ data: { marketplace_search: { feed_units: { edges, page_info: { end_cursor: null, has_next_page: false } } } } });
  }
  const real = FIXTURES[priceMin ? query + " $" : query] || [];
  const edges = [];
  for (let k = page * PAGE; k < (page + 1) * PAGE; k++) {
    edges.push({ node: { listing: fbListing(k < real.length ? real[k] : padding(k), nowS) } });
  }
  return JSON.stringify({ data: { marketplace_search: { feed_units: {
    edges, page_info: { end_cursor: "p" + (page + 1), has_next_page: true } } } } });
}
