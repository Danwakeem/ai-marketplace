---
name: fix-root-causes
description: Debug by reproducing a failure, tracing it to the first wrong decision in the code and fixing it there, with a test that fails first when one is cheap. Use when fixing a bug, a flaky test or a failing check, when tempted to add a guard, retry or fallback, or when two fixes for the same failure have not worked.
license: MIT
---

# Fix root causes

Fix the fault, not the place where it surfaced. The root cause is the first place the system did something it should not do, or failed to handle a state it should handle.

1. **Reproduce it.** If it will not reproduce, tighten the conditions or add instrumentation until it does.
2. **Trace it.** Ask why until the answer is a wrong decision in the code. Split the remaining possibilities in half with each observation. When stuck, read the actual state instead of guessing.
3. **Judge the state that triggered it.** If the state is legitimate, handle it where the code broke. If it should never exist, find what produced it. A guard, retry, swallowed error, clamped value or longer timeout at the point of failure hides the bug.
4. **Write the failing test first** when there is a cheap local path. Run it, and confirm that it fails for the reason you think. Prefer no test to one that needs broad setup, tests its own mocks or depends on timing. In that case use the closest executable check: a script, a command, a comparison of output.
5. **Fix it** with the smallest change that the evidence supports. Revert anything a refuted theory made you add.
6. **Fix the pattern.** Look for the same fault elsewhere. Fix what is in scope and report the rest.
7. **Show both results**: the check failing before the fix and passing after it.

Never weaken an assertion to make a test pass unless the intended behavior changed, and say so when it did.

## When two fixes have failed

If two fixes that share an assumption failed the same check, suspect the assumption. Write it down in one sentence. Find an observation that would come out differently if it were false, and make that observation before you write a third fix. Look at which cases fail, not only how many.
