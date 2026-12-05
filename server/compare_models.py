"""Compare the main model with the shadow model on the same photos.

Run on the GPU box, from the service directory, after browsing a while with
MPLENS_SHADOW_MODEL set:

    uv run python compare_models.py [threshold]

For each image-filter category it scores every photo both models embedded,
reports how often their hide/show decisions agree at the threshold (default
0.5), which shadow-model threshold would agree best, and lists the listings
they disagree on, by title.
"""

import json
import logging
import os
import sqlite3
import sys
import urllib.request

import numpy as np

logging.disable(logging.INFO)
from app import DATA_DIR, MODEL_ID, NEUTRAL_OVERLAP, NEUTRAL_PROMPTS, SHADOW_MODEL_ID, Embedder  # noqa: E402

# the extension's preset categories (content.js IMAGE_CATEGORIES)
CATEGORIES = {
    "women posing": [
        "a photo of a woman posing in lingerie or underwear",
        "a photo of a woman in a bikini or swimsuit",
        "a sexy or suggestive photo of a woman",
        "a photo of a young woman posing for the camera",
        "a photo of a woman posing with a car, truck or van"],
    "animals": ["a photo of a dog, cat or other pet", "a photo of farm animals or livestock"],
    "houses & property": ["a photo of a house, cabin or real estate", "a photo of a building or property for rent"],
}


def learned_categories() -> dict:
    """The categories the running service has learned, if it's reachable."""
    try:
        req = urllib.request.Request("http://127.0.0.1:8000/learned",
                                     headers={"X-Mplens-Token": os.environ.get("MPLENS_TOKEN", "")})
        return {"learned: " + c["label"]: c["prompts"] for c in json.load(urllib.request.urlopen(req))["learned"]}
    except Exception as e:
        print(f"(learned categories unavailable: {e})")
        return {}


def shares(e: Embedder, prompts: list[str], X: np.ndarray) -> np.ndarray:
    text = e.embed_texts(prompts)
    neutral = e.embed_texts(NEUTRAL_PROMPTS)
    keep = (neutral @ text.T).max(axis=1) < NEUTRAL_OVERLAP
    return e.block_shares(text, neutral[keep] if keep.any() else neutral, X)


def main() -> None:
    threshold = float(sys.argv[1]) if len(sys.argv) > 1 else 0.5
    shadow_id = SHADOW_MODEL_ID or "google/siglip2-base-patch16-224"
    db = sqlite3.connect(os.path.join(DATA_DIR, "mplens.db"))
    rows = db.execute("""SELECT e.id, e.title, e.vec, s.vec FROM embeddings e
                         JOIN shadow s ON s.id = e.id AND s.model = ?
                         WHERE e.model = ?""", (shadow_id, MODEL_ID)).fetchall()
    if not rows:
        print("No photos embedded by both models yet: browse Marketplace with MPLENS_SHADOW_MODEL set.")
        return
    titles = [r[1] or "" for r in rows]
    big = np.stack([np.frombuffer(r[2], np.float16).astype(np.float32) for r in rows])
    small = np.stack([np.frombuffer(r[3], np.float16).astype(np.float32) for r in rows])
    print(f"{len(rows)} photos embedded by both {MODEL_ID} and {shadow_id}\n")

    e_big, e_small = Embedder(MODEL_ID), Embedder(shadow_id)
    for name, prompts in {**CATEGORIES, **learned_categories()}.items():
        a = shares(e_big, prompts, big) >= threshold
        sb = shares(e_small, prompts, small)
        b = sb >= threshold
        agree = (a == b).mean()
        # the small-model threshold that agrees best with the big model's decisions
        best = max(np.arange(0.05, 0.96, 0.05), key=lambda t: ((sb >= t) == a).mean())
        print(f"== {name}: big hides {a.sum()}, small hides {b.sum()}, agree {agree:.1%} "
              f"(best small threshold {best:.2f}: {((sb >= best) == a).mean():.1%})")
        for i in np.where(a & ~b)[0][:8]:
            print(f"     only big hides   ({sb[i]:.2f})  {titles[i][:70]}")
        for i in np.where(b & ~a)[0][:8]:
            print(f"     only small hides ({sb[i]:.2f})  {titles[i][:70]}")


if __name__ == "__main__":
    main()
