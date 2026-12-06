"""How far does the small-to-big "adapter" carry? Experiment, run on the GPU box:

    uv run --project ~/workspace/marketplace-lens-server --with scikit-learn \\
        python probe_adapter.py

The adapter maps the small model's (SigLIP 2 base) photo embedding into the
big model's (so400m) space with a ridge regression fitted on photos both
models embedded; photos are then scored with the big model's own rules. The
teacher is the big model's decision at 0.5 on the real big embedding.

1. learning curve: how many photos the adapter must be fitted on
2. unseen content: fitted without any photo of a kind (vehicles, bicycles,
   animals...), tested on that kind: does it work on feeds unlike yours?
3. descriptions: the big model's text half is a 0.7-1.4 GB download, so can a
   second adapter map the small model's text embedding of a description you
   typed into the big model's? Fitted on photo-description-like text that
   never includes the descriptions it is tested on.
"""

import logging
import os
import sqlite3
import sys

import numpy as np

sys.path.insert(0, os.environ.get("MPLENS_SERVER_DIR", os.path.expanduser("~/workspace/marketplace-lens-server")))
logging.disable(logging.INFO)
from app import (DATA_DIR, INTEREST_OVERLAP, MODEL_ID, NEUTRAL_OVERLAP, NEUTRAL_PROMPTS,  # noqa: E402
                 SUBJECTS, Embedder)
from probe_interests import CATEGORIES, INTERESTS, SMALL_ID  # noqa: E402
from sklearn.linear_model import RidgeCV  # noqa: E402
from sklearn.model_selection import KFold  # noqa: E402

THRESHOLD = 0.5
TASKS = [("interests", INTERESTS, INTEREST_OVERLAP)] + [(n, p, NEUTRAL_OVERLAP) for n, p in CATEGORIES.items()]


def fit(A: np.ndarray, B: np.ndarray):
    return RidgeCV(alphas=[0.01, 0.1, 1, 10]).fit(A, B)


def apply(reg, A: np.ndarray) -> np.ndarray:
    out = reg.predict(A)
    return out / np.linalg.norm(out, axis=1, keepdims=True)


def decide(e: Embedder, text: np.ndarray, neutral: np.ndarray, X: np.ndarray, cut: float) -> np.ndarray:
    keep = (neutral @ text.T).max(axis=1) < cut
    return e.block_shares(text, neutral[keep] if keep.any() else neutral, X) >= THRESHOLD


def embed_many(e: Embedder, texts: list[str], batch: int = 256) -> np.ndarray:
    return np.concatenate([e.embed_texts(texts[i:i + batch]) for i in range(0, len(texts), batch)])


def corpus(titles: list[str], held_out: set[str]) -> list[str]:
    """Photo-description-like text to fit the text adapter on."""
    from huggingface_hub import hf_hub_download
    import json
    labels = json.load(open(hf_hub_download("google/vit-base-patch16-224", "config.json")))["id2label"].values()
    nouns = sorted({l.split(",")[0].strip() for l in labels})
    nouns += [s for _, group in SUBJECTS for s in group]
    texts = []
    for n in nouns:
        texts += [f"a photo of {n}", f"a photo of a {n}", f"a {n} for sale"]
    texts += [t for t in titles if t]
    texts += [f"a photo of {t.lower()}" for t in titles if t]
    for a in ["a woman", "a man", "a person", "a child", "a dog"]:
        for b in ["posing", "sitting on a car", "in a swimsuit", "wearing a helmet", "riding a bike", "standing outside"]:
            texts.append(f"a photo of {a} {b}")
    return [t for t in dict.fromkeys(texts) if t not in held_out]


