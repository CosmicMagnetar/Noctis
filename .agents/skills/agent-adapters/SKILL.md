---
name: agent-adapters
description: Change how Ellery starts a coding agent (Claude Code, Codex, OpenCode, ACP and others) or reads its output. Use when an agent's run looks wrong, a flag changes, or a new agent needs its own adapter.
paths: src/adapters/**, src/core/session.ts, src/core/exec.ts
---

# Agent adapters

## Where

- `src/adapters/types.ts`: the `Adapter` contract. `run` does one job and ends. The optional `open` starts a live conversation.
- `src/core/session.ts`: `AgentSession` and `EventFeed`, the shape of a live conversation.
- `src/adapters/claude.ts` and `src/adapters/codex.ts`: one-shot runs. `src/adapters/claude-session.ts` and `src/adapters/codex-session.ts`: live ones.
- `test/fixtures/codex-session.jsonl`: the recorded messages of Codex's app-server.

## Steps

1. Record real output from the installed agent. Remove private paths and account details.
2. Put it in `test/fixtures/` and write the failing test against it.
3. Change the adapter, then try it once with the real agent.

Most agents need no adapter: see "Adding an agent" in `CONTRIBUTING.md`.

## Traps

- **An agent's own "tests pass" is a claim.** Ellery runs the check itself.
- **A sandboxed Claude cannot start a local server** unless `network.allowLocalBinding` is on. Without it the agent cannot open the app it built.
- **Never answer a permission request with "allow" for the person.** With nobody there, refuse.
- **Do not lower a setting silently.** If the agent does not support the chosen effort, log the change.
- Flags differ between versions of the same agent. Check the installed one, not memory.
