#!/usr/bin/env bash
# Build dist/marketplace-lens.zip, the file friends download from a GitHub
# Release and install with "Load unpacked" (see INSTALL.md). It holds one
# folder, marketplace-lens/, with the extension as committed (HEAD) plus the
# in-browser model runtime (vendor/, not in git; scripts/fetch-vendor.sh).
# Left out: the GPU server, lab, tests, scripts, notes and design docs.
# The asset name has no version, so
# https://github.com/<owner>/marketplace-lens/releases/latest/download/marketplace-lens.zip
# always fetches the newest release.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$HERE"

for f in transformers.min.js ort-wasm-simd-threaded.asyncify.wasm ort-wasm-simd-threaded.asyncify.mjs \
         LICENSE.transformers.txt LICENSE.onnxruntime.txt; do
  [ -f "vendor/$f" ] || { echo "vendor/$f is missing: run scripts/fetch-vendor.sh" >&2; exit 1; }
done
if ! git diff --quiet HEAD -- . ':!dist'; then
  echo "note: uncommitted changes are NOT in the zip (it's built from HEAD)" >&2
fi

VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' manifest.json | head -1)"
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
mkdir "$STAGE/marketplace-lens"
git archive --format=tar HEAD -- . ':!server' ':!lab' ':!test' ':!scripts' ':!CLAUDE.md' ':!.gitignore' ':!docs/superpowers' \
  | tar -x -C "$STAGE/marketplace-lens"
cp -r vendor "$STAGE/marketplace-lens/"

mkdir -p dist
rm -f dist/marketplace-lens.zip
(cd "$STAGE" && zip -qr -X "$HERE/dist/marketplace-lens.zip" marketplace-lens)
echo "dist/marketplace-lens.zip: version $VERSION, commit $(git rev-parse --short HEAD), $(du -h dist/marketplace-lens.zip | cut -f1)"