def main() -> None:
    db = sqlite3.connect(os.path.join(DATA_DIR, "mplens.db"))
    rows = db.execute("""SELECT e.id, e.title, e.vec, s.vec FROM embeddings e
                         JOIN shadow s ON s.id = e.id AND s.model = ?
                         WHERE e.model = ?""", (SMALL_ID, MODEL_ID)).fetchall()
    titles = [r[1] or "" for r in rows]
    big = np.stack([np.frombuffer(r[2], np.float16).astype(np.float32) for r in rows])
    small = np.stack([np.frombuffer(r[3], np.float16).astype(np.float32) for r in rows])
    n = len(rows)
    print(f"{n} photos embedded by both models\n")

    e_big, e_small = Embedder(MODEL_ID), Embedder(SMALL_ID)
    neutral_big = e_big.embed_texts(NEUTRAL_PROMPTS)
    prompts_big = {name: e_big.embed_texts(p) for name, p, _ in TASKS}
    teacher = {name: decide(e_big, prompts_big[name], neutral_big, big, cut) for name, _, cut in TASKS}

    def agreement(X: np.ndarray, idx: np.ndarray, texts: dict | None = None, neutral=None) -> str:
        cells = []
        for name, _, cut in TASKS:
            t = (texts or prompts_big)[name]
            d = decide(e_big, t, neutral_big if neutral is None else neutral, X, cut)
            cells.append(f"{name.split()[0]} {(d == teacher[name][idx]).mean():6.1%}")
        return "  ".join(cells)

    # 1. learning curve
    rng = np.random.default_rng(0)
    perm = rng.permutation(n)
    test, pool = perm[:384], perm[384:]
    print("== 1. adapter fitted on N photos, tested on 384 others")
    for k in (100, 250, 500, 1000, len(pool)):
        if k > len(pool):
            continue
        reg = fit(small[pool[:k]], big[pool[:k]])
        print(f"   {k:5d} photos: {agreement(apply(reg, small[test]), test)}")
    print()

    # 2. unseen content: group photos by their closest everyday subject (big model)
    subj = [(g or "other", s) for g, group in SUBJECTS for s in group]
    S = e_big.embed_texts([f"a photo of {s}" for _, s in subj])
    group = np.array([subj[j][0] for j in (big @ S.T).argmax(axis=1)])
    oof = np.zeros_like(big)
    for tr, te in KFold(5, shuffle=True, random_state=0).split(small):
        oof[te] = apply(fit(small[tr], big[tr]), small[te])
    print("== 2. each kind of photo: adapter fitted WITHOUT that kind, vs with it (5-fold)")
    for g in sorted(set(group), key=lambda g: -(group == g).sum()):
        te = np.where(group == g)[0]
        if len(te) < 25:
            continue
        tr = np.where(group != g)[0]
        unseen = apply(fit(small[tr], big[tr]), small[te])
        print(f"   {g:<18} {len(te):4d} photos  unseen: {agreement(unseen, te)}")
        print(f"   {'':<18} {'':4s}         seen:   {agreement(oof[te], te)}")
    print()

    # 3. descriptions through the small model's text half + a text adapter
    held = {p for _, ps, _ in TASKS for p in ps} | set(NEUTRAL_PROMPTS)
    texts = corpus(titles, held)
    print(f"== 3. text adapter fitted on {len(texts)} photo-description-like texts")
    reg_t = fit(embed_many(e_small, texts), embed_many(e_big, texts))
    mapped = {name: apply(reg_t, e_small.embed_texts(p)) for name, p, _ in TASKS}
    for name, p, _ in TASKS:
        cos = (mapped[name] * prompts_big[name]).sum(axis=1)
        print(f"   {name:<18} mapped vs real description, cosine {cos.min():.3f}-{cos.max():.3f}")
    allidx = np.arange(n)
    print(f"   photos adapted, descriptions real:    {agreement(oof, allidx)}")
    print(f"   photos adapted, descriptions mapped:  {agreement(oof, allidx, mapped)}")
    print(f"   real photos, descriptions mapped:     {agreement(big, allidx, mapped)}")
    mapped_neutral = apply(reg_t, e_small.embed_texts(NEUTRAL_PROMPTS))
    print(f"   adapted, everything mapped:           {agreement(oof, allidx, mapped, mapped_neutral)}")


if __name__ == "__main__":
    main()
