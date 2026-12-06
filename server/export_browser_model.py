"""Build the files the in-browser image filter ships with (model/). Run once,
on any machine with a GPU, whenever the built-in descriptions change:

    uv run --project ~/workspace/marketplace-lens-server --with scikit-learn \\
        --with onnxruntime python export_browser_model.py \\
        COCO_DIR CARS_DIR COCO_CAPTIONS_JSON builtin-texts.json OUT_DIR

builtin-texts.json: {"categories": [...], "interests": [...]}, the extension's
preset descriptions (scripts/export-browser-model.sh writes it).

Nothing here comes from anyone's browsing: the photo adapter is fitted on
public photos (COCO, Stanford Cars), the text adapter on public text (COCO
captions, ImageNet class names, the everyday subjects). Writes to OUT_DIR:

  meta.json          models, scale/bias, the service's constants, text list
  adapter.bin        float32 [768][1152] then bias [1152]: small photo -> big
  text-adapter.bin   same shape: small text (int8 ONNX, as the browser runs
                     it) -> big text, for descriptions you type
  texts.bin          float32 [n][1152]: the big model's embedding of each
                     text in meta.json "texts" (presets, everyday subjects,
                     learnable subjects), so the browser never runs it
"""

import json
import os
import random
import sqlite3
import sys

import numpy as np

sys.path.insert(0, os.environ.get("MPLENS_SERVER_DIR", os.path.expanduser("~/workspace/marketplace-lens-server")))
from app import (DATA_DIR, INTEREST_OVERLAP, LEARN_MIN_DISMISSED, LEARN_MIN_SHARE,  # noqa: E402
                 MODEL_ID, NEUTRAL_OVERLAP, NEUTRAL_PROMPTS, SUBJECTS, Embedder)
from probe_adapter import TASKS, THRESHOLD, apply, fit  # noqa: E402
from probe_broad import embed_dir  # noqa: E402
from probe_interests import SMALL_ID  # noqa: E402
from probe_text_onnx import OnnxText  # noqa: E402

ONNX_SMALL = "onnx-community/siglip2-base-patch16-224-ONNX"


def write_adapter(path: str, reg) -> None:
    with open(path, "wb") as f:
        f.write(reg.coef_.T.astype(np.float32).tobytes() + reg.intercept_.astype(np.float32).tobytes())


def text_corpus(captions_json: str, held_out: set[str]) -> list[str]:
    from huggingface_hub import hf_hub_download
    random.seed(0)
    caps = [a["caption"].strip() for a in json.load(open(captions_json))["annotations"]]
    caps = random.sample(caps, 6000)
    labels = json.load(open(hf_hub_download("google/vit-base-patch16-224", "config.json")))["id2label"].values()
    nouns = sorted({l.split(",")[0].strip() for l in labels}) + [s for _, g in SUBJECTS for s in g]
    texts = []
    for n in nouns:
        texts += [f"a photo of {n}", f"a photo of a {n}", f"a {n} for sale"]
    texts += caps
    return [t for t in dict.fromkeys(texts) if t not in held_out]


def main() -> None:
    coco_dir, cars_dir, captions, builtin_path, out = sys.argv[1:6]
    builtin = json.load(open(builtin_path))
    os.makedirs(out, exist_ok=True)
    e_small, e_big = Embedder(SMALL_ID), Embedder(MODEL_ID)

    # photo adapter: public photos only
    c_small, c_big, _ = embed_dir(e_small, e_big, coco_dir, "coco-embeddings.npz")
    k_small, k_big, _ = embed_dir(e_small, e_big, cars_dir, "cars-embeddings.npz")
    reg = fit(np.vstack([c_small, k_small]), np.vstack([c_big, k_big]))
    write_adapter(os.path.join(out, "adapter.bin"), reg)
    print(f"photo adapter: {len(c_small) + len(k_small)} public photos, alpha {reg.alpha_}")

    # descriptions the browser looks up instead of computing
    learnable = ["a photo of " + s for _, g in SUBJECTS for s in g]
    texts = list(dict.fromkeys(NEUTRAL_PROMPTS + builtin["categories"] + builtin["interests"] + learnable))
    T = e_big.embed_texts(texts)
    T.astype(np.float32).tofile(os.path.join(out, "texts.bin"))

    # text adapter, fitted on what the browser's int8 text model computes
    corpus = text_corpus(captions, set(texts))
    onnx_small = OnnxText(SMALL_ID, "int8")
    S = np.concatenate([onnx_small.embed(corpus[i:i + 64]) for i in range(0, len(corpus), 64)])
    B = np.concatenate([e_big.embed_texts(corpus[i:i + 256]) for i in range(0, len(corpus), 256)])
    reg_t = fit(S, B)
    write_adapter(os.path.join(out, "text-adapter.bin"), reg_t)
    print(f"text adapter: {len(corpus)} public texts, alpha {reg_t.alpha_}")

    json.dump({
        "imageModel": ONNX_SMALL, "bigModel": MODEL_ID, "smallDim": int(c_small.shape[1]), "dim": int(c_big.shape[1]),
        "scale": e_big.scale, "bias": e_big.bias,
        "neutral": NEUTRAL_PROMPTS, "neutralOverlap": NEUTRAL_OVERLAP, "interestOverlap": INTEREST_OVERLAP,
        "subjects": [[g, ss] for g, ss in SUBJECTS],
        "learnMinDismissed": LEARN_MIN_DISMISSED, "learnMinShare": LEARN_MIN_SHARE,
        "texts": texts,
        "fittedOn": {"photos": f"COCO val2017 ({len(c_small)}) + Stanford Cars ({len(k_small)})",
                     "texts": f"COCO captions, ImageNet class names, everyday subjects ({len(corpus)})"},
    }, open(os.path.join(out, "meta.json"), "w"), indent=1)

    # how it does on Marketplace photos (yours, if this box has them: evaluation only)
    try:
        db = sqlite3.connect(os.path.join(DATA_DIR, "mplens.db"))
        rows = db.execute("""SELECT e.vec, s.vec FROM embeddings e JOIN shadow s ON s.id = e.id AND s.model = ?
                             WHERE e.model = ?""", (SMALL_ID, MODEL_ID)).fetchall()
    except Exception:
        rows = []
    if rows:
        big = np.stack([np.frombuffer(r[0], np.float16).astype(np.float32) for r in rows])
        adapted = apply(reg, np.stack([np.frombuffer(r[1], np.float16).astype(np.float32) for r in rows]))
        neutral = e_big.embed_texts(NEUTRAL_PROMPTS)

        def decide(text, cut, X):
            keep = (neutral @ text.T).max(axis=1) < cut
            return e_big.block_shares(text, neutral[keep] if keep.any() else neutral, X) >= THRESHOLD

        print(f"\nagreement with the big model on {len(rows)} Marketplace photos:")
        for name, prompts, cut in TASKS:
            teacher = decide(e_big.embed_texts(prompts), cut, big)
            exact = decide(e_big.embed_texts(prompts), cut, adapted)
            typed = decide(apply(reg_t, onnx_small.embed(prompts)), cut, adapted)
            print(f"   {name:<18} built-in descriptions {(exact == teacher).mean():6.1%}   "
                  f"typed (text model + adapter) {(typed == teacher).mean():6.1%}")


if __name__ == "__main__":
    main()
