// What the mock Facebook answers to a Marketplace search request (Fresh:
// test/fresh-ask.test.mjs). Like Facebook: 24 listings a page, newest
// first, and after a search's real results the pages go on with unrelated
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
export const FIXTURES = { "dirt bike": dirt, "mountain bike": mountain, "ktm": ktm, "dirt bike $": dirtDear };

const padding = (k) => mk(990000 + k, `Plumber ${k}`, 60 + (k % 10) * 60, { place: "Aurora, CO" });
const ERROR = JSON.stringify({ error: 1357004, errorSummary: "Sorry, something went wrong", errorDescription: "Please try again" });

function fbListing(f, nowS) {
  const [city, state] = f.place ? f.place.split(", ") : [];
  const l = { __typename: "GroupCommerceProductItem", id: f.id, marketplace_listing_title: f.title, creation_time: nowS - f.ageS,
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
  const { query, cursor, sort, priceMin } = describeSearch(params);
  const m = /^p(\d+)$/.exec(cursor || "");
  const page = m ? Number(m[1]) : 0;
  const nowS = Math.round(Date.now() / 1000);
  // Facebook's own "Suggested" order (no sort asked): 15 listings in no
  // order of age, and nothing after them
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
