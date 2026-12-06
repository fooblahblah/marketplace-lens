"""Descriptions you type need a text model in the browser. Are the int8 ONNX
text halves (what a browser would download: so400m 711 MB, base 283 MB)
accurate enough? Run on the GPU box:

    uv run --project ~/workspace/marketplace-lens-server --with scikit-learn \\
        --with onnxruntime python probe_text_onnx.py

Compares each ONNX text model's embeddings of the descriptions with PyTorch's,
and the decisions on Marketplace photos (adapter on the small model's photo
embedding, 5-fold) when descriptions come from: PyTorch so400m (exact), ONNX
so400m int8, ONNX base int8 through the text adapter.
"""

import logging
import os
import sqlite3
import sys
import time

import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download
from transformers import AutoTokenizer

sys.path.insert(0, os.environ.get("MPLENS_SERVER_DIR", os.path.expanduser("~/workspace/marketplace-lens-server")))
logging.disable(logging.INFO)
from app import DATA_DIR, MODEL_ID, NEUTRAL_PROMPTS, Embedder  # noqa: E402
from probe_adapter import TASKS, THRESHOLD, apply, corpus, embed_many, fit  # noqa: E402
from probe_interests import SMALL_ID  # noqa: E402
from sklearn.model_selection import KFold  # noqa: E402

ONNX = {MODEL_ID: "onnx-community/siglip2-so400m-patch14-384-ONNX",
        SMALL_ID: "onnx-community/siglip2-base-patch16-224-ONNX"}


class OnnxText:
    def __init__(self, model_id: str, variant: str = "int8") -> None:
        path = hf_hub_download(ONNX[model_id], f"onnx/text_model_{variant}.onnx")
        self.sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        self.tok = AutoTokenizer.from_pretrained(model_id)
        self.inputs = [i.name for i in self.sess.get_inputs()]
        self.outputs = [o.name for o in self.sess.get_outputs()]

    def embed(self, texts: list[str]) -> np.ndarray:
        ids = self.tok([t.lower() for t in texts], padding="max_length", max_length=64,
                       truncation=True, return_tensors="np")["input_ids"].astype(np.int64)
        out = self.sess.run(None, {"input_ids": ids})
        pooled = out[self.outputs.index("pooler_output")] if "pooler_output" in self.outputs else out[-1]
        return pooled / np.linalg.norm(pooled, axis=1, keepdims=True)


def main() -> None:
    db = sqlite3.connect(os.path.join(DATA_DIR, "mplens.db"))
    rows = db.execute("""SELECT e.title, e.vec, s.vec FROM embeddings e
                         JOIN shadow s ON s.id = e.id AND s.model = ?
                         WHERE e.model = ?""", (SMALL_ID, MODEL_ID)).fetchall()
    titles = [r[0] or "" for r in rows]
    big = np.stack([np.frombuffer(r[1], np.float16).astype(np.float32) for r in rows])
    small = np.stack([np.frombuffer(r[2], np.float16).astype(np.float32) for r in rows])
    adapted = np.zeros_like(big)
    for tr, te in KFold(5, shuffle=True, random_state=0).split(small):
        adapted[te] = apply(fit(small[tr], big[tr]), small[te])

    e_big, e_small = Embedder(MODEL_ID), Embedder(SMALL_ID)
    neutral = e_big.embed_texts(NEUTRAL_PROMPTS)        # shipped precomputed
    prompts = [p for _, ps, _ in TASKS for p in ps]

    t0 = time.time()
    onnx_big = OnnxText(MODEL_ID)
    print(f"so400m int8 text model loaded in {time.time() - t0:.1f}s; outputs {onnx_big.outputs}")
    t0 = time.time()
    ob = onnx_big.embed(prompts)
    print(f"   {len(prompts)} descriptions in {time.time() - t0:.2f}s on CPU")
    cos = (ob * e_big.embed_texts(prompts)).sum(axis=1)
    print(f"   vs PyTorch so400m: cosine {cos.min():.4f}-{cos.max():.4f}")

    onnx_small = OnnxText(SMALL_ID)
    osm = onnx_small.embed(prompts)
    cos = (osm * e_small.embed_texts(prompts)).sum(axis=1)
    print(f"base int8 text model vs PyTorch base: cosine {cos.min():.4f}-{cos.max():.4f}")

    held = {p for p in prompts} | set(NEUTRAL_PROMPTS)
    texts = corpus(titles, held)
    reg_t = fit(embed_many(e_small, texts), embed_many(e_big, texts))
    print(f"text adapter fitted on {len(texts)} texts\n")

    def decide(text, cut, X):
        keep = (neutral @ text.T).max(axis=1) < cut
        return e_big.block_shares(text, neutral[keep] if keep.any() else neutral, X) >= THRESHOLD

    sources = {
        "so400m PyTorch (exact)": lambda ps: e_big.embed_texts(ps),
        "so400m ONNX int8": lambda ps: onnx_big.embed(ps),
        "base PyTorch + text adapter": lambda ps: apply(reg_t, e_small.embed_texts(ps)),
        "base ONNX int8 + text adapter": lambda ps: apply(reg_t, onnx_small.embed(ps)),
    }
    print("== decisions on Marketplace photos (photos through the adapter) vs the big model on real photos")
    for label, src in sources.items():
        cells = []
        for name, ps, cut in TASKS:
            teacher = decide(e_big.embed_texts(ps), cut, big)
            cells.append(f"{name.split()[0]} {(decide(src(ps), cut, adapted) == teacher).mean():6.1%}")
        print(f"   {label:<32}" + "  ".join(cells))


if __name__ == "__main__":
    main()
