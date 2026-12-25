---
name: checking-work
description: Change how Noctis reviews finished work, grades "done" checks, or retries a part. Use when good work fails, bad work passes, or a reviewer says it cannot see something.
paths: src/core/check.ts, src/core/orchestrate.ts, src/core/climb.ts
---

# Checking work

## Where

- `src/core/check.ts`: the reviewer's prompts, `parseReview`, and `pickJudge`, which prefers a reviewer from another company than the worker.
- `src/core/orchestrate.ts`: runs the part, then its tests, then the review. `recoverFrom` decides what follows a failure.
- `src/core/climb.ts`: code work starts on a cheaper model (`cheapStart`). A lone run moves up in `runAndClimb`; a plan's part does so on its retry.
- `src/core/manager.ts`: `doneChecks` gives every part something concrete to grade.

## Traps

- **Show the reviewer everything the part changed.** A retry starts from the earlier attempt's branch, so compare with `baseSha`, where the part began. Compared with the latest attempt only, finished work failed because the reviewer saw a six-line note.
- **A long diff must not hide a file.** The first 14,000 characters used to be all the reviewer got, so it failed good work because the main file came later. `fitDiff` in `src/core/check.ts` shows up to 60,000, then cuts only the biggest files. After passing tests, a part that is not shown is no reason to fail.
- **A retry that changes nothing still needs a review.** It may have found the earlier work complete, so a word like "refused" in its summary must not fail it (`continues` in `src/core/run.ts`). A first try that changed nothing and says it could not is still a failure, and so is a second try with no reviewer behind it when the tests never failed.
- **A reviewer that could not run is not a "no"** for code whose tests passed. For a task without tests, it is.
- **An unmet check fails the part** even when the reviewer says "passed", except for checks that start with `Extra: `.
- **Reviews cost money too.** Call models only through `o.brain`, `o.judge` and `o.fast` in `src/core/orchestrate.ts`: they are metered, so the plan's total and budget include them. A new kind of backend must call `onUsage`.
- **A review after passing tests is light** (`light` in `src/core/chat.ts`): low effort, no hooks, no project notes, because those notes cost more than the review itself. When the review is the only check, keep it at full effort. It starts outside the repo, except when the repo's own Claude settings hold the sign-in (`signsInHere`).
- **Start cheap only where a check can catch a bad result** and the strong model still gets a turn. A caller that runs an agent once, with no retry (the web app's single runs), must not call `cheapStart`.
- **Never throw away a failed attempt that changed files.** Build on it or keep its branch. An agent that crashed counts too: `saveUnfinished` in `src/core/run.ts` must record its diff, because a part without one is treated as empty and its branch is deleted.
- **A retry deletes the rejected attempt's branch.** To look at that work afterwards, use `rejected.commit` on the attempt, not its branch. The benchmark grades rejections with the hidden tests this way (`gradeRejected` in `src/core/bench.ts`).
