"""Does fitting the adapter on a broad public photo set (COCO val2017, 5,000
photos) as well as Marketplace photos fix its weakness on unfamiliar photos?
Run on the GPU box (after probe_e2e.py compare has the Commons photos):

    uv run --project ~/workspace/marketplace-lens-server --with scikit-learn \\
        python probe_broad.py COCO_DIR COMMONS_DIR [export OUT_DIR]

Adapters compared: fitted on Marketplace photos only (M), COCO only (C), both
(M+C). Scored on: Marketplace photos (5-fold, never fitted on the photos they
are tested on), Marketplace kinds held out entirely, and the Commons photos
(never fitted on). The browser computes the same as PyTorch (probe_e2e.py), so
PyTorch embeddings stand in for it.
"""

import logging
import os
import sqlite3
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.environ.get("MPLENS_SERVER_DIR", os.path.expanduser("~/workspace/marketplace-lens-server")))
logging.disable(logging.INFO)
from app import DATA_DIR, MODEL_ID, NEUTRAL_PROMPTS, SUBJECTS, Embedder  # noqa: E402
from probe_adapter import TASKS, THRESHOLD, apply, fit  # noqa: E402
from probe_interests import SMALL_ID  # noqa: E402
from sklearn.model_selection import KFold  # noqa: E402


def embed_dir(e_small: Embedder, e_big: Embedder, d: str, cache: str) -> tuple[np.ndarray, np.ndarray, list[str]]:
    if os.path.exists(cache):
        z = np.load(cache)
        return z["small"], z["big"], list(z["files"])
    files = sorted(f for f in os.listdir(d) if f.lower().endswith((".jpg", ".jpeg", ".png")))
    small, big = [], []
    for i in range(0, len(files), 32):
        imgs = [Image.open(os.path.join(d, f)).convert("RGB") for f in files[i:i + 32]]
        small.append(e_small.embed_images(imgs))
        big.append(e_big.embed_images(imgs))
    small, big = np.concatenate(small), np.concatenate(big)
    np.savez(cache, small=small, big=big, files=np.array(files))
    return small, big, files


def main() -> None:
    coco_dir, commons_dir = sys.argv[1], sys.argv[2]
    db = sqlite3.connect(os.path.join(DATA_DIR, "mplens.db"))
    rows = db.execute("""SELECT e.vec, s.vec FROM embeddings e
                         JOIN shadow s ON s.id = e.id AND s.model = ?
                         WHERE e.model = ?""", (SMALL_ID, MODEL_ID)).fetchall()
    m_big = np.stack([np.frombuffer(r[0], np.float16).astype(np.float32) for r in rows])
    m_small = np.stack([np.frombuffer(r[1], np.float16).astype(np.float32) for r in rows])

    e_small, e_big = Embedder(SMALL_ID), Embedder(MODEL_ID)
    c_small, c_big, _ = embed_dir(e_small, e_big, coco_dir, "coco-embeddings.npz")
    w_small, w_big, _ = embed_dir(e_small, e_big, commons_dir, "commons-embeddings.npz")
    print(f"Marketplace {len(m_small)}, COCO {len(c_small)}, Commons {len(w_small)} photos\n")

    neutral = e_big.embed_texts(NEUTRAL_PROMPTS)

    def decide(prompts, cut, X):
        text = e_big.embed_texts(prompts)
        keep = (neutral @ text.T).max(axis=1) < cut
        return e_big.block_shares(text, neutral[keep] if keep.any() else neutral, X) >= THRESHOLD

    def row(label, pairs):
        """pairs: list of (adapted, real big) per task-independent set."""
        cells = []
        for name, prompts, cut in TASKS:
            agree = np.concatenate([decide(prompts, cut, a) == decide(prompts, cut, b) for a, b in pairs])
            cells.append(f"{name.split()[0]} {agree.mean():6.1%}")
        print(f"   {label:<26}" + "  ".join(cells))

    folds = list(KFold(5, shuffle=True, random_state=0).split(m_small))

    def oof(extra_small=None, extra_big=None):
        out = np.zeros_like(m_big)
        for tr, te in folds:
            A, B = m_small[tr], m_big[tr]
            if extra_small is not None:
                A, B = np.vstack([A, extra_small]), np.vstack([B, extra_big])
            out[te] = apply(fit(A, B), m_small[te])
        return out

    print("== Marketplace photos (5-fold: tested on photos not fitted on)")
    row("M", [(oof(), m_big)])
    row("C (COCO only)", [(apply(fit(c_small, c_big), m_small), m_big)])
    row("M+C", [(oof(c_small, c_big), m_big)])

    print("\n== Commons photos (never fitted on)")
    reg_m, reg_c, reg_mc = fit(m_small, m_big), fit(c_small, c_big), fit(np.vstack([m_small, c_small]), np.vstack([m_big, c_big]))
    row("M", [(apply(reg_m, w_small), w_big)])
    row("C", [(apply(reg_c, w_small), w_big)])
    row("M+C", [(apply(reg_mc, w_small), w_big)])

    print("\n== Marketplace kinds held out entirely (fitted without that kind)")
    subj = [(g or "other", s) for g, group in SUBJECTS for s in group]
    S = e_big.embed_texts([f"a photo of {s}" for _, s in subj])
    group = np.array([subj[j][0] for j in (m_big @ S.T).argmax(axis=1)])
    for g in ("animals", "houses & property", "vehicles", "clothing", "parts"):
        te, tr = np.where(group == g)[0], np.where(group != g)[0]
        row(f"{g} ({len(te)}): M", [(apply(fit(m_small[tr], m_big[tr]), m_small[te]), m_big[te])])
        row(f"{'':>{len(g) + len(str(len(te))) + 3}}  M+C",
            [(apply(fit(np.vstack([m_small[tr], c_small]), np.vstack([m_big[tr], c_big])), m_small[te]), m_big[te])])

    if len(sys.argv) > 4 and sys.argv[3] == "export":
        out = sys.argv[4]
        os.makedirs(out, exist_ok=True)
        W = reg_mc.coef_.T.astype(np.float32)
        with open(os.path.join(out, "adapter.bin"), "wb") as f:
            f.write(W.tobytes() + reg_mc.intercept_.astype(np.float32).tobytes())
        print(f"\nM+C adapter (alpha {reg_mc.alpha_}) written to {out}/adapter.bin")


if __name__ == "__main__":
    main()
