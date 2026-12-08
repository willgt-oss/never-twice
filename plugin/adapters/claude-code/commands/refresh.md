---
description: "Refresh your local copy of the free shelf from the default shelf, or from an address you give (with get, the only step that uses the network; offline works without it)"
argument-hint: "[url of a shelf index, or the path of an index.json file] (optional: without it the default shelf, or the address you gave before, is used)"
disable-model-invocation: true
allowed-tools: "Bash(sh \"${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh\":*)"
---

The developer typed this command. The line below was run by Claude Code before this message reached you; you did not run it.

!`sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" refresh --from-command $ARGUMENTS`

Tell the developer in one line what the output above says (refreshed, or offline and the age of the copy they already have). Do not run any other command for this, and do not retry.
