#!/usr/bin/env bash
# Rebuild model/ (what the in-browser image filter ships with) on a GPU box.
# Needed when the built-in descriptions (image-categories.js, the default
# interests in popup.js) or the service's everyday subjects change.
#
#   scripts/export-browser-model.sh [user@host]   (default MPLENS_HOST, see scripts/server.sh)
#
# The box needs the service checkout (scripts/server.sh deploy) for its Python
# environment, and the public photo sets in $WORK (COCO val2017 + captions,
# Stanford Cars: server/fetch_public_photos.py).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$ROOT/scripts/local.env" ] && . "$ROOT/scripts/local.env"
HOST="${1:-${MPLENS_HOST:?give user@host, or set MPLENS_HOST (scripts/local.env)}}"
WORK="${MPLENS_EXPORT_DIR:-workspace/marketplace-lens-probe}"
cd "$ROOT"

node -e '
const vm = require("vm"), fs = require("fs");
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync("image-categories.js", "utf8"), ctx);
const categories = Object.values(ctx.MPLENS_IMAGE_CATEGORIES).flatMap((c) => c.prompts);
const interests = JSON.parse(fs.readFileSync("popup.js", "utf8").match(/imageInterests:\s*(\[[\s\S]*?\])/)[1]);
fs.writeFileSync(process.argv[1], JSON.stringify({ categories, interests }));
' "$ROOT/server/builtin-texts.json"

scp -q server/export_browser_model.py server/probe_adapter.py server/probe_broad.py \
       server/probe_interests.py server/probe_text_onnx.py server/builtin-texts.json "$HOST:$WORK/"
rm server/builtin-texts.json
ssh "$HOST" bash -s <<EOF
set -e
cd "$WORK"
export PATH=\$HOME/.local/bin:\$PATH
uv run --project ~/workspace/marketplace-lens-server --with scikit-learn --with onnxruntime \
  python export_browser_model.py coco/val2017 public/cars coco/annotations/captions_val2017.json \
  builtin-texts.json model-out 2>&1 | grep -v -E 'Warning|warn\(|bos_token|eos_token|Loading'
EOF
mkdir -p model
scp -q "$HOST:$WORK/model-out/*" model/
ls -la model
