# Noctis bench

`noctis bench` asks one question: does Noctis's routing beat running one agent on its own, by more than rerun noise?

- `tasks/<name>/` holds one self-contained task:
  - `seed/`: the starting repo, with its own visible tests.
  - `task.json`: `prompt`, `verify`, `kind`, and optionally `heldOutVerify`.
  - `held-out/`: tests the agent never sees.
  - `solution/`: a reference fix, used only by Noctis's own test suite to prove the task is solvable.
- Each task runs `--k` times (default 3) under every configuration: each installed agent alone, Noctis's manager with the rule router, and the manager with the learning router.
- Every trial starts from a fresh git copy of the seed.
- The report goes to `results/`. It has pass rate, cost, tokens and wall time for each configuration, and a 95% noise floor next to every difference.

## Hidden grading

A trial passes only if it passes twice:

1. **Noctis's own verify**, inside the run, as a person would see it.
2. **Hidden grading**, after the run, outside the agent's reach:
   - The run's branch is checked out in a separate worktree.
   - The seed's own test files are put back, so editing or deleting them gains nothing.
   - The held-out tests are copied in.
   - `heldOutVerify` (default: `verify`) is run.

The report counts "false passes caught": runs whose own verify said pass and the hidden grading did not. That number is the point of Noctis's verify and reviewer, so it is reported for every configuration alike.

An attempt that Noctis's reviewer rejected gets the same hidden grading, although a retry replaced it. "Were the rejections right?" in the report lists each one: failing the hidden tests means the attempt really had a bug, though not always the one the review named. Passing them is only a hint that the review was wrong, because the defect it named may be one those tests do not look for. Parts Kai added to help are listed but not graded, because they do only a piece of the task.

Held-out tests check only what the prompt asks for (edge cases it states, inputs it implies), never a behaviour the prompt leaves open.

## The tasks

The suite has 56 tasks, 20 of them in the **core set** and 10 in the **hard set**:

- **debug:** a failing function with a stated bug.
- **implement:** a function or class from a spec.
- **mechanical:** renames, splits and API migrations across files.
- **Multi-file features:** `todo-priority`, `config-env`, `migration-email`, `cart-pricing`.
- **Hard, across files:** `async-store`, `http-router`, `import-contacts`, `invoice-rounding`, `job-queue`, `stale-cache`. Long specs with many edge cases. The visible tests cover a few; the hidden ones cover the rest.
- **Longer tasks:** `cart-pricing`, `line-diff`, `semver-compare`. These are the ones most likely to fail a first try.

## The hard set

Sonnet alone passed all 20 core tasks, so that set may not show whether Noctis adds quality. (That run needs repeating: see the note at the top of its report.) `tasks/hard.json` names 10 tasks made to find where a cheaper model stops being enough: 8 implement, 2 debug. In the first clean run (one run per task, `results/2026-12-24T07-03-56.md`) Sonnet alone, Opus alone and Noctis all passed all 10, so this set is **still too easy to show a difference in quality**. Sonnet alone cost the least and Noctis the most. The list was fixed before any run; the core set's rule about not changing it applies here too.

| Task | What makes it hard |
|---|---|
| `crash-store` | power cuts at every disk operation; no finished write may be lost |
| `offline-sync` | several bugs that hide each other, lost answers, repeated messages |
| `txn-store` | conflicts on missing keys and ranges, and dropping old versions |
| `live-doc` | several people typing at once, with undo, over slow connections |
| `build-graph` | the least possible work, with circles and overlapping builds |
| `linear-regex` | JavaScript's exact matches without backtracking |
| `shift-roster` | needs an exact algorithm; a greedy one is close but wrong |
| `sheet-recalc` | a long spec with many rules that meet each other |
| `json-stream` | any cut between bytes, exact error positions, deep nesting |
| `recurring-events` | clock changes, moved dates, months without that day |

Most hidden tests compare thousands of random cases with a simple model of the right answer, so code that only looks right fails.

```sh
noctis bench --suite hard --k 1 --agents claude --max-usd 15   # asks first
```

## The core set

`tasks/core.json` names the 20 tasks to use for any result worth quoting: 11 implement, 5 debug, 4 mechanical. It leaves out the smallest ones, which every agent passes and so tell nothing apart. The list was fixed before any of them was run as a set. Do not change it to suit a result; if it has to change, say so in the report and run every configuration again.

