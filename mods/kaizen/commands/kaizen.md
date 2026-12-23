---
description: Hand a task to Noctis, which routes it to the best agent with fuel left, runs it in an isolated worktree and verifies it
argument-hint: <task>
---

Hand this task to Noctis instead of doing it yourself:

$ARGUMENTS

Run `noctis run "<the task above>"` from the repository root with the shell tool, quoting the task exactly as given. If the `noctis` command is not found, say so and stop; do not install anything.

Noctis prints a run id and streams progress. When it finishes, report in a few lines: which agent did the work, whether verification passed, and the run id. Tell the person they can merge it with `noctis keep <id>` or discard it with `noctis drop <id>`. Do not merge it yourself.
