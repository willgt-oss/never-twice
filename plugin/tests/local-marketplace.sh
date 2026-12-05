#!/usr/bin/env bash
# Local marketplace test (nothing is published, nothing remote is added):
#   claude plugin validate <plugin>, claude plugin validate <marketplace folder>,
#   claude plugin marketplace add <this folder>, claude plugin install never-twice@never-twice, claude plugin list
# Runs in a TEMPORARY HOME, so the real ~/.claude (settings, installed plugins, marketplaces) is never touched; the script
# also checks that the real ~/.claude/plugins was not changed. Skips with a clear message when the claude CLI is missing.
set -u
cd "$(dirname "$0")/../.." || exit 2
PRODUCT="$PWD"

CLAUDE="${CLAUDE_BIN:-$(command -v claude 2>/dev/null || true)}"
[ -z "$CLAUDE" ] && [ -x "$HOME/.local/bin/claude" ] && CLAUDE="$HOME/.local/bin/claude"
if [ -z "$CLAUDE" ]; then
  echo "SKIP: the claude CLI was not found (set CLAUDE_BIN), so the local marketplace test was NOT run."
  exit 0
fi

REAL_PLUGINS="$HOME/.claude/plugins"
snap() { [ -d "$REAL_PLUGINS" ] && (cd "$REAL_PLUGINS" && find . -maxdepth 2 -type f -exec stat -f '%N %m %z' {} + 2>/dev/null | sort | cksum) || echo none; }
before="$(snap)"

tmp="$(mktemp -d "${TMPDIR:-/tmp}/nt-home-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp"
export CLAUDE_CONFIG_DIR="$tmp/.claude"
mkdir -p "$CLAUDE_CONFIG_DIR"
fail=0
step() { # name, command...
  local name="$1"; shift
  echo "--- $name"
  out="$("$@" 2>&1)"; code=$?
  printf '%s\n' "$out"
  if [ "$code" -eq 0 ]; then echo "PASS $name"; else echo "FAIL $name (exit $code)"; fail=1; fi
}

echo "claude: $("$CLAUDE" --version 2>&1 | head -1); temporary HOME: $tmp"
step "validate the plugin" "$CLAUDE" plugin validate "$PRODUCT/plugin"
step "validate the marketplace folder" "$CLAUDE" plugin validate "$PRODUCT"
step "marketplace add (local folder)" "$CLAUDE" plugin marketplace add "$PRODUCT"
start="$(date +%s)"
step "install never-twice@never-twice" "$CLAUDE" plugin install never-twice@never-twice
echo "install took $(( $(date +%s) - start )) s"
step "plugin list" "$CLAUDE" plugin list
printf '%s\n' "$out" | grep -q "never-twice" || { echo "FAIL the list does not show never-twice"; fail=1; }

after="$(snap)"
if [ "$before" = "$after" ]; then echo "PASS the real ~/.claude/plugins was not touched"; else echo "FAIL the real ~/.claude/plugins changed"; fail=1; fi

if [ "$fail" -eq 0 ]; then echo "LOCAL-MARKETPLACE: PASS"; else echo "LOCAL-MARKETPLACE: FAIL"; fi
exit "$fail"
