#!/usr/bin/env bash
# End-to-end lifecycle on a minimal example repository, with a bare remote and a
# fake gh, driven by the deterministic tooling only (no model calls):
#   scaffold -> task contract in a worktree -> implementation -> result -> independent
#   verification -> review-gate -> merge -> handoff -> a fresh clone ("another
#   machine") reconstructs the state from repository records alone.
# ok and not_ok always succeed, so "test && ok || not_ok" is a safe if-then-else here.
# shellcheck disable=SC2015
set -u
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GITHUB_EVENT_NAME GITHUB_REF_NAME

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SCAFFOLD=$ROOT/plugins/engineering-team/skills/engineering-team-setup/scripts/scaffold
TEMPLATES=$ROOT/plugins/engineering-team/skills/engineering-team-setup/templates/managed/work/templates
TMP=$(mktemp -d) || exit 1
TMP=$(cd "$TMP" && pwd -P)
trap 'rm -rf "$TMP"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=agent GIT_AUTHOR_EMAIL=agent@example.invalid
export GIT_COMMITTER_NAME=agent GIT_COMMITTER_EMAIL=agent@example.invalid

passed=0
failed=0
out=''
ok() { passed=$((passed + 1)); }
not_ok() {
  failed=$((failed + 1))
  echo "FAIL: $1"
  printf '%s\n' "$out" | sed 's/^/    /'
}
expect_out() {
  case $out in
    *"$1"*) ok ;;
    *) not_ok "$2: output lacks '$1'" ;;
  esac
}
check() { if "$@" >/dev/null 2>&1; then ok; else not_ok "command failed: $*"; fi; }

# Fake gh: PRs are lines in $TMP/prs ("number<TAB>branch<TAB>open<TAB>title"); checks pass.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/gh" <<EOF
#!/usr/bin/env bash
case "\$1 \$2" in
  "pr list") cat "$TMP/prs" 2>/dev/null ;;
  "pr checks") exit 0 ;;
  "pr create") printf '1\tt-0001-greeting\topen\tT-0001: add a greeting\n' >>"$TMP/prs"; echo "https://example.invalid/pr/1" ;;
  "pr merge") : >"$TMP/prs" ;;
  *) exit 0 ;;
esac
EOF
chmod +x "$TMP/bin/gh"

# --- the owner's minimal example repository ---
git init -q --bare "$TMP/origin.git"
git -C "$TMP/origin.git" symbolic-ref HEAD refs/heads/main
git clone -q "$TMP/origin.git" "$TMP/app" 2>/dev/null
cd "$TMP/app" || exit 1
git symbolic-ref HEAD refs/heads/main
printf '#!/usr/bin/env bash\necho hello\n' >greet.sh
chmod +x greet.sh
git add -A && git commit -qm "initial app"
git push -q -u origin main

# --- setup: scaffold, configure the project checks and the team settings ---
out=$(bash "$SCAFFOLD" --with-workflow 2>&1)
expect_out "create     work/README.md" "scaffold"
cat >scripts/ci-project <<'EOF'
#!/usr/bin/env bash
# Project checks for the example app.
set -euo pipefail
[ "$(./greet.sh)" = "hello" ] || [ "$(./greet.sh)" = "hello, owner" ]
EOF
sed -e "s#^gh_cmd=.*#gh_cmd=$TMP/bin/gh#" -e 's/^merge_policy=.*/merge_policy=agent/' .engineering-team/config >c && mv c .engineering-team/config
git add -A && git commit -qm "Set up the engineering team" && git push -q origin main
out=$(scripts/ci-local 2>&1)
expect_out "ci-local: PASS" "ci-local passes after setup"

# --- executive: contract in a task worktree ---
git fetch -q origin
git worktree add -q .worktrees/T-0001 -b t-0001-greeting origin/main
cd .worktrees/T-0001 || exit 1
mkdir -p work/tasks/T-0001-greeting
sed -e 's/^id: T-NNNN/id: T-0001/' -e 's/^title: .*/title: Greet the owner by name/' -e 's/^status: ready /status: in-progress /' \
  -e 's/^objective: .*/objective: INIT-001/' "$TEMPLATES/contract.md" >work/tasks/T-0001-greeting/contract.md
check ../../scripts/work-check lint
git add -A && git commit -qm "T-0001: contract" && git push -q -u origin t-0001-greeting

# --- "another machine" can already see the in-flight task from the remote alone ---
git clone -q "$TMP/origin.git" "$TMP/laptop" 2>/dev/null
(cd "$TMP/laptop" && sed "s#^gh_cmd=.*#gh_cmd=$TMP/bin/gh#" .engineering-team/config >/dev/null)
out=$(cd "$TMP/laptop" && scripts/team-status 2>&1)
expect_out "T-0001  in-progress  t-0001-greeting" "fresh clone sees the in-flight task"
expect_out "T-0001 has no local worktree on this machine" "fresh clone knows it has no worktree"

