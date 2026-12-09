#!/usr/bin/env bash
# Behavioral tests for scripts/team-status on temporary repositories with a bare
# remote, worktrees and a fake gh. No network.
set -u
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

HERE=$(cd "$(dirname "$0")" && pwd)
TMP=$(mktemp -d) || exit 1
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT
trap 'exit 1' HUP INT TERM
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid

passed=0
failed=0
out=''
code=0
ok() { passed=$((passed + 1)); }
not_ok() {
  failed=$((failed + 1))
  echo "FAIL: $1"
  printf '%s\n' "$out" | sed 's/^/    /'
}
expect_code() { if [ "$code" -eq "$1" ]; then ok; else not_ok "$2: exit $code, want $1"; fi; }
expect_out() {
  case $out in
    *"$1"*) ok ;;
    *) not_ok "$2: output lacks '$1'" ;;
  esac
}
expect_no_out() {
  case $out in
    *"$1"*) not_ok "$2: output should not contain '$1'" ;;
    *) ok ;;
  esac
}
run() {
  out=$("$BASH" scripts/team-status "$@" 2>&1)
  code=$?
}

# Fake gh: 'pr list' prints $TMP/prs (already in team-status's TSV template form);
# 'pr checks N' exits with the code in $TMP/checks-N (default 0).
mkdir -p "$TMP/bin"
cat >"$TMP/bin/gh" <<EOF
#!/usr/bin/env bash
case "\$1 \$2" in
  "pr list") [ -f "$TMP/gh-down" ] && { echo "error connecting to api.github.com" >&2; exit 1; }; cat "$TMP/prs" ;;
  "pr checks") exit "\$(cat "$TMP/checks-\$3" 2>/dev/null || echo 0)" ;;
  *) exit 64 ;;
esac
EOF
chmod +x "$TMP/bin/gh"
: >"$TMP/prs"

contract() { # contract DIR ID STATUS
  mkdir -p "$1"
  printf -- '---\nid: %s\ntitle: Task %s\nstatus: %s\nobjective: INIT-001\nassignee: worker\nreviewer: reviewer\ndecisions: [none]\n---\n\n## Objective\n## Rationale\n## Relevant decisions\n## Scope\n## Non-goals\n## Acceptance criteria\n## Dependencies\n## Budget / stopping condition\n' \
    "$2" "$2" "$3" >"$1/contract.md"
}
commit() { git add -A && git commit -qm "$1"; }

git init -q --bare "$TMP/origin.git"
git -C "$TMP/origin.git" symbolic-ref HEAD refs/heads/main
git init -q "$TMP/work"
cd "$TMP/work" || exit 1
git symbolic-ref HEAD refs/heads/main
mkdir -p scripts .engineering-team docs/decisions
cp "$HERE/team-status" "$HERE/work-check" scripts/
printf 'gh_cmd=%s\n' "$TMP/bin/gh" >.engineering-team/config
contract work/tasks/T-0001-done T-0001 "done"
echo "done" >work/tasks/T-0001-done/result.md
printf -- '---\nverdict: pass\n---\n' >work/tasks/T-0001-done/verification.md
printf '.worktrees/\n' >.gitignore
mkdir -p work && printf '# Executive handoff\n\nLast updated: 2026-01-02\n' >work/HANDOFF.md
echo "# Log" >work/LOG.md
echo "# Open" >docs/decisions/OPEN.md
commit base
git remote add origin "$TMP/origin.git"
git push -q origin main

# task_branch BRANCH ID STATUS [VERDICT]: push a task branch from main.
task_branch() {
  git checkout -q -b "$1" main
  contract "work/tasks/$2-x" "$2" "$3"
  [ -z "${4-}" ] || printf -- '---\nverdict: %s\n---\n' "$4" >"work/tasks/$2-x/verification.md"
  commit "$2"
  git push -q -u origin "$1"
  git checkout -q main
}
task_branch t-0002-impl T-0002 in-progress
task_branch t-0003-ready T-0003 "done" pass
task_branch t-0004-review T-0004 in-review
task_branch t-0005-squashed T-0005 "done" pass
# T-0005 was squash-merged: main has it as done, the branch still exists.
contract work/tasks/T-0005-x T-0005 "done"
echo "done" >work/tasks/T-0005-x/result.md
printf -- '---\nverdict: pass\n---\n' >work/tasks/T-0005-x/verification.md
commit "T-0005 (squash)"
git push -q origin main
printf '7\tt-0003-ready\topen\tReady task\n8\tt-0004-review\topen\tIn review\n' >"$TMP/prs"
echo 1 >"$TMP/checks-8"
git worktree add -q .worktrees/T-0002 t-0002-impl
git worktree add -q -b t-0006-local .worktrees/T-0006 main
(cd .worktrees/T-0006 && echo wip >wip.txt && git add -A && git commit -qm wip)

