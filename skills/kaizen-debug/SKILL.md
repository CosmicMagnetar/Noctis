---
name: kaizen-debug
description: Use when something fails, errors, crashes or behaves differently from what is expected. Finds the root cause with a reproduction before changing code.
---

# Debug from evidence

1. Reproduce. Run the smallest command that shows the failure and keep its exact output. No reproduction, no fix.
2. Read the full error, bottom frame first. Open the file and line it points to.
3. Form one hypothesis that explains all of the output. Write it down.
4. Test the hypothesis with the cheapest check (a print, a narrower test, git log/blame on the lines). If it is wrong, discard it and form another; do not stack fixes.
5. Fix the cause, not the symptom. Add or extend a test that fails before the fix and passes after.
6. Re-run the reproduction, then the repo's verify command.

Rules:
- Do not catch and silence errors to make a failure disappear.
- If two attempts at a fix fail, stop and report what you learned and what you would try next.
- Report the root cause in one sentence in your handoff.
