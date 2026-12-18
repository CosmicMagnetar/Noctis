# Benchmark plan: beat the best single agent, honestly

Goal: show, with numbers anyone can rerun, that Ellery with the agents a person already has passes
more real tasks than the best of those agents alone, at a cost per passed task the person would accept.
Nothing gets published that the runs below did not produce.

## What we compare

On the same machine, the same tasks, the same logins:

| Configuration | What it is |
|---|---|
| `claude` alone | Claude Code headless, default model |
| `codex` alone | Codex CLI headless |
| `gemini` alone | Gemini CLI headless |
| `opencode` alone | OpenCode with its default provider |
| Ellery solo | `manager.adapt: "solo"`: one routed agent, plus Ellery's verify, cross-vendor review, retries and failover |
| Ellery team | `manager.adapt: true` (the default): Kai plans and splits only where the work splits |
| Ellery team, learned | the same, after the learning router and routing history have the earlier rounds' results |

"Best single agent" is decided per suite, after the runs, never picked in advance.

## Suites, in order

1. **Ellery bench (`bench/tasks`), grown from 8 to about 40 tasks.** These run in minutes and decide
   every design choice. New tasks cover what the field notes showed breaks: multi-file features,
   a scaffold that installs packages, a migration plus code that uses it, a task whose first try
   usually fails verify, and two tasks long enough to hit a usage limit.
   - Anti-cheating: each task gets **held-out tests** that are copied in only at verify time, so an
     agent that edits or deletes the visible tests gains nothing. `bench/README.md` documents this.
2. **Terminal-Bench (current release).** Ellery enters as an installed agent that calls
   `ellery ask --yes --json "<task>"` inside the task container. Check the harness's current custom
   agent instructions before wiring it; the adapter lives in `bench/terminal-bench/`.
3. **SWE-bench Verified, a fixed 50-instance sample** (seeded, listed in `bench/swe/instances.txt`).
   Ellery works in the instance's checkout; the kept branch's diff is the submitted patch, scored
   by the official Docker harness.

## How we keep it honest

- **k = 3 runs per task per configuration.** Every difference is reported next to its 95% noise
  floor; `ellery bench` already computes it. A gap inside the noise is reported as "no difference".
- **Same budget.** Each configuration gets the same per-task wall-clock limit and a cost cap; Ellery's
  extra review and retries count against its own cost, not hidden.
- **Report cost per passed task and tokens**, not just pass rate. A win that costs 4x is shown as such.
- **Kept rate.** For the Ellery bench, a person (or a fixed rubric) marks each passed diff keep or
  drop; "passes tests but I would not merge it" is a failure for every configuration alike.
- **Raw results in git** (`bench/results/`), with the exact versions of every CLI and model.
- **No tuning on the test sample.** Prompt and routing changes are made on the Ellery bench only;
  Terminal-Bench and the SWE-bench sample run once per release.

## What should move the numbers

From the research (P0, merged in #18 to #23) and the field notes:

| Change | Expected effect | Watch on the bench |
|---|---|---|
| Done checklist + cross-vendor reviewer | fewer kept-but-broken results | kept rate; false passes caught |
| Retry that resumes the failed attempt's own work | more passes on tasks whose first try fails | pass rate on "first try fails" tasks |
| Failover on limit, handoff-limit detection | no lost work near limits | the two long tasks |
| Chain runs as one part | no handoff loss on sequential work | team vs solo on sequential tasks: team no worse |
| Verified history in Kai's prompt | better first pick | routing vs "always the strongest agent" |
| Package registries in the sandbox | scaffolds that install dependencies pass | the scaffold task |

Next candidates once these are measured (research P1): routing model x harness pairs, a planner that
reads the repo map before splitting, and per-check evidence (screenshots for UI checks via Playwright).

## Steps

1. Add the held-out-test mechanism to `ellery bench` and grow `bench/tasks` to about 40. *(no agent usage)*
2. `ellery bench --dry-run` until the report is right. *(no agent usage)*
3. Real round 1 on the Ellery bench: prints the expected run count and asks before spending usage.
4. Fix what round 1 shows; round 2 with the learner warmed by round 1.
5. Terminal-Bench adapter and one full run.
6. SWE-bench sample, one full run.
7. Write `docs/bench/results.md` and fill the *(bench)* lines in `docs/launch/` from it, or cut them.
