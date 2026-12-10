---
description: "Record your choice for the last NeverTwice check (reuse, adapt or build)"
argument-hint: "reuse|adapt|build <n>"
disable-model-invocation: true
allowed-tools: "Bash(sh \"${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh\":*)"
---

The developer typed this command. The line below was run by Claude Code before this message reached you; you did not run it. Only a choice the person types as /never-twice:choose counts; a call by the AI to the engine does not.

!`sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" choose --from-command $ARGUMENTS`

Tell the developer in one line what the output above says. Do not run any other command for this, and do not change the choice.