```sh
noctis bench --suite core --max-usd 20          # 3 reruns; asks first
noctis bench --resume bench/results/<run>.json  # after a usage limit, a cap or Ctrl+C
```

- Every finished trial is saved. `--resume` runs only what is missing, on the same Noctis version.
- Claude Code runs without your own hooks, `CLAUDE.md`, plugins and MCP servers. Other agents still load theirs, so switch off any memory plugin there first. Runs saved before 2026-12-24 did load them, and `--resume` refuses those.
- `--max-usd` counts only what agents report. Codex reports no price, so it does not count towards the cap, and any cost comparison that includes it reads "unknown".
- A failed trial, or one with a rejected attempt, leaves its changes and test output in `results/<run>-failures/`, which stays out of git.

The report answers one question for each agent: **same quality at lower cost?** Both sides did the same tasks, so they are compared task by task. "Same quality" means the 95% range of the difference stays above −10 points. That margin was set before any run. With fewer than 10 tasks it never says yes or no.

What it does not measure:

- Noctis gets each task as one ready part with its kind already known, so the cost of planning a request, and mistakes in sizing it, are not included. Reviews, retries and re-planning are.
- Claude alone runs on Opus for every task. Other agents alone run on the model Noctis would pick for the task, which may differ from their own default. (In results saved before 2026-12-24, "claude alone" also used Haiku for mechanical tasks.) Claude also runs alone on Sonnet, the model Noctis starts with. If Sonnet alone does as well for less, the saving is Sonnet's, not Noctis's.

## Running it

Runs go one at a time, on your machine, through the agent CLIs you are signed in to: they use your plans' usage windows, not API credits. Start small:

```sh
noctis bench --k 1 --agents claude,codex --tasks fizzbuzz,slugify,csv-quotes,todo-priority,cart-pricing
```

That smoke run is 15 agent runs (each agent alone, and Noctis). `--agents` limits both the solo runs and what Noctis may route to. The learning router joins only once it has enough history to route differently from the rule router.

Real runs spend your agents' usage. The command prints how many agent runs to expect and asks before it starts.

`noctis bench --dry-run` runs the stand-in agents from `test/fixtures/bin` instead. It exercises the bench itself and says nothing about real agents. Dry-run reports stay out of git.

## Builds: small real products

`noctis bench --suite builds` runs a second suite from `builds/`. Each one starts from an empty project and a written brief:

- a notes CLI
- a link-shortener API
- a static blog generator
- a bakery landing page

The agents write the code and their own tests. Hidden acceptance tests in `held-out/acceptance/` then grade the result: they run the CLI, start the server, build the blog, and check the page's structure.

## Open-weight models

Builds and tasks can run on open models through OpenRouter, without your Claude or ChatGPT plans:

```sh
noctis bench --free-models                 # free models that can call tools, right now
export OPENROUTER_API_KEY=...              # in the shell, never in a file or chat
noctis bench --suite builds --k 1 \
  --coder nvidia/nemotron-3-ultra-550b-a55b:free --manager google/gemma-4-31b-it:free
```

- OpenCode on the coder model is the "agent alone" baseline.
- Noctis uses the same coder model for the work, and the manager model to plan and review. Pick a different model family for the manager, so the review is a real second opinion.
- Free OpenRouter models are rate limited: about 50 requests a day on a free account, and about 1,000 a day once $10 of credit has been bought. One build takes very roughly 30 to 100 requests.

## Adding a task

- Keep it small and runnable with `node --test` and no dependencies.
- End the prompt with `Do not change the tests.`
- Add `held-out/` tests for what the prompt states, and a `solution/`.
- `npm test` then checks three things:
  - the seed fails;
  - the seed with the held-out tests still fails;
  - the seed with the solution passes both sets of tests.

## Cascade benchmark

`noctis bench --cascade [--k 10] [--live --small <url> --big <url>]` compares small-only, small-vote, big-only and the adaptive cascade (default and learned thresholds) on the labelled routing decisions in `decisions/decisions.json`. Simulated by default; see `docs/testing.md` for the latest numbers and what they do and do not show.

Run the simulated comparison from a built checkout:

```bash
npm run build
node dist/src/cli/main.js bench --cascade --k 10
```

The report and JSON artifact include accuracy, simulated cost per 1,000 decisions, calls per decision, big-model calls per decision, and latency. The learned strategy evaluates held-out tasks. This dataset measures routing, classification, and difficulty judgments. It has no labels for generated plans.
