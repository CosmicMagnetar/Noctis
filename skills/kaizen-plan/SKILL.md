---
name: kaizen-plan
description: Use before any change that touches more than two files or whose approach is unclear. Produces a short, checkable plan before editing.
---

# Plan before editing

1. Restate the goal in one sentence and name what "done" means as a command that can pass or fail (usually the repo's verify command plus one new test).
2. Read before deciding. Open the files the task names, then the files they import. Do not edit anything yet.
3. List the files you will change and, for each, the one thing that changes. If the list is longer than about six files, split the task and say so.
4. Name the riskiest assumption and how you will check it first.
5. Write the plan as a numbered list of steps, each small enough to verify on its own.

Rules:
- If the task is ambiguous in a way that changes the result, ask one question instead of guessing. If it is ambiguous only in ways that are cheap to redo, pick the simplest reading and state it.
- Do not plan work nobody asked for (refactors, renames, new dependencies).
- Never plan to weaken, skip or delete a test to make verify pass.
