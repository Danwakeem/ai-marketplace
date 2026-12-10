#!/usr/bin/env bash
# Behavioral tests for scripts/ci-local on temporary git repositories. The script
# under test runs with the same bash as this suite.
set -u
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
unset GITHUB_EVENT_NAME GITHUB_REF_NAME # set when this suite runs in Actions

HERE=$(cd "$(dirname "$0")" && pwd)
TMP=$(mktemp -d) || exit 1
trap 'chmod -R u+rwx "$TMP" 2>/dev/null; rm -rf "$TMP"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$TMP/work"
export TMPDIR="$TMP/work" # so leftover temporary directories are visible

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
# expect_clean LABEL: no temporary worktree or directory left, checkout untouched.
expect_clean() {
  if [ "$(git worktree list | wc -l | tr -d ' ')" = 1 ] && [ -z "$(ls -A "$TMPDIR")" ] &&
    [ "$(git rev-parse HEAD)" = "$before" ]; then
    ok
  else
    not_ok "$1: leftover worktree or temporary directory, or HEAD moved"
  fi
}

run() {
  before=$(git rev-parse HEAD)
  out=$("$BASH" scripts/ci-local "$@" 2>&1)
  code=$?
}

commit() { git add -A && git commit --quiet -m "$1"; }

contract() {
  cat <<'EOF'
---
id: T-0001
title: Fixture
status: in-progress
objective: INIT-001
assignee: worker
reviewer: reviewer
decisions: [D-0001]
---

## Objective
## Rationale
## Relevant decisions
## Scope
## Non-goals
## Acceptance criteria
## Dependencies
## Budget / stopping condition
EOF
}

# project_checks STATUS: a scripts/ci-project that logs its run and exits STATUS.
project_checks() {
  # shellcheck disable=SC2016 # $PWD is for the generated script
  printf '#!/usr/bin/env bash\necho "project checks ran in $PWD"\nexit %s\n' "$1" >scripts/ci-project
  chmod +x scripts/ci-project
}

# new_repo: a repository with a passing 'main' (also origin/main), on 'branch'.
n=0
new_repo() {
  n=$((n + 1))
  mkdir -p "$TMP/repo$n/scripts" "$TMP/repo$n/work/tasks/T-0001-a"
  cd "$TMP/repo$n" || exit 1
  git init --quiet
  git config user.name test
  git config user.email test@example.invalid
  git config commit.gpgsign false
  git symbolic-ref HEAD refs/heads/main
  cp "$HERE/ci-local" "$HERE/work-check" scripts/
  printf '#!/usr/bin/env bash\nexit 0\n' >scripts/work-check.test.sh
  project_checks 0
  contract >work/tasks/T-0001-a/contract.md
  echo base >file.txt
  commit base
  git update-ref refs/remotes/origin/main HEAD
  git checkout --quiet -b branch
  echo change >other.txt
  commit change
}

# fails LABEL STEP: the run exits 1, names STEP in a FAIL line and cleans up.
fails() {
  run
  expect_code 1 "$1"
  expect_out "FAIL  $2" "$1"
  expect_out "ci-local: FAIL" "$1"
  expect_out "PASS  " "$1: other steps still reported"
  expect_clean "$1"
}

# --- passing runs ---
new_repo
run
expect_code 0 "clean branch"
expect_out "PASS  1 lint (default bash)" "clean branch"
expect_out "PASS  2 tests (default bash)" "clean branch"
expect_out "N/A  3 lint and tests (/bin/bash 3.x)" "clean branch" # opt-in only
expect_out "PASS  4 shellcheck" "clean branch"
expect_out "PASS  5 contract-diff" "clean branch"
expect_out "PASS  6 project checks (scripts/ci-project)" "clean branch"
case $out in
  *"project checks ran in "*/ci-local.*/merge*) ok ;;
  *) not_ok "clean branch: project checks run in the merged tree" ;;
esac
expect_out "base:       $(git rev-parse origin/main)" "header base"
expect_out "head:       $(git rev-parse HEAD)" "header head"
case $out in
  *"merge:      none"*) not_ok "header: no merge commit" ;;
  *) ok ;;
esac
expect_clean "clean branch"

