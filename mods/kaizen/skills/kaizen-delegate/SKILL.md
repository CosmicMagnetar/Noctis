---
name: kaizen-delegate
description: Use when a task is large, spans several parts, or another agent may be better suited, and the person runs Kaizen. Hands the task to Kaizen's manager.
---

# Delegate to Kaizen

Kaizen is a local orchestration CLI. Its manager splits a task into parts, sends each to the agent best suited and with fuel left, verifies the result and keeps every change on its own branch.

1. Check fuel first: `kaizen usage --json`. If every agent is "out", tell the person and stop.
2. Hand over: `kaizen run "<task>"` from the repository root.
3. Report the run id and verification result. The person merges with `kaizen keep <id>`; never merge for them.
