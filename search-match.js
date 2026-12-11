/* Marketplace Lens — the words of a Marketplace search, and whether a
 * listing's title has them (content.js; test/search-match.test.mjs).
 * Case, punctuation and accents are ignored; a word matches the start of a
 * word ("plate" matches "plates", not "template"); two words also match
 * written together, either way ("land cruiser" / "Landcruiser"). */
"use strict";
(() => {
  const FILLER = new Set(["a", "an", "the", "for", "and", "or", "with", "of", "in", "on", "to"]);
  const tokens = (s) => (s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .split(/[^\p{L}\p{N}]+/u).filter(Boolean);

  function searchWords(href) {
    let q;
    try { q = new URL(href).searchParams.get("query"); } catch { return []; }
    return tokens(q).filter((w) => !FILLER.has(w));
  }

  function titleMatches(title, words) {
    if (!words || !words.length) return false;
    const t = tokens(title);
    const cands = t.concat(t.slice(1).map((x, i) => t[i] + x));
    const has = (w) => cands.some((c) => c.startsWith(w));
    return words.every((w, i) => has(w) ||
      (i > 0 && has(words[i - 1] + w)) || (i + 1 < words.length && has(w + words[i + 1])));
  }

  globalThis.MPLENS_SEARCH = { searchWords, titleMatches };
})();
