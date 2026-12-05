#!/usr/bin/env bash
# Year-scale check: about 50,000 files / 500 MB of generated code and notes, 1,000 feature folders, one planted module.
# Prints a table (first build, incremental rebuilds, search median and slowest, index size, peak memory) with PASS/FAIL against the budgets.
# Disk: about 600 MB of temp space for the corpus plus the index (deleted afterwards); needs 5 GB free. Time: several minutes.
# Not part of `node --test`. Options are passed to tests/scale/run.js (for example --files 5000 --features 100 for a quick trial).
set -u
cd "$(dirname "$0")/.." || exit 2
command -v node >/dev/null 2>&1 || { echo "Node.js is required (version 14.17 or newer) and was not found on PATH." >&2; exit 2; }
exec env -u NODE_OPTIONS node tests/scale/run.js "$@"
