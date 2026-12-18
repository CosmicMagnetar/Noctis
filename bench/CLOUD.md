# Running the bench in the cloud

The bench runs agents one at a time, but each agent CLI still needs memory and CPU. If your computer
struggles, run it in a GitHub Codespace: a Linux machine in the cloud that you use from a browser tab.

- **Cost:** a personal GitHub account includes 120 core-hours of Codespaces a month for free.
  - The 15-run smoke test takes about 1 hour on the 2-core machine, so about 2 core-hours.
  - All 40 tasks once each takes roughly 15 to 20 core-hours.
- **Usage:** the agents still use your own Claude and ChatGPT plans, exactly as on your computer. No API keys are needed.

## Steps

1. On the repo page: **Code → Codespaces → Create codespace on main**. Setup installs Node 22, Ellery,
   Claude Code and Codex, which takes a few minutes.
2. Sign in once, in the Codespace terminal. Both stay signed in for this Codespace.
   - Claude: run `claude`, open the link it prints, approve, then `/exit`.
   - Codex: run `codex login --device-auth`, open the link and enter the code.
3. Run the smoke test: `bash scripts/bench-cloud.sh`. It checks both sign-ins, prints how many runs it will use, and asks before starting.
4. Download `bench/results/*.md` and `*.json` from the file tree, or commit them on a branch.
5. **Stop the Codespace when you are done.** Codespaces stop on their own after 30 idle minutes, and a stopped Codespace uses no core-hours.

Never paste a token or a login code into chat or into the repo. The sign-ins live only in the Codespace.
