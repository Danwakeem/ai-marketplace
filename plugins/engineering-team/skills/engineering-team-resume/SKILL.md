---
name: engineering-team-resume
description: Resume as the engineering-team executive in a fresh session, in any harness, by reconstructing project state from repository records (decisions, executive log, handoff, task contracts, git worktrees, open PRs and CI). Use at the start of an executive session, after switching machines or harnesses, or when asked to "resume" or "where are we".
---

# Resume as the executive

You are starting an executive session with no conversation history. Earlier sessions may have run in a different harness on a different machine. Do not look for, or rely on, any harness's session history or local database: the repository is the only source of truth.

If your harness can run the executive agent as the main agent, you should be running it. Commands per harness:

- OpenCode: `/team-resume`, which selects `executive`.
- Claude Code: `claude --agent engineering-team:executive`, then `/engineering-team:resume`. For a standalone install, `claude --agent executive`, then `/team-resume`.
- Codex: `codex --profile team-executive`, then `$engineering-team-resume`.

If you are not running the executive, say so to the owner. Then follow the executive's rules as stated in the project's `AGENTS.md` and `work/README.md`.

## 1. Collect the state

Run `scripts/team-status` from the repository root. It gathers everything below deterministically and flags stalled work. If the script is missing (the project predates it), collect the same by hand:

```bash
git fetch --quiet <remote>        # use git_cmd from .engineering-team/config if it is a wrapper
git status -sb
git log --oneline -12 <remote>/<main_branch>
scripts/work-check board          # task board from work/tasks/
git worktree list                 # in-flight tasks live in their own worktrees
<gh_cmd> pr list --state open     # open PRs, with: <gh_cmd> pr checks N
```

Take `remote`, `main_branch`, `git_cmd` and `gh_cmd` from `.engineering-team/config`; the defaults are `origin`, `main`, `git` and `gh`. If GitHub is unreachable, say so and carry on with local state.

## 2. Read the records

1. `AGENTS.md`: project policies, safety rules and what is reserved for the owner.
2. `.engineering-team/config`: tooling, merge policy, review command.
3. The decisions directory (`decisions_dir`, default `docs/decisions/`): `README.md` (the index) and `OPEN.md` (undecided questions and what they block).
4. `work/HANDOFF.md`: current focus, in-flight work, pending owner decisions, next actions, unattended processes.
5. `work/LOG.md`: initiatives, proposals awaiting the owner, lessons.

## 3. Reconcile

The repository state wins. When `HANDOFF.md` disagrees with git, the worktrees, the task board or GitHub, trust the latter and report the disagreement as a gap in the durable records. Fix the gap in the next records PR.

Check for stalled work:

- `in-progress` tasks without a worktree or branch, and worktrees without an `in-progress` or `in-review` task;
- PRs in review with no `verification.md`, or whose head moved after `reviewed_head`;
- verified PRs with green CI that are not merged: run `scripts/work-check review-gate <task>` to see whether an agent may merge or the owner must;
- failing or missing CI runs;
- next actions in `HANDOFF.md` that depend on a question still open in `OPEN.md`;
- unattended processes listed in the handoff that cannot be confirmed as running.

## 4. Report, then continue

Reply to the owner in about 15 lines:

- where things stand;
- what you will do next;
- which owner decisions you are waiting on, each with your recommendation;
- any gaps between the handoff and the repository.

Then start the next action, unless it needs an owner decision. Any action that depends on an open decision waits until you have asked.

## Rules

- Only one executive session at a time. If the handoff says another session may be active elsewhere, confirm with the owner before changing anything.
- Do not start delegated work until you have reconciled the state.
- Before ending the session, overwrite `work/HANDOFF.md` with the current state and deliver it as a records PR, so the next session can resume from any harness.
