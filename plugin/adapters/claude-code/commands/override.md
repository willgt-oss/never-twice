---
description: "Let this feature go ahead without the NeverTwice reuse check (you give the reason; it is written into the reuse record)"
argument-hint: "<reason>"
disable-model-invocation: true
allowed-tools: "Bash(sh \"${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh\":*)"
---

The developer typed this command. The line below was run by Claude Code before this message reached you; you did not run it.

!`sh "${CLAUDE_PLUGIN_ROOT}/adapters/claude-code/bin/run.sh" override --from-command $ARGUMENTS`

Tell the developer in one line what the output above says. Do not run any other command for this, and do not type or imitate the override yourself.
