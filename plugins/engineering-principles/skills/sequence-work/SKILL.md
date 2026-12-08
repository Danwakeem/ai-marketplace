---
name: sequence-work
description: Split work into small units that each end in a check, decide what to script or delegate, and decide when to proceed and when to ask. Use when planning multi-step work, writing a task brief, ordering commits or pull requests, or about to ask a person "should I do X?".
license: MIT
---

# Sequence work

## Make the task deeper, not bigger

Before planning, answer four questions:

1. What would an expert in this field do here that the request does not mention?
2. What is the rawest source they would start from, instead of a summary?
3. Which methods and tools would they use?
4. What, other than the author's word, would show that the result is right?

Put the fourth answer in the brief as the definition of done. Keep the scope that was asked for.

## Units that prove themselves

- Each unit starts from a known good state, makes one change and ends in a check. Do not start the next one until the check passes, even when a tool makes the edits.
- Take the riskiest unknown first. Put what every later unit needs, such as tests and shared types, before the features.
- Deliver in the order that convinces a reviewer: the failing test before the fix, the deletion before the reshape, the baseline before the change. Each commit stands on its own.

## Script it, delegate it

- For anything beyond a couple of obvious edits, build the smallest script that does the work or proves it. Do the first unit by hand, then check the script against it. Make it safe to rerun.
- Send bulk reading and large outputs to a subagent, and keep only its findings. Give each delegate its goal, its scope, its own place to write, and the check it must pass. Review what it did, not what it says it did.

## Proceed or ask

Proceed on work that is reversible, in scope, and reviewed before it takes effect. Choose, do it, and say what you chose and why. Do not stop to ask what an experiment or the repository can answer.

Stop and ask when the action is hard to undo, spends money, touches credentials, permissions or security, reaches people outside the work, or decides product direction. Ask also wherever the project's rules, the task contract or your role reserve the decision. Those rules always win over this skill. If your role may not ask, report the decision that is needed and stop.

While you wait, continue with work that does not depend on the answer. Batch the questions, each with a recommendation.
