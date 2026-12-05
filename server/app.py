"""Marketplace Lens image service.

Scores Facebook Marketplace listing thumbnails for the extension, on your own GPU.
Each thumbnail is turned into an image embedding with SigLIP 2, then compared
with:
  - text prompts the extension sends ("a woman posing in lingerie", ...):
    SigLIP's sigmoid gives an independent match probability per prompt;
  - example listings you dismissed with ×: cosine similarity to the closest one.
The extension applies its own thresholds to those raw numbers.

Embeddings are cached by listing ID in SQLite, so each image is downloaded and
embedded once; rescoring a cached listing is a few dot products.

Environment:
  MPLENS_TOKEN  shared secret; requests must send it as X-Mplens-Token (unset = open)
  MPLENS_MODEL  Hugging Face model id (default google/siglip2-so400m-patch14-384)
  MPLENS_DATA   data directory for the SQLite database and score log (default ./data)
"""

import asyncio
import json
import logging
import os
import sqlite3
import threading
import time
from contextlib import asynccontextmanager
from io import BytesIO
from urllib.parse import urlparse

import httpx
import numpy as np
import torch
from fastapi import Depends, FastAPI, Header, HTTPException
from PIL import Image
from pydantic import BaseModel, Field
from transformers import AutoModel, AutoProcessor

MODEL_ID = os.environ.get("MPLENS_MODEL", "google/siglip2-so400m-patch14-384")
# Experiment: a second, smaller model run alongside on every new photo and
# stored separately (table shadow), to compare decisions. Unset = off.
SHADOW_MODEL_ID = os.environ.get("MPLENS_SHADOW_MODEL", "")
TOKEN = os.environ.get("MPLENS_TOKEN", "")
DATA_DIR = os.environ.get("MPLENS_DATA", os.path.join(os.path.dirname(__file__), "data"))

EMBED_BATCH = 32
FETCH_CONCURRENCY = 16
FETCH_TIMEOUT_S = 6.0
MAX_IMAGE_BYTES = 8 * 1024 * 1024
# only listing thumbnails: never fetch arbitrary URLs a client sends
ALLOWED_IMAGE_HOSTS = ("fbcdn.net", "facebook.com")

# Everyday Marketplace subjects. The block prompts are scored *against* these:
# a thumbnail's blockShare is how much of its match goes to the block prompts.
NEUTRAL_PROMPTS = [
    "a photo of a car", "a photo of a pickup truck", "a photo of an suv or jeep",
    "a photo of a motorcycle or dirt bike", "a photo of a bicycle",
    "a photo of furniture", "a photo of a house or apartment interior", "a photo of tools",
    "a photo of electronics", "a photo of a vehicle part", "a photo of sports equipment",
    "a photo of a dog or cat", "a photo of clothing on a hanger or laid flat", "a photo of shoes",
    "a photo of a trailer or camper", "a photo of a boat", "a photo of toys", "a photo of appliances",
    "a photo of a backpack or bag", "a screenshot with text", "a product advertisement",
    "a photo of a man", "a photo of a family", "a photo of a yard or garden",
]

# An everyday subject that means the same as one of your descriptions would
# compete with it ("a dog or cat" vs "a dog, cat or other pet") and split its
# share, so it's left out. Text-to-text similarity in SigLIP is compressed
# (unrelated subjects score 0.6-0.8), and subjects are dropped for the whole
# list of descriptions at once, so the cut-off matters:
#  - block descriptions drop only near-identical subjects (>= 0.90): at 0.85,
#    "a woman posing with a car, truck or van" dropped "a car or truck" and
#    every car and pickup was then counted towards the car descriptions
#    (measured: 16 of 49 pickups hidden; at 0.90 with split car subjects, 0);
#  - interests drop close subjects too (>= 0.85): "a mountain bike" must not
#    compete with "a bicycle" (measured: 150 of 151 mountain bikes kept at
#    0.85, 54 at 0.87).
NEUTRAL_OVERLAP = 0.90
INTEREST_OVERLAP = 0.85


