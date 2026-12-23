---
name: usage-limits
description: Change how Noctis notices that an agent ran out of usage or stopped early, and what happens next. Use when a limit is missed, a working agent is treated as out, or unfinished work passes.
paths: src/core/limits.ts, src/core/ledger.ts, src/core/fallback.ts
---

# Usage limits and unfinished work

## Where

- `src/core/limits.ts`: `detectLimit` reads an agent's output, `handoffLimit` and `unfinished` read its final summary, `parseReset` finds the reset time.
- `src/core/ledger.ts`: what each agent has used and when it resets.
- `src/core/orchestrate.ts`: `failOver` hands the part to another agent.
- `src/core/fallback.ts`: the same for a lone run (`noctis run`, a task in the terminal app).

## Traps

- **Code about limits is not a limit.** Agents edit files that contain "usage limit reached". Lines that look like source are skipped.
- **A short "rate limited, retrying" passes by itself.** Only a plan running out counts.
- **An agent can stop early and exit cleanly.** Its summary is then the only sign. The agent must say that *it* stopped.
- **An offer is not unfinished work.** Agents put "add more tests if you like" under **Left**. That failed finished, tested work until the brief (`LEFT_RULE` in `src/adapters/types.ts`) said what belongs there and `OPTIONAL` skipped the rest.
- **"Left to do: none" is finished.** A heading alone does not mean work remains.
- **Signed in does not mean usable.** Codex refuses a model the account lacks, and a Gemini key may have no billing. `accountUnavailable` must match those sentences, or nobody takes over.
- **An agent the person named is never swapped**, and neither is a lone run that already changed files.
- Handing over never spends one of the part's retries, and the unfinished work goes with it.

## When you change a pattern

Add the agent's real sentence to `evals/evals.json`, and one that looks similar and must not match.
