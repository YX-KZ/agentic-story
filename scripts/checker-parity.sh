#!/bin/sh
# Byte-level parity sweep: the shipped checker (QuickJS crate binary) must
# produce IDENTICAL --json output to the dev TS checker (tsx) for every
# story in the repo. Run by the CI docs job; locally:
#   (cd src-tauri/checker && cargo build --release --bin agentic-ink)
#   scripts/checker-parity.sh
set -e
cd "$(dirname "$0")/.."

BIN=src-tauri/checker/target/release/agentic-ink
[ -x "$BIN" ] || { echo "checker-parity: build $BIN first"; exit 2; }

fail=0
count=0
# Every story, and every INCLUDE case (src/lib/conformance/include_cases):
# multi-file stories go through two resolvers (Rust in the binary, Node under
# tsx), and the cases are where a difference between them would show — what
# one refuses, the other must refuse with the same code at the same line.
for dir in stories/*/ src/lib/conformance/include_cases/*/; do
  name=$(basename "$dir")
  ink="${dir}${name}.ink"
  [ -f "$ink" ] || continue
  a=$("$BIN" "$ink" --json 2>/dev/null || true)
  b=$(pnpm --silent exec tsx scripts/agentic-ink.ts check "$ink" --json 2>/dev/null || true)
  if [ "$a" != "$b" ]; then
    echo "PARITY MISMATCH: $ink"
    fail=1
  fi
  count=$((count + 1))
done

# A chapter of a multi-file story is checked as its whole story by both.
chapter="stories/conformance_include_test/parts/second_room.ink"
a=$("$BIN" "$chapter" --json 2>/dev/null || true)
b=$(pnpm --silent exec tsx scripts/agentic-ink.ts check "$chapter" --json 2>/dev/null || true)
if [ "$a" != "$b" ] || [ -z "$a" ]; then
  echo "PARITY MISMATCH: $chapter (checked as its whole story)"
  fail=1
fi
count=$((count + 1))

if [ "$fail" -eq 0 ]; then
  echo "checker parity OK: shipped binary matches the TS checker byte-for-byte across $count stories and INCLUDE cases"
fi
exit $fail
