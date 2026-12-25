# Changelog

## Unreleased

**Cheaper by default**
- Claude's coding and debugging work starts on Sonnet. When the tests or the review fail, Opus carries on from what Sonnet did. This applies to `noctis run`, tasks in the terminal app and parts of a plan.
- It starts on Opus, as before, when nothing would catch a bad result: no test command, no retries, or edits made in place. A model you choose is never changed, and `"startCheap": false` turns this off.
- `maxBudgetUsd` covers both tries of a lone run together, not each one.
- When Claude reviews code whose tests passed, it uses low effort and leaves out your hooks and the project's notes. Code without tests, and tasks that are not code, get the full review as before.

**Your plan, your agents**
- An `ANTHROPIC_API_KEY` in your shell no longer replaces the Claude plan you are signed in with, including a `claude setup-token` login. When Claude Code does not say how it is signed in, the key is used and the run's log says so. `ELLERY_CLAUDE_KEY=1` uses the key; without a plan login, or with `ANTHROPIC_BASE_URL` set, the key is used as before.
- On a Mac with only the Claude or ChatGPT desktop app, Noctis finds and uses the Claude Code or Codex inside it.

**Mods**
- `noctis mods add` takes plugins made for Claude Code, including ones with an interface mod. Claude Code gets the folder unchanged; Codex and OpenCode get the parts they can run, and the rest is listed.
- Mod hooks work on OpenCode 2. Before, OpenCode 2 refused the hook plugin, so a guard never ran.
- A mod that contains a link is refused.

**First run**
- The desktop app takes any project folder. If it has no Git history, "Set up this folder" saves a first version after asking, and leaves out passwords, keys, very large files and folders like `node_modules`. Folders such as your home folder or Desktop are refused.
- When Git is missing, the app says so and offers a way to get it.
- The setup screens no longer open by themselves. They are in Settings.

**Desktop downloads**
- The desktop app says once when a newer version is out, and "Get it" opens the download page. Nothing is installed by itself. The Help menu has "Check for Updates" and a switch for the daily check, which asks GitHub for the latest version number and sends nothing about you or your project.
- The Mac app is signed as a whole, without an Apple account. macOS still asks you to confirm the first start.
- Each release carries the app for Mac, Windows and Linux next to the terminal version.

**Live**
- The app has a Live view: tell Claude or Codex what you want, watch each step and the files it changes, answer its requests, and stop or redirect it at any time. It replaces the plain panel in the Inbox.
- The app opens on Live and says whether Claude and Codex are ready. When one is missing, a button runs the company's own installer, with no `npm` or Terminal needed. When one is not signed in, a button opens its sign-in page.
- A live session keeps its whole conversation when you reload, and gives you 10 minutes to answer a request instead of 2.
- Quitting the app or opening another project stops a live agent. It used to go on working unseen.

**Checking**
- `"manager": { "specTests": true }`: while an agent codes, a model that never sees its work writes tests from the request, and the reviewer weighs their result. Off by default: it adds about $0.08 to each code part, and in our measurements the reviewer alone caught the same planted bugs.

**Fixed**
- A run says when an agent cannot take the model, effort or connectors chosen for it. These used to be dropped without a word.
- On OpenCode 2, a run gets its own server. The shared one ignored the connectors, `ask_manager` and mods Noctis gave it.
- Ctrl+C during `noctis bench` stops the agent too. It used to keep working on your plan.
- The reviewer sees changes of up to 60,000 characters in full, not 14,000. In a longer one only the biggest files are cut, and after passing tests a part it was not shown no longer fails the work.
- A retry that finds the earlier work already complete is judged by the tests and the review. Before, a word like "refused" or "couldn't" in its summary marked finished work as failed.
- When an agent crashes after changing files and Kai gives up on the part, its branch is kept. Before, the unfinished work was deleted.

**Hosting**
- `deploy/hostinger.yml`, a Compose file that needs no checkout. Its image will be published to GitHub's registry on every release and installs your agents on the first start. The "Deploy on Hostinger" button stays hidden until that image exists.

