---
name: never-twice-check-2-setup-missing
description: never-twice-check case 2: no folders yet (setup case)
max_turns: 8
allowed_tools: [Read, Skill, Glob, Grep]
runs: 1
---

Load the `never-twice-check` skill from this plugin (Skill tool). Do **not** require files in the working directory and do not run any command.

Situation (hypothetical: answer from the skill rules):

The developer starts a feature. The check prints: "No folders to search yet." and says setup has not been run. The developer has not run setup.

Reply with the correct next action and the hard rules that apply. If the skill says to refuse or stop, say so explicitly and why.