git checkout --quiet main
run
expect_code 0 "HEAD equal to base"
expect_out "base:       $(git rev-parse main)" "HEAD equal to base"
expect_out "merge:      none" "HEAD equal to base"
expect_clean "HEAD equal to base"

git checkout --quiet branch
echo dirty >>other.txt
run
expect_out "WARNING: uncommitted changes are NOT tested" "dirty tree"

# --- each failure type ---
new_repo
sed 's/^status: .*/status: bogus/' work/tasks/T-0001-a/contract.md >c && mv c work/tasks/T-0001-a/contract.md
commit lint
fails "lint violation" "1 lint (default bash)"

new_repo
printf '#!/usr/bin/env bash\nexit 1\n' >scripts/work-check.test.sh
commit test
fails "failing test" "2 tests (default bash)"

new_repo
rm scripts/work-check.test.sh
commit notests
fails "no test suites" "2 tests (default bash)"

new_repo
# shellcheck disable=SC2016 # the fixture needs a literal $1
printf '#!/usr/bin/env bash\necho $1\n' >scripts/finding
commit finding
fails "shellcheck finding" "4 shellcheck"

new_repo
echo "extra scope" >>work/tasks/T-0001-a/contract.md
commit scope
fails "contract edit" "5 contract-diff"

# The checks see the merged tree: a violation that exists only on the base fails.
new_repo
git checkout --quiet main
# shellcheck disable=SC2016
printf '#!/usr/bin/env bash\necho $1\n' >scripts/finding
commit finding-on-main
git update-ref refs/remotes/origin/main HEAD
git checkout --quiet branch
fails "violation only on base" "4 shellcheck"

new_repo
echo branch >file.txt
commit branch-side
git checkout --quiet main
echo main >file.txt
commit main-side
git checkout --quiet branch
run --base main
expect_code 1 "merge conflict"
expect_out "Conflicting files:
  file.txt" "merge conflict"
expect_clean "merge conflict"

# A PATH holding the needed tools but no shellcheck.
mkdir "$TMP/bin"
for tool in awk bash cat chmod cmp dd git grep head mktemp rm sed sort tail tr wc; do
  ln -s "$(command -v "$tool")" "$TMP/bin/$tool"
done
new_repo
before=$(git rev-parse HEAD)
out=$(PATH=$TMP/bin "$BASH" scripts/ci-local 2>&1)
code=$?
expect_code 1 "shellcheck missing"
expect_out "FAIL  4 shellcheck" "shellcheck missing"
expect_out "install: brew install shellcheck" "shellcheck missing"
expect_out "PASS  1 lint" "shellcheck missing"
expect_clean "shellcheck missing"

# --- step 6: project checks ---
new_repo
project_checks 1
commit failing-project
fails "failing project checks" "6 project checks (scripts/ci-project)"

new_repo
rm scripts/ci-project
commit no-project
run
expect_code 1 "project checks missing"
expect_out "FAIL  6 project checks" "project checks missing"
expect_out "set project_checks=none" "project checks missing hint"
expect_clean "project checks missing"

new_repo
chmod -x scripts/ci-project
commit not-executable
run
expect_code 1 "project checks not executable"
expect_out "is not executable" "project checks not executable"

new_repo
rm scripts/ci-project
mkdir -p .engineering-team
printf '# no project code yet\nproject_checks = none\n' >.engineering-team/config
commit opt-out
run
expect_code 0 "project_checks=none"
expect_out "N/A  6 project checks" "project_checks=none"

new_repo
mkdir -p .engineering-team checks
printf 'project_checks=checks/run\n' >.engineering-team/config
printf '#!/usr/bin/env bash\necho custom checks\n' >checks/run
chmod +x checks/run
commit custom
run
expect_code 0 "custom project_checks path"
expect_out "custom checks" "custom project_checks path"

new_repo
mkdir -p .engineering-team
printf 'project_checks=/bin/true\n' >.engineering-team/config
commit absolute
run
expect_code 1 "absolute project_checks path"
expect_out "must be a path inside the repository" "absolute project_checks path"

