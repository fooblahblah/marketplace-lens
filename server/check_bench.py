"""Check lab/bench.html results for correctness against PyTorch.

    uv run python check_bench.py bench-results.json

Embeds the same inputs the browser did (the generated pattern and the two
Wikimedia photos) with SigLIP 2 base in full precision and prints each browser
variant's cosine similarity to it. Measured: the browser's best is ~0.97-0.98
on photos (its resizing differs slightly from Python's) and 1.00 on the
pattern (already 224x224, no resizing); much lower means the variant computes
wrongly on that device.
"""

import io
import json
import logging
import sys
import urllib.request

import numpy as np
import torch
from PIL import Image
from transformers import AutoModel, AutoProcessor

logging.disable(logging.INFO)
MODEL = "google/siglip2-base-patch16-224"
# must match PHOTOS in lab/bench.js
PHOTOS = {
    "dog": "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/bd/Golden_Retriever_Dukedestiny01_drvd.jpg/500px-Golden_Retriever_Dukedestiny01_drvd.jpg",
    "bicycle": "https://thumb.wikimedia.org/wikipedia/commons/thumb/4/41/Left_side_of_Flying_Pigeon.jpg/500px-Left_side_of_Flying_Pigeon.jpg",
}


def pattern(seed: int = 0, w: int = 224, h: int = 224) -> Image.Image:
    """Same as testPattern() in lab/bench.js."""
    y, x = np.mgrid[0:h, 0:w]
    a = np.zeros((h, w, 3), np.uint8)
    a[..., 0] = (x * 7 + y * 3 + seed * 31) % 256
    a[..., 1] = (x * x + y + seed * 17) % 256
    a[..., 2] = (x * y + seed * 13) % 256
    return Image.fromarray(a)


def fetch(url: str) -> Image.Image:
    req = urllib.request.Request(url, headers={"User-Agent": "marketplace-lens-bench-check/0.1"})
    return Image.open(io.BytesIO(urllib.request.urlopen(req, timeout=30).read())).convert("RGB")


def main() -> None:
    results = json.load(open(sys.argv[1]))
    inputs = {"pattern": pattern(0), **{k: fetch(u) for k, u in PHOTOS.items()}}
    proc = AutoProcessor.from_pretrained(MODEL)
    model = AutoModel.from_pretrained(MODEL, dtype=torch.float32).eval()
    with torch.no_grad():
        out = model.get_image_features(**proc(images=list(inputs.values()), return_tensors="pt"))
    ref = (out if isinstance(out, torch.Tensor) else out.pooler_output).numpy()
    ref /= np.linalg.norm(ref, axis=1, keepdims=True)
    refs = dict(zip(inputs, ref))

    env = results.get("env", {})
    print(f"WebGPU: {env.get('webgpu')}  threads: {env.get('cpuThreads')}  isolated: {env.get('crossOriginIsolated')}")
    for v in results["variants"]:
        got = {"pattern": v.get("pattern0"), **(v.get("photos") or {})}
        sims = "  ".join(f"{k}={float(refs[k] @ np.array(e)):.3f}" for k, e in got.items() if e)
        speed = v.get("batches") or {}
        per = f"{speed['8'] / 8:.0f} ms/photo" if "8" in speed else v.get("error", "")
        print(f"{v['device']}/{v['dtype']:6} {per:>14}   {sims}")


if __name__ == "__main__":
    main()
