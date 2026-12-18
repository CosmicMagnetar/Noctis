---
name: kai-planning
description: Change how Kai, the manager, sizes a message, decides between doing it alone and planning it, or recognises a reply. Use when a request is planned that should just be done, or the other way round.
paths: src/core/turn.ts, src/core/adapt.ts, src/core/manager.ts
---

# Kai's planning

## Where

- `src/core/turn.ts`: one turn. `awaitingManager` and `repliesToKai` decide whether a message continues the conversation.
- `src/core/adapt.ts`: `isClear` and `sizeOf` read a new message from its words alone, with no model call.
- `src/core/manager.ts`: the planning and recovery prompts.

## Order of decisions

1. "/start" or a short yes after a proposal starts the plan.
2. A reply to Kai goes to Kai, however small it looks.
3. An unclear message, or one that needs other tools or machines, goes to Kai.
4. A small, clear request is done by one agent with no planning call.

## Traps

- **A short reply is not a small job.** "Give me the three-part plan now" was once sized alone and skipped planning.
- **`plan`, `review` and `explain` parts are read-only.** A review that must run the app or write a file has to be an `implement` part.
- **Kai's own extra checks start with `Extra: `.** They are reported and never fail a part.
- Keep the system prompt identical from turn to turn, or prompt caching stops working.
