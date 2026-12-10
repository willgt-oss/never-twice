#!/bin/sh
# NeverTwice launcher (POSIX sh). Every slash command, the hook and the skill start a script through this file, so a missing or
# old Node gives one clear message instead of "command not found".
#   usage: sh run.sh <check|choose|end|share|optin|refresh|prepare|get|setup|override|receipt|deny-choose|issue-nonce> [arguments...]
# The plugin is found from THIS FILE's own path ($0), never from an environment variable: Claude Code writes the real path of this
# file into the command, and a variable can be missing in a hook or a shell line, or stale. Every script it starts is named by its
# own branch below. The Node version is checked by node-check.cjs.
# The hooks fail CLOSED when Node is fine (deny-choose exits 2 on a problem: it blocks the tool call; exit 1 would allow it); on a Node below the
# floor they FAIL SOFT (see below): the tool call is allowed, with one message per session, and the records and settings files stay sealed.

# A closed stdin (a hook started with <&-) would let the shell hand fd 0 to the pipe of its first command substitution, and a child that reads stdin
# would then wait on that pipe for ever: give a closed fd 0 an empty file first.
( exec 3<&0 ) 2>/dev/null || exec 0</dev/null

case "$0" in */*) HERE="${0%/*}" ;; *) HERE=. ;; esac
HERE=$(cd "$HERE" 2>/dev/null && pwd) || HERE=""
if [ -z "$HERE" ] || [ ! -f "$HERE/node-check.cjs" ]; then
  case "$1" in
    deny-choose) echo 'NeverTwice: the launcher cannot find its own folder, so the guard cannot run' >&2; exit 2 ;;
    issue-nonce) exit 0 ;;
    *) echo 'NeverTwice: the launcher cannot find its own folder (is run.sh inside the plugin?)'; exit 1 ;;
  esac
fi

# FAIL SOFT for the two hooks on a Node below the floor (or no Node): a user on an old Node must never have Claude Code blocked by this plugin.
# Decided here, in plain POSIX shell, before any Node script runs. Only deny-choose (PreToolUse) and issue-nonce (UserPromptSubmit) take this branch;
# every other command keeps the clear refusal below, and with Node 22 or newer nothing here does anything.
#   - the hook ALLOWS (exit 0) and shows ONE message per session (JSON systemMessage on stdout: the documented way to show the user a message without blocking);
#   - it still DENIES (exit 2) a Write, Edit, MultiEdit, NotebookEdit or Bash call whose input text names the files that hold the person's choice
#     (the records folder and the project settings file, and their older places); the text is matched as it is, after quotes, backslashes and
#     ${IFS} are removed, so no Node and no JSON parser is needed. Reading (Read) is fine.
case "$1" in
  deny-choose|issue-nonce)
    NT_V=$(node -v 2>/dev/null) || NT_V=""
    NT_MAJOR=${NT_V#v}; NT_MAJOR=${NT_MAJOR%%.*}
    NT_OLD=0
    case "$NT_MAJOR" in
      ''|*[!0-9]*) NT_OLD=1 ;;
      *) [ "$NT_MAJOR" -lt 22 ] && NT_OLD=1 ;;
    esac
    if [ "$NT_OLD" = 1 ]; then
      # stdin: read at most 64 MB + 1 byte in ONE head -c 67108865 (an exact byte count, also from a pipe), and only when fd 0 is open and not a terminal (a closed or
      # unreadable stdin means an empty input: allow, never hang). More than 64 MB (67108864 bytes, counted with wc -c) is not scanned in part (a protected name could sit
      # after the cut): the guard refuses it with one plain line, the prompt hook allows it. A NUL byte is read as the letter x (the shell cannot hold a NUL).
      NT_IN=""; NT_OVER=0
      if [ ! -t 0 ]; then
        NT_IN=$(head -c 67108865 2>/dev/null | tr '\000' x)
        if [ "$(printf '%s' "$NT_IN" | wc -c)" -gt 67108864 ]; then NT_OVER=1; fi
      fi
      if [ "$1" = deny-choose ] && [ "$NT_OVER" = 1 ]; then
        echo 'NeverTwice cannot check this tool call on a Node below 22: it is over 64 MB, so it is refused. Upgrade Node to 22 or newer.' >&2
        exit 2
      fi
      NT_SID=$(printf '%s' "$NT_IN" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1 | tr -c 'A-Za-z0-9_-' '_' | cut -c 1-64)
      [ -n "$NT_SID" ] || NT_SID="user$(id -u 2>/dev/null)-$(date +%Y%m%d 2>/dev/null)"
      if [ "$1" = deny-choose ]; then
        NT_TEXT=$(printf '%s' "$NT_IN" | tr -d '\\"\047' | sed 's/\${IFS}//g; s/\$IFS//g')
        if printf '%s' "$NT_TEXT" | grep -Eq 'tool_name[[:space:]]*:[[:space:]]*(Write|Edit|MultiEdit|NotebookEdit|Bash)[^A-Za-z0-9_]'; then
          # the older .willgt files: only a record name (.willgt/decisions and .reuse.yaml in the same call, anywhere in it: a plain text match that can over-match) and .willgt/never-twice.json; skills.yaml and other files are not named here
          if printf '%s' "$NT_TEXT" | grep -Fq -e '.never-twice/decisions' -e '.never-twice/project-settings.json' -e '.willgt/never-twice.json' || { printf '%s' "$NT_TEXT" | grep -Fq '.willgt/decisions' && printf '%s' "$NT_TEXT" | grep -Fq '.reuse.yaml'; }; then
            echo 'NeverTwice is off (Node below 22) and these files hold your choice: your AI may not change them. Type the change yourself or upgrade Node.' >&2
            exit 2
          fi
        fi
      fi
      # the once-per-session marker: an empty file in a private per-user folder under the temp folder, created with noclobber, never through a
      # symlink (a planted or dangling link at that name, or a folder that is not ours, means: no marker, no message)
      NT_UID=$(id -u 2>/dev/null)
      NT_DIR="${TMPDIR:-/tmp}/never-twice-oldnode-$NT_UID"
      NT_MARK="$NT_DIR/m-$NT_SID"
      if [ ! -L "$NT_DIR" ]; then
        [ -d "$NT_DIR" ] || ( umask 077; mkdir -m 700 "$NT_DIR" ) 2>/dev/null
        if [ -d "$NT_DIR" ] && [ ! -L "$NT_DIR" ] && [ -n "$(find "$NT_DIR" -maxdepth 0 -type d -user "$NT_UID" 2>/dev/null)" ] && [ ! -e "$NT_MARK" ] && [ ! -L "$NT_MARK" ]; then
          if ( umask 077; set -C; : > "$NT_MARK" ) 2>/dev/null; then
            if [ -n "$NT_V" ]; then NT_HAS="Node $NT_V"; else NT_HAS="no Node"; fi
            printf '{"systemMessage":"NeverTwice is off: it needs Node 22 or newer (this computer has %s). Install Node 22+ from nodejs.org. Until then NeverTwice does not check anything, and its records and settings are only partly protected (a simple name check)."}\n' "$NT_HAS"
          fi
        fi
      fi
      exit 0
    fi
    ;;
esac

if ! command -v node >/dev/null 2>&1; then
  case "$1" in
    *) echo 'NeverTwice needs Node 22 or newer: install it from nodejs.org'; exit 1 ;;
  esac
fi

case "$1" in
  check) shift; node "$HERE/node-check.cjs" check && exec node "$HERE/check.js" "$@"; exit 1 ;;
  choose) shift; node "$HERE/node-check.cjs" choose && exec node "$HERE/choose.js" "$@"; exit 1 ;;
  end) shift; node "$HERE/node-check.cjs" end && exec node "$HERE/end.js" "$@"; exit 1 ;;
  share) shift; node "$HERE/node-check.cjs" share && exec node "$HERE/share.js" "$@"; exit 1 ;;
  optin) shift; node "$HERE/node-check.cjs" optin && exec node "$HERE/optin.js" "$@"; exit 1 ;;
  refresh) shift; node "$HERE/node-check.cjs" refresh && exec node "$HERE/refresh.js" "$@"; exit 1 ;;
  prepare) shift; node "$HERE/node-check.cjs" prepare && exec node "$HERE/prepare.js" "$@"; exit 1 ;;
  get) shift; node "$HERE/node-check.cjs" get && exec node "$HERE/get.js" "$@"; exit 1 ;;
  setup) shift; node "$HERE/node-check.cjs" setup && exec node "$HERE/setup.js" "$@"; exit 1 ;;
  override) shift; node "$HERE/node-check.cjs" override && exec node "$HERE/override.js" "$@"; exit 1 ;;
  receipt) shift; node "$HERE/node-check.cjs" receipt && exec node "$HERE/receipt.js" "$@"; exit 1 ;;
  deny-choose) shift; node "$HERE/node-check.cjs" deny-choose && exec node "$HERE/../hooks/deny-choose.js" "$@"; exit 2 ;;
  issue-nonce) shift; node "$HERE/node-check.cjs" issue-nonce && exec node "$HERE/../hooks/issue-nonce.js" "$@"; exit 0 ;;
  *)
    echo 'Usage: run.sh <check|choose|end|share|optin|refresh|prepare|get|setup|override|receipt|deny-choose|issue-nonce> [arguments...]'
    exit 2
    ;;
esac