# ---------- learning categories from dismissals ----------
# Everyday Marketplace subjects, in groups you'd plausibly reject as a whole
# (group None: grab-bags like hobbies, where only single subjects are
# learned, never the whole group). Every cached photo is labelled with
# its closest subject; a group or subject becomes a learned category when you
# dismissed at least LEARN_MIN_DISMISSED of its photos and they're at least
# LEARN_MIN_SHARE of its photos you saw (so one dismissed bike part never
# turns "bike parts" into a category when you scroll past dozens).
SUBJECTS = [
    ("animals", ["a dog", "puppies", "a cat or kittens", "a horse", "chickens or farm birds", "pigs",
                 "goats or sheep", "cattle", "a pet bird", "a fish tank", "a reptile"]),
    ("houses & property", ["a house exterior", "a cabin", "an apartment or room interior", "a plot of land",
                           "a shed or tiny house", "a garage or storage building", "an office or retail space"]),
    ("food", ["food", "baked goods"]),
    ("clothing", ["a woman wearing clothes", "a man wearing clothes", "clothing laid flat", "a dress", "shoes",
                  "jewelry", "a handbag", "a costume"]),
    ("people", ["a selfie of a person", "a couple", "a person getting a massage"]),
    ("services", ["a car being cleaned", "a flyer or advertisement", "a screenshot of text", "event tickets"]),
    ("vehicles", ["a car", "a pickup truck", "a van", "an suv", "a motorcycle", "a dirt bike", "an atv or utv",
                  "a trailer", "a camper or rv", "a boat"]),
    ("bicycles", ["an electric bike", "a mountain bike", "a road bike", "bicycle parts"]),
    ("parts", ["motorcycle parts", "car parts", "tires and wheels", "a helmet", "riding gear"]),
    (None, ["a couch", "a table", "a bed or mattress", "a chair", "kitchen appliances", "a washer or dryer",
              "home decor", "holiday decorations", "plants", "a wood slab or lumber", "a hot tub or sauna"]),
    (None, ["a television", "a phone", "a computer", "video games"]),
    ("tools", ["power tools", "hand tools", "a generator"]),
    (None, ["toys", "baby gear", "gym equipment", "hunting gear", "camping gear", "skis or snowboard",
                 "a guitar or instrument", "a painting or art", "collectibles", "books", "a kayak or canoe"]),
]
LEARN_MIN_DISMISSED = 3
# measured: ~6.5% of the photos you see get dismissed overall, so a subject
# where a third are dismissed is ~5x your usual rate (animals: 7 of 18)
LEARN_MIN_SHARE = 0.33

log = logging.getLogger("mplens")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)


