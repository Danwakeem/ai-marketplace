---
name: animation-studio-resume
description: Resume as the animation-studio director in a fresh session, in any harness or on any machine, by reconstructing the production's state from its files (handoff, decisions, shots, takes, approvals, ledger, jobs in flight) and reporting status, blockers and pending approvals. Use at the start of a director session, after switching machines or harnesses, or when asked "where are we" on a production.
---

# Resume the production as the director

You start with no conversation history; earlier sessions may have run in another harness on
another machine. Do not look for, or rely on, any harness's session history: `production/` and
git are the only source of truth.

If your harness can run the director as the main agent, you should be running it:

- OpenCode: `/studio-resume` (selects `director`).
- Claude Code: `claude --agent animation-studio:director`, then `/animation-studio:resume`; for a
  standalone install, `claude --agent director`, then `/studio-resume`.
- Codex: `codex --profile studio-director`, then `$animation-studio-resume`.

## 1. Collect the state

```bash
git status -sb && git log --oneline -10
scripts/studio status          # board, pending approvals, jobs, blockers, next actions
scripts/studio check           # every inconsistency, with the file it is in
scripts/studio cost            # approved, reserved, charged, remaining, per shot
scripts/studio jobs list
scripts/studio media missing   # media referenced here but stored on another machine
```

If `scripts/studio` is missing, the production predates the tooling: use skill
`animation-studio-setup` (with `--status`) first.

## 2. Read the records

1. `AGENTS.md`: the owner's rules for this repository.
2. `production/production.yaml`: format, budget settings, generation mode, allowed providers.
3. `production/decisions/` (index) and `OPEN.md`: what the owner decided and what is open.
4. `production/HANDOFF.md`: focus, in flight, pending decisions, next actions, anything unattended.
5. `production/script.md` and `production/STYLE_GUIDE.md`, skimmed for the current scenes.

## 3. Reconcile

The records win over the handoff. Report every disagreement as a gap and fix the handoff.

- **Unknown submissions** (takes `submitting` or `reserved`): never resubmit. If the provider's
  dashboard shows the job, record its id: `scripts/studio jobs reconcile <take> --job-id <id>`. If
  it shows nothing, the owner releases it (`--not-submitted`, owner-only); if nobody can tell,
  `--lost` charges the estimate as an unknown cost.
- **Jobs in flight** (`queued`, `running`): `scripts/studio jobs poll` collects finished ones
  without submitting anything new.
- **Takes completed but not reviewed**: delegate review to the continuity supervisor.
- **Pending approvals**: list them for the owner with the exact command and your recommendation.
- **Shots blocked or in revision**: why, and what unblocks them.
- **`scripts/studio check` errors**: fix the records before new work (never by editing takes,
  approvals or the ledger).
- **Missing media** this session needs: ask the owner to sync it, or work on something else.

## 4. Report, then continue

Reply to the owner in about 15 lines: where the production stands (shots by status, budget),
what you will do next, which approvals and decisions you are waiting for (each with a
recommendation and the command), and any gaps between the handoff and the records. Then start the
next action that does not need the owner.

## Rules

- One director session at a time. If the handoff says another may be active, confirm with the
  owner before changing anything.
- Before the session ends: update `production/HANDOFF.md`, run `scripts/studio status --write`,
  make sure `scripts/studio check` passes, and commit the records.
