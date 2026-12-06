"""Can an adapter fitted only on public photos (nothing from anyone's
Marketplace browsing) match one fitted on Marketplace photos? Run on the GPU
box after fetch_public_photos.py and probe_broad.py (for COCO's embeddings):

    uv run --project ~/workspace/marketplace-lens-server --with scikit-learn \\
        python probe_public.py COCO_DIR PUBLIC_DIR COMMONS_DIR [export OUT_DIR]

Public-only adapters are tested on every Marketplace photo (none fitted on);
the Marketplace-fitted references use 5-fold cross-validation.
"""

import logging
import os
import sqlite3
import sys

import numpy as np

sys.path.insert(0, os.environ.get("MPLENS_SERVER_DIR", os.path.expanduser("~/workspace/marketplace-lens-server")))
logging.disable(logging.INFO)
from app import DATA_DIR, MODEL_ID, NEUTRAL_PROMPTS, SUBJECTS, Embedder  # noqa: E402
from probe_adapter import TASKS, THRESHOLD, apply, fit  # noqa: E402
from probe_broad import embed_dir  # noqa: E402
from probe_interests import SMALL_ID  # noqa: E402
from sklearn.model_selection import KFold  # noqa: E402


def main() -> None:
    coco_dir, public_dir, commons_dir = sys.argv[1:4]
    db = sqlite3.connect(os.path.join(DATA_DIR, "mplens.db"))
    rows = db.execute("""SELECT e.vec, s.vec FROM embeddings e
                         JOIN shadow s ON s.id = e.id AND s.model = ?
                         WHERE e.model = ?""", (SMALL_ID, MODEL_ID)).fetchall()
    m_big = np.stack([np.frombuffer(r[0], np.float16).astype(np.float32) for r in rows])
    m_small = np.stack([np.frombuffer(r[1], np.float16).astype(np.float32) for r in rows])

    e_small, e_big = Embedder(SMALL_ID), Embedder(MODEL_ID)
    sets = {"coco": embed_dir(e_small, e_big, coco_dir, "coco-embeddings.npz"),
            "sop": embed_dir(e_small, e_big, os.path.join(public_dir, "sop"), "sop-embeddings.npz"),
            "cars": embed_dir(e_small, e_big, os.path.join(public_dir, "cars"), "cars-embeddings.npz")}
    w_small, w_big, _ = embed_dir(e_small, e_big, commons_dir, "commons-embeddings.npz")
    print("photos: Marketplace %d, %s, Commons %d\n" % (
        len(m_small), ", ".join(f"{k} {len(v[0])}" for k, v in sets.items()), len(w_small)))

    neutral = e_big.embed_texts(NEUTRAL_PROMPTS)
    teacher_cache = {}

    def decide(prompts, cut, X):
        text = e_big.embed_texts(prompts)
        keep = (neutral @ text.T).max(axis=1) < cut
        return e_big.block_shares(text, neutral[keep] if keep.any() else neutral, X) >= THRESHOLD

    def cells(adapted, real, key):
        out = []
        for name, prompts, cut in TASKS:
            if (key, name) not in teacher_cache:
                teacher_cache[(key, name)] = decide(prompts, cut, real)
            out.append(f"{name.split()[0]} {(decide(prompts, cut, adapted) == teacher_cache[(key, name)]).mean():6.1%}")
        return "  ".join(out)

    def stack(names):
        return (np.vstack([sets[n][0] for n in names]), np.vstack([sets[n][1] for n in names]))

    combos = [["coco"], ["sop"], ["coco", "sop"], ["coco", "cars"], ["coco", "sop", "cars"]]
    print(f"   {'fitted on':<26}{'Marketplace photos':<62}Commons photos")
    regs = {}
    for c in combos:
        A, B = stack(c)
        reg = fit(A, B)
        regs["+".join(c)] = reg
        print(f"   {'+'.join(c) + f' ({len(A)})':<26}{cells(apply(reg, m_small), m_big, 'm')}    "
              f"{cells(apply(reg, w_small), w_big, 'w')[:16]}")
    # references: fitted on Marketplace photos (5-fold)
    for label, extra in (("Marketplace (ref)", None), ("Marketplace+coco (ref)", stack(["coco"]))):
        oof = np.zeros_like(m_big)
        for tr, te in KFold(5, shuffle=True, random_state=0).split(m_small):
            A, B = m_small[tr], m_big[tr]
            if extra is not None:
                A, B = np.vstack([A, extra[0]]), np.vstack([B, extra[1]])
            oof[te] = apply(fit(A, B), m_small[te])
        print(f"   {label:<26}{cells(oof, m_big, 'm')}")

    # where the best public-only adapter disagrees on interests, by kind of photo
    best = regs["coco+sop+cars"]
    subj = [(g or "other", s) for g, group in SUBJECTS for s in group]
    S = e_big.embed_texts([f"a photo of {s}" for _, s in subj])
    kind = np.array([subj[j][1] for j in (m_big @ S.T).argmax(axis=1)])
    name, prompts, cut = TASKS[0]
    t, p = decide(prompts, cut, m_big), decide(prompts, cut, apply(best, m_small))
    print("\n== interests, coco+sop+cars adapter: disagreements by closest subject (top 10)")
    wrong = kind[t != p]
    for k in sorted(set(wrong), key=lambda k: -(wrong == k).sum())[:10]:
        n = (kind == k).sum()
        print(f"   {k:<22} {(wrong == k).sum():3d} of {n:4d}   (wanted but hidden {(t & ~p & (kind == k)).sum()})")

    if len(sys.argv) > 5 and sys.argv[4] == "export":
        out = sys.argv[5]
        os.makedirs(out, exist_ok=True)
        W = best.coef_.T.astype(np.float32)
        with open(os.path.join(out, "adapter-public.bin"), "wb") as f:
            f.write(W.tobytes() + best.intercept_.astype(np.float32).tobytes())
        print(f"\ncoco+sop+cars adapter (alpha {best.alpha_}) written to {out}/adapter-public.bin")


if __name__ == "__main__":
    main()
