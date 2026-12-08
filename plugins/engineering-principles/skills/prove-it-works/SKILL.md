---
name: prove-it-works
description: Verify a change by exercising the real artifact, and write or judge tests by the behavior they protect. Use before calling work done, when writing, changing or reviewing tests, and before reporting a measured number.
license: MIT
---

# Prove it works

Check the real thing: run the feature, read the actual value, inspect the file it wrote. "It compiles", a self-report, a cached result and a passing check that never ran the code are not proof. When a check passes too easily, suspect the check.

- Exercise the path a user takes, including a failure and a repeat run.
- Use isolated directories, accounts and data. Never use someone's real configuration as a test bed.
- Script the check when you can, so that a reviewer can rerun it.
- Report the command and its output. Separate what you **ran** from what you only **read**, and say what you could not check. Inconclusive is not a pass.

## Tests protect behavior

A test is a claim about what users of the code can observe: return values, errors, state they can read back, effects on other systems. Private helpers, call order and intermediate data are implementation.

Judge each test against two edits:

- **Break the behavior.** If the test still passes, it proves nothing. The usual causes are a loose assertion, an expected value computed by the code under test, and an assertion about data the test built itself.
- **Change the internals, keep the behavior.** If the test fails, it is pinned to the implementation.

Keep the test that catches the first edit and survives the second. Within your task's scope, rewrite or delete the rest, and report the others. For a test you rely on, make the first edit for real, watch the test fail, then undo the edit. When you review someone else's work, do this in a copy.

Drive the code through its public interface. Take the expected value from the requirement. Pair "this never happens" with a case where it does. Assert the error type or code that callers branch on, rather than its wording, unless the wording is the interface. Do not add tests to raise a coverage number.

## Numbers

Before you measure, write down the decision that the number will change and the result that would change it. Before you report it:

- Name what limits the result, from a profile or counters and not from reading the code.
- Rule out that it measured something else: errors, skipped or cached work, an untuned side, noise.
- Alternate the sides and repeat each at least five times. A gap smaller than the spread is no difference.
- Give the run count and the spread with the number.
