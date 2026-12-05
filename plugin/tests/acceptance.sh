#!/usr/bin/env bash
# Runs the acceptance checks of the free reuse check on their fixtures and prints PASS/FAIL per acceptance test file.
# Exit 0 only when every file passes.
set -u
cd "$(dirname "$0")/.." || exit 2
command -v node >/dev/null 2>&1 || { echo "Node.js is required (version 14.17 or newer) and was not found on PATH." >&2; exit 2; }
fail=0
for file in tests/search/ac.test.js tests/shelf/ac.test.js tests/check/ac.test.js tests/choose/ac.test.js tests/receipt/ac.test.js tests/counters/ac.test.js tests/reuserecord/reuserecord.test.js tests/contract/contract.test.js tests/package/package.test.js; do
  if out="$(node --test "$file" 2>&1)"; then
    echo "PASS $file"
  else
    echo "FAIL $file"
    printf '%s\n' "$out" | tail -40
    fail=1
  fi
done
exit "$fail"
