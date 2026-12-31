#!/bin/sh
# Rebuild the embedded checker bundle (src-tauri/checker/js/bundle.js) from
# the TS checker closure. Run after ANY change to inkCheck/inkAudit/inkLint/
# inkPreprocessor/inkEngine or the vendored ink-full.mjs — the committed
# bundle is what ships inside the app executable's `check` CLI mode.
# (Same committed-generated-output pattern as scripts/build-ink.sh.)
set -e
cd "$(dirname "$0")/.."
pnpm exec esbuild src-tauri/checker/js/entry.ts \
  --bundle --format=iife --platform=neutral --target=es2020 \
  --outfile=src-tauri/checker/js/bundle.js \
  --log-level=warning
echo "build-checker: wrote src-tauri/checker/js/bundle.js"