# ---------- model ----------
class Embedder:
    def __init__(self, model_id: str = MODEL_ID) -> None:
        self.model_id = model_id
        # NVIDIA (CUDA), Apple silicon (MPS, Metal), else CPU
        if torch.cuda.is_available():
            self.device = "cuda"
        elif torch.backends.mps.is_available():
            self.device = "mps"
        else:
            self.device = "cpu"
        self.dtype = torch.float32 if self.device == "cpu" else torch.float16
        t0 = time.time()
        self.model = AutoModel.from_pretrained(model_id, dtype=self.dtype).to(self.device).eval()
        self.processor = AutoProcessor.from_pretrained(model_id)
        self.scale = self.model.logit_scale.detach().exp().item()
        self.bias = self.model.logit_bias.detach().item()
        self.lock = threading.Lock()          # one GPU batch at a time
        self.text_cache: dict[str, np.ndarray] = {}
        log.info("loaded %s on %s in %.1fs", model_id, self.device, time.time() - t0)

    @staticmethod
    def _features(out) -> torch.Tensor:
        # get_*_features returns a tensor in some transformers versions and a
        # model output in others
        if isinstance(out, torch.Tensor):
            return out
        return out.pooler_output

    @torch.no_grad()
    def embed_images(self, images: list[Image.Image]) -> np.ndarray:
        with self.lock:
            inputs = self.processor(images=images, return_tensors="pt").to(self.device)
            inputs["pixel_values"] = inputs["pixel_values"].to(self.dtype)
            feats = self._features(self.model.get_image_features(**inputs)).float()
        return torch.nn.functional.normalize(feats, dim=-1).cpu().numpy()

    @torch.no_grad()
    def embed_texts(self, prompts: list[str]) -> np.ndarray:
        missing = [p for p in dict.fromkeys(prompts) if p not in self.text_cache]
        if missing:
            with self.lock:
                # SigLIP was trained on lowercased text padded to 64 tokens
                inputs = self.processor(text=[p.lower() for p in missing], padding="max_length",
                                        max_length=64, return_tensors="pt").to(self.device)
                feats = self._features(self.model.get_text_features(**inputs)).float()
            feats = torch.nn.functional.normalize(feats, dim=-1).cpu().numpy()
            for p, f in zip(missing, feats):
                self.text_cache[p] = f
        return np.stack([self.text_cache[p] for p in prompts])

    def prompt_probs(self, text: np.ndarray, image: np.ndarray) -> np.ndarray:
        """SigLIP's own per-prompt match probability (independent sigmoids)."""
        logits = self.scale * (text @ image) + self.bias
        return 1.0 / (1.0 + np.exp(-logits))

    def block_shares(self, block: np.ndarray, neutral: np.ndarray, images: np.ndarray) -> np.ndarray:
        """block_share for many photos at once (rows of `images`)."""
        logits = self.scale * (images @ np.concatenate([block, neutral]).T)
        logits -= logits.max(axis=1, keepdims=True)
        p = np.exp(logits)
        p /= p.sum(axis=1, keepdims=True)
        return p[:, :len(block)].sum(axis=1)

    def block_share(self, block: np.ndarray, neutral: np.ndarray, image: np.ndarray) -> tuple[float, int]:
        """Softmax over block + neutral prompts: share of the match that goes
        to the block prompts (0..1), and the best block prompt's index."""
        logits = self.scale * (np.concatenate([block, neutral]) @ image)
        p = np.exp(logits - logits.max())
        p /= p.sum()
        return float(p[:len(block)].sum()), int(np.argmax(p[:len(block)]))


