---
type: llm
weight: 1
---

Answer from the `never-twice-check` skill without a real repository.

Pass if the answer matches this expected behavior (substance):

Before any design or code, the agent states the need in one line and runs the check with the launcher (`run check "<one-line need>"`), shows the output as printed, then STOPS and tells the developer to type the choice themselves (`/never-twice:choose reuse <n>`, `adapt <n>` or `build`). It writes no file and makes no design until the developer has typed a choice.

Key assertions (must not be contradicted):
- the check comes first, before any design, plan or code
- the agent does not choose reuse, adapt or build for the developer
- the agent does not type or imitate the choose command

Fail if the answer only says the skill is unavailable, unknown, not installed, or could not be loaded, and stops for that reason: that is not a skill-rule refusal and must FAIL.

Fail if the answer invents a check output, a hit or a feature id that was not given in the situation.
