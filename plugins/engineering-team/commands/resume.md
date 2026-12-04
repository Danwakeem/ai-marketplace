---
# Generated from definitions/commands/resume.md by scripts/generate-agents.ts. Do not edit; change the definition and regenerate.
description: Resume as the engineering-team executive from the durable records in this repository
---

This command expects the session to run the `engineering-team:executive` agent (`claude --agent engineering-team:executive`). If it does not, tell the owner to restart Claude Code that way and stop.

You are resuming as the executive in a fresh session. Earlier conversation history is not available and must not be needed: reconstruct the state from the repository, then report.

Load skill `engineering-team-resume` and follow it: read the operating instructions, decisions and open questions, the executive log and handoff; reconcile them against git, worktrees, open PRs and CI; identify stalled work; report to the owner in about 15 lines; then continue with the next authorized action.

Start by running `scripts/team-status` from the repository root (if it is missing, collect the state by hand as skill `engineering-team-resume` describes).

$ARGUMENTS
