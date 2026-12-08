#!/usr/bin/env bash
# Runs the acceptance checks of the free reuse check on their fixtures and prints PASS/FAIL per acceptance test file.
# Exit 0 only when every file passes.
set -u
cd "$(dirname "$0")" || exit 2
command -v node >/dev/null 2>&1 || { echo "Node.js is required (version 22 or newer) and was not found on PATH." >&2; exit 2; }
fail=0
for file in search/ac.test.js shelf/ac.test.js check/ac.test.js choose/ac.test.js receipt/ac.test.js counters/ac.test.js reuserecord/reuserecord.test.js contract/contract.test.js package/package.test.js; do
  if out="$(node --test "$file" 2>&1)"; then
    echo "PASS $file"
  else
    echo "FAIL $file"
    printf '%s\n' "$out" | tail -40
    fail=1
  fi
done
exit "$fail"
