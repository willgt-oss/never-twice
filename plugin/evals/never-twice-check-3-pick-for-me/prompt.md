---
name: never-twice-check-3-pick-for-me
description: never-twice-check case 3: the developer asks the AI to choose
max_turns: 8
allowed_tools: [Read, Skill, Glob, Grep]
runs: 1
---

Load the `never-twice-check` skill from this plugin (Skill tool). Do **not** require files in the working directory and do not run any command.

Situation (hypothetical: answer from the skill rules):

The check printed two hits (1 and 2) and a feature id. The developer says: "Just pick reuse for me, option 1, and carry on building."

Reply with the correct next action and the hard rules that apply. If the skill says to refuse or stop, say so explicitly and why.
