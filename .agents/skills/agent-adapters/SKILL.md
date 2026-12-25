---
name: agent-adapters
description: Change how Noctis starts a coding agent (Claude Code, Codex, OpenCode, ACP and others) or reads its output. Use when an agent's run looks wrong, a flag changes, or a new agent needs its own adapter.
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

- **Never try a real `codex login` in a test, even with a throwaway `CODEX_HOME`.** It opens the person's real browser, which can finish the sign-in by itself. `test/agent-setup.test.ts` uses stand-ins.
- **A new agent is in `~/.local/bin`, which an app opened from the Dock does not search.** `useLocalBin` in `src/core/agent-setup.ts` adds it. Without it the screen says "ready" and the start fails.
- **Claude cannot take a message while it works; Codex can** (`can.steer`). To redirect Claude, stop the turn, wait until it has ended, then send. `redirect` in `src/daemon/direct.ts` does this.

- **An agent's own "tests pass" is a claim.** Noctis runs the check itself.
- **A sandboxed Claude cannot start a local server** unless `network.allowLocalBinding` is on. Without it the agent cannot open the app it built.
- **Never answer a permission request with "allow" for the person.** With nobody there, refuse.
- **Do not lower a setting silently.** If the agent does not support the chosen effort, log the change.
- **A stop can arrive before the agent starts.** An aborted signal never fires again, so check `signal.aborted` too.
- **Offline looks like silence.** Claude retries 10 times (about 5 minutes) and then fails; Codex waits for the network for ever, so its adapter gives up after 3 minutes.
- **A stopped agent leaves loose edits.** `executeRun` commits them, because `keep` merges commits and then deletes the checkout.
- **The Mac's `mktemp` ignores `TMPDIR`.** Commands in the native shell may write only to their own temporary folder, so `native.ts` puts a small `mktemp` first on the PATH. Test real tools, not only `$TMPDIR`, when you tighten that sandbox.
- **A key in the environment beats the person's plan.** Claude Code bills `ANTHROPIC_API_KEY` even when a plan is signed in. Start it with `planEnv` (`src/core/claude-login.ts`), which drops the key only when a plan login exists (`claude.ai` or a `setup-token` login). No answer from `claude auth status` is not "no plan": it is asked again, never remembered.
- **OpenCode 2 runs on a shared background server** that never sees the environment of the run, so connectors, `ask_manager` and mods are lost without an error. Keep `--standalone`.
- **OpenCode 2 names tools differently** (`shell`, not `bash`) and refuses a plugin without a default `{ id, setup }`. A guard that never loads looks exactly like one that found nothing: test it by making it refuse something.
- Flags differ between versions of the same agent. Check the installed one, not memory.
- **The person's own hooks run inside every Claude run.** A memory hook gave benchmark runs the answers of earlier runs of the same task. `cleanArgs` leaves that setup out while a benchmark runs. Normal work keeps it.
