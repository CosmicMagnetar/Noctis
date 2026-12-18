---
name: checking-work
description: Change how Ellery reviews finished work, grades "done" checks, or retries a part. Use when good work fails, bad work passes, or a reviewer says it cannot see something.
paths: src/core/check.ts, src/core/orchestrate.ts
---

# Checking work

## Where

- `src/core/check.ts`: the reviewer's prompts, `parseReview`, and `pickJudge`, which prefers a reviewer from another company than the worker.
- `src/core/orchestrate.ts`: runs the part, then its tests, then the review. `recoverFrom` decides what follows a failure.
- `src/core/manager.ts`: `doneChecks` gives every part something concrete to grade.

## Traps

- **Show the reviewer everything the part changed.** A retry starts from the earlier attempt's branch, so compare with `baseSha`, where the part began. Compared with the latest attempt only, finished work failed because the reviewer saw a six-line note.
- **A retry that changes nothing still needs a review.**
- **A reviewer that could not run is not a "no"** for code whose tests passed. For a task without tests, it is.
- **An unmet check fails the part** even when the reviewer says "passed", except for checks that start with `Extra: `.
- **Never throw away a failed attempt that changed files.** Build on it or keep its branch.
