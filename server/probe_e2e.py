"""End-to-end check of the in-browser chain (lab/e2e.html). Run on the GPU box:

    uv run --project ~/workspace/marketplace-lens-server --with scikit-learn \\
        python probe_e2e.py export OUT_DIR
        # -> OUT_DIR/adapter.bin, OUT_DIR/texts.json: copy to lab/adapter/
    uv run --project ~/workspace/marketplace-lens-server \\
        python probe_e2e.py compare PHOTOS_DIR e2e-results.json

export: fits the small-to-big adapter on every photo both models embedded
and writes it (float32: weights 768x1152 row-major [in][out], then bias 1152)
with the big model's embeddings of the descriptions and of the everyday
subjects each is scored against, so the browser never runs the big model.

compare: embeds the same photo files with both models in PyTorch and reports
(1) how close the browser's small-model embedding is to PyTorch's and
(2) how often the browser's decisions match the big model's.
"""

import json
import logging
import os
import sqlite3
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.environ.get("MPLENS_SERVER_DIR", os.path.expanduser("~/workspace/marketplace-lens-server")))
logging.disable(logging.INFO)
from app import DATA_DIR, MODEL_ID, NEUTRAL_PROMPTS, Embedder  # noqa: E402
from probe_adapter import TASKS, THRESHOLD  # noqa: E402
from probe_interests import SMALL_ID  # noqa: E402


def export(out: str) -> None:
    from sklearn.linear_model import RidgeCV
    db = sqlite3.connect(os.path.join(DATA_DIR, "mplens.db"))
    rows = db.execute("""SELECT e.vec, s.vec FROM embeddings e
                         JOIN shadow s ON s.id = e.id AND s.model = ?
                         WHERE e.model = ?""", (SMALL_ID, MODEL_ID)).fetchall()
    big = np.stack([np.frombuffer(r[0], np.float16).astype(np.float32) for r in rows])
    small = np.stack([np.frombuffer(r[1], np.float16).astype(np.float32) for r in rows])
    reg = RidgeCV(alphas=[0.01, 0.1, 1, 10]).fit(small, big)
    os.makedirs(out, exist_ok=True)
    W = reg.coef_.T.astype(np.float32)                      # [768][1152]
    with open(os.path.join(out, "adapter.bin"), "wb") as f:
        f.write(W.tobytes() + reg.intercept_.astype(np.float32).tobytes())
    e = Embedder(MODEL_ID)
    neutral = e.embed_texts(NEUTRAL_PROMPTS)
    tasks = []
    for name, prompts, cut in TASKS:
        text = e.embed_texts(prompts)
        keep = (neutral @ text.T).max(axis=1) < cut
        tasks.append({"name": name, "prompts": prompts, "text": np.round(text, 6).tolist(),
                      "neutral": np.round(neutral[keep] if keep.any() else neutral, 6).tolist()})
    json.dump({"scale": e.scale, "threshold": THRESHOLD, "in": W.shape[0], "out": W.shape[1],
               "fittedOn": len(rows), "alpha": float(reg.alpha_), "tasks": tasks},
              open(os.path.join(out, "texts.json"), "w"))
    print(f"adapter fitted on {len(rows)} photos (alpha {reg.alpha_}), written to {out}")


def compare(photos: str, results_path: str) -> None:
    res = json.load(open(results_path))
    texts = json.load(open(os.path.join(os.path.dirname(results_path), "texts.json"))) \
        if os.path.exists(os.path.join(os.path.dirname(results_path), "texts.json")) else None
    items = res["photos"]
    imgs = [Image.open(os.path.join(photos, it["file"])).convert("RGB") for it in items]
    e_small, e_big = Embedder(SMALL_ID), Embedder(MODEL_ID)
    small = np.concatenate([e_small.embed_images(imgs[i:i + 16]) for i in range(0, len(imgs), 16)])
    big = np.concatenate([e_big.embed_images(imgs[i:i + 16]) for i in range(0, len(imgs), 16)])
    browser = np.array([it["small"] for it in items], np.float32)
    cos = (browser * small).sum(axis=1)
    print(f"{len(items)} photos, browser: {res['device']}/{res['dtype']}, resize: {res['resize']}")
    print(f"browser vs PyTorch small-model embedding: cosine median {np.median(cos):.4f}, min {cos.min():.4f}")
    print(f"browser speed: {res.get('msPerPhoto')} ms/photo (embed only)\n")

    neutral = e_big.embed_texts(NEUTRAL_PROMPTS)
    adapter_on_torch = None
    if texts:
        raw = np.fromfile(os.path.join(os.path.dirname(results_path), "adapter.bin"), np.float32)
        W = raw[:texts["in"] * texts["out"]].reshape(texts["in"], texts["out"])
        b = raw[texts["in"] * texts["out"]:]
        a = small @ W + b
        adapter_on_torch = a / np.linalg.norm(a, axis=1, keepdims=True)
    for k, (name, prompts, cut) in enumerate(TASKS):
        text = e_big.embed_texts(prompts)
        keep = (neutral @ text.T).max(axis=1) < cut
        teacher = e_big.block_shares(text, neutral[keep] if keep.any() else neutral, big) >= THRESHOLD
        mine = np.array([it["shares"][k] for it in items]) >= THRESHOLD
        line = f"== {name}: big model says yes for {teacher.sum()}; browser chain agrees {(mine == teacher).mean():.1%}"
        if adapter_on_torch is not None:
            t = e_big.block_shares(text, neutral[keep] if keep.any() else neutral, adapter_on_torch) >= THRESHOLD
            line += f" (same chain in PyTorch: {(t == teacher).mean():.1%})"
        print(line)
        for i in np.where(mine != teacher)[0]:
            print(f"     big {'yes' if teacher[i] else 'no ':3}  browser {'yes' if mine[i] else 'no ':3} "
                  f"({items[i]['shares'][k]:.2f})  {items[i]['file']:<16} {items[i].get('title', '')[:50]}")


if __name__ == "__main__":
    {"export": lambda: export(sys.argv[2]), "compare": lambda: compare(sys.argv[2], sys.argv[3])}[sys.argv[1]]()