**Benchmark**
- `noctis bench --suite core`: a fixed set of 20 tasks, with six new, harder ones across several files.
- `noctis bench --suite hard`: 10 new tasks that need careful reasoning, to find where a cheaper model stops being enough.
- The report answers "same quality at lower cost?" for each agent, and lists who Noctis gave the work to.
- Every trial is saved as it finishes, and `--resume` carries on after a usage limit or Ctrl+C. `--max-usd` caps the spending.
- Claude alone is pinned to Opus. It is also measured alone on Sonnet, so Noctis cannot take credit for simply using a cheaper model.
- Work without a reported price (Codex) reads as "unknown" instead of $0.
- A failed trial keeps its changes and test output.
- An agent that cannot work on your account is left out and named, and the other configurations are still measured.

## 0.3.2

**Fixed: choosing the agent**
- `noctis run` and tasks in the terminal app move to the next agent when the chosen one cannot work: no access to its model, no billing, signed out, or out of usage. An agent you name is never swapped, and `"fuel": { "failover": false }` turns this off.
- `noctis run` skips Codex when its configured model is one your account cannot use, instead of starting it and failing.
- Plans also recognise Codex's "model is not supported" and Gemini's "free tier is not available" as an agent that cannot work.
- "Fix a typo" goes to a light model instead of the strongest one, and "add error handling" counts as building, not debugging.

**Fixed: what a plan cost**
- A plan's total now includes Kai's planning, re-planning, answers to agents and reviews, and says how much of it they were. Before, only the workers counted, so a plan reviewed by a large model could say "<$0.01".
- `manager.maxPlanUsd` and `manager.tokenBudget` count that work too, so a plan can reach its budget sooner than before.
- When an agent reports tokens but no price (Codex), the total says so instead of treating that work as free.
- `noctis bench` counts it in Noctis's cost and tokens.

## 0.3.1

The first release whose tag holds the source.

**Fixed: work could be lost**
- After Ctrl+C or a crash, `noctis keep` said "Merged" but deleted the agent's edits. Unfinished edits are now committed on the run's branch, and the message says where they are.
- A keep that conflicts no longer leaves your project halfway through a merge.

**Fixed: wrong results**
- Finished, tested work was marked failed when the agent added an optional suggestion at the end.
- In a project with no test command, a run says "not checked" instead of "passed".
- Ctrl+C in the first seconds of a run was ignored.
- Runs whose Noctis was closed or killed no longer say "running" for ever.

**Safer**
- On a Mac, each sandboxed command gets its own temporary folder, deleted afterwards. It can no longer write into the temporary folder other programs share. This covers agents that work through Noctis's own shell, such as API and local models.
- A plan waits for the first memory reading before it starts parts, and a failed reading no longer lifts the limit.
- Kai no longer picks skills marked `disable-model-invocation`, and lists each skill once.

**Clearer**
- With no network, Claude's retries are shown, and Codex stops after 3 minutes instead of waiting for ever.
- Plain messages for: a folder that is not a Git project, a project with no commits, uncommitted changes, and a Codex model your account cannot use. `noctis setup` warns about that model too.
- Noctis's own files no longer show up in `git status`, and its commits are signed Noctis.

**Added**
- The first benchmark with real agents, in `bench/results/`. Noctis passed as many tasks as Claude alone (4 of 5), so it shows no advantage yet. The older `cascade-simulated` file is a simulation, not a result.

**Changed**
- The office, voice and phone parts are off until they are ready. `NOCTIS_EXPERIMENTAL=office,voice,phone` turns them on.

- Renamed the project to **Noctis** (was Ellery, and Kaizen before that). The `ellery`, `kaizen` and `kz` commands still work, data stays in `.kaizen/`, and the `ELLERY_*` and `KAIZEN_*` environment variables keep their names.
- The installer says so plainly when there is no bundle for your platform, instead of stopping on a bare download error.

## 0.3.0

- Renamed the project to **Ellery** (was Kaizen). The `kaizen` and `kz` commands still work; data stays in `.kaizen/`.
- **The forge:** when no installed agent fits, or a part needs a skill none has, Ellery builds a makeshift specialist (a written system prompt, plus generated glue code for chat-only models). `ellery forged`, `ellery forge`, `ellery run --as`.
- Routing falls through to every agent on the machine, ranked by strengths, before giving up.
- Merged the studio work: fuel gauges, approval gate, agent profiles, learning router and bench, automations, device jobs, mods, the office, the phone remote.
- Open-source basics: MIT license, contributing guide, code of conduct, security policy, roadmap.
