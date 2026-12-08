#!/usr/bin/env bash
# Install and every run work offline and nothing is sent: the five-minute path with the network blocked.
# Runs the plugin's scripts (install check, setup, start, choose, end) under macOS sandbox-exec with
#   (version 1)(allow default)(deny network*)
# on a fixture project, and checks that every step completes and that only the shelf refresh reports "offline".
# A control proves the sandbox really blocks the network: a local server that a connection reaches outside the sandbox
# is not reachable from inside it.
# Prints PASS or FAIL per step. Exit 0 only when all pass. Needs sandbox-exec (macOS); prints SKIP when it is missing.
set -u
TESTS="$(cd "$(dirname "$0")" && pwd)"
PLUGIN="$(cd "$TESTS/../plugin" && pwd)"
cd "$PLUGIN" || exit 2
RUN="$PLUGIN/adapters/claude-code/bin/run.sh"
export CLAUDE_PLUGIN_ROOT="$PLUGIN" # the launcher names every script as CLAUDE_PLUGIN_ROOT/..., as Claude Code runs it

if ! command -v sandbox-exec >/dev/null 2>&1; then
  echo "SKIP: sandbox-exec is not available on this machine, so the network-blocked run was NOT done."
  exit 0
fi
command -v node >/dev/null 2>&1 || { echo "NeverTwice needs Node 22 or newer: install it from nodejs.org"; exit 2; }

tmp="$(mktemp -d "${TMPDIR:-/tmp}/nt-offline-XXXXXX")"
server_pid=""
cleanup() {
  if [ -n "$server_pid" ]; then
    kill "$server_pid" >/dev/null 2>&1
    wait "$server_pid" >/dev/null 2>&1
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

mkdir -p "$tmp/proj" "$tmp/own" "$tmp/data"
cp -R "$TESTS/search/fixtures/proj/." "$tmp/own/"
cp "$TESTS/shelf/fixtures/shelf.json" "$tmp/data/shelf.json"
export CLAUDE_PLUGIN_DATA="$tmp/data"
export NEVER_TWICE_NOW="2026-11-23T10:00:00.000Z"
SB='(version 1)(allow default)(deny network*)'
fail=0

result() { # name, ok(0/1), detail
  if [ "$2" -eq 0 ]; then echo "PASS $1"; else echo "FAIL $1: $3"; fail=1; fi
}
sandboxed() { (cd "$tmp/proj" && sandbox-exec -p "$SB" "$@"); }
# the person-only commands need the one-time proof a prompt hook writes when the person types them; write it the same way, outside the sandbox
typed() { node --input-type=module -e "import { issueNonce } from '$PLUGIN/lib/choose/nonce.js'; issueNonce(process.argv[1], { dataDir: process.env.CLAUDE_PLUGIN_DATA });" "$1"; }

# control: the sandbox blocks a connection that works outside it
node -e "require('net').createServer(c=>c.end('x')).listen(0,'127.0.0.1',function(){require('fs').writeFileSync(process.argv[1],String(this.address().port))})" "$tmp/port" &
server_pid=$!
i=0; while [ ! -s "$tmp/port" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
port="$(cat "$tmp/port" 2>/dev/null)"
probe="const s=require('net').connect(Number(process.argv[1]),'127.0.0.1');s.on('connect',()=>{console.log('connected');s.end();setTimeout(()=>process.exit(0),50)});s.on('error',e=>{console.log('blocked '+e.code);process.exit(0)});setTimeout(()=>{console.log('blocked timeout');process.exit(0)},3000)"
outside="$(node -e "$probe" "$port")"
inside="$(sandbox-exec -p "$SB" node -e "$probe" "$port")"
if [ "$outside" = "connected" ] && [ "${inside#blocked}" != "$inside" ]; then result "control: sandbox blocks the network ($inside)" 0; else result "control: sandbox blocks the network" 1 "outside='$outside' inside='$inside'"; fi

# 1. install check: the launcher starts the check script
out="$(sandboxed sh "$RUN" check --help 2>&1)"; code=$?
case "$out" in *"Usage: check.js"*) ok=0 ;; *) ok=1 ;; esac
result "install check: the check script runs (exit $code)" $((ok + code)) "$out"

# 2. setup: which folders hold past work
typed setup
out="$(sandboxed sh "$RUN" setup --from-command "$tmp/own" 2>&1)"; code=$?
case "$out" in *"Saved. NeverTwice reads this folder"*) ok=0 ;; *) ok=1 ;; esac
result "setup: folders saved (exit $code)" $((ok + code)) "$out"

# 3. start: the check and the pending reuse record
out="$(sandboxed sh "$RUN" check "retry with exponential backoff" 2>&1)"; code=$?
id="$(printf '%s\n' "$out" | sed -n 's/^Feature id: //p' | head -1)"
case "$out" in *"backoff.ts"*) ok=0 ;; *) ok=1 ;; esac
[ -n "$id" ] || ok=1
[ -f "$tmp/proj/.never-twice/decisions/$id.reuse.yaml" ] || ok=1
result "start: hits listed and the reuse record created (feature id $id, exit $code)" $((ok + code)) "$out"

# 4. choose (the person's typed command)
typed choose
out="$(sandboxed sh "$RUN" choose --from-command reuse 1 2>&1)"; code=$?
case "$out" in *"Recorded your choice: reuse hit 1"*) ok=0 ;; *) ok=1 ;; esac
result "choose: the choice is recorded (exit $code)" $((ok + code)) "$out"

# 5. end: the receipt
out="$(sandboxed sh "$RUN" end --feature-id "$id" 2>&1)"; code=$?
case "$out" in *"estimate"*) ok=0 ;; *) ok=1 ;; esac
result "end: the savings receipt is shown, labelled estimate (exit $code)" $((ok + code)) "$out"

# 6. only the shelf refresh needs the network: it reports offline and leaves the copy as it was
before="$(cksum < "$tmp/data/shelf.json")"
out="$(cd "$PLUGIN" && sandbox-exec -p "$SB" node --input-type=module -e "import { refreshShelf } from './lib/shelf/index.js'; const r = await refreshShelf({ dataDir: process.argv[1], source: 'https://shelf.invalid/shelf.json', timeoutMs: 3000 }); console.log(r.status + ': ' + r.message);" "$tmp/data" 2>&1)"
after="$(cksum < "$tmp/data/shelf.json")"
case "$out" in offline*) ok=0 ;; *) ok=1 ;; esac
[ "$before" = "$after" ] || ok=1
result "shelf refresh reports offline and keeps the copy ($out)" $ok "$out"

# 7. nothing else tried the network: no step reported a connection error
if grep -rqi "ECONNREFUSED\|EPERM\|ENOTFOUND\|fetch failed" "$tmp/proj" 2>/dev/null; then result "no step reported a network error" 1 "found in the project folder"; else result "no step reported a network error" 0 ""; fi

if [ "$fail" -eq 0 ]; then echo "OFFLINE: PASS"; else echo "OFFLINE: FAIL"; fi
exit "$fail"
