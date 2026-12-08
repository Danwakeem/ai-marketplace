---
name: blast-radius
description: Find what a change could break beyond its diff, and prove the fact its safety depends on by running code. Use for "what could this break", for changes to shared code, formats, defaults or permissions, and when reviewing a small diff you do not trust yet.
license: MIT
---

# Blast radius

Find what a change breaks somewhere else before it ships. A list of callers is not the answer, because anyone can search for those. Find the breakage that a search does not show.

A convincing explanation reads the same whether or not it is true. So find the one or two facts that the change's safety depends on, and prove them.

## How sure are you

Take each such fact as far down this list as is cheap, and say where you stopped:

1. Asserted. Worth nothing alone.
2. Cited: a real `file:line`, or the dependency's own source.
3. Walked: you followed the failure step by step and it does not reach.
4. Ran: a script or test calls the real code and fails loudly if you are wrong.
5. Reproduced in the running product.

## Steps

1. **Read the change**, including what it does that the diff does not spell out: a new default, a different order, a missing side effect.
2. **Find the safety fact**, such as "every installed copy already has this field" or "nothing reads this file after startup". If it holds, most of the risks are cleared at once.
3. **Look where search stops**: serialized formats and files already on disk, older installed versions, other languages reading the same bytes, environment variables, permissions, timing and teardown, the pinned version of a dependency and its actual source.
4. **Prove the fact.** Write the smallest script or test that runs the real code, run it, and keep the output.
5. **Rate each remaining risk** by how likely it is and how bad. Never invent a caller. A search that finds nothing is a result.

## Report

- **What it does**, including the part that is not obvious.
- **The safety fact**, how far you proved it, and the output. If you could not prove it, write "unproven".
- **Risks** that you confirmed: how it breaks, `file:line`, likelihood, cost, how to check.
- **Cleared**: what you checked, and why it is fine.
- **Before merging**: the cheapest check that would catch the real failure.
