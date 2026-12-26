/* Marketplace Lens — "What I'm looking for": one list, used two ways.
 *
 * Each line (settings key mySearches) is a Facebook search in My picks, and
 * a photo description for the image filter ("show only what I'm looking
 * for") in My picks and Today's picks. The photo model doesn't know search
 * words: of 10 dirt bikes and 10 mountain bikes, "a photo of a emtb" and
 * "... emoto" matched none and "... husqvarna te250" one, while the
 * descriptions below matched 10 and 9 (Dec 26 2026, lab/list-probe.mjs). They
 * are built-in ones (model/texts.bin), so they need no text model.
 *
 * Loaded by the page, the settings and the background. No DOM:
 * test/wanted.test.mjs runs it in node. */
"use strict";
(() => {
  const DIRT = "a photo of a dirt bike", MTB = "a photo of a mountain bike", EBIKE = "a photo of a mountain bike or e-bike",
        PARTS = "a photo of bicycle or motorcycle parts", GEAR = "a photo of riding gear or a helmet", HELMET = "a photo of a helmet";

  const PART = /\b(parts?|forks?|shocks?|wheels?|wheelset|rims?|tires?|tyres?|handlebars?|stem|derailleurs?|cassette|cranks?|crankset|brakes?|pedals?|dropper|seatpost|frames?|exhaust|sprockets?|plastics|battery|batteries|carburetor|drivetrain)\b/;
  const GEAR_WORD = /\b(gear|jerseys?|boots?|gloves?|pants|jackets?|goggles?|armor|chest protector|knee pads?|body protector)\b/;
  const EMTB = /\b(e-?mtbs?|e-?bikes?|electric (mountain )?(bikes?|bicycles?)|(levo|kenevo))\b/;
  const MTB_KIND = /\b(mtbs?|mountain bikes?|(full|hard) ?tails?|full suspension|downhill bikes?|enduro mtb)\b/;
  const DIRT_KIND = /\b(dirt ?bikes?|moto ?cross|supercross|enduro|pit bikes?|trials? bikes?|mx bikes?|dual ?sports?|e-?motos?|electric (dirt ?bikes?|motos?))\b/;
  // makes and models that only mean one kind of thing (unless OTHER)
  const DIRT_NAME = /\b(sur-? ?rons?|talaria|stark varg|varg|e-? ?ride pro|79 ?bike|rawrr|light bee|storm bee|ultra bee|ktm|husqvarna|gas ?gas|sherco|beta (rr|xtrainer|\d+)|(yzf?|crf|kxf?|klx|rmz?|drz?|wrf?|ttr|xr|te|fe|tc|fc|exc|xcw?|sxf?)-? ?\d{2,3}[a-z]{0,3})\b/;
  const MTB_NAME = /\b(stumpjumper|enduro s-works|santa cruz (bronson|nomad|tallboy|hightower|megatower|5010|chameleon)|yeti (sb|arc|asr|mt)-? ?\w*|ibis (ripley|ripmo|mojo)|pivot (switchblade|firebird|trail ?429|mach)|transition (sentinel|spire|patrol|smuggler|scout)|evil (following|offering|wreckoning)|trek (slash|remedy|fuel|top fuel|marlin|roscoe)|kona process|norco (sight|range|optic|fluid)|commencal)\b/;
  // a word that says it's something else after all ("husqvarna chainsaw")
  const OTHER = /\b(chain ?saws?|mowers?|trimmers?|blowers?|coolers?|tumblers?|toys?|lego|trailers?|racks?|street|cruiser|adventure|touring|road|gravel|kids?|shirts?|hats?|phones?|iphones?)\b/;
  // big makes that build all sorts: the photo model can't tell which is meant
  const VAGUE = /^(honda|yamaha|kawasaki|suzuki|bmw|yeti|trek|specialized|giant|pivot|transition|santa cruz|beta)\b/;
  const MASS = /\b(gear|furniture|clothing|lumber|firewood|equipment|jewelry|art|decor)$/;

  const clean = (s) => String(s || "").toLowerCase().replace(/["“”]/g, "").replace(/\s+/g, " ").trim();
  const bare = (s) => clean(s).replace(/^(a )?photos? of (an? )?/, "");

  // a line -> { photo, unsure }: what its photos look like; unsure: probably
  // a name the photo model doesn't know, so it may match nothing
  function photoFor(line) {
    const t = clean(line), w = bare(line);
    if (!w) return null;
    if (/^(a )?photos? of /.test(t)) return { photo: t.replace(/^photos? of /, "a photo of "), unsure: false };
    const other = OTHER.test(w);
    const ebike = EMTB.test(w), dirt = (DIRT_KIND.test(w) && !MTB_KIND.test(w)) || (!other && DIRT_NAME.test(w)), mtb = MTB_KIND.test(w) || (!other && MTB_NAME.test(w));
    const bike = ebike || dirt || mtb || /\b(bikes?|bicycles?|motorcycles?|moto)\b/.test(w);
    if (/^(bike |bicycle |motorcycle |moto |mtb |mountain bike |dirt ?bike |motocross )?helmets?$/.test(w)) return { photo: HELMET, unsure: false };
    if (bike && !other && PART.test(w)) return { photo: PARTS, unsure: false };
    if ((bike || /^riding\b/.test(w)) && !other && GEAR_WORD.test(w)) return { photo: GEAR, unsure: false };
    if (!other && dirt) return { photo: DIRT, unsure: false };       // "electric dirt bike" too
    if (!other && ebike) return { photo: EBIKE, unsure: false };
    if (!other && mtb) return { photo: MTB, unsure: false };
    const thing = MASS.test(w) || /[^s]s$/.test(w) ? w : (/^[aeiou]/.test(w) ? "an " : "a ") + w;
    return { photo: "a photo of " + thing, unsure: /\d/.test(w) || VAGUE.test(w) };
  }

  // the lines used: trimmed, each once
  function lines(settings) {
    const out = [];
    for (const l of (settings && settings.mySearches) || []) {
      const s = String(l || "").trim().replace(/\s+/g, " ");
      if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
    }
    return out;
  }
  // what the image filter keeps: made from the list, or your own
  // descriptions instead (interestsOwn, under Advanced)
  function interests(settings) {
    const own = (settings.imageInterests || []).filter((l) => String(l).trim());
    if (settings.interestsOwn && own.length) return own;
    const out = [];
    for (const l of lines(settings)) {
      const p = photoFor(l);
      if (p && !out.includes(p.photo)) out.push(p.photo);
    }
    return out;
  }
  // A title that is plainly clothing or a helmet, with nothing of the kind on
  // the list ("Monkeylion Men's Black MTB Shorts" on a "mountain bike" list,
  // Dec 26 2026: Facebook matches the words). Not when something else is
  // named with it ("dirt bike with helmet"): then the photo decides.
  const WORN = /\b(shorts|jerseys?|pants|trousers|gloves|(t-?)?shirts?|hoodies?|sweatshirts?|jackets?|vests?|socks|shoes|boots|helmets?|goggles|sunglasses|apparel|clothing)\b/i;
  const TOGETHER = /\b(with|and|plus|incl|includes?|including|comes)\b|w\/|[&+]/i;
  function wrongTitle(title, settings) {
    if (!WORN.test(title || "") || TOGETHER.test(title)) return false;
    if (settings.interestsOwn && (settings.imageInterests || []).some((l) => String(l).trim())) return false;
    const list = lines(settings);
    return list.length > 0 && !list.some((l) => WORN.test(l) || GEAR_WORD.test(clean(l)));
  }
  // what My picks types into Facebook's search
  const searches = (settings) => lines(settings).map((l) => (/^(a )?photos? of /i.test(l) ? bare(l) : l));

  // Before one list (up to 1.3.2) the interests were a list of their own.
  // The ones it shipped with are what the default list says now; anything
  // else was written by hand and stays in use, under Advanced.
  const OLD_LINES = ["a photo of a dirt bike or motorcycle", DIRT, EBIKE, PARTS, GEAR];
  function migrate(stored) {
    if (stored.oneList) return null;
    const old = stored.imageInterests;
    const own = Array.isArray(old) && old.some((l) => !OLD_LINES.includes(clean(l)));
    return { set: { oneList: true, ...(own ? { interestsOwn: true } : {}) }, remove: Array.isArray(old) && !own ? ["imageInterests"] : [] };
  }

  globalThis.MPLENS_WANTED = {
    // each shipped line is one search in My picks
    DEFAULT: ["dirt bike", "mountain bike", "dirt bike parts", "mountain bike parts", "motocross gear"],
    // descriptions scripts/export-browser-model.sh must precompute
    BUILT_IN: [...OLD_LINES, MTB, HELMET],
    photoFor, interests, wrongTitle, searches, migrate
  };
})();
