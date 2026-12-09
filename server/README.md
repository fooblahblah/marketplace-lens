# Marketplace Lens image service

> **The extension no longer uses this server.** Its image filter runs in the
> browser (`engine/`). This directory is kept as the tooling that measured
> the in-browser model against SigLIP 2 so400m and builds `model/`
> (`probe_*.py`, `export_browser_model.py`, via `scripts/export-browser-model.sh`).
> The service below still runs, for those experiments.

Scores listing thumbnails for the extension's **Image filter**, on your own GPU.
Each thumbnail becomes a [SigLIP 2](https://huggingface.co/google/siglip2-so400m-patch14-384)
image embedding (~2 GB of GPU memory, a few ms per image), which is compared with:

- **your descriptions** ("a photo of a woman in a bikini or swimsuit", …): the
  share of the image's match that goes to them rather than to a set of everyday
  Marketplace subjects (vehicles, furniture, tools…) is `blockShare`, 0–1;
- **listings you dismissed with ×**: cosine `similarity` to the closest one.

The extension hides a card when either number passes the thresholds set in its
popup. Embeddings are cached by listing ID in `data/mplens.db`, so each image is
downloaded and embedded once. Every score is appended to `data/scores.jsonl`
(title + numbers) for tuning thresholds.

It only fetches images from Facebook's CDN (`*.fbcdn.net`), and requires the
`X-Mplens-Token` header when `MPLENS_TOKEN` is set.

## Running it (development)

From the extension repo, with `server/.env` containing `MPLENS_TOKEN=…`:

```sh
scripts/server.sh start    # rsync to the GPU box, uv sync, run in tmux with --reload
scripts/server.sh logs     # last log lines (logs -f to follow)
scripts/server.sh health
```

Set the target with `MPLENS_HOST=user@host`, in the environment or in
`scripts/local.env` (gitignored); it's deployed to `~/workspace/marketplace-lens-server`.

## Hardware

It picks the GPU automatically: NVIDIA via CUDA, Apple silicon (M-series
Macs) via Metal (MPS), otherwise the CPU. The model needs ~2 GB of GPU or
unified memory. On a Mac, run it directly:

```sh
cd server
echo "MPLENS_TOKEN=$(python3 -c 'import secrets;print(secrets.token_urlsafe(24))')" > .env
set -a; . ./.env; set +a
uv run uvicorn app:app --host 0.0.0.0 --port 8000
```

CPU-only works too, but each new image takes a few hundred milliseconds
instead of a few.

## API

| Endpoint | Body | Returns |
|---|---|---|
| `GET /health` | | model, device, cached/example counts |
| `POST /score` | `{items: [{id, image_url, title}], prompts: [...], neutral?: [...]}` | per item `blockShare`, `prompt` (index), `promptProb`, `similarity`, `similarTo`, or `error` |
| `POST /examples` | `{items: [{id, image_url, title}]}` | stores them as "block" examples |
| `POST /examples/remove` | `{ids: [...]}` or `{all: true}` | |
