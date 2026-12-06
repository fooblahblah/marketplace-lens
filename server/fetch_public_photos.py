"""Download public photo sets for fitting the adapter (no labels needed, just
photos). Writes JPEGs to OUT/<set>/. Run on the GPU box:

    uv run --project ~/workspace/marketplace-lens-server python fetch_public_photos.py OUT

  sop   Stanford Online Products (eBay listing photos: bicycles, furniture,
        appliances...), up to PER_CLASS per product type
  cars  Stanford Cars, a sample
"""

import io
import os
import random
import sys
from collections import defaultdict

import pyarrow.parquet as pq
from huggingface_hub import hf_hub_download

SETS = {
    "sop": ("nyris/stanford-online-products-v1",
            [f"data/train-0000{i}-of-00004.parquet" for i in range(4)], 500),
    "cars": ("tanganke/stanford_cars", ["data/train-00000-of-00002.parquet"], 2000),
}


def image_bytes(v):
    return v["bytes"] if isinstance(v, dict) else v


def main(out: str) -> None:
    random.seed(0)
    for name, (repo, files, limit) in SETS.items():
        d = os.path.join(out, name)
        os.makedirs(d, exist_ok=True)
        if len(os.listdir(d)) > 0:
            print(f"{name}: already have {len(os.listdir(d))}")
            continue
        by_class = defaultdict(list)
        for f in files:
            t = pq.read_table(hf_hub_download(repo, f, repo_type="dataset"))
            cols = t.column_names
            img_col = next(c for c in cols if "image" in c.lower() and "id" not in c.lower())
            cls_col = next((c for c in cols if c.lower() in ("super_class_id", "super_class", "superclass",
                                                              "category", "class_id", "label")), None)
            print(f"   {f}: {t.num_rows} rows, columns {cols}, image {img_col}, class {cls_col}")
            imgs = t.column(img_col).to_pylist()
            classes = t.column(cls_col).to_pylist() if cls_col else [0] * len(imgs)
            for im, c in zip(imgs, classes):
                by_class[c].append(image_bytes(im))
        if name == "sop":   # balanced: up to `limit` per product type
            pick = [b for ims in by_class.values() for b in random.sample(ims, min(len(ims), limit))]
        else:
            every = [b for ims in by_class.values() for b in ims]
            pick = random.sample(every, min(limit, len(every)))
        for n, b in enumerate(pick):
            open(os.path.join(d, f"{n:05d}.jpg"), "wb").write(b)
        print(f"{name}: {len(pick)} photos from {len(by_class)} classes")


if __name__ == "__main__":
    main(sys.argv[1])