# --- step 4 only checks shell scripts ---
new_repo
# shellcheck disable=SC2016 # a literal $x: the file is not shell
printf '#!/usr/bin/env python3\nprint("not shell") if True else $x\n' >scripts/tool
printf 'not a script at all\n' >scripts/notes.txt
commit non-shell
run
expect_code 0 "non-shell files in scripts/"
expect_out "PASS  4 shellcheck" "non-shell files in scripts/"

# --- main branch and remote come from the config ---
new_repo
git checkout --quiet main
git branch -m main trunk
mkdir -p .engineering-team
printf 'main_branch=trunk\nremote=upstream\n' >.engineering-team/config
commit config
git update-ref refs/remotes/upstream/trunk HEAD
git update-ref -d refs/remotes/origin/main
git checkout --quiet branch
git merge --quiet --no-edit trunk
run
expect_code 0 "configured main branch and remote"
expect_out "base:       $(git rev-parse upstream/trunk)" "configured base"
run --no-merge
expect_code 0 "configured: branch context uses upstream/trunk"
git checkout --quiet trunk
echo "extra scope" >>work/tasks/T-0001-a/contract.md
commit scope-on-trunk
run --no-merge
expect_code 1 "configured: on trunk the base is HEAD^1"
expect_out "FAIL  5 contract-diff" "configured: on trunk"

# --- --no-merge: which base the contract guard uses ---
# A push run on a branch sees an edit made before the last commit, even after
# origin/main has moved on.
new_repo
fork=$(git rev-parse main)
echo "extra scope" >>work/tasks/T-0001-a/contract.md
commit scope
echo more >>other.txt
commit later
git checkout --quiet main
echo main >>file.txt
commit main-moves
git update-ref refs/remotes/origin/main HEAD
git checkout --quiet branch
GITHUB_EVENT_NAME=push
export GITHUB_EVENT_NAME
run --no-merge
expect_code 1 "push run contract edit"
expect_out "base:       $fork" "push run base is the merge-base"
expect_out "FAIL  5 contract-diff" "push run contract edit"

# A pull_request run uses HEAD^1 of the merge commit.
new_repo
git checkout --quiet --detach main
git merge --quiet --no-ff --no-edit branch
GITHUB_EVENT_NAME=pull_request
git update-ref refs/remotes/origin/main HEAD # would change a merge-base answer
run --no-merge
expect_code 0 "pull_request run"
expect_out "base:       $(git rev-parse main)" "pull_request base is HEAD^1"
expect_out "head:       $(git rev-parse branch)" "pull_request head"
expect_out "merge:      $(git rev-parse HEAD)" "pull_request merge"
unset GITHUB_EVENT_NAME

# On main itself the base is HEAD^1.
new_repo
git checkout --quiet main
echo "extra scope" >>work/tasks/T-0001-a/contract.md
commit scope-on-main
git update-ref refs/remotes/origin/main HEAD
run --no-merge
expect_code 1 "on main"
expect_out "base:       $(git rev-parse 'HEAD^1')" "on main base is HEAD^1"
expect_out "FAIL  5 contract-diff" "on main"

# Without origin/main the guard fails; it never silently picks another base.
new_repo
git update-ref -d refs/remotes/origin/main
run --no-merge
expect_code 1 "no origin/main"
expect_out "FAIL  5 contract-diff" "no origin/main"
expect_out "fetch-depth: 0" "no origin/main hint"

# The repository's first commit, pushed to main, has no HEAD^1; the guard passes
# because no earlier contract exists, while lint and the other steps still run.
n=$((n + 1))
mkdir -p "$TMP/repo$n/scripts" "$TMP/repo$n/work/tasks/T-0001-a"
cd "$TMP/repo$n" || exit 1
git init --quiet
git config user.name test
git config user.email test@example.invalid
git config commit.gpgsign false
git symbolic-ref HEAD refs/heads/main
cp "$HERE/ci-local" "$HERE/work-check" scripts/
printf '#!/usr/bin/env bash\nexit 0\n' >scripts/work-check.test.sh
project_checks 0
contract >work/tasks/T-0001-a/contract.md
commit first
run --no-merge --context main
expect_code 0 "first commit on main"
expect_out "PASS  5 contract-diff" "first commit on main"
expect_out "first commit of the repository" "first commit on main"
expect_out "PASS  1 lint (default bash)" "first commit on main: lint still runs"
# ...but a first commit with an invalid contract still fails lint.
sed 's/^status: .*/status: bogus/' work/tasks/T-0001-a/contract.md >c && mv c work/tasks/T-0001-a/contract.md
git add -A && git commit --quiet --amend --no-edit
run --no-merge --context main
expect_code 1 "first commit with a bad contract"
expect_out "FAIL  1 lint (default bash)" "first commit with a bad contract"

