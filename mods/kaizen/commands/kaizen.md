---
description: Hand a task to Kaizen, which routes it to the best agent with fuel left, runs it in an isolated worktree and verifies it
argument-hint: <task>
---

Hand this task to Kaizen instead of doing it yourself:

$ARGUMENTS

Run `kaizen run "<the task above>"` from the repository root with the shell tool, quoting the task exactly as given. If the `kaizen` command is not found, say so and stop; do not install anything.

Kaizen prints a run id and streams progress. When it finishes, report in a few lines: which agent did the work, whether verification passed, and the run id. Tell the person they can merge it with `kaizen keep <id>` or discard it with `kaizen drop <id>`. Do not merge it yourself.
