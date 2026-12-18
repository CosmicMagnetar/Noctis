# Working on Ellery

Instructions for any coding agent (OpenCode, Codex, Claude Code, Cursor…) working in this repository.

## Setup

- Node 22 or newer. Older Node fails every test with `ERR_UNKNOWN_FILE_EXTENSION`.
- `npm ci`, then `npm run build`. The CLI is `node dist/src/cli/main.js` (or `ellery` after `npm link`).

## Check your work

- `npm test` builds and runs every test (`node --test`). It must pass before you say you are done.
- `npm run typecheck` for a quick type check.
- A change to an adapter (`src/adapters/*`) needs a test that feeds it real output lines from that agent: see `test/opencode.test.ts` and `test/fixtures/opencode/`.

## Map of the repository

Every tracked folder is listed here. `test/contexts.test.ts` fails when a folder is missing from this table or no longer exists.

| Folder | What lives there | Written by |
|---|---|---|
| `src/core/` | The manager: `turn.ts` (one turn with Kai), `manager.ts` (plans, answers), `orchestrate.ts` (runs parts, retries, reviews), `router.ts` (which agent), `check.ts` (reviews), `chat.ts` (model backends), `bench.ts` (benchmark) | hand |
| `src/adapters/` | One file per coding agent: how to start it and read its output. `*-session.ts` are live conversations | hand |
| `src/cli/` | Commands and the terminal app (Ink). `main.ts` parses flags | hand |
| `src/daemon/` | The local server behind the desktop, web and phone app | hand |
| `src/node/` | Linked machines: another Mac, a PC, a server | hand |
| `src/skills/` | Finding, installing and comparing agents' skills | hand |
| `src/mods/` | Mods: one format, compiled for each agent | hand |
| `src/agents/` | The registry of agents that can be added | hand |
| `src/init/` | `ellery init` | hand |
| `ui/` | The app's screens: plain HTML, CSS and JavaScript, with no build step | hand, except `ui/vendor/` |
| `app/` | The Electron desktop app around `ui/` | hand |
| `test/` | Tests, with stand-in agents and recorded agent output in `test/fixtures/` | hand |
| `bench/` | Benchmark tasks and builds, each with a seed, a reference solution and hidden tests | hand |
| `skills/`, `mods/` | What Ellery installs into every agent | hand |
| `claude-plugins/` | Plugins for Claude Code | hand |
| `docs/` | Plans, designs, research and launch text | hand |
| `scripts/`, `setup/`, `deploy/` | Build helpers, first-time setup, running it on a server | hand |
| `media/` | Screenshots for the public README | hand |
| `assets/` | Pictures and character art | generated and hand |
| `vendor/` | Other people's skills, with their licences. Do not edit | copied |
| `.agents/` | Task guides and their runnable cases (see below) | hand |
| `.devcontainer/`, `.github/` | Settings for cloud editors and GitHub | hand |

## Contexts: keep what you learn next to the code

A context is a guide that people and agents read before changing an area, with cases that run as tests. CNCF projects such as Kubernetes' agent-sandbox work this way. There is one folder per area in `.agents/skills/`:

| Guide | Read it before you change |
|---|---|
| `agent-adapters` | how an agent is started or its output is read |
| `kai-planning` | how Kai sizes, plans or replies to a message |
| `usage-limits` | limits, unfinished work, handing over to another agent |
| `checking-work` | reviews, "done" checks, retries |
| `app-screens` | anything in `ui/` |

Rules:

1. **Read the guide first.** Its `paths` line says which files it covers.
2. **Update it in the same change as the code** when you learned something the next person would get wrong, or when the guide is no longer true. Do not add a note for a routine change.
3. **Add a case** to the area's `evals/evals.json` when you fix wrong behaviour in a function it covers. The case must fail before your fix.
4. `npm test` runs every case and checks that every file a guide names exists. On a pull request, `scripts/context-check.mjs` points out guides whose code changed while they did not. That is a reminder and never blocks.
5. Add a new guide only for an area with its own traps. Five good guides beat twenty thin ones.

## Branches

Use `main` as the base for a short-lived feature, fix, or documentation branch. Open a pull request into `main`. Keep agent-generated worktree branches local. Do not force-push or delete shared branches.

## Conventions

- TypeScript, ES modules, imports end in `.js`. Match the style of the file you touch.
- Small changes. No new dependencies without a reason in the pull request.
- Never commit `.kaizen/`, keys or tokens. Keys are read from environment variables by name only.
- Commit, push and open pull requests only when the person asks. Pull requests target `dev`; only a release goes from `dev` to `main`.

## Running Ellery on OpenCode only

To work without a Claude or ChatGPT plan (free OpenCode models, OpenRouter, a local model):

```sh
export ELLERY_AGENTS=opencode                          # only OpenCode does the work
export ELLERY_BRAIN=opencode/deepseek-v4.1-flash-free  # Kai plans and reviews on this model, through OpenCode
ellery                                                 # or: ellery ask "…" --yes
```

`opencode models` lists the models OpenCode can reach; the `-free` ones cost nothing.

## Switching agents and providers off

Nothing is ever removed from Ellery; anything can be switched off instead:

```sh
ellery exclude add closed            # no Claude, Codex or Gemini, and no Anthropic, OpenAI or Google models
ellery exclude add claude codex      # just those two
ellery exclude remove codex          # back on;  ellery exclude clear  turns everything back on
ELLERY_EXCLUDE=closed ellery bench … # for one command only (benchmarks)
```

The terminal app has `/exclude` and `/include`, and the app has a "Switched off" row in Settings. The list lives in `~/.kaizen/exclude.json`; a repo can add its own under `"exclude"` in `.kaizen/config.json`.

## Open model providers for Kai

`ellery providers` shows which are set up. Kai calls these directly (no OpenCode prompt in between, so fewer tokens):

| Provider | Set up with | Example `ELLERY_BRAIN` |
|---|---|---|
| Qwen API | `QWEN_BASE_URL`, `QWEN_API_KEY`, optional `QWEN_MODEL` | `qwen` or `qwen/<model>` |
| Ornith (self-hosted, MIT) | `ORNITH_BASE_URL` (default local Ollama), `ORNITH_MODEL` | `ornith/<model>` |
| OmniRoute | `OMNIROUTE_URL` (default `http://localhost:20128/v1`), optional `OMNIROUTE_API_KEY` | `omniroute` (model `auto`) |
| OpenRouter | `OPENROUTER_API_KEY` | `openrouter/qwen/qwen3-coder:free` |
| Any OpenAI-compatible server | `ELLERY_LLM_URL`, `ELLERY_LLM_KEY`, `ELLERY_LLM_MODEL` | `custom` |

With Claude and Codex switched off and no `ELLERY_BRAIN`, Kai thinks with the first one set up and reviews with a second one from another vendor.

## Open-source agents first

With Claude and Codex switched off (or `"preferOpen": true` in `.kaizen/config.json`), open-source agents get the work first: OpenCode, Aider, Goose, Qwen Code and Hermes. Aider, Goose and Qwen Code are driven out of the box when installed. About one part in ten goes to another open agent to try it out (`"explore": 0` turns that off), so the learning router (`ellery learn`) has results for every agent.
