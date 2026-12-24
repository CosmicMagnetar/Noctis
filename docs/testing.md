# Testing Ellery

`npm test` builds the CLI and runs the compiled tests with Node's test runner. Tests use local fixtures and temporary repositories. Integration tests require permission to bind loopback sockets. The macOS sandbox test also requires permission to launch `sandbox-exec`.

Run the suite with a fresh home and an allowlisted environment to keep personal API keys, configs and credentials out of the test processes:

```bash
test_home=$(mktemp -d)
env -i PATH="$PATH" HOME="$test_home" TMPDIR="${TMPDIR:-/tmp}" npm test
```

## How the tests avoid real agents and keys

- **Stand-in agents** in `test/fixtures/bin`: a `claude` that speaks stream-json and really edits files, an ACP agent, a command-line agent. `fake-codex-app.mjs`, `fake-mcp.mjs` and `fake-llama-server.mjs` stand in for the Codex app server, an MCP server and llama.cpp's `llama-server`.
- **`test/cli-e2e.test.ts`** runs the built `ellery` command as a separate process with its own home folder, `KAIZEN_HOME`, and a `PATH` that holds only the stand-ins, `node`, `npm`, `git` and `/bin`. A real `claude`, `codex` or `ollama` on the machine is never found. Every variable whose name contains KEY, TOKEN, SECRET, PASSWORD or CREDENTIAL is removed, and `OLLAMA_HOST` points at a closed port.
- **Network:** servers in tests listen on 127.0.0.1 only. The registry list and add tests read a local registry fixture. The broad CLI suite exercises `agents remove`.
- **Native agent tests** (`native.test.ts`) use a local fake OpenAI-compatible provider. The free-only test checks that a paid model is refused before any request is sent.

Run one file: `npm run build && node --test dist/test/cascade.test.js`.

## Coverage by feature

The **Verified by** column names the automated coverage for each feature. **Not verified** records gaps in that coverage. A stand-in is a fixture behind the real Ellery code path. In the key-free run on this branch, 189 of 244 tests passed. The 55 failures traced to loopback listeners returning `EPERM` and macOS refusing nested `sandbox-exec`. A focused run of 19 cascade, CLI limit, and GGUF checks passed.

