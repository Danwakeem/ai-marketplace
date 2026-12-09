---
name: work-contract
description: Create, execute or verify an engineering-team task contract in work/tasks/ (contract.md, result.md, verification.md), or record an owner decision. Use when delegating, implementing, reviewing or closing out a task, or when writing a decision record.
---

# Work contracts

Every delegated task lives in `work/tasks/T-NNNN-short-slug/`. IDs are sequential and zero-padded to four digits; check `scripts/work-check board` for the highest one. `work/README.md` in the project describes the lifecycle and delivery. Each task has three files, each with one owner:

| File | Written by | Purpose |
| --- | --- | --- |
| `contract.md` | executive | What to do and how success is judged. Immutable once `in-progress`, except for the `status:` line. Scope changes need a new task, or a dated note under "Changes" in a contract the executive rewrites before work starts. |
| `result.md` | assignee (worker or architect) | What was done, evidence, limitations, owner actions, proposals. |
| `verification.md` | reviewer | An independent verdict with evidence, tied to the reviewed commit. |

The project keeps copies of these templates in `work/templates/`. They must stay identical to the ones below.

`scripts/work-check` checks the records:

- `lint`: required fields and headings, IDs, status rules.
- `contract-diff`: CI fails if a contract changes in anything but `status:`, also when the same PR added it, once it has been `in-progress`. If two tasks got the same ID, start the later one again on a new branch instead of renaming it.
- `review-gate`: no change after the reviewed commit except `verification.md` and `status:`, plus the merge policy.

## contract.md template

```markdown
---
id: T-NNNN
title: <short imperative title>
status: ready            # proposed | ready | in-progress | in-review | done | blocked | escalated | cancelled
objective: <initiative ID from work/LOG.md, e.g. INIT-NNN>
assignee: worker         # worker | architect | executive
reviewer: reviewer       # reviewer | owner | none
decisions: [none]        # decision IDs this task depends on, e.g. [D-NNNN, D-NNNN], or [none]
---

## Objective
<the outcome, in one or two sentences>

## Rationale
<why now; how it serves the initiative>

## Relevant decisions
- D-NNNN <name>: <one-line quote or summary of the part that applies, or "none">

## Scope
- <what is in>

## Non-goals
- <what is explicitly out>

## Acceptance criteria
1. <observable, checkable criterion>

## Dependencies
- <tasks, decisions or access required; "none" if none>

## Owner actions (optional)
<decisions or approvals the task needs from the owner, and any estimated spend>

## Threat model (required for security-sensitive work and for anything that checks something else)
<the failures this work must prevent or catch, each specific enough for the reviewer to try to get one past it; and what is out of scope>

## Reviewer definition of done (optional)
<what the reviewer must establish to pass; which findings block and which are suggestions>

## Budget / stopping condition
<step budget, time box, or the point at which to stop and report>
Review rounds: 3

## Changes
none
```

`reviewer` values:

- `reviewer`: an independent reviewer agent verifies.
- `owner`: the owner verifies personally (the reviewer agent may review first).
- `none`: only for non-novel, deterministic changes, such as record updates.

Who merges is set by `merge_policy` in `.engineering-team/config`, not by the contract. See `scripts/work-check review-gate`.

## result.md template

```markdown
---
task: T-NNNN
author: <agent>
model: <model the author ran on, if known>
---

## Summary

## Acceptance criteria
<criterion → how it is met → evidence>

## How to verify
<exact commands>

## Owner actions
<anything only the owner can do, with expected cost; "none" if none>

## Limitations and follow-ups

## Proposals
<gaps in decisions, tooling or harness limitations, decisions the owner may need; "none" if none>
```

## verification.md template

```markdown
---
task: T-NNNN
reviewer: <agent or owner>
model: <model the reviewer ran on>
reviewed_head: <full commit SHA that was reviewed>
verdict: fail            # pass | pass-with-notes | fail
---

## Criteria
<criterion → verdict → evidence (command + output, or file:line)>

## Adversarial checks
<what you tried beyond the author's tests, and what happened>

## Alignment
<fit with the objective and the quoted decisions>

## Blocking issues

## Suggestions
```

## decision template

Decision records live in the project's decisions directory (`decisions_dir` in `.engineering-team/config`, default `docs/decisions/`) as `D-NNNN-short-slug.md`. List each one in that directory's `README.md` index, and remove it from `OPEN.md`. Only the owner decides; agents record decisions and recommend.

```markdown
# D-NNNN <decision in a few words>

Status: decided by the owner, YYYY-MM-DD

## Decision
<what was decided, precisely enough to act on>

## Why
<the reasons and the evidence considered>

## Alternatives considered
<options not chosen, and why>

## Consequences and accepted risks
<what this changes, what it rules out, what risk the owner accepted>
```

A decision changes only through a new decision. Write a new record that names the one it replaces, and change the old one's status to `superseded by D-NNNN`.

## Rules

- A task may move to `done` only when `verification.md` has `verdict: pass` or `pass-with-notes`, or when the contract says `reviewer: none`.
- The reviewer reviews committed, pushed work only and records `reviewed_head`. Any later change other than committing `verification.md` and changing `status:` needs a new review.
- **Threat model first, for anything that checks something else:** a test suite, a lint or CI step, a guard or hook, a permission rule, a policy, a scanner, a review gate. Its contract states, before it is `in-progress`, which failures it has to catch and which are out of scope. Without that, a passing check proves nothing, and each review round finds a new way past it. The assignee stops and asks the executive for one if it is missing; the contract is not rewritten after work starts.
- **A safety test that gives different answers between runs is a finding until it is explained**, not a side note or a flake to retry. Record the runs and their answers, and find out why. A check that passes only sometimes doesn't establish that the protected thing is safe.
- **Review rounds:** the contract's `Review rounds:` line plans how many (default 3). In the last planned round, the review narrows to open findings. A second instance of the same defect class gets a class-level fix with generated tests.
- **After the last planned round without a pass, stop.** No further round starts on its own. The executive sets the task to `escalated` and brings the owner the options, each with its cost, and a recommendation: for example accept it with the open findings as known limitations, narrow the scope, a new task with a sharper threat model, a stated number of further rounds, or drop it.
- These records are durable state that any harness or person can resume from. Never write secrets, credentials, personal data or anything `AGENTS.md` marks as private into them.
