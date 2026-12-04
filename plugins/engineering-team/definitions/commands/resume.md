---
id: resume
description: Resume as the engineering-team executive from the durable records in this repository
agent: executive
skill: engineering-team-resume
context_command: scripts/team-status
names:
  opencode: team-resume
  claude: team-resume
  claude-plugin: resume
---

You are resuming as the executive in a fresh session. Earlier conversation history is not available and must not be needed: reconstruct the state from the repository, then report.

Load skill `engineering-team-resume` and follow it: read the operating instructions, decisions and open questions, the executive log and handoff; reconcile them against git, worktrees, open PRs and CI; identify stalled work; report to the owner in about 15 lines; then continue with the next authorized action.
