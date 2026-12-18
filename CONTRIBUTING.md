# Contributing to Noctis

Thanks for helping. Noctis is a manager for the AI agents on a person's computer, built for people who are not agent experts. Every change should keep it fast, honest about what it did, and safe by default.

## Get set up

```sh
git clone https://github.com/CosmicMagnetar/Noctis && cd Noctis
npm ci
npm run verify          # build + the whole test suite
node dist/src/cli/main.js   # run your build: the same as `noctis`
```

Node 22.5 or newer. No agent logins are needed for the tests: `test/fixtures/` has stand-ins for Claude Code, Codex, an ACP agent and a CLI agent.

## Where things live

| Folder | What |
|---|---|
| `src/core/` | the manager (`manager.ts`, `turn.ts`), plans (`orchestrate.ts`), routing (`router.ts`, `profiles.ts`, `learn.ts`), the forge (`forge.ts`), runs and verify |
| `src/adapters/` | one file per agent family: Claude Code, Codex, OpenCode, Hermes, ACP, CLI and API agents |
| `src/cli/` | the command line and the Ink terminal UI (`home.ts`) |
| `src/daemon/`, `ui/` | the local server and the web/desktop/phone UI |
| `app/` | the Electron desktop app |
| `src/node/` | linked machines (VPS, PC, another Mac) |
| `skills/`, `mods/` | the small skills and mods Noctis installs into every agent |

## Rules of thumb

- **Verify, don't trust.** An agent's "tests pass" is a claim. Anything that decides whether work is good must check it itself.
- **Nothing irreversible without the person.** No merges, sends, deletes or pushes unless they said so; outbound actions become drafts.
- **Plain words.** Messages, errors and docs are for a busy non-expert: lead with what happened and what to do next.
- **Fast.** No new runtime dependency without a good reason; keep the system prompt byte-identical across turns so prompt caches work.
- **Tests with every change.** Add or update a test in `test/`. Use the stand-in agents rather than real ones.
- **Never touch credentials.** Noctis drives the official CLIs with the person's own logins and never reads, stores or proxies them.

## Adding an agent

Most agents need no code: ACP agents come from the registry (`noctis agents add <id>`), and any CLI or OpenAI-compatible API agent is a few lines of config (see the README). Write an adapter in `src/adapters/` only for an agent with its own streaming format worth parsing, and give it a profile in `src/core/profiles.ts` saying what it is good at.

## Branches

Fork the repository, branch from `main`, and open your pull request against `main`. Use a short branch name such as `fix/phone-pairing` or `docs/agent-setup`.

## Contexts

Before you change an area, read its guide in [`.agents/skills/`](.agents/skills). It is short, and lists what usually goes wrong there. If you learn something the next person would get wrong, add it to the guide in the same pull request. If you fix wrong behaviour, add a case to the guide's `evals/evals.json`. The cases run with `npm test`.

## Pull requests

1. Open the pull request against `main`. Keep it focused, and describe what changed and how you checked it.
2. `npm run verify` must pass; CI runs it on macOS and Linux.
3. Use plain commit messages in the style of the log: `feat: …`, `fix: …`, `docs: …`.
4. By contributing you agree your work is released under the MIT license.

Be kind: see the [code of conduct](CODE_OF_CONDUCT.md). Security problems go to [SECURITY.md](SECURITY.md), not public issues.