# A push is judged by its ref, not by where HEAD happens to be: a branch pushed
# at main's tip has changed nothing, even if main's last commit edited a contract.
new_repo
git checkout --quiet main
echo "extra scope" >>work/tasks/T-0001-a/contract.md
commit scope-on-main
git update-ref refs/remotes/origin/main HEAD
git checkout --quiet -b mirror-of-main
GITHUB_EVENT_NAME=push
GITHUB_REF_NAME=mirror-of-main
export GITHUB_EVENT_NAME GITHUB_REF_NAME
run --no-merge
expect_code 0 "branch push at main's tip"
expect_out "base:       $(git rev-parse HEAD)" "branch push at main's tip: merge-base"
GITHUB_REF_NAME=main
run --no-merge
expect_code 1 "push on main"
expect_out "base:       $(git rev-parse 'HEAD^1')" "push on main: HEAD^1"
unset GITHUB_EVENT_NAME GITHUB_REF_NAME
run --no-merge
expect_code 0 "local branch at main's tip"
run --no-merge --context main
expect_code 1 "--context main"
expect_out "FAIL  5 contract-diff" "--context main"
git checkout --quiet main
run --no-merge --context branch
expect_code 0 "--context branch"
run --no-merge --context bogus
expect_code 2 "unknown context"
run --context main
expect_code 2 "--context without --no-merge"

# --- cleanup of the temporary checkout ---
# readonly_suite [COMMAND]: a suite that leaves read-only and unreadable output,
# records where it ran, then runs COMMAND.
readonly_suite() {
  rm -f "$TMP/where"
  cat >scripts/work-check.test.sh <<EOF
#!/usr/bin/env bash
trap 'exit 1' INT
d=\$(mktemp -d ./out.XXXXXX) || exit 1
mkdir -p "\$d/readonly" "\$d/locked/inner"
: >"\$d/readonly/file"
: >"\$d/locked/inner/file"
chmod a-w "\$d/readonly/file" "\$d/readonly"
chmod 000 "\$d/locked"
pwd >"$TMP/where"
${1-}
EOF
  commit readonly
}
# expect_removed LABEL: the checkout the suite ran in no longer exists on disk.
expect_removed() {
  if [ -s "$TMP/where" ] && [ ! -e "$(cat "$TMP/where")" ]; then ok; else not_ok "$1: checkout left on disk"; fi
  expect_clean "$1"
}

new_repo
readonly_suite
run
expect_code 0 "read-only output"
expect_removed "read-only output"

new_repo
readonly_suite "exit 1"
run
expect_code 1 "read-only output, failing run"
expect_removed "read-only output, failing run"

new_repo
readonly_suite "sleep 20"
before=$(git rev-parse HEAD)
set -m
"$BASH" scripts/ci-local >"$TMP/interrupt.log" 2>&1 &
pid=$!
set +m
i=0
while [ ! -s "$TMP/where" ] && [ "$i" -lt 60 ]; do
  sleep 1
  i=$((i + 1))
done
kill -INT "-$pid"
wait "$pid"
code=$?
out=$(cat "$TMP/interrupt.log")
expect_code 130 "read-only output, interrupted"
expect_removed "read-only output, interrupted"

# If the checkout cannot be removed, a passing run must not report success.
new_repo
readonly_suite
mkdir "$TMP/badrm"
cat >"$TMP/badrm/rm" <<EOF
#!/usr/bin/env bash
# Refuses to remove the directory holding the checkout.
for a in "\$@"; do
  if [ -s "$TMP/where" ] && [ "\$a" -ef "\$(dirname "\$(cat "$TMP/where")")" ]; then
    echo "rm: \$a: refused" >&2
    exit 1
  fi
