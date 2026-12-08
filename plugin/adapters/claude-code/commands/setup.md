---
description: "Choose which folder NeverTwice reads for your past work (shows exactly what it will read)"
argument-hint: "[folder]"
disable-model-invocation: true
allowed-tools: "Bash(sh \"${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh\":*)"
---

The developer typed this command. The line below was run by Claude Code before this message reached you; you did not run it.

!`sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" setup --from-command $ARGUMENTS`

Show the developer the output above as printed. Do not run any other command for this, and do not choose a folder for them.
