/* Marketplace Lens — image filter categories, shared by content.js,
 * background.js and the popup. Each category is a set of descriptions
 * measured on real listings (see server/README.md). */
"use strict";
globalThis.MPLENS_IMAGE_CATEGORIES = {
  posing: { label: "women posing", prompts: [
    "a photo of a woman posing in lingerie or underwear",
    "a photo of a woman in a bikini or swimsuit",
    "a sexy or suggestive photo of a woman",
    "a photo of a young woman posing for the camera",
    "a photo of a woman posing with a car, truck or van"] },
  animals: { label: "animals", prompts: [
    "a photo of a dog, cat or other pet",
    "a photo of farm animals or livestock"] },
  property: { label: "houses & property", prompts: [
    "a photo of a house, cabin or real estate",
    "a photo of a building or property for rent"] }
};

// The descriptions you chose (ticked categories, then your own lines), with
// the category each belongs to. Learned categories are added by content.js.
globalThis.mplensChosenPrompts = function (settings) {
  const list = [], owner = [];
  for (const key of settings.imageCategories || []) {
    for (const p of (globalThis.MPLENS_IMAGE_CATEGORIES[key] || {}).prompts || []) {
      if (!list.includes(p)) { list.push(p); owner.push(key); }
    }
  }
  for (const p of settings.imagePrompts || []) {
    if (!list.includes(p)) { list.push(p); owner.push("custom"); }
  }
  return { list, owner };
};