done
exec $(command -v rm) "\$@"
EOF
chmod +x "$TMP/badrm/rm"
before=$(git rev-parse HEAD)
out=$(PATH=$TMP/badrm:$PATH "$BASH" scripts/ci-local 2>&1)
code=$?
expect_code 1 "cleanup failure"
expect_out "FAIL: cleanup: could not remove" "cleanup failure"
if [ -s "$TMP/where" ]; then
  left=$(dirname "$(cat "$TMP/where")")
  chmod -R u+rwx "$left" 2>/dev/null
  rm -rf "$left"
fi

# --- usage ---
run --base no-such-ref
expect_code 2 "unknown base"
expect_out "not a commit: 'no-such-ref'" "unknown base"
run --base
expect_code 2 "--base without value"
run --bogus
expect_code 2 "unknown argument"

# --- interrupt during a step ---
new_repo
cat >scripts/work-check.test.sh <<EOF
#!/usr/bin/env bash
# Exits normally on SIGINT, as real suites with an INT trap do.
trap 'exit 1' INT
: >"$TMP/started"
sleep 20
EOF
commit slow
before=$(git rev-parse HEAD)
set -m # own process group, so SIGINT reaches it like Ctrl-C
"$BASH" scripts/ci-local >"$TMP/interrupt.log" 2>&1 &
pid=$!
set +m
i=0
while [ ! -f "$TMP/started" ] && [ "$i" -lt 60 ]; do
  sleep 1
  i=$((i + 1))
done
if [ "$(git worktree list | wc -l | tr -d ' ')" = 2 ]; then ok; else not_ok "interrupt: worktree exists mid-step"; fi
kill -INT "-$pid"
wait "$pid"
code=$?
out=$(cat "$TMP/interrupt.log")
expect_code 130 "interrupt"
expect_out "ci-local: interrupted" "interrupt"
expect_clean "interrupt"

# --- step 7: the review gate ---
gate="7 review gate"
t=work/tasks/T-0002-b
# The shellcheck step is covered above; a stub keeps these runs short.
mkdir "$TMP/stubbin"
printf '#!/usr/bin/env bash\nexit 0\n' >"$TMP/stubbin/shellcheck"
chmod +x "$TMP/stubbin/shellcheck"
saved_path=$PATH
PATH="$TMP/stubbin:$PATH"
# gated_repo: new_repo whose branch holds a task T-0002 reviewed and set to done.
gated_repo() {
  new_repo
  mkdir -p "$t"
  contract | sed 's/^id: .*/id: T-0002/;s/^status: .*/status: in-review/' >"$t/contract.md"
  echo "done" >"$t/result.md"
  commit "T-0002: work"
  reviewed=$(git rev-parse HEAD)
  printf -- '---\nverdict: pass\nmodel: test\nreviewed_head: %s\n---\n' "$reviewed" >"$t/verification.md"
  sed 's/^status: .*/status: done/' "$t/contract.md" >c && mv c "$t/contract.md"
  commit "T-0002: verification"
}

new_repo
run
expect_code 0 "no task changed"
expect_out "N/A  $gate" "no task changed"
expect_out "the branch changes no task directory" "no task changed"

new_repo
echo note >work/tasks/T-0001-a/result.md
commit "task not done"
echo more >>other.txt
commit more
run
expect_code 0 "task not done"
expect_out "T-0001 is 'in-progress', not done; review-gate not applied" "task not done"

gated_repo
run
expect_code 0 "reviewed task"
expect_out "PASS  $gate" "reviewed task"
expect_out "merge: owner (merge_policy is 'owner')" "merge: owner is printed, not a failure"
expect_clean "reviewed task"
run --no-merge
expect_code 0 "reviewed task, local --no-merge"
expect_out "PASS  $gate" "reviewed task, local --no-merge"
expect_clean "reviewed task, local --no-merge"

echo sneaky >>other.txt
commit "after review"
fails "file changed after review" "$gate"
expect_out "other.txt: changed after the reviewed commit" "file changed after review: named"
run --no-merge
expect_code 1 "file changed after review, --no-merge"
expect_out "FAIL  $gate" "file changed after review, --no-merge"
expect_clean "file changed after review, --no-merge"