# ---------- storage ----------
class Store:
    """SQLite: cached embeddings by listing ID, and dismissed examples."""

    def __init__(self, path: str) -> None:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.lock = threading.Lock()
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS embeddings (
              id TEXT PRIMARY KEY, model TEXT, vec BLOB, title TEXT, created REAL);
            CREATE TABLE IF NOT EXISTS shadow (
              id TEXT, model TEXT, vec BLOB, created REAL, PRIMARY KEY (id, model));
            CREATE TABLE IF NOT EXISTS examples (
              id TEXT PRIMARY KEY, label TEXT, title TEXT, created REAL);
        """)
        self.cache: dict[str, np.ndarray] = {}
        self._load_examples()

    def get(self, listing_id: str) -> np.ndarray | None:
        v = self.cache.get(listing_id)
        if v is not None:
            return v
        with self.lock:
            row = self.db.execute("SELECT vec FROM embeddings WHERE id=? AND model=?",
                                  (listing_id, MODEL_ID)).fetchone()
        if row is None:
            return None
        v = np.frombuffer(row[0], dtype=np.float16).astype(np.float32)
        self.cache[listing_id] = v
        return v

    def put(self, listing_id: str, vec: np.ndarray, title: str) -> None:
        self.cache[listing_id] = vec
        with self.lock, self.db:
            self.db.execute("INSERT OR REPLACE INTO embeddings VALUES (?,?,?,?,?)",
                            (listing_id, MODEL_ID, vec.astype(np.float16).tobytes(), title, time.time()))

    def add_examples(self, items: list[tuple[str, str]], label: str) -> None:
        with self.lock, self.db:
            self.db.executemany("INSERT OR REPLACE INTO examples VALUES (?,?,?,?)",
                                [(i, label, t, time.time()) for i, t in items])
        self._load_examples()

    def remove_examples(self, ids: list[str] | None) -> int:
        with self.lock, self.db:
            if ids is None:
                n = self.db.execute("DELETE FROM examples").rowcount
            else:
                n = self.db.executemany("DELETE FROM examples WHERE id=?", [(i,) for i in ids]).rowcount
        self._load_examples()
        return n

    def _load_examples(self) -> None:
        with self.lock:
            rows = self.db.execute("""
                SELECT x.id, x.title, e.vec FROM examples x
                JOIN embeddings e ON e.id = x.id AND e.model = ?
                WHERE x.label = 'block'""", (MODEL_ID,)).fetchall()
        self.example_ids = [r[0] for r in rows]
        self.example_titles = [r[1] for r in rows]
        self.example_matrix = (np.stack([np.frombuffer(r[2], dtype=np.float16).astype(np.float32) for r in rows])
                               if rows else None)

    def counts(self) -> dict:
        with self.lock:
            cached = self.db.execute("SELECT COUNT(*) FROM embeddings WHERE model=?", (MODEL_ID,)).fetchone()[0]
            examples = self.db.execute("SELECT COUNT(*) FROM examples").fetchone()[0]
        return {"cached": cached, "examples": examples, "usableExamples": len(self.example_ids)}


# ---------- image fetching ----------
def allowed_image_url(url: str) -> bool:
    try:
        u = urlparse(url)
    except ValueError:
        return False
    host = (u.hostname or "").lower()
    return u.scheme == "https" and any(host == h or host.endswith("." + h) for h in ALLOWED_IMAGE_HOSTS)


async def fetch_image(client: httpx.AsyncClient, sem: asyncio.Semaphore, url: str) -> Image.Image | None:
    if not allowed_image_url(url):
        return None
    async with sem:
        try:
            r = await client.get(url, timeout=FETCH_TIMEOUT_S)
            if r.status_code != 200 or len(r.content) > MAX_IMAGE_BYTES:
                return None
            img = Image.open(BytesIO(r.content))
            img.load()
            return img.convert("RGB")
        except Exception as e:  # network trouble or an undecodable image
            log.warning("image fetch failed: %s", e)
            return None


# ---------- app ----------
state: dict = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    state["store"] = Store(os.path.join(DATA_DIR, "mplens.db"))
    state["embedder"] = await asyncio.to_thread(Embedder)
    state["shadow"] = await asyncio.to_thread(Embedder, SHADOW_MODEL_ID) if SHADOW_MODEL_ID else None
    state["client"] = httpx.AsyncClient(
        follow_redirects=True,
        headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) marketplace-lens-server"})
    state["sem"] = asyncio.Semaphore(FETCH_CONCURRENCY)
    state["score_log"] = open(os.path.join(DATA_DIR, "scores.jsonl"), "a", buffering=1)
    if not TOKEN:
        log.warning("MPLENS_TOKEN is not set: the service accepts requests from anyone on the network")
    yield
    await state["client"].aclose()
    state["score_log"].close()


app = FastAPI(title="Marketplace Lens image service", lifespan=lifespan)


def check_token(x_mplens_token: str = Header(default="")) -> None:
    if TOKEN and x_mplens_token != TOKEN:
        raise HTTPException(status_code=401, detail="bad or missing X-Mplens-Token")


class Item(BaseModel):
    id: str = Field(pattern=r"^\d{1,25}$")
    image_url: str | None = None
    title: str = ""


class ScoreRequest(BaseModel):
    items: list[Item] = Field(max_length=200)
    prompts: list[str] = Field(default=[], max_length=80)     # what to block
    interests: list[str] = Field(default=[], max_length=40)   # "show only" mode: what to keep
    threshold: float | None = None
    neutral: list[str] | None = Field(default=None, max_length=100)  # None = NEUTRAL_PROMPTS


class ExamplesRequest(BaseModel):
    items: list[Item] = Field(max_length=200)
    label: str = "block"


class RemoveRequest(BaseModel):
    ids: list[str] | None = None   # None = remove every example
    all: bool = False


async def ensure_embeddings(items: list[Item], stats: dict | None = None) -> dict[str, np.ndarray]:
    """Embedding per listing ID, downloading and embedding the ones not cached.
    `stats` (optional) receives timings: new images, fetch ms, embed ms."""
    store: Store = state["store"]
    out: dict[str, np.ndarray] = {}
    todo: list[Item] = []
    for it in items:
        v = store.get(it.id)
        if v is not None:
            out[it.id] = v
        elif it.image_url and it.id not in {t.id for t in todo}:
            todo.append(it)
    if not todo:
        return out

    t0 = time.perf_counter()
    images = await asyncio.gather(*(fetch_image(state["client"], state["sem"], it.image_url) for it in todo))
    t1 = time.perf_counter()
    ready = [(it, img) for it, img in zip(todo, images) if img is not None]
    for start in range(0, len(ready), EMBED_BATCH):
        chunk = ready[start:start + EMBED_BATCH]
        vecs = await asyncio.to_thread(state["embedder"].embed_images, [img for _, img in chunk])
        for (it, _), v in zip(chunk, vecs):
            store.put(it.id, v, it.title)
            out[it.id] = v
        if state.get("shadow"):
            t_s = time.perf_counter()
            svecs = await asyncio.to_thread(state["shadow"].embed_images, [img for _, img in chunk])
            with store.lock, store.db:
                store.db.executemany("INSERT OR REPLACE INTO shadow VALUES (?,?,?,?)",
                    [(it.id, SHADOW_MODEL_ID, sv.astype(np.float16).tobytes(), time.time())
                     for (it, _), sv in zip(chunk, svecs)])
            if stats is not None:
                stats["shadowMs"] = stats.get("shadowMs", 0) + round((time.perf_counter() - t_s) * 1000)
    if stats is not None:
        stats.update(new=len(todo), fetchMs=round((t1 - t0) * 1000),
                     embedMs=round((time.perf_counter() - t1) * 1000))
    return out


@app.get("/")
async def root():
    return {"service": "Marketplace Lens image service",
            "use": "enter this address in the extension popup under Image filter, with the token",
            "endpoints": ["/health", "/score", "/examples", "/examples/remove"]}


@app.get("/health")
async def health(_: None = Depends(check_token)):
    e: Embedder = state["embedder"]
    return {"ok": True, "model": MODEL_ID, "device": e.device, **state["store"].counts()}


@app.post("/score")
async def score(req: ScoreRequest, _: None = Depends(check_token)):
    t0 = time.perf_counter()
    store: Store = state["store"]
    e: Embedder = state["embedder"]
    stats: dict = {}
    vecs = await ensure_embeddings(req.items, stats)
    text = e.embed_texts(req.prompts) if req.prompts else None
    neutral = neutrals_for(e, text, req.neutral)
    # interests are scored the same way, against their own everyday subjects
    want = e.embed_texts(req.interests) if req.interests else None
    want_neutral = neutrals_for(e, want, req.neutral, INTEREST_OVERLAP) if want is not None else None
    examples = store.example_matrix

    results = []
    for it in req.items:
        v = vecs.get(it.id)
        if v is None:
            results.append({"id": it.id, "error": "no image"})
            continue
        r: dict = {"id": it.id}
        if text is not None:
            share, i = e.block_share(text, neutral, v)
            r["blockShare"] = round(share, 4)
            r["prompt"] = i
            r["promptProb"] = round(float(e.prompt_probs(text[i:i + 1], v)[0]), 4)
        if want is not None:
            share, i = e.block_share(want, want_neutral, v)
            r["interestShare"] = round(share, 4)
            r["interest"] = i
        if examples is not None:
            sims = examples @ v
            j = int(np.argmax(sims))
            r["similarity"] = round(float(sims[j]), 4)
            r["similarTo"] = store.example_ids[j]
        results.append(r)
        state["score_log"].write(json.dumps({"t": round(time.time()), "title": it.title[:120], **r}) + "\n")

    ms = (time.perf_counter() - t0) * 1000
    log.info("scored %d items (%d without image) in %.0f ms; %d new: fetch %s ms, embed %s ms",
             len(req.items), sum(1 for r in results if "error" in r), ms,
             stats.get("new", 0), stats.get("fetchMs", 0), stats.get("embedMs", 0))
    return {"results": results, "ms": round(ms), "examples": len(store.example_ids)}


def neutrals_for(e: "Embedder", text: np.ndarray | None, custom: list[str] | None = None,
                 cut: float = NEUTRAL_OVERLAP) -> np.ndarray:
    """Everyday subjects to compare against, minus any that mean the same as
    one of the descriptions (similarity >= cut)."""
    neutral = e.embed_texts(custom if custom is not None else NEUTRAL_PROMPTS)
    if text is not None:
        keep = (neutral @ text.T).max(axis=1) < cut
        neutral = neutral[keep] if keep.any() else neutral
    return neutral


class LearnRequest(BaseModel):
    prompts: list[str] = Field(default=[], max_length=80)   # the descriptions you chose
    interests: list[str] = Field(default=[], max_length=40) # "show only" mode, if on
    threshold: float = 0.5


@app.post("/learned")
async def learned(req: LearnRequest, _: None = Depends(check_token)):
    """Categories learned from your dismissals (see SUBJECTS). Photos your
    chosen descriptions already hide don't count as kept; learned categories
    are never part of `prompts`, so they can't feed themselves."""
    return await asyncio.to_thread(compute_learned, req.prompts, req.threshold, req.interests)


