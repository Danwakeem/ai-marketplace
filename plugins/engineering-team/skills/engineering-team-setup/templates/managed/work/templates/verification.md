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
