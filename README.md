# Noctis

Noctis runs the coding agents you already have (Claude Code, Codex and others) on your project, checks their work with your own tests, and lets you keep or drop the result.

![A real Noctis run: Codex fixes a failing test, Noctis runs the tests itself, and the change is kept](media/first-run.gif)

*A real run on a one-test project, shown in 34 seconds. The wait for Codex is played at twice the speed, and folder paths are shortened.*

## Install

**Apple silicon Mac.** The installer checks the download and brings its own runtime.

```sh
curl -fsSL https://github.com/CosmicMagnetar/Noctis/releases/latest/download/install.sh | bash
```

If your terminal cannot find `noctis`, use `~/.local/bin/noctis`. On Linux, [build from source](CONTRIBUTING.md) with Node 22.5 or newer.

You also need one agent, signed in: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) or [Codex](https://github.com/openai/codex). You sign in to it yourself, in its own app. Noctis never asks for or stores that login.

## First run

Open a Git project that has at least one commit:

```sh
noctis setup                         # which agents are ready, and what to fix
noctis run "fix the failing test"    # one agent, in its own copy of your project
noctis keep <id>                     # merge the result, or: noctis drop <id>
```

`noctis` on its own opens a chat with Kai, who can split bigger work across several agents.

## What happens to your code

- Each run works on its own branch in a separate checkout. Your files change only when you run `noctis keep`.
- Noctis runs your test command itself and shows the result. An agent saying "tests pass" does not count.
- If you press Ctrl+C, lose the network or reach a usage limit, the unfinished work is saved on that run's branch.

## Limits

- Runs use your own Claude or ChatGPT plan, and count towards its limits.
- Agents start from your last commit. Uncommitted changes are left out, and Noctis tells you so.
- With no test command, Noctis marks the result "not checked". Set `"verify"` in `.kaizen/config.json`.
- The ready-made download is for Apple silicon Macs. Desktop installers are not ready yet.
- The office, voice and phone parts are unfinished and switched off. To try them, set `NOCTIS_EXPERIMENTAL=office,voice,phone`.

## Does it beat one agent on its own?

Not shown so far. In [one real run](bench/results/2026-12-24T07-03-56.md) of ten hard tasks, once each:

| | Passed | Total cost | Average time |
|---|---|---|---|
| Claude Opus alone | 10 of 10 | $4.95 | 126 s |
| Claude Sonnet alone | 10 of 10 | $2.04 | 70 s |
| Noctis | 10 of 10 | $6.70 | 194 s |

Everyone passed, so this shows no difference in quality, and Noctis cost the most. One bug that raised its cost has been fixed since, and the run has not been repeated in full. What Noctis adds today is the independent check and a project that stays untouched until you keep the result. Run it yourself with `noctis bench`, which uses your plan.

## More

[Everything Noctis does](docs/FEATURES.md) · [Contribute](CONTRIBUTING.md) · [Report a problem](https://github.com/CosmicMagnetar/Noctis/issues) · [Website](https://noctis-launch.vercel.app/)
