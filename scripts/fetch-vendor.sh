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
# onnxruntime-web's npm package ships no LICENSE file; it's MIT (Microsoft)
cp ort/package/LICENSE "$HERE/vendor/LICENSE.onnxruntime.txt" 2>/dev/null || cat > "$HERE/vendor/LICENSE.onnxruntime.txt" <<'MIT'
ONNX Runtime (onnxruntime-web), https://github.com/microsoft/onnxruntime
Third-party notices: https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt

MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
MIT
echo "vendor: transformers $TFJS_VERSION, onnxruntime-web $ORT_VERSION"
ls -la "$HERE/vendor"
