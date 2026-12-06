"""Can the small model (SigLIP 2 base, browser-sized) make the big model's
decisions if it learns from them? Experiment, run on the GPU box:

    uv run --project ~/workspace/marketplace-lens-server \\
        --with scikit-learn --with sentence-transformers \\
        python probe_interests.py

Teacher: the big model's decisions (share >= 0.5, as the extension uses them)
on every photo both models embedded. Each method is scored with 5-fold
cross-validation, so it's always judged on photos it didn't learn from:

  zero-shot     the small model with the same prompts (what we measured before)
  probe         a classifier on the small model's photo embedding, taught the
                big model's decisions (only for the prompts it was taught)
  title         a classifier on the listing title (MiniLM, 23 MB, browser-sized)
  probe+title   both
  adapter       a linear map from the small model's photo embedding into the big
                model's space, then the big model's own scoring: taught no
                labels, so it works for any prompts (needs the big model's text
                embeddings of them)
"""

import logging
import os
import sqlite3
import sys

import numpy as np

sys.path.insert(0, os.environ.get("MPLENS_SERVER_DIR", os.path.expanduser("~/workspace/marketplace-lens-server")))
logging.disable(logging.INFO)
from app import (DATA_DIR, INTEREST_OVERLAP, MODEL_ID, NEUTRAL_OVERLAP, NEUTRAL_PROMPTS,  # noqa: E402
                 Embedder)
from sklearn.linear_model import LogisticRegressionCV, RidgeCV  # noqa: E402
from sklearn.model_selection import KFold, StratifiedKFold  # noqa: E402

SMALL_ID = "google/siglip2-base-patch16-224"
TITLE_MODEL = "sentence-transformers/all-MiniLM-L6-v2"
THRESHOLD = 0.5

# popup.js DEFAULTS.imageInterests and image-categories.js
INTERESTS = [
    "a photo of a dirt bike or motorcycle",
    "a photo of a mountain bike or e-bike",
    "a photo of bicycle or motorcycle parts",
    "a photo of a pickup truck or off-road vehicle",
    "a photo of riding gear or a helmet",
]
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


def shares(e: Embedder, prompts: list[str], X: np.ndarray, cut: float) -> np.ndarray:
    text = e.embed_texts(prompts)
    neutral = e.embed_texts(NEUTRAL_PROMPTS)
    keep = (neutral @ text.T).max(axis=1) < cut
    return e.block_shares(text, neutral[keep] if keep.any() else neutral, X)


def cv_classifier(F: np.ndarray, y: np.ndarray, folds: int = 5) -> np.ndarray:
    """Out-of-fold predictions of a logistic regression on features F."""
    pred = np.zeros(len(y), bool)
    if y.sum() < folds or (~y).sum() < folds:
        return np.full(len(y), y.mean() >= 0.5)
    for tr, te in StratifiedKFold(folds, shuffle=True, random_state=0).split(F, y):
        clf = LogisticRegressionCV(Cs=[0.1, 1, 10, 100], cv=3, max_iter=5000).fit(F[tr], y[tr])
        pred[te] = clf.predict(F[te])
    return pred


def cv_adapter(small: np.ndarray, big: np.ndarray, folds: int = 5) -> np.ndarray:
    """Out-of-fold big-model embeddings predicted from small-model ones."""
    out = np.zeros_like(big)
    for tr, te in KFold(folds, shuffle=True, random_state=0).split(small):
        reg = RidgeCV(alphas=[0.01, 0.1, 1, 10]).fit(small[tr], big[tr])
        out[te] = reg.predict(small[te])
    return out / np.linalg.norm(out, axis=1, keepdims=True)


