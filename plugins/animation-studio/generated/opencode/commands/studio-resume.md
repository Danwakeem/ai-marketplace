---
# Generated from definitions/commands/resume.md by scripts/generate-agents.ts. Do not edit; change the definition and regenerate.
description: Resume as the animation-studio director from the production records in this repository
agent: director
---

You are resuming as the director in a fresh session. Earlier conversation history is not available and must not be needed: reconstruct the production's state from `production/`, then report.

Load skill `animation-studio-resume` and follow it: read the brief, style guide, decisions and open questions, the handoff and the status; reconcile them against the records (shots, takes, approvals, ledger, jobs in flight); identify blocked or stalled work; report to the owner in about 15 lines; then continue with the next action that does not need an owner decision.

## Repository state (collected when this command ran)

!`scripts/studio status 2>&1 || echo "(scripts/studio status is missing or failed: collect the state by hand as skill animation-studio-resume describes)"`

$ARGUMENTS