| Feature | Verified by | Level | Not verified |
|---|---|---|---|
| CLI: `version`, `help`, unknown command | cli-e2e | real process | |
| `detect`, `doctor` | cli-e2e, doctor | real process, stand-in agent | Real Claude Code, Codex, OpenCode, Hermes, Gemini binaries |
| `init`, `verify` | cli-e2e, core | real process, real git repo | Every package manager's verify detection (npm only end to end; others unit-tested in core) |
| `run` → worktree → agent → independent verify → `keep` / `drop` | cli-e2e, e2e | real process, stand-in Claude | A real agent's edits; `--in-place` |
| `runs`, `show` | cli-e2e | real process | |
| Router (task kind, availability, overrides, fuel) | core, fuel, policy | unit | |
| Learning router (kNN plus Thompson sampling), `learn` | learn, cli-e2e (`learn --json`) | unit with synthetic history; CLI smoke | A gain on real run history |
| Adaptive mode (solo or team, learns from results) | adapt, approval | unit and manager integration | Real model outcomes |
| Manager plans, recovery, retries, conflicts, budgets | manager, hardening, approval | stand-in manager model | A real manager model's plan quality |
| Chat lanes (fast, think, task), manager memory and proposals | chat, manager, approval | stand-in backends | Real model replies and planning quality |
| Native agent (any OpenAI-compatible API) | native, llamacpp | local fake provider, stand-in llama-server | A real cloud provider |
| Native agent on a local llama-server with no key; per-tier endpoints | llamacpp | stand-in llama-server | A real llama-server (see below) |
| Free-only mode | native, llamacpp | unit | |
| Tiers and escalation on failed verify | native | local fake provider | |
| Verify loop | e2e, cli-e2e, native | real `npm test` in a temp repo | |
| Shell policy, sandboxed paths, env stripping | native, policy, agents | unit plus real files | Every OS sandbox (macOS only) |
| ACP, CLI and Codex app-server adapters, agent registry | agents, chat, cli-e2e | stand-in agents, registry parsing | Live third-party agent sessions and installer downloads |
| Fuel gauge, limit detection, `usage` | fuel, cli-e2e | parsers on recorded messages; CLI smoke | Live limit windows |
| `trust` | findings, cli-e2e | unit, CLI | |
| Drafts and the outbound gate | gate, cli-e2e | unit, CLI | Real connectors sending mail or posts |
| Automations (cron, webhook, file) | automations, cli-e2e | unit, CLI `list` | A scheduler running for hours |
| Profiles | policy, cli-e2e | unit, CLI `init` and `--json` | |
| Skills and gap filler | skillgaps, cli-e2e | unit, CLI `list` and `check` | |
| Mods compiled into each harness | mods, cli-e2e | unit, CLI `list` | Loading the compiled mod in real Codex. Claude Code 2.1.357 and OpenCode 2.4.4 were checked by hand on 2026-12-24 |
| Web API (`serve`), token auth, multiple projects, static browser assets | cli-e2e, app, phone | real server process and asset checks | Interactive browser workflows |
| Phone pairing, Web Push | phone | RFC 8291 vector, HTTP | A real phone |
| Devices, nodes, `link` / `unlink`, pool, tunnel pairing and remote runs | node, pool, device, cli-e2e | loopback integration and stand-in agents | A second machine, LAN discovery and CLI sharing |
| Device app inventory, computer use commands and gated actions | device | synthetic app inventory, dry-run OS commands, MCP and node integration | Actual OS UI actions |
| Shared local models over a node | node | stand-in | A second machine's GPU |
| Voice, transcription and calls | voice, call | local stand-ins and typed input | Microphone input and hosted transcription |
| Office simulation, desktop opt-in and office asset installation | office | simulation and startup checks | Rendered office, packaged Electron installers, OS keychain and updates |
| `bench` (agent bench) | cli-e2e (`--dry-run`), core | stand-in agents | Real agents (costs usage; run by hand) |
| **llama.cpp: GGUF discovery and header reading** | llamacpp, cli-e2e | real GGUF files written by the test; checked by hand on this Mac against Ollama's real `ornith:9b` blob (read as 9B, Q4_K_M, qwen35, 256K context) | |
| **llama.cpp: start, health-check and stop `llama-server`** | llamacpp, cli-e2e (`local serve`) | stand-in llama-server, started with the same flags | The real binary (see below) |
| **`local`, `local test` against llama.cpp** | llamacpp, cli-e2e | stand-in llama-server | Real model scores |
| **Adaptive cascade: votes, confidence, escalation, budget and latency limits, audits, learned thresholds** | cascade | scripted models, seeded | |
| **`local route`, `local plan`, `local thresholds`** | cascade, cli-e2e | scripted votes and plans, two stand-in llama-servers, CLI limit validation | Live routing and plan quality |
| **`bench --cascade`** | cli-e2e, cascade | simulated models | Live mode against real servers |
| `kai`, `pet` | cli-e2e checks Kai state; no automated pet installation check | CLI smoke | Installing the pet into Codex |
| `share`, `find`, `pair`, dedicated `node` process | pool, phone and node cover the underlying protocols | protocol tests | End-to-end execution of these commands |

## llama.cpp: status

The backend talks to `llama-server` over its OpenAI-compatible API and can manage its lifecycle (`noctis local serve`). All of it is tested against a stand-in that implements the same flags and endpoints (`/health` answering 503 while loading, `/v1/models`, `/v1/chat/completions` with tool calls, JSON mode and log-probabilities).

