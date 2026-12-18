# Landing page copy

Copy for ellery's site, top to bottom. One idea per section. Plain words: the reader is someone who has
tried one AI coding agent, not an agent expert. Numbers marked *(bench)* are filled in from the
benchmark run before launch; do not publish placeholders.

---

## Hero

**Your AI agents, as one team.**

Ellery puts a manager in front of Claude Code, Codex, Gemini CLI, OpenCode and your local models. Say
what you want. Kai splits it, gives each part to the agent that is best at it, answers their questions
for you, and checks every result before you see it.

[Install for macOS] [See it on GitHub]

*Free and open source. Uses your own logins. Nothing leaves your machine that your agents don't already send.*

---

## The problem

One agent is fast. One agent is also sure of itself when it is wrong. It says "tests pass" when they
don't, stops when it hits its limit, and asks you twenty questions you don't know how to answer.

## What Ellery does about it

**Asks first, briefly.** If a wrong guess would waste real work, Kai asks up to three multiple-choice
questions, best option first. Otherwise it gets going.

**The right agent for each part.** Kai knows what each agent is good at, how much of its usage is left,
and how its work has actually gone on your projects. Design goes to one, the database to another.
When none of them fits, Ellery builds a makeshift specialist.

**Questions go to Kai, not you.** Agents ask Kai. Kai answers from the plan and your notes, and only
brings you what needs your taste, your money or your OK.

**Checked twice.** Ellery runs your tests itself. Then a model from a *different* AI company grades
the work against a short checklist you saw before it started. A part passes only when every line does.

**Nothing lands until you say keep.** Every part works on its own branch. Keep merges all of it, or
none. Drop leaves your code untouched.

**Picks up where it stopped.** An agent hits its limit: another one carries on from the same work.
A plan fails: say "continue" and only the unfinished parts run again.

---

## See it work

*(30-second screen recording: a request in the terminal, Kai's two questions, the plan, the Map view
lighting up as parts hand off and ask questions, the review checklist turning green, Keep.)*

**The Map.** A live whiteboard of who is talking to whom: you, Kai, each agent, the makeshift
specialists. Click a line to read what was said.

---

## Numbers

*(bench)* On the same task set, with the same agents installed:

- verified pass rate, Ellery vs. the best single agent alone
- work kept by the person vs. thrown away
- cost per passed task

How we measured, and the raw results: `docs/bench/`.

---

## Works with what you have

Claude Code · Codex CLI · Gemini CLI · OpenCode · Hermes · Qwen Code · any ACP agent · Ollama,
llama.cpp, LM Studio, MLX and vLLM local models · any OpenAI-compatible API

Terminal app · Mac app · phone (over your own Tailscale) · `ellery ask` for scripts and CI

---

## Safe by default

- Every run is sandboxed to its own folder. Package registries are allowed; the rest of the internet is not unless you say so.
- Anything that acts on the world (send, post, pay) becomes a draft you approve.
- Ellery never reads, stores or proxies your credentials.

---

## FAQ

**Do I need API keys?** No. Ellery drives the agents you are already signed in to.

**Does it cost more than one agent?** Small, clear jobs run solo with no planning call. Ellery only
plans and splits when the work actually splits, and every plan can have a budget.

**What if I only have one agent?** Kai still asks, checks and resumes. The second agent you add is
where the routing and cross-checking start to pay off.

**Is it open source?** Yes, MIT. Contributions welcome: see CONTRIBUTING.md.

---

[Install for macOS] [GitHub]