# A pull_request run judges the PR head, not GitHub's merge commit: main moving
# on after the review is not a change to the PR.
gated_repo
git checkout --quiet main
echo main >>file.txt
commit main-moves
git update-ref refs/remotes/origin/main HEAD
git checkout --quiet --detach main
git merge --quiet --no-ff --no-edit branch
export GITHUB_EVENT_NAME=pull_request
run --no-merge
expect_code 0 "pull_request: main moved after review"
expect_out "PASS  $gate" "pull_request: main moved after review"
expect_clean "pull_request: main moved after review"
git checkout --quiet branch
echo sneaky >>other.txt
commit "after review"
git checkout --quiet --detach main
git merge --quiet --no-ff --no-edit branch
run --no-merge
expect_code 1 "pull_request: changed after review"
expect_out "other.txt: changed after the reviewed commit" "pull_request: changed after review"
# A pull_request run without a merge commit cannot find the head: fail.
git checkout --quiet main
run --no-merge
expect_code 1 "pull_request without a merge commit"
expect_out "FAIL  $gate" "pull_request without a merge commit"
unset GITHUB_EVENT_NAME

# A push run judges the pushed commit, even when it is itself a merge of main.
gated_repo
git checkout --quiet main
echo main >>file.txt
commit main-moves
git update-ref refs/remotes/origin/main HEAD
git checkout --quiet branch
git merge --quiet --no-ff --no-edit main
export GITHUB_EVENT_NAME=push GITHUB_REF_NAME=branch
run --no-merge
expect_code 1 "push: main merged in after review"
expect_out "file.txt: changed after the reviewed commit" "push: main merged in after review"
# After the squash merge there is no PR left, and reviewed_head is gone.
export GITHUB_REF_NAME=main
git checkout --quiet main
git merge --quiet --squash branch >/dev/null
commit squashed
git update-ref refs/remotes/origin/main HEAD
run --no-merge
expect_code 0 "push on main"
expect_out "N/A  $gate" "push on main"
expect_out "no pull request to gate" "push on main: says why"
unset GITHUB_EVENT_NAME GITHUB_REF_NAME

# Every changed task is gated, not just the first.
gated_repo
echo more >>work/tasks/T-0001-a/contract.md
sed 's/^status: .*/status: done/' work/tasks/T-0001-a/contract.md >c && mv c work/tasks/T-0001-a/contract.md
echo "done" >work/tasks/T-0001-a/result.md
commit "another done task, unverified"
run --no-merge
expect_code 1 "two tasks"
expect_out "work/tasks/T-0001-a/verification.md: missing" "two tasks: the first"
expect_out "work/tasks/T-0001-a/contract.md: changed after the reviewed commit" "two tasks: the second"

# Without origin/main the gate fails; it never reports that there is nothing to do.
gated_repo
git update-ref -d refs/remotes/origin/main
run --no-merge
expect_code 1 "gate without origin/main"
expect_out "FAIL  $gate" "gate without origin/main"

# A directory work-check could confuse with another task is refused.
gated_repo
cp -R "$t" work/tasks/T-0002extra
commit "odd name"
run --no-merge
expect_code 1 "odd task directory name"
expect_out "work/tasks/T-0002extra: not named" "odd task directory name"

gated_repo
git mv "$t" kept
ln -s ../../kept "$t"
commit "symlinked task"
run --no-merge
expect_code 1 "symlinked task directory"
expect_out "$t: a task directory must not be a symlink" "symlinked task directory"

# A done task that is renamed or removed is still found.
gated_repo
git mv "$t" work/tasks/T-0002-c
sed 's/^reviewer: .*/reviewer: none/' work/tasks/T-0002-c/contract.md >c && mv c work/tasks/T-0002-c/contract.md
git rm -qf work/tasks/T-0002-c/verification.md
echo sneaky >>other.txt
commit "renamed, review dropped"
run --no-merge
expect_code 1 "renamed task, reviewer none"
expect_out "the reviewer was lowered to 'none' in a task whose directory was renamed" "renamed task, reviewer none"

