// "What I'm looking for" (wanted.js): each line as a Facebook search and as
// a photo description. Plain node.
//   node test/wanted.test.mjs
import { readFileSync } from "node:fs";
import "../wanted.js";
const W = globalThis.MPLENS_WANTED;
let ok = true;
const check = (c, m) => { console.log(`${c ? "PASS" : "FAIL"}: ${m}`); if (!c) ok = false; };
const texts = JSON.parse(readFileSync(new URL("../model/meta.json", import.meta.url))).texts;
const CASES = {
  "a dirt bike": ["dirt bike", "Dirt Bikes", "electric dirt bike", "emoto", "e-moto", "surron", "Sur-Ron light bee", "talaria", "husqvarna te250", "ktm 300", "\"husqvarna\" 250", "yz450f", "enduro", "a photo of a dirt bike"],
  "a mountain bike": ["mountain bike", "mtb", "stumpjumper", "yeti sb130", "transition smuggler", "enduro mtb", "full suspension mountain bike"],
  "a mountain bike or e-bike": ["emtb", "e-mtb", "electric mountain bike", "ebike", "specialized levo"],
  "bicycle or motorcycle parts": ["dirt bike parts", "mountain bike parts", "surron battery", "ktm exhaust", "mtb forks", "electric mountain bike parts"],
  "riding gear or a helmet": ["motocross gear", "riding gear", "dirt bike boots"],
  "a helmet": ["helmet", "mtb helmet"],
  "a kayak": ["kayak"], "an anvil": ["anvil"], "kayaks": ["kayaks"], "furniture": ["furniture"],
  "a husqvarna chainsaw": ["husqvarna chainsaw"], "a street motorcycle": ["street motorcycle"], "a mountain bike rack": ["mountain bike rack"],
  "a ski helmet": ["ski helmet"], "husky puppies": ["husky puppies"], "an iphone xr 128gb": ["iphone xr 128gb"], "a yeti cooler": ["yeti cooler"]
};
for (const [want, lines] of Object.entries(CASES)) {
  const bad = lines.filter((l) => W.photoFor(l).photo !== "a photo of " + want).map((l) => `${l}: ${W.photoFor(l).photo}`);
  check(!bad.length, `photos of ${want}: ${lines.join(", ")}${bad.length ? "  WRONG " + bad.join("; ") : ""}`);
}
check(W.photoFor("honda 300").unsure && W.photoFor("yeti").unsure && !W.photoFor("ktm 300").unsure && !W.photoFor("kayak").unsure, "names it can't place are marked");
check(W.photoFor("  ") === null, "an empty line is nothing");
const s = (o) => ({ mySearches: ["husqvarna te250", "mountain bike", "emtb", "electric mountain bike", "Emtb"], imageInterests: [], interestsOwn: false, ...o });
check(W.interests(s()).join("|") === "a photo of a dirt bike|a photo of a mountain bike|a photo of a mountain bike or e-bike", "each description once");
check(W.searches(s()).join("|") === "husqvarna te250|mountain bike|emtb|electric mountain bike", "each search once, as typed");
check(W.searches({ mySearches: ["a photo of a dirt bike"] })[0] === "dirt bike", "a description on the list is searched without \"a photo of\"");
check(W.interests(s({ interestsOwn: true, imageInterests: ["a photo of a boat"] })).join() === "a photo of a boat", "own descriptions replace the list's");
check(W.interests(s({ interestsOwn: true })).length === 3, "none written: the list's");
check(W.BUILT_IN.every((t) => texts.includes(t)) && W.DEFAULT.every((l) => texts.includes(W.photoFor(l).photo)), "the default list and the translations need no text model");
const bikes = s(), wrong = (t, o = bikes) => W.wrongTitle(t, o);
check(["Monkeylion Women's Black MTB Shorts", "Monkeylion Men's Green Bio MTB Shorts", "Fox jersey", "Giro crue ski snowboarding helmet"].every((t) => wrong(t)), "clothing and helmets, with only bikes on the list: hidden by title");
check(!["GT avalanche mountain bike", "Dirt bike with helmet and boots", "KTM 300 + gear, helmet", "Trek Marlin w/ shoes", "Santa Cruz shortstack", ""].some((t) => wrong(t)), "bikes stay, sold with gear too");
check(!["motocross gear", "helmet", "mtb shorts"].some((l) => wrong("MTB Shorts", s({ mySearches: ["mountain bike", l] }))), "not with gear on the list");
check(!wrong("MTB Shorts", s({ interestsOwn: true, imageInterests: ["a photo of shorts"] })) && !wrong("MTB Shorts", s({ mySearches: [] })), "nor with own descriptions, or an empty list");
// from the two lists of 1.3.2
const old = ["a photo of a dirt bike", "a photo of a mountain bike or e-bike", "a photo of bicycle or motorcycle parts", "a photo of riding gear or a helmet"];
let m = W.migrate({ imageInterests: old });
check(m.set.oneList && !m.set.interestsOwn && m.remove[0] === "imageInterests", "the shipped interests give way to the list");
m = W.migrate({ imageInterests: [...old, "a photo of a kayak"] });
check(m.set.interestsOwn && !m.remove.length, "hand-written ones stay in use");
check(W.migrate({ imageInterests: old, oneList: true }) === null, "once only");
check(!W.migrate({}).set.interestsOwn, "a fresh install uses the list");
process.exit(ok ? 0 : 1);
