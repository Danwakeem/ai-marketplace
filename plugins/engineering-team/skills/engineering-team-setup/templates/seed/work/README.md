# Work tracking

Durable task state for this project's engineering team. It lives in the repository so that any harness (OpenCode, Claude Code, Codex) or person can resume work from git alone, on any machine. A harness's conversation history is never a durable record.

- Owner decisions: `@@DECISIONS_DIR@@/` (undecided questions in `@@DECISIONS_DIR@@/OPEN.md`).
- Executive log (initiatives, proposals awaiting the owner, lessons): `work/LOG.md`. Tasks reference their initiative ID.
- Executive handoff (current state, read when resuming): `work/HANDOFF.md`.
- Team settings (tooling, merge policy, review command): `.engineering-team/config`.

Never write secrets, credentials or anything `AGENTS.md` marks as private into these records.

## Layout

```text
work/tasks/T-NNNN-slug/
  contract.md       # executive: objective, decisions, scope, acceptance criteria, budget
  result.md         # assignee: what was done and evidence
  verification.md   # reviewer: independent verdict, evidence and the reviewed commit
work/templates/     # templates for the three files and for decision records
```

The templates and field definitions are in `work/templates/` and in skill `work-contract`.

## Lifecycle

```text
proposed → ready → in-progress → in-review → done
                         ↘ blocked / escalated / cancelled
```

- `proposed`: drafted, waiting on a decision or prioritization.
- `ready`: unblocked and fully specified.
- `in-progress`: delegated to an assignee.
- `in-review`: result written; independent verification under way.
- `done`: verified (or `reviewer: none`) and committed.
- `escalated`: waiting on an owner decision recorded in `work/LOG.md`.

The `status` field in `contract.md` frontmatter is the source of truth.

## Delivery: one task, one worktree, one branch, one PR

Each task has its own git worktree, branch and pull request. The assignee owns its PR from opening to merge: it responds to review and CI feedback, and merges when the merge policy allows. Nobody pushes to the main branch.

Commands below use the settings in `.engineering-team/config`. `<git>` is `git_cmd`, `<gh>` is `gh_cmd`, `<remote>` is `remote`, and `<main>` is `main_branch`. When `git_cmd` and `gh_cmd` are identity wrappers (skill `github-agent-identity`), agents use them for every commit, push, fetch and GitHub call. They never use raw `git commit`, `git push` or `gh`.

1. **The executive** creates the task branch and worktree, then commits the contract with `status: in-progress`:

   ```bash
   <git> fetch <remote>
   git worktree add .worktrees/T-NNNN -b t-nnnn-slug <remote>/<main>
   ```

2. **The assignee** (worker or architect) works only inside `.worktrees/T-NNNN/`. It commits with the task ID in each message, writes `result.md`, sets `status: in-review`, pushes (`<git> push -u <remote> t-nnnn-slug`) and opens a PR (`<gh> pr create`). The PR body links the contract and summarizes the result.
3. **The reviewer** verifies the pushed head in the same worktree, or in another harness through `review_command`. It writes `verification.md`, recording the reviewed commit as `reviewed_head`, and leaves it uncommitted. It posts a summary with `<gh> pr comment`.
4. **The assignee** handles feedback. On `fail`, or on a failed CI run (`<gh> pr checks`), it fixes, commits, pushes and asks for re-verification. The contract's `Review rounds:` line sets how many reviews are planned (default 3). After the last one without a pass, nobody starts another: the executive sets the task to `escalated` and brings the owner the options. After `pass` or `pass-with-notes`, it commits `verification.md` unchanged, sets `status: done`, and runs `scripts/work-check review-gate T-NNNN`.
5. **Merge.** Only when every CI check is green, `review-gate` passes, and it prints `merge: agent`, the assignee merges with `<gh> pr merge N --squash --delete-branch --repo OWNER/REPO` (`OWNER/REPO` from the PR's URL). `--repo` makes `gh` leave local git alone; without it, `gh` checks out and pulls the main branch or removes the task worktree, depending on where it runs. When it prints `merge: owner (...)`, the PR waits for the owner. The executive then removes the worktree (`git worktree remove .worktrees/T-NNNN`) and updates `work/LOG.md`.

Record-only changes by the executive (`work/LOG.md`, `work/HANDOFF.md`, decision records) go on a `records/YYYY-MM-DD` branch and PR, and follow the same merge policy once CI is green.

### Merge policy

`merge_policy` in `.engineering-team/config` decides who merges:

- `owner` (the default): agents get PRs to green and verified; the owner merges.
- `agent`: the assignee merges once `review-gate` passes and CI is green. PRs touching a path in `owner_merge_paths` still wait for the owner.

Changing the policy is an owner decision, recorded in `@@DECISIONS_DIR@@/`. `review-gate` treats any change after the reviewed commit, including a change to the config, as needing a new review.

### Rules

- In a PR, assignees may change only the `status:` line of an existing `contract.md`; CI enforces this (`work-check contract-diff`). Scope changes go back to the executive.
- Never use `--admin`, force-push, or merge a PR with failing or pending checks.
- "Green" means every CI check on the PR passes, in addition to the task's own test commands.
- Scratch files go under `.scratch/<task-id>/` (gitignored), never elsewhere.

### Outage procedure

If no CI results appear for the PR head within 15 minutes, or the CI provider reports an outage:

1. The assignee runs `<git> fetch <remote> && scripts/ci-local`, posts the full output as a PR comment, and reports to the executive. The `head:` line must match the PR head.
2. The executive logs the outage and asks the owner how to proceed.

Agents never treat a local pass as overriding a failed CI run for the same head.

## Tooling

```bash
scripts/team-status              # everything a resuming executive needs, read-only
scripts/work-check lint [DIR]    # validate task records
scripts/work-check board [DIR]   # tasks by status: id, status, assignee, title
scripts/work-check contract-diff BASE_REF   # guard existing contracts against edits
scripts/work-check review-gate T-NNNN       # before merging: review still valid? who may merge?
scripts/ci-local [--base REF] [--no-merge [--context CONTEXT]]   # run every CI check
```

`lint` checks that each task directory has a `contract.md` with:

- non-empty `id`, `title`, `status`, `objective`, `assignee`, `reviewer` and `decisions` (`[none]` when there are none);
- a unique `T-NNNN` `id` that matches the directory name;
- a known `status`, and a `reviewer` of `reviewer`, `owner` or `none`;
- every required section.

`result.md` is required for `in-review` and `done` tasks. A `done` task also needs a passing `verification.md`, unless `reviewer: none`.

## CI

`scripts/ci-local` is the single definition of the checks; the CI workflow runs `scripts/ci-local --no-merge`. The steps:

1. `work-check lint`.
2. Every `scripts/*.test.sh`.
3. The same under `/bin/bash` 3.x (opt-in with `CI_LOCAL_BASH32=1`).
4. `shellcheck` of the shell scripts in `scripts/`.
5. `work-check contract-diff`.
6. The project's own build, lint and test commands, in the script named by `project_checks` (default `scripts/ci-project`).

When the project's checks change, change `scripts/ci-project`, so CI and local runs stay identical.