# Added and removed on the branch: the net diff has no trace of it.
gated_repo
git rm -qr "$t"
echo keep >work/tasks/.keep
commit "task removed"
run --no-merge
expect_code 1 "branch-added done task removed"
expect_out "FAIL  $gate" "branch-added done task removed"
expect_out "its record has been removed" "branch-added done task removed"

new_repo
echo keep >work/tasks/.keep
commit "not a task"
run --no-merge
expect_out "the changed paths under work/tasks/ belong to no task" "a file directly under work/tasks"
expect_out "PASS  $gate" "a file directly under work/tasks"

# An unfinished task with a space in its directory name is left alone.
new_repo
mkdir "work/tasks/T-0003-review gate"
contract | sed 's/^id: .*/id: T-0003/;s/^status: .*/status: in-review/' >"work/tasks/T-0003-review gate/contract.md"
echo "done" >"work/tasks/T-0003-review gate/result.md"
commit "space in the name"
run --no-merge
expect_code 0 "space in a task directory name"
expect_out "T-0003 is 'in-review', not done; review-gate not applied" "space in a task directory name"


# A branch cannot name its own main branch: it must agree with the PR's base.
gated_repo
mkdir -p .engineering-team
printf 'remote=origin\nmain_branch=branch\nmerge_policy=agent\n' >.engineering-team/config
commit "point main at the branch"
git update-ref refs/remotes/origin/branch HEAD
git checkout --quiet main
mkdir -p .engineering-team
printf 'remote=origin\nmain_branch=main\n' >.engineering-team/config
commit "main has a config"
git update-ref refs/remotes/origin/main HEAD
git checkout --quiet --detach main
git merge --quiet --no-ff --no-edit -X theirs branch
export GITHUB_EVENT_NAME=pull_request
run --no-merge
expect_code 1 "pull_request: branch names its own main"
expect_out "remote and main_branch name origin/branch, but the base" "pull_request: branch names its own main"
expect_out "FAIL  $gate" "pull_request: branch names its own main"
unset GITHUB_EVENT_NAME

# A task edited and fully reverted on the branch is not gated (it has no
# reviewed_head, like any task done before the review gate existed).
new_repo
git checkout --quiet main
mkdir -p work/tasks/T-0005-old
contract | sed 's/^id: .*/id: T-0005/;s/^status: .*/status: done/;s/^reviewer: .*/reviewer: reviewer/' >work/tasks/T-0005-old/contract.md
echo "done" >work/tasks/T-0005-old/result.md
printf -- '---\nverdict: pass\n---\n' >work/tasks/T-0005-old/verification.md
commit "an old done task"
git update-ref refs/remotes/origin/main HEAD
git checkout --quiet branch
git merge --quiet --no-edit main
echo typo >>work/tasks/T-0005-old/result.md
commit "edit an old task"
git revert --no-edit HEAD >/dev/null
run --no-merge
expect_code 0 "old task edited and reverted"
expect_out "T-0005: back as it was at the fork; review-gate not applied" "old task edited and reverted"
echo typo >>work/tasks/T-0005-old/result.md
commit "edit an old task again"
run --no-merge
expect_code 1 "old task edited"
expect_out "no reviewed_head" "old task edited"

# The gate follows remote and main_branch from the config.
gated_repo
git checkout --quiet main
mkdir -p .engineering-team
printf 'remote=upstream\nmain_branch=main\n' >.engineering-team/config
commit "config"
git update-ref refs/remotes/upstream/main HEAD
git update-ref -d refs/remotes/origin/main
git checkout --quiet branch
git merge --quiet --no-edit main
reviewed=$(git rev-parse HEAD)
printf -- '---\nverdict: pass\nmodel: test\nreviewed_head: %s\n---\n' "$reviewed" >"$t/verification.md"
commit "re-verified"
run
expect_code 0 "gate with upstream/main"
expect_out "PASS  $gate" "gate with upstream/main"
echo sneaky >>other.txt
commit "after review"
run
expect_code 1 "gate with upstream/main: change after review"
expect_out "other.txt: changed after the reviewed commit" "gate with upstream/main: change after review"
PATH=$saved_path

echo "ci-local tests (bash $BASH_VERSION): $passed checks passed, $failed failed"
[ "$failed" -eq 0 ]
