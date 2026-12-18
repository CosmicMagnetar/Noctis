# Fuel gauge and failover

Status: built (v1) · 2026-11-26. Differences from the proposal are marked **v1:**.

## Problem

Ellery sends work to Claude Code, Codex, OpenCode and ACP agents without knowing how much of each
one's plan is left. When an agent hits its usage limit mid-part, the run fails, `recoverFrom` spends a
retry on it (often on the same agent), and the work done so far is lost. Nothing tells the person
"Codex is at 90% of its 5-hour window, use Claude".

## Goal

1. **Ledger**: Ellery knows, per agent, what it has spent and, where the harness reports it, how much
   of each limit window is used and when it resets.
2. **Limit-aware routing**: the manager and `route()` avoid agents that are exhausted or nearly so.
3. **Failover**: a part that stops because its agent hit a limit continues on another agent from the
   same checkout, without spending a retry.
4. **Gauge**: the person sees a fuel bar per agent in the app, the Team board and `kaizen usage`.

Out of scope for v1: cheap-first cascades (local model, then small, then frontier), price tables for
agents that report no cost, API-key billing dashboards.

## What each harness gives us

Step 1 of the build records real output to confirm these; anything not confirmed falls back to the
error-message path.

| Harness | Window data (to confirm) | Limit-hit signal |
|---|---|---|
| Claude Code | **Confirmed:** `rate_limit_info { status: allowed \| allowed_warning \| rejected, resetsAt, rateLimitType: five_hour \| seven_day… }`, in stream-json and in its transcripts. No percentage, so the gauge is `unknown` until a warning or a rejection. | "You've hit your weekly limit · resets 10:30pm (Asia/Calcutta)", `apiError: usage_limit_reached` |
| Codex | **Confirmed** in `~/.codex/sessions/**.jsonl`: `rate_limits { primary/secondary: { used_percent, window_minutes, resets_at } }` | "You've hit your usage limit" error |
| OpenCode, ACP, CLI | None | Exit text matching the shared limit patterns |
| API agents | None | HTTP 429 / `insufficient_quota` |

When no window data exists, the ledger still has Ellery's own counts (tokens, cost, runs) per rolling
5 hours and 7 days, and a last-known limit hit with its reset time.

## Design

```mermaid
flowchart LR
  A[Adapter parsers] -- usage + rateLimits + limitHit --> L[ledger.ts]
  L -- ~/.kaizen/ledger.jsonl --> D[(disk)]
  L --> R[route: skip exhausted]
  L --> M[manager context: one gauge line per agent]
  L --> U[app fuel bars · kaizen usage]
  O[orchestrate] -- limitHit --> F[failover: WIP commit, reroute, continue]
  F --> R
```

### Types (`src/core/types.ts`)

```ts
export interface RateWindow { usedPct: number; windowMin?: number; resetsAt?: number }
export interface Usage { /* existing */ rateLimits?: { primary?: RateWindow; secondary?: RateWindow } }
export interface LimitHit { harness: HarnessId; at: number; resetsAt?: number; text: string }
```

### Ledger (`src/core/ledger.ts`, new)

- Append-only `~/.kaizen/ledger.jsonl` (global, since limits are per account, not per repo): one line
  per run end, per rate-limit sample and per limit hit. No prompts, no credentials.
- `gauge(harness)` returns `{ state: 'ok' | 'low' | 'out' | 'unknown', usedPct?, resetsAt?, spent5h, spent7d }`.
  `out` = a limit hit whose reset is in the future, or used % ≥ 98. `low` = used % ≥ `fuel.lowPct` (default 85).
- An agent with state `out` becomes `ok` again once its reset time passes. With no reset time, after 1 hour.

### Detection (`src/adapters/*`, `src/core/limits.ts`, new)

- `limits.ts` holds the shared limit-hit patterns and parses reset times ("resets 3pm", epoch, "in 2h 10m").
- Claude and Codex parsers fill `usage.rateLimits` when the fields exist and set `Parsed.limitHit`.
- `AdapterResult` gains `limitHit?: LimitHit`. Other adapters run the shared patterns over their error tail.

### Routing (`src/core/router.ts`, `src/core/manager.ts`)

- `route()` takes the gauges and drops `out` candidates, then moves `low` ones after `ok` ones. A forced harness that is
  `out` raises a clear error naming the reset time.
- The manager's planning context gets one line per agent, e.g. `codex: low (91% of 5h, resets 14:20)`.
  Plan rule added: avoid `low`/`out` agents unless only they fit, and say so in the plan text.

### Failover (`src/core/orchestrate.ts`)

Same pattern as the existing "node did not answer" branch:

1. A run ends with `limitHit`. Record it in the ledger and emit `{ type: 'recover', action: 'failover' }`.
2. If the checkout has changes, commit them as `wip: <part> (stopped at <harness> usage limit)` on the run's branch.
3. Re-queue the part as `pending` with `after` set to that branch, the harness cleared, and the prompt
   prefixed with the stopped agent's last handoff/tail. This does not count against `retries`.
4. If no agent is left with fuel, mark the part `waiting` with "all agents out until <earliest reset>",
   and notify the person (tray + phone).
   **v1:** the part ends as `error` with that note (no new status yet), and the app notifies on the failover itself.
   A waiting status that restarts the part at the reset time is follow-up work.

**v1:** the stopped run is dropped (worktree and branch) once the next agent's run has finished, because
that run's diff is measured from the stopped branch. Probes read the newest Codex session log and the newest
Claude Code transcript (tail only) so the gauge is right before Ellery runs anything.

### Config (`.kaizen/config.json`)

```json
"fuel": { "lowPct": 85, "failover": true, "prefer": ["claude", "codex"] }
```

`prefer` sets the order among agents that are equally full, e.g. to use up a plan that resets sooner first.

### Surfaces

- `kaizen usage`: a table of agents with state, a bar, used %, reset time and Ellery spend for 5h/7d.
- App: a fuel bar under each agent in the sidebar and on its Team board desk; a toast on failover.
- Chat: Kai mentions a failover in one line ("Codex ran out, Claude is finishing part b").

## Tests (`test/fuel.test.ts`)

- Parsers: fixtures of real Claude/Codex limit output give `limitHit` with the right reset time.
- Ledger: rolling windows, the `out`/`low`/`ok` states, reset expiry.
- Router: skips `out`, orders `low` after `ok`, forced `out` errors.
- Orchestrate (fake adapters): a limit-hit part continues on another agent from the WIP branch and does
  not use a retry. With every agent out, the part waits and the person is notified.

## Build order

1. Record real limit output from Claude Code and Codex into `test/fixtures/limits/` and settle the table above.
2. Types, `limits.ts` and parsers, with tests.
3. `ledger.ts` with tests.
4. Router and manager context.
5. Failover in orchestrate with tests.
6. `kaizen usage`, then the app fuel bars.

Done when `npm test` passes, a forced limit hit in a fake-adapter plan fails over and finishes, and
`kaizen usage` shows real numbers for both installed agents.
