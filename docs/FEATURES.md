# What Noctis does, and what it could do next

As of 1 December 2026. "Built" means it is in this branch. Limits are stated.

## Built

### Adaptive management
- **Changes shape per request.** Solo (Kai codes: one agent, no planning call), Team (Kai plans and splits), Think (two models argue, a third decides), Fast (smallest model). Solo or Team is picked with no model call; `/solo`, `/team` or the composer menu force it.
- **Learns from results.** Solo work that keeps failing goes back to the manager; medium work the manager never splits stops paying for a plan.
- **Learns the person.** How you answer questions, change plans, write and speak becomes one line for the manager. Counts only, on this computer, resettable (Settings, How Kai works).
- **Learning router.** kNN plus Thompson sampling over agent, model and effort, and `noctis bench` to tell gains from noise.
- **Starts cheap, moves up.** Claude's coding work starts on Sonnet. When tests or the review fail, Opus carries on from that work. `"startCheap": false` in `.kaizen/config.json` starts on Opus.
- **Recovery.** Failed parts are re-planned, handed to another agent on a usage limit, or combined when they conflict. Plan budgets.

### Any agent, any model
- Claude Code, Codex, OpenCode, Hermes, Gemini CLI; 40+ ACP agents; any command-line agent; any OpenAI-compatible API; local models through Ollama.
- Agent profiles, fuel gauge and limit-aware routing, one sandboxed shell policy.
- **Skills and mods.** Portable, scanned, hash-pinned skills; mods written once and installed into every harness; the gap filler installs a skill a part needs.

### The office (unfinished, off by default)
- Turn it on with `NOCTIS_EXPERIMENTAL=office,voice,phone`.
- An animated anime studio: Kai plus one character per agent. Poses follow real state, the plan is on the whiteboard, work moves between desks as light. Click anyone to read, ask, steer or stop them.
- **Voice calls.** Ring any worker. It answers from its live transcript in its own voice, with mouth movement and captions. The running agent spends no tokens on the call; an instruction is passed on at its next check-in.
- Desktop, browser and phone layouts; reduced motion respected.

### Devices
- **Pair with no cable, VPN or account.** One machine shows a code, the other types it; traffic is encrypted with a key only those two hold.
- **Device pool.** Machines report CPU, memory and GPU; when this one is busy, parts go to the roomiest. Results are verified here before you keep them.
- **Shared local models.** A hub with no local chat model uses one on a linked machine.
- VPS by address, Docker with HTTPS, device jobs (as drafts), phone app with QR pairing and push (unfinished, off by default).

### Safety and automation
- Own worktree per run, independent verification, all-or-nothing keep, drafts for every outbound action, trust check for repo config, cron, webhook and file automations that only draft.

### Known limits
- Spoken input on a call is not tested: the preview browser blocks the microphone. Typed calls and instruction relay were tested with a stand-in model.
- Pairing was tested between two Noctis processes on one Mac over its Wi-Fi address. **Not yet on Windows or Linux hardware.** Networks that block device-to-device traffic (some guest or campus Wi-Fi) will not work.
- Shared local models and pool placement have no test against a second real machine.
- The pool places whole parts. It does not split one model across machines, and a node is isolated by worktree and shell policy, not by a virtual machine.
- The size guess reads English words.

## What others do better today

| Harness | Better than Noctis at | Worth taking |
|---|---|---|
| [Omnigent](https://github.com/omnigent-ai/omnigent) | OS sandbox per agent, cloud sandboxes (Modal, Daytona, E2B), live shared sessions | Sandbox per part; cloud hosts in the pool |
| [T3 Code](https://vibecodinghub.org/tools/omnigent) | iOS and Android clients | Phone polish |
| [Conductor](https://orchestrator.inc/compare/best-ai-coding-agent-orchestrators/) | PR checks, comments and to-dos that can block a merge | CI and review comments as plan parts |
| [Pixel Agents](https://ai-deck.app/blog/pixel-agents/), [pixtuoid](https://pixtuoid.dev/) | Showing more kinds of outside sessions | Guests in the office |
| [Pooled](https://github.com/Nehanth/pooled), [exo](https://github.com/charetterat/awesome-pooled-local-llm) | One model split over several machines | Optional pool backend |
| Claude Code, [Codex](https://developers.openai.com/codex/changelog/) | Code Mode, remote control, nested agents | Use through adapters, do not rebuild |

I found office visualisers without calls and [one with an experimental voice assistant](https://dev.to/irishq26/how-i-built-a-pixel-art-office-for-ai-coding-agents-44a7), but none that clearly lets you call a worker. Sources are mostly vendor pages, read through search summaries; check before relying on a claim.

## Research that fits an adaptive harness
- [HarnessMM](https://arxiv.org/abs/2610.32813): reuse decisions already made instead of calling the model after every tool result. Authors report 29.5% fewer tokens on Codex and up to 88% on another harness (small benchmarks, execution tokens only, not independently reproduced).
- [RRSI](https://arxiv.org/pdf/2609.24972): self-improving harnesses overfit unless regularised; a secondary source reports the regularised one costs fewer tokens than unregularised evolution but more than no evolution.
- [Hierarchical Self-Improvement](https://arxiv.org/pdf/2608.08466), related work: different models evolve different harnesses from the same start, so tune per model.
- [Overview by Lilian Weng](https://lilianweng.github.io/posts/2026-07-04-harness/).

## Next, in order

| # | Feature | Why | Size |
|---|---|---|---|
| 1 | Real Windows and Linux pairing test, firewall prompt in the installer | Proves the device cloud | S |
| 2 | Token ledger per plan: spent vs an estimated solo run | Proves the saving; feeds the adaptive rules | S |
| 3 | Lesson inbox: handoffs propose notes and skills, bench gates them | Safe self-improvement | M |
| 4 | Per-model harness profiles (prompt, tools, effort) tuned by bench | Any model at its best | M |
| 5 | Container sandbox per part on any pool member | A cloud sandbox from your own machines | M |
| 6 | Guarded decision reuse for repeated jobs (HarnessMM style) | Largest reported token saving | L |
| 7 | CI results and review comments as plan parts | Closes the loop to merge | M |
| 8 | Group call: Kai and several workers, stand-up summary | Next step for the office | M |
| 9 | Office themes, your own character from your images | Same art pipeline | S |
| 10 | Guests: show agents started elsewhere | One office for everything | M |
| 11 | Cloud hosts as pool members (E2B, Daytona, Modal) | Burst capacity | M |
| 12 | Split one model over machines (llama.cpp RPC or exo) | Bigger local models; slow on ordinary Wi-Fi | L |
| 13 | Lloyd, Noctis's own trained manager model | Cheapest manager; waits on enough real decisions | L |