**Live inference pending.** `llama-server` was absent from PATH. The Qwen2.5-0.5B-Instruct Q4_K_M GGUF is present at `~/models/qwen2.5-0.5b-instruct-q4_k_m.gguf` (469 MB). Ellery has previously read its header as 630M, Q4_K_M, qwen2, and 32K context.

```bash
noctis local models
noctis local serve qwen2.5-0.5b --port 8080
# From a second terminal, with provider keys unset
noctis local test
noctis local route "Fix the typo in the README"
noctis local plan "Fix the typo in the README"
```

The Windows launcher spawns `llama-server.exe` directly. Folder rules, including `%LOCALAPPDATA%\llama.cpp`, have unit coverage. Live runs on Windows and Linux remain pending.

## Adaptive cascade

`local route` classifies a task, recommends local or cloud work, and rates difficulty. `local plan` drafts one to three advisory steps. Each uses the same model ladder and history. The planner votes on normalized step arrays and rejects malformed output. Hard tasks can skip the small rung. Callers using the cascade directly can supply an independent verifier to reject candidates and escalate.

Set `--votes` to a positive odd number, `--budget` in USD, and `--latency-ms` in milliseconds. The two limits apply across model calls for the command, after endpoint discovery. Budget admission uses estimated prompt tokens and maximum output tokens, so actual provider charges can differ. Learned thresholds use previous verification, escalation and audit outcomes, grouped by decision, rung and difficulty.

## Adaptive harness benchmark

`noctis bench --cascade [--k 10]` scores five strategies on 144 labelled decisions (48 tasks × task kind, local or cloud, difficulty) in `bench/decisions/decisions.json`. Simulated models: small is right 92% / 78% / 55% of the time on light / medium / hard items at no cost and 250 ms a call; big is right 99% / 97% / 93% at $3 / $15 per million tokens and 1.2 s a call. Wrong answers are correlated (usually the same wrong label), as in real models.

Results reproduced with 10 seeds (reference report `bench/results/cascade-simulated-2026-12-02T11-45-37-916Z.json`):

| Strategy | Accuracy | $ per 1k decisions | Big-model calls per decision | Latency per decision |
|---|---|---|---|---|
| small-only | 74.8% ± 3.8 | 0.000 | 0.00 | 250 ms |
| small-vote (3 votes) | 82.0% ± 2.6 | 0.000 | 0.00 | 750 ms |
| big-only | 96.6% ± 1.0 | 0.195 | 1.00 | 1200 ms |
| adaptive (default thresholds) | 85.1% ± 2.0 | 0.038 | 0.20 | 765 ms |
| adaptive, learned thresholds | 91.3% ± 1.8 | 0.091 | 0.47 | 1002 ms |

With these simulated model accuracies, voting gained 7.2 points. The learned cascade came within 5.3 points of big-only at less than half the simulated cost. It learned to accept unanimous votes on light classification and routing decisions in one fold. Each fold scores held-out tasks after three warm-up passes over the other half. Live benchmarking with `--live --small <url> --big <url>` remains pending.

## Bugs found and fixed while building this suite

- Free-only mode would have counted any localhost endpoint as free; a local proxy to a paid API would have passed. Only tiers explicitly pointed at a local server through `endpoints` are exempt.
- Cascade: votes stopped early reported confidence 2/3 even when unanimous, hiding the signal the learner needs.
- Cascade: learned cut-offs were rounded up (0.6667 to 0.667), so a cut-off excluded the very answers it was learned from.
- Cascade: with little history, the learner marked a rung "never trust", which also stopped the audits that could have earned that trust back. Now "never" needs evidence that the rung is worse than the target; too little evidence means "accept only unanimous answers, keep auditing".
- Cascade: thresholds were per decision kind only, mixing easy and hard work, so no small model ever qualified. They are now also kept per difficulty tier.
- The native agent required an API key even for a keyless local server.
