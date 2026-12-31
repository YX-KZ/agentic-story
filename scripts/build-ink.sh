#!/usr/bin/env bash
# Rebuild the vendored async inkjs bundle and copy it into the app, prepending a
# `// @ts-nocheck` pragma so svelte-check ignores the minified bundle.
#
# The bundle is regenerated on every build, so the pragma must be re-applied
# each time — that's the whole reason this wrapper exists. Run it after ANY
# change under packages/inkjs-async/ (see AGENTS.md, "Vendored inkjs"). Without
# the pragma, `pnpm check` drowns in ~1500 errors from the minified bundle and
# stops being a useful gate.
#
# Types for the bundle come from the hand-written sidecar src/lib/ink/ink-full.d.mts
# (re-exports the source .d.ts declarations). This script does NOT regenerate it —
# the bundle ships without declarations — so the sidecar is maintained by hand and
# survives every rebuild here.
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
pkg="$repo_root/packages/inkjs-async"
dest="$repo_root/src/lib/ink"

( cd "$pkg" && npm run build )

# Prepend the pragma while copying the freshly built bundle.
{ echo '// @ts-nocheck'; cat "$pkg/dist/ink-full.mjs"; } > "$dest/ink-full.mjs"
cp "$pkg/dist/ink-full.mjs.map" "$dest/ink-full.mjs.map" 2>/dev/null || true

echo "Built ink-full.mjs -> $dest (with // @ts-nocheck pragma)."