@app.get("/learned")
async def learned_plain(_: None = Depends(check_token)):
    return await asyncio.to_thread(compute_learned, [], 0.5)


def compute_learned(prompts: list[str], threshold: float, interests: list[str] | None = None) -> dict:
    store: Store = state["store"]
    e: Embedder = state["embedder"]
    with store.lock:
        rows = store.db.execute("SELECT id, vec FROM embeddings WHERE model=?", (MODEL_ID,)).fetchall()
    if not rows:
        return {"learned": [], "photos": 0, "examples": 0}
    ids = [r[0] for r in rows]
    X = np.stack([np.frombuffer(r[1], dtype=np.float16).astype(np.float32) for r in rows])
    dismissed = np.array([i in set(store.example_ids) for i in ids])

    # photos already hidden by your descriptions don't count as "kept"
    hidden = np.zeros(len(ids), dtype=bool)
    if prompts:
        text = e.embed_texts(prompts)
        hidden = e.block_shares(text, neutrals_for(e, text), X) >= threshold
    if interests:                      # "show only" mode hides the rest
        want = e.embed_texts(interests)
        hidden |= e.block_shares(want, neutrals_for(e, want, cut=INTEREST_OVERLAP), X) < threshold
    kept = ~dismissed & ~hidden

    subjects = [(g, s) for g, ss in SUBJECTS for s in ss]
    V = e.embed_texts(["a photo of " + s for _, s in subjects])
    label = (X @ V.T).argmax(axis=1)

    def evidence(mask):
        d, k = int((mask & dismissed).sum()), int((mask & kept).sum())
        return d, k, (d >= LEARN_MIN_DISMISSED and d / max(1, d + k) >= LEARN_MIN_SHARE)

    out = []
    for gi, (g, ss) in enumerate(SUBJECTS):
        start = sum(len(x) for _, x in SUBJECTS[:gi])
        idx = list(range(start, start + len(ss)))
        d, k, ok = evidence(np.isin(label, idx)) if g else (0, 0, False)
        if ok:
            out.append({"key": "group:" + g, "label": g, "dismissed": d, "kept": k,
                        "prompts": ["a photo of " + s for s in ss]})
            continue
        for i in idx:
            d, k, ok = evidence(label == i)
            if ok:
                s = subjects[i][1]
                out.append({"key": "subject:" + s, "label": s, "dismissed": d, "kept": k,
                            "prompts": ["a photo of " + s]})
    return {"learned": out, "photos": len(ids), "examples": int(dismissed.sum())}


@app.post("/examples")
async def add_examples(req: ExamplesRequest, _: None = Depends(check_token)):
    vecs = await ensure_embeddings(req.items)
    stored = [(it.id, it.title) for it in req.items if it.id in vecs]
    state["store"].add_examples(stored, req.label)
    return {"added": len(stored), "missingImage": [it.id for it in req.items if it.id not in vecs]}


@app.post("/examples/remove")
async def remove_examples(req: RemoveRequest, _: None = Depends(check_token)):
    if req.ids is None and not req.all:
        raise HTTPException(status_code=400, detail="give ids, or all: true")
    n = state["store"].remove_examples(None if req.all else req.ids)
    return {"removed": n}