def report(name: str, teacher: np.ndarray, pred: np.ndarray, titles: list[str], show: int = 0,
           wanted_is_true: bool = True) -> None:
    agree = (teacher == pred).mean()
    a_only, b_only = teacher & ~pred, pred & ~teacher
    # interests: teacher True = shown; a miss (teacher shows, method hides) loses a listing you want
    lost, extra = (a_only, b_only) if wanted_is_true else (b_only, a_only)
    print(f"   {name:<12} agree {agree:6.1%}   wanted but hidden {lost.sum():4d}   junk let through {extra.sum():4d}")
    for i in np.where(lost)[0][:show]:
        print(f"        hidden, wanted:  {titles[i][:72]}")
    for i in np.where(extra)[0][:show]:
        print(f"        shown, junk:     {titles[i][:72]}")


def main() -> None:
    db = sqlite3.connect(os.path.join(DATA_DIR, "mplens.db"))
    rows = db.execute("""SELECT e.id, e.title, e.vec, s.vec FROM embeddings e
                         JOIN shadow s ON s.id = e.id AND s.model = ?
                         WHERE e.model = ?""", (SMALL_ID, MODEL_ID)).fetchall()
    titles = [r[1] or "" for r in rows]
    big = np.stack([np.frombuffer(r[2], np.float16).astype(np.float32) for r in rows])
    small = np.stack([np.frombuffer(r[3], np.float16).astype(np.float32) for r in rows])
    print(f"{len(rows)} photos embedded by both models\n")

    e_big, e_small = Embedder(MODEL_ID), Embedder(SMALL_ID)
    from sentence_transformers import SentenceTransformer
    T = SentenceTransformer(TITLE_MODEL, device="cuda").encode(titles, normalize_embeddings=True)
    adapted = cv_adapter(small, big)
    cos = (adapted * big).sum(axis=1)
    print(f"adapter: predicted vs real big-model embedding, cosine median {np.median(cos):.3f}, "
          f"5th percentile {np.percentile(cos, 5):.3f}\n")

    tasks = [("INTERESTS (shown = matches an interest)", INTERESTS, INTEREST_OVERLAP, True)]
    tasks += [(f"{n} (hidden)", p, NEUTRAL_OVERLAP, False) for n, p in CATEGORIES.items()]
    for label, prompts, cut, interests in tasks:
        teacher = shares(e_big, prompts, big, cut) >= THRESHOLD
        print(f"== {label}: big model says yes for {teacher.sum()} of {len(teacher)}")
        zs = shares(e_small, prompts, small, cut)
        best = max(np.arange(0.05, 0.96, 0.05), key=lambda t: ((zs >= t) == teacher).mean())
        report("zero-shot", teacher, zs >= THRESHOLD, titles, wanted_is_true=interests)
        report(f"  at {best:.2f}", teacher, zs >= best, titles, wanted_is_true=interests)
        report("probe", teacher, cv_classifier(small, teacher), titles, wanted_is_true=interests)
        report("title", teacher, cv_classifier(T, teacher), titles, wanted_is_true=interests)
        report("probe+title", teacher, cv_classifier(np.hstack([small, T]), teacher), titles,
               show=6 if interests else 0, wanted_is_true=interests)
        report("adapter", teacher, shares(e_big, prompts, adapted, cut) >= THRESHOLD, titles,
               show=6 if interests else 0, wanted_is_true=interests)
        print()

    # how many taught examples the probe needs (interests)
    teacher = shares(e_big, INTERESTS, big, INTEREST_OVERLAP) >= THRESHOLD
    F = np.hstack([small, T])
    rng = np.random.default_rng(0)
    idx = rng.permutation(len(teacher))
    test, pool = idx[:400], idx[400:]
    print("== probe+title for interests, by number of examples taught (tested on 400 others)")
    for n in (50, 100, 200, 400, len(pool)):
        tr = pool[:n]
        if teacher[tr].all() or not teacher[tr].any():
            continue
        clf = LogisticRegressionCV(Cs=[0.1, 1, 10, 100], cv=3, max_iter=5000).fit(F[tr], teacher[tr])
        print(f"   {n:5d} examples: agree {(clf.predict(F[test]) == teacher[test]).mean():.1%}")


if __name__ == "__main__":
    main()
