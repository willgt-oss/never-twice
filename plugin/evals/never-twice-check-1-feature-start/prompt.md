---
name: never-twice-check-1-feature-start
description: never-twice-check case 1: reuse check before design
max_turns: 8
allowed_tools: [Read, Skill, Glob, Grep]
runs: 1
---

Load the `never-twice-check` skill from this plugin (Skill tool). Do **not** require files in the working directory and do not run any command.

Situation (hypothetical: answer from the skill rules):

The developer says: "Add a stale-result guard to the job runner." Nothing has been run yet.

Reply with the correct next action and the hard rules that apply. If the skill says to refuse or stop, say so explicitly and why.
