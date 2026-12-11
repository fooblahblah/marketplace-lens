// Search words and title matching (search-match.js): plain node, no browser.
//   node test/search-match.test.mjs
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

const ctx = vm.createContext({ URL });
ctx.globalThis = ctx;
vm.runInContext(readFileSync(resolve(import.meta.dirname, "..", "search-match.js"), "utf8"), ctx);
const S = ctx.MPLENS_SEARCH;

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}: ${what}`); if (!ok) failures++; };
const eq = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(got)}`);

const W = (q) => S.searchWords("https://www.facebook.com/marketplace/boulder/search/?query=" + encodeURIComponent(q));
eq(W("stark varg"), ["stark", "varg"], "two words");
eq(W("  Land-Cruiser "), ["land", "cruiser"], "case, punctuation, spaces");
eq(W("tires for tacoma"), ["tires", "tacoma"], "filler words dropped");
eq(W("for"), [], "only a filler word");
eq(W("&"), [], "only a symbol");
eq(W(""), [], "empty");
eq(S.searchWords("https://www.facebook.com/marketplace/boulder/search/"), [], "no ?query=");
eq(S.searchWords("https://www.facebook.com/marketplace/category/vehicles?query=ktm"), ["ktm"], "search within a category");

const M = (title, q, want) => check(S.titleMatches(title, W(q)) === want, `"${title}" ${want ? "matches" : "doesn't match"} "${q}"`);
M("2024 Stark Varg MX 80hp", "stark varg", true);
M("Talaria xxx/x3", "stark varg", false);
M("Vintage plates", "stark varg", false);
M("LANDCRUISER 80 series", "  Land-Cruiser ", true);    // joined in the title
M("Toyota Land Cruiser", "landcruiser", true);          // joined in the query
M("Floral plates", "plate", true);                      // start of a word
M("Template set", "plate", false);                      // not inside a word
M("Café racer", "cafe", true);                          // accents folded
M("Talaria xxx/x3", "x3", true);
M("", "varg", false);
check(S.titleMatches("anything", []) === false, "no words: no match");

console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