# --- worker: implement, result, in-review, PR ---
printf '#!/usr/bin/env bash\necho "hello, owner"\n' >greet.sh
sed -e 's/^task: T-NNNN/task: T-0001/' -e 's/^author: .*/author: worker/' "$TEMPLATES/result.md" >work/tasks/T-0001-greeting/result.md
sed 's/^status: in-progress /status: in-review /' work/tasks/T-0001-greeting/contract.md >c && mv c work/tasks/T-0001-greeting/contract.md
git add -A && git commit -qm "T-0001: greet the owner" && git push -q origin t-0001-greeting
out=$("$TMP/bin/gh" pr create --title "T-0001: add a greeting")
expect_out "example.invalid/pr/1" "PR opened"
# Scope creep is caught: editing the contract beyond status fails contract-diff.
sed 's/^title: .*/title: Greet everyone/' work/tasks/T-0001-greeting/contract.md >"$TMP/creep"
cp work/tasks/T-0001-greeting/contract.md "$TMP/orig" && cp "$TMP/creep" work/tasks/T-0001-greeting/contract.md
out=$(../../scripts/work-check contract-diff "$(git rev-parse HEAD)" 2>&1)
expect_out "changed; only the 'status:' line may differ" "contract-diff catches scope changes"
cp "$TMP/orig" work/tasks/T-0001-greeting/contract.md

# --- reviewer: verifies the pushed head and writes verification.md (uncommitted) ---
reviewed=$(git rev-parse HEAD)
[ "$(./greet.sh)" = "hello, owner" ] && ok || not_ok "reviewer's own evidence"
sed -e 's/^task: T-NNNN/task: T-0001/' -e 's/^reviewer: .*/reviewer: reviewer/' -e 's/^model: .*/model: other-family-model/' \
  -e "s/^reviewed_head: .*/reviewed_head: $reviewed/" -e 's/^verdict: fail /verdict: pass /' "$TEMPLATES/verification.md" >work/tasks/T-0001-greeting/verification.md

# The gate refuses while verification is uncommitted and the status is not done.
out=$(scripts/work-check review-gate T-0001 2>&1)
expect_out "do not merge" "gate before the author commits the verdict"

# --- worker: commit the verdict unchanged, status done, gate, merge ---
sed 's/^status: in-review /status: done /' work/tasks/T-0001-greeting/contract.md >c && mv c work/tasks/T-0001-greeting/contract.md
git add -A && git commit -qm "T-0001: verification" && git push -q origin t-0001-greeting
out=$(scripts/work-check review-gate T-0001 2>&1)
expect_out "merge: agent" "gate allows the agent to merge"
# A change after the review would need a new review.
echo "# late change" >>greet.sh
git commit -qam "late" && out=$(scripts/work-check review-gate T-0001 2>&1)
expect_out "greet.sh: changed after the reviewed commit" "late change caught"
git reset -q --hard HEAD~1
out=$(scripts/ci-local 2>&1)
expect_out "ci-local: PASS" "ci-local passes on the task branch (merged with main)"

# Squash merge, as gh pr merge --squash --delete-branch would.
cd "$TMP/app" || exit 1
git merge -q --squash t-0001-greeting && git commit -qm "T-0001: greet the owner (#1)"
git push -q origin main
git push -q origin --delete t-0001-greeting
"$TMP/bin/gh" pr merge 1 --squash
check scripts/work-check lint
git worktree remove .worktrees/T-0001

# --- executive: handoff through a records commit ---
cat >work/HANDOFF.md <<'EOF'
# Executive handoff

Last updated: 2026-12-03 (T-0001 merged)

## Current focus

INIT-001: greet people properly.

## In-flight work

None.

## Pending owner decisions

None.

## Next actions

1. Ask the owner whether to localize the greeting.

## Running unattended

Nothing.
EOF
git add -A && git commit -qm "records: handoff" && git push -q origin main

# --- another machine resumes from the repository alone ---
cd "$TMP/laptop" || exit 1
sed "s#^gh_cmd=.*#gh_cmd=$TMP/bin/gh#" .engineering-team/config >/dev/null
git pull -q origin main 2>/dev/null
out=$(scripts/team-status 2>&1)
expect_out "T-0001   done         worker     Greet the owner by name" "board after merge"
expect_out "handoff:    Last updated: 2026-12-03 (T-0001 merged)" "handoff visible"
expect_out "== in-flight task branches (pushed to origin, not merged into origin/main) ==
(none)" "nothing in flight"
expect_out "merge_policy=agent" "settings visible"
grep -q 'Ask the owner whether to localize' work/HANDOFF.md && ok || not_ok "next action recorded"

echo "e2e lifecycle: $passed checks passed, $failed failed"
[ "$failed" -eq 0 ]
