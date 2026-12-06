#!/usr/bin/env bash
# Fetch the in-browser model runtime into vendor/ (gitignored, ~28 MB), used
# by the image filter in this browser (engine/) and the lab pages:
# Transformers.js (self-contained build, ONNX Runtime included) and the
# WebAssembly engine that exact ONNX Runtime build loads. Extensions must ship
# their own code, so these can't come from a CDN at run time.
set -euo pipefail
TFJS_VERSION="4.3.2"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
npm pack "@huggingface/transformers@$TFJS_VERSION" --silent >/dev/null
mkdir tfjs && tar -xzf huggingface-transformers-*.tgz -C tfjs
# the ONNX Runtime build bundled inside transformers.min.js
ORT_VERSION="$(grep -o '"1\.[0-9][0-9]*\.[0-9][0-9]*-dev\.[0-9]*-[0-9a-f]*"' tfjs/package/dist/transformers.min.js | head -1 | tr -d '"')"
[ -n "$ORT_VERSION" ] || { echo "can't find the bundled ONNX Runtime version" >&2; exit 1; }
npm pack "onnxruntime-web@$ORT_VERSION" --silent >/dev/null
mkdir ort && tar -xzf onnxruntime-web-*.tgz -C ort
mkdir -p "$HERE/vendor"
cp tfjs/package/dist/transformers.min.js "$HERE/vendor/"
cp ort/package/dist/ort-wasm-simd-threaded.asyncify.wasm ort/package/dist/ort-wasm-simd-threaded.asyncify.mjs "$HERE/vendor/"
cp tfjs/package/LICENSE "$HERE/vendor/LICENSE.transformers.txt" 2>/dev/null || true
cp ort/package/LICENSE "$HERE/vendor/LICENSE.onnxruntime.txt" 2>/dev/null || true
echo "vendor: transformers $TFJS_VERSION, onnxruntime-web $ORT_VERSION"
ls -la "$HERE/vendor"
