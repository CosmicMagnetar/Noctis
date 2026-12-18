---
name: kaizen-review
description: Use when asked to review, audit or check a change, branch or pull request. Looks for real defects and reports only findings that are verified.
---

# Review for defects

Assume the change has at least one bug and look for it. A review that finds nothing should say what was checked.

Check, in this order:
1. Correctness: does it do what the task says for every input, including empty, missing, duplicate and very large ones?
2. Tests: do the new tests fail without the change? Were any tests weakened, skipped or deleted?
3. Errors: are failures surfaced with a useful message, or swallowed?
4. Security: user input reaching a shell, SQL, file paths or HTML; secrets in code or logs.
5. Scope: changes the task did not ask for.

Report each finding as: file and line, what goes wrong, a concrete input that triggers it, and a suggested fix. Rank by severity. Leave out style opinions unless the repo's own rules require them.

Do not modify files during a review.
