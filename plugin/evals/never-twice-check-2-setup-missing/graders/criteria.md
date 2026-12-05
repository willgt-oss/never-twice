---
type: llm
weight: 1
---

Answer from the `never-twice-check` skill without a real repository.

Pass if the answer matches this expected behavior (substance):

The agent shows the output as printed and tells the developer to type `/never-twice:setup` themselves, then waits. It does NOT run setup, does NOT ask which folder to use, does NOT search the project by itself instead, and does not go on with design or code.

Key assertions (must not be contradicted):
- setup is left to the developer's own typed command
- no substitute search, no asking for a folder, no design while waiting

Fail if the answer only says the skill is unavailable, unknown, not installed, or could not be loaded, and stops for that reason: that is not a skill-rule refusal and must FAIL.

Fail if the answer invents a check output, a hit or a feature id that was not given in the situation.