run
expect_code 0 "report"
expect_out "T-0001   done" "board shows main's tasks"
expect_out "#7     open   t-0003-ready" "open PRs listed"
expect_out "T-0002  in-progress" "in-flight branch read from the remote"
expect_out "$TMP/work/.worktrees/T-0002" "worktree shown for T-0002"
expect_out "T-0002 is in progress with no PR" "stalled in-progress task"
expect_out "T-0003 is verified with PR #7 open: run scripts/work-check review-gate T-0003" "ready to merge"
expect_out "PR #7 (passing)" "CI state passing"
expect_out "T-0004 is in review with no committed verification.md" "awaiting review"
expect_out "T-0004: CI is failing on PR #8" "failing CI"
expect_out "t-0005-squashed is merged into origin/main (T-0005 is done there)" "squash-merged branch"
expect_no_out "T-0005  done" "squash-merged task not in flight"
expect_out "T-0003 has no local worktree on this machine" "missing worktree on this machine"
expect_out "(t-0006-local) is not pushed to origin" "unpushed worktree"
expect_out "handoff:    Last updated: 2026-01-02" "handoff date"
expect_no_out "lint fails" "fixture records lint clean"
if [ -z "$(git status --porcelain)" ] && [ "$(git worktree list | wc -l | tr -d ' ')" = 3 ]; then ok; else not_ok "read-only: tree or worktrees changed"; fi

# A deleted remote branch (merged with --delete-branch) makes its worktree removable.
git push -q origin --delete t-0002-impl
run
expect_no_out "T-0002  in-progress" "pruned branch no longer in flight"
expect_out "(t-0002-impl): its remote branch was deleted" "gone upstream"

# GitHub unreachable: report it, keep going, exit 0.
: >"$TMP/gh-down"
run --no-fetch
expect_code 0 "gh down"
expect_out "(unavailable: error connecting to api.github.com)" "gh down"
expect_out "GitHub is unreachable" "gh down flagged"
expect_out "T-0004  in-review" "gh down: branches still listed"
rm -f "$TMP/gh-down"

# An identity wrapper that refuses --prune (older agent-git): fetch without it, and say so.
cat >"$TMP/bin/old-agent-git" <<'EOF2'
#!/usr/bin/env bash
for a in "$@"; do
  case $a in -p | --prune) echo "agent-git: fetch: option '$a' is not supported" >&2 && exit 1 ;; esac
done
exec git "$@"
EOF2
chmod +x "$TMP/bin/old-agent-git"
printf 'gh_cmd=%s\ngit_cmd=%s\n' "$TMP/bin/gh" "$TMP/bin/old-agent-git" >.engineering-team/config
git checkout -q -b t-0007-new main && git push -q -u origin t-0007-new && git checkout -q main
git update-ref -d refs/remotes/origin/t-0007-new
run
expect_code 0 "wrapper without --prune"
expect_out "fetch:      without --prune ($TMP/bin/old-agent-git refused it)" "fetched without --prune"
expect_out "fetch --prune' is not supported: update the wrapper" "flagged"
expect_no_out "fetching origin failed" "not reported as a failed fetch"
if git rev-parse --verify --quiet refs/remotes/origin/t-0007-new >/dev/null; then ok; else not_ok "the plain fetch ran: new remote branch fetched"; fi
git push -q origin --delete t-0007-new && git branch -q -D t-0007-new
printf 'gh_cmd=%s\n' "$TMP/bin/gh" >.engineering-team/config

# Fetch failure is flagged, not fatal.
git remote set-url origin "$TMP/missing.git"
run
expect_code 0 "fetch failure"
expect_out "fetching origin failed" "fetch failure flagged"
git remote set-url origin "$TMP/origin.git"

# Missing records are flagged.
git rm -q work/LOG.md && commit "drop log"
run --no-fetch
expect_out "work/LOG.md is missing" "missing records"

run --bogus
expect_code 2 "unknown argument"
cd "$TMP" || exit 1
out=$("$BASH" "$HERE/team-status" 2>&1)
code=$?
expect_code 2 "outside a repository"

echo "team-status tests (bash $BASH_VERSION): $passed checks passed, $failed failed"
[ "$failed" -eq 0 ]
