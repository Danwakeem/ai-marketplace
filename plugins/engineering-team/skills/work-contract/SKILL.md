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

- `lint`: required fields and headings, IDs, status rules, and a threat model when `risk: boundary`.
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
risk: standard           # standard | boundary (boundary: the task changes a security boundary AGENTS.md names)
decisions: [none]        # decision IDs this task depends on, e.g. [D-NNNN, D-NNNN], or [none]
---

## Objective
<the outcome, in one or two sentences, and why now>

## Scope
- <what is in; what is explicitly out>
- <the decisions that apply, quoted in a line each: D-NNNN <name>: <the part that applies>>

## Acceptance criteria
1. <something a person or agent using the feature could observe; three to five in all>

## Budget / stopping condition
<step budget, time box, or the point at which to stop and report>
Review rounds: 2
```

Keep a contract short enough to read in two minutes. Quote the paragraph of a design document that applies; don't send the assignee to read the whole document. Add these sections only when the task needs them:

- `## Dependencies`: tasks, decisions or access the task needs first.
- `## Owner actions`: decisions or approvals the task needs from the owner, and any estimated spend.
- `## Threat model`: required when `risk: boundary`. The failures this work must prevent, each specific enough for the reviewer to try to get one past it, and what is out of scope.
- `## Changes`: dated notes the executive adds before work starts.

`risk` values:

- `standard` (the default, also when the field is absent): the reviewer confirms that each criterion works, end to end.
- `boundary`: the task changes one of the security boundaries the project's `AGENTS.md` names (or, where it names none: authentication, authorization, secrets, or what is served to the public). The contract needs a threat model, and the reviewer also tries to get each failure in it past the work. Tooling, tests and CI steps are `standard` unless they are themselves such a boundary.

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
<for `risk: boundary` only: each failure in the threat model, what you tried, and what happened; otherwise "none">

## Alignment
<fit with the objective and the quoted decisions>

## Blocking issues
<only a failed criterion, broken existing behavior, or an open boundary; "none" if none>

## Suggestions
<everything else; none of these needs another round>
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
- **What blocks.** A finding blocks only if (a) an acceptance criterion fails when the work is used the way a person or agent would use it, (b) behavior that worked before is broken, or (c) for `risk: boundary`, a failure in the threat model gets through. Everything else is a suggestion: it goes under "Suggestions", the verdict is `pass-with-notes`, and it never starts another round. The project's `AGENTS.md` may say what matters at its current stage; the reviewer judges against that.
- **Threat model first, for `risk: boundary`.** The contract states, before it is `in-progress`, which failures the work must prevent and which are out of scope. The assignee stops and asks the executive for one if it is missing; the contract is not rewritten after work starts. A `standard` task needs none, and the lack of one is not a finding.
- **A safety test that gives different answers between runs is a finding until it is explained**, not a side note or a flake to retry. Record the runs and their answers, and find out why. A check that passes only sometimes doesn't establish that the protected thing is safe.
- **Review rounds:** the contract's `Review rounds:` line plans how many (default 2). The first round is the review. Every later round re-checks only the blocking issues of the round before and the lines changed to fix them, and raises nothing new about code that did not change. A second instance of the same defect class gets a class-level fix.
- **After the last planned round without a pass, stop.** No further round starts on its own. The executive sets the task to `escalated` and brings the owner the options, each with its cost, and a recommendation: for example accept it with the open findings as known limitations, narrow the scope, a new task with a sharper threat model, a stated number of further rounds, or drop it.
- These records are durable state that any harness or person can resume from. Never write secrets, credentials, personal data or anything `AGENTS.md` marks as private into them.
