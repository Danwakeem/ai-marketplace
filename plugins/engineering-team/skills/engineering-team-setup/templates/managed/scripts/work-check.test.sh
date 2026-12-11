#!/usr/bin/env bash
# Behavioral tests for scripts/work-check. The script under test runs with the
# same bash as this suite, so '/bin/bash work-check.test.sh' really tests 3.2.
set -u

SCRIPT=$(cd "$(dirname "$0")" && pwd)/work-check
TMP=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP"' EXIT
trap 'exit 1' HUP INT TERM

passed=0
failed=0

summary() { echo "work-check tests (bash $BASH_VERSION): $passed checks passed, $failed failed"; }

ok() { passed=$((passed + 1)); }
not_ok() {
  failed=$((failed + 1))
  echo "FAIL: $1"
  printf '%s\n' "$out" | sed 's/^/    /'
}

# run ARGS...: sets $out (stdout+stderr) and $code.
run() {
  out=$("$BASH" "$SCRIPT" "$@" 2>&1)
  code=$?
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

# new_case: fresh fixture directory in $D.
n=0
new_case() {
  n=$((n + 1))
  D=$TMP/case$n
  mkdir -p "$D"
}

# task NAME ID STATUS REVIEWER: write a valid contract (plus nothing else).
task() {
  mkdir -p "$D/$1"
  cat >"$D/$1/contract.md" <<EOF
---
id: $2
title: Title of $1
status: $3            # trailing comment
objective: INIT-001
assignee: worker
reviewer: $4
decisions: [D-0001, D-0006]
---

## Objective
## Scope
## Acceptance criteria
## Budget / stopping condition
EOF
}
result() { echo "done" >"$D/$1/result.md"; }
verification() { printf -- '---\ntask: x\nverdict: %s   # note\n---\n' "$2" >"$D/$1/verification.md"; }
# edit NAME SED-EXPRESSION: mutate a contract.
edit() {
  sed "$2" "$D/$1/contract.md" >"$D/edit.tmp" && mv "$D/edit.tmp" "$D/$1/contract.md"
}

# rejects LABEL FILE MESSAGE: lint of $D fails naming FILE and the problem.
rejects() {
  run lint "$D"
  expect_code 1 "$1"
  expect_out "$D/$2: $3" "$1"
}

# --- valid records ---
new_case
task T-0001-a T-0001 proposed reviewer
task T-0002-b T-0002 in-review owner
result T-0002-b
task T-0003-c T-0003 "done" reviewer
result T-0003-c
verification T-0003-c pass
task T-0004-d T-0004 "done" owner
result T-0004-d
verification T-0004-d pass-with-notes
task T-0005-e T-0005 "done" none
result T-0005-e
i=5
for s in ready in-progress blocked escalated cancelled; do
  i=$((i + 1))
  id=$(printf 'T-%04d' "$i")
  task "$id-s" "$id" "$s" reviewer
done
run lint "$D"
expect_code 0 "valid records"
expect_out "10 task(s) ok" "valid records"

new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a "s/\$/$(printf '\r')/"
run lint "$D/"
expect_code 0 "CRLF contract and trailing slash on DIR"

new_case
run lint "$D"
expect_code 0 "empty task directory"

# --- rule 1: contract and frontmatter ---
new_case
mkdir "$D/T-0001-a"
rejects "rule 1 no contract" T-0001-a/contract.md "missing or unreadable contract.md"

new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a '1d'
rejects "rule 1 no opening ---" T-0001-a/contract.md "must start with a frontmatter block"

new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a '2,$ s/^---$//'
rejects "rule 1 unclosed block" T-0001-a/contract.md "must start with a frontmatter block"

# --- rule 2: required fields ---
for key in id title status objective assignee reviewer decisions; do
  new_case
  task T-0001-a T-0001 ready reviewer
  edit T-0001-a "/^$key:/d"
  rejects "rule 2 absent $key" T-0001-a/contract.md "frontmatter field '$key' is missing or empty"
done
for empty in 'title:' 'title: ""' 'title: # only a comment' 'decisions: []'; do
  new_case
  task T-0001-a T-0001 ready reviewer
  edit T-0001-a "s/^${empty%%:*}:.*/$empty/"
  rejects "rule 2 empty '$empty'" T-0001-a/contract.md "frontmatter field '${empty%%:*}' is missing or empty"
done
new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a '/^objective:/d'
echo "objective: only in the body" >>"$D/T-0001-a/contract.md"
rejects "rule 2 body text is not frontmatter" T-0001-a/contract.md "frontmatter field 'objective'"

# --- rule 3: ids ---
for bad in T-1 T-00001 X-0001 T-00a1; do
  new_case
  task T-0001-a "$bad" ready reviewer
  rejects "rule 3 format $bad" T-0001-a/contract.md "id '$bad' must be 'T-' followed by four digits"
done
new_case
task T-0001-a T-0002 ready reviewer
rejects "rule 3 mismatch" T-0001-a/contract.md "id 'T-0002' does not match the directory name prefix"

new_case
task T-0001-a T-0001 ready reviewer
task T-0001-b T-0001 ready reviewer
rejects "rule 3 duplicate" T-0001-b/contract.md "duplicate id 'T-0001', already used by $D/T-0001-a/contract.md"

# --- rules 4 and 5: enumerations ---
for bad in finished Done 'ready done'; do
  new_case
  task T-0001-a T-0001 "$bad" reviewer
  rejects "rule 4 '$bad'" T-0001-a/contract.md "invalid status '$bad'"
done
new_case
task T-0001-a T-0001 ready worker
rejects "rule 5" T-0001-a/contract.md "invalid reviewer 'worker'"

# --- rule 6: headings ---
for heading in Objective Scope 'Acceptance criteria' 'Budget \/ stopping condition'; do
  new_case
  task T-0001-a T-0001 ready reviewer
  edit T-0001-a "/^## $heading\$/d"
  # shellcheck disable=SC1003 # tr gets a literal backslash, not a quote escape
  rejects "rule 6 $heading" T-0001-a/contract.md "missing heading '## $(printf '%s' "$heading" | tr -d '\\')'"
done
new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a 's/^## Scope$/```\
## Scope\
```/'
rejects "rule 6 heading only inside code fence" T-0001-a/contract.md "missing heading '## Scope'"

# --- risk: optional; boundary needs a threat model ---
new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a 's/^reviewer: .*/&\
risk: high/'
rejects "risk unknown" T-0001-a/contract.md "invalid risk 'high'"
new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a 's/^reviewer: .*/&\
risk: boundary/'
rejects "risk boundary without a threat model" T-0001-a/contract.md "missing heading '## Threat model', required when risk is 'boundary'"

new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a 's/^## Scope$/~~~markdown\
## Scope\
~~~/'
rejects "rule 6 heading only inside tilde fence" T-0001-a/contract.md "missing heading '## Scope'"

# A fence is closed only by its own kind, so the '```' line here is content.
new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a 's/^## Scope$/~~~\
```\
## Scope\
~~~/'
rejects "rule 6 backticks inside tilde fence" T-0001-a/contract.md "missing heading '## Scope'"

new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a 's/^## Scope$/~~~\
example\
~~~\
## Scope/'
run lint "$D"
expect_code 0 "heading after a closed tilde fence"

# --- UTF-8 byte order mark ---
new_case
task T-0001-a T-0001 ready reviewer
{ printf '\357\273\277'; cat "$D/T-0001-a/contract.md"; } >"$D/bom.tmp"
mv "$D/bom.tmp" "$D/T-0001-a/contract.md"
rejects "BOM" T-0001-a/contract.md "starts with a UTF-8 byte order mark (BOM); save it without one"

# --- rule 7: result.md ---
for s in in-review "done"; do
  new_case
  task T-0001-a T-0001 "$s" none
  rejects "rule 7 $s" T-0001-a/result.md "missing, but required when status is '$s'"
done

# --- rule 8: verification.md ---
new_case
task T-0001-a T-0001 "done" reviewer
result T-0001-a
rejects "rule 8 absent" T-0001-a/verification.md "missing, but required"

for verdict in fail '' passed; do
  new_case
  task T-0001-a T-0001 "done" owner
  result T-0001-a
  verification T-0001-a "$verdict"
  rejects "rule 8 verdict '$verdict'" T-0001-a/verification.md "verdict is '$verdict'"
done

new_case
task T-0001-a T-0001 "done" reviewer
result T-0001-a
echo "verdict: pass" >"$D/T-0001-a/verification.md"
rejects "rule 8 verdict outside frontmatter" T-0001-a/verification.md "must start with a frontmatter block"

# --- all violations reported in one run ---
new_case
task T-0001-a T-0001 bogus nobody
edit T-0001-a '/^## Scope$/d'
mkdir "$D/T-0002-b"
task T-0003-c T-0003 "done" reviewer
run lint "$D"
expect_code 1 "multiple violations"
expect_out "invalid status 'bogus'" "multiple violations"
expect_out "invalid reviewer 'nobody'" "multiple violations"
expect_out "missing heading '## Scope'" "multiple violations"
expect_out "T-0002-b/contract.md: missing" "multiple violations"
expect_out "T-0003-c/result.md: missing" "multiple violations"
expect_out "T-0003-c/verification.md: missing" "multiple violations"
expect_out "6 violation(s) in 3 task(s)" "multiple violations"

# --- board ---
new_case
task T-0001-a T-0001 "done" none
task T-0002-b T-0002 ready reviewer
task T-0003-c T-0003 in-progress reviewer
task T-0004-d T-0004 ready reviewer
edit T-0004-d 's/^title:.*/title: "Fix issue #12 with 100% \&  spaces"/'
mkdir "$D/T-0005-e"
run board "$D"
expect_code 0 "board"
# Sorted by lifecycle status, then id; broken records still listed, last.
want="ID       STATUS       ASSIGNEE   TITLE
T-0002   ready        worker     Title of T-0002-b
T-0004   ready        worker     Fix issue #12 with 100% &  spaces
T-0003   in-progress  worker     Title of T-0003-c
T-0001   done         worker     Title of T-0001-a
T-0005-e ?            ?          (no readable contract; run lint)"
if [ "$out" = "$want" ]; then ok; else not_ok "board lines and order"; fi

# --- usage and exit codes ---
run
expect_code 2 "no arguments"
expect_out "Usage: work-check" "no arguments"
for flag in -h --help; do
  run "$flag"
  expect_code 0 "$flag"
  expect_out "Usage: work-check" "$flag"
done
run frobnicate
expect_code 2 "unknown command"
expect_out "unknown command 'frobnicate'" "unknown command"
for cmd in lint board; do
  run "$cmd" "$TMP/nope"
  expect_code 2 "$cmd missing DIR"
  expect_out "no such directory" "$cmd missing DIR"
  run "$cmd" "$TMP" extra
  expect_code 2 "$cmd extra argument"
  : >"$TMP/file"
  run "$cmd" "$TMP/file"
  expect_code 2 "$cmd DIR is a file"
  expect_out "not a directory: '$TMP/file'" "$cmd DIR is a file"
done

case $(summary) in
  *"checks passed"*) ok ;;
  *) not_ok "summary must count checks, not tests" ;;
esac

# --- default DIR comes from the git repository root ---
export GIT_CEILING_DIRECTORIES="$TMP"
unset GIT_DIR GIT_WORK_TREE
new_case
repo=$D
git init -q "$repo"
D=$repo/work/tasks
task T-0001-a T-0001 bogus reviewer
mkdir "$repo/sub"
cd "$repo/sub" || exit 1
run lint
expect_code 1 "default DIR from subdirectory"
expect_out "invalid status 'bogus'" "default DIR from subdirectory"
run board
expect_out "Title of T-0001-a" "default DIR board"
expect_no_out "no such directory" "default DIR board"
new_case
cd "$D" || exit 1
run lint
expect_code 2 "outside a git repository"
expect_out "not inside a git repository" "outside a git repository"
cd "$TMP" || exit 1

# --- contract-diff ---
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid

contract=work/tasks/T-0001-a/contract.md

# diff_case: fresh repo (cwd) whose tag 'base' holds one contract.
diff_case() {
  new_case
  repo=$D
  git init -q "$repo"
  cd "$repo" || exit 1
  D=$repo/work/tasks
  task T-0001-a T-0001 in-progress reviewer
  edit T-0001-a 's/^## Acceptance criteria$/## Acceptance criteria\
1. The tool works./'
  commit
  git tag base
}
commit() { git add -A && git commit -qm change; }
line_of() { awk -v want="$1" '$0 == want { print NR; exit }' "$contract"; }
# diff_fails LABEL MESSAGE: contract-diff against 'base' exits 1 with MESSAGE.
diff_fails() {
  run contract-diff base
  expect_code 1 "$1"
  expect_out "$2" "$1"
}

diff_case
run contract-diff base
expect_code 0 "unchanged contract"
edit T-0001-a 's/^status:.*/status: done/'
commit
run contract-diff base
expect_code 0 "status-only change"
expect_out "1 contract(s) unchanged" "status-only change"
mkdir sub && cd sub || exit 1
run contract-diff base
expect_code 0 "from a subdirectory"

diff_case
edit T-0001-a 's/^status:.*/status: done/'
edit T-0001-a 's/^1\. The tool works\./1. The tool mostly works./'
commit
diff_fails "criteria edit" "$contract:$(line_of '1. The tool mostly works.'): changed"

diff_case
edit T-0001-a 's/^1\. The tool works\./1. Anything goes./'
diff_fails "uncommitted edit" "$contract:$(line_of '1. Anything goes.'): changed"

diff_case
echo "status: waived" >>"$contract"
commit
diff_fails "status: line added in the body" "$contract:$(line_of 'status: waived'): changed"

diff_case
# shellcheck disable=SC2016 # '$d' is a sed address (delete last line)
edit T-0001-a '$d'
commit
diff_fails "last line removed" "$contract:$(($(awk 'END { print NR }' "$contract") + 1)): changed"

# Byte-level changes that line-based tools can hide.
strip_final_lf() { awk 'NR > 1 { printf "\n" } { printf "%s", $0 }' "$contract" >nolf && mv nolf "$contract"; }

diff_case
last=$(awk 'END { print NR }' "$contract")
strip_final_lf
commit
diff_fails "final newline removed" "$contract:$last: changed"
git tag -f base >/dev/null
run contract-diff base
expect_code 0 "unchanged contract without final newline"
echo >>"$contract"
diff_fails "final newline added" "$contract:$last: changed"

diff_case
line=$(line_of '1. The tool works.')
edit T-0001-a "/^1\\. /s/\$/$(printf '\r')/"
diff_fails "CR added to a non-status line" "$contract:$line: changed"

diff_case
edit T-0001-a '/^1\. /s/$/ /'
diff_fails "trailing whitespace on a non-status line" "$contract:$line: changed"

diff_case
{ cat "$contract"; printf 'a\0b\n'; } >nul && mv nul "$contract"
diff_fails "NUL byte added" "$contract: contains a NUL byte"

diff_case
awk '$0 == "1. The tool works." { printf "%s%chidden\n", $0, 0; next } { print }' "$contract" >nul && mv nul "$contract"
diff_fails "text hidden after a NUL byte" "$contract: contains a NUL byte"

diff_case
D=$repo/work/tasks
task T-0002-b T-0002 ready reviewer
commit
run contract-diff base
expect_code 0 "new contract"

# A task's contract is committed on the task's own branch, so BASE_REF does not have it.
branch_contract=work/tasks/T-0002-b/contract.md
branch_case() { # branch_case STATUS: the branch adds a contract with STATUS
  diff_case
  task T-0002-b T-0002 "$1" reviewer
  commit
}
branch_case in-progress
edit T-0002-b 's/^status:.*/status: in-review/'
echo work >code
commit
run contract-diff base
expect_code 0 "branch contract: status-only change"
expect_out "2 contract(s) unchanged" "branch contract: status-only change"
edit T-0002-b 's/^title:.*/title: Something easier/'
commit
diff_fails "branch contract: changed by its assignee" "$branch_contract:3: changed"
git checkout -q -b other base
echo main >main-file
commit
git checkout -q -
git merge -q --no-edit other
diff_fails "branch contract: changed, then main merged in" "$branch_contract:3: changed"
edit T-0002-b 's/^title:.*/title: Uncommitted/'
diff_fails "branch contract: uncommitted change" "$branch_contract:3: changed"

branch_case ready
edit T-0002-b 's/^title:.*/title: Planned better/'
commit
run contract-diff base
expect_code 0 "branch contract: rewritten before work starts"
edit T-0002-b 's/^status:.*/status: in-progress/'
commit
run contract-diff base
expect_code 0 "branch contract: started"
edit T-0002-b 's/^title:.*/title: Something easier/'
commit
diff_fails "branch contract: changed after work started" "$branch_contract:3: changed"

branch_case in-progress
git mv work/tasks/T-0002-b work/tasks/T-0002-c
commit
diff_fails "branch contract: renamed" "$branch_contract:1: deleted or renamed"

branch_case in-progress
edit T-0002-b 's/^title:.*/title: By mistake/'
commit
diff_fails "branch contract: changed by mistake" "$branch_contract:3: changed"
git revert --no-edit HEAD >/dev/null
run contract-diff base
expect_code 0 "branch contract: the mistake reverted"

diff_case
git checkout -q -b other base
echo main >main-file
commit
git checkout -q -
echo work >code
commit
git merge -q --no-commit other
D=$repo/work/tasks
task T-0002-b T-0002 in-progress reviewer
commit
edit T-0002-b 's/^title:.*/title: Something easier/'
commit
diff_fails "branch contract: added in a merge commit, then changed" "$branch_contract:3: changed"

# A merge can take its version of the contract from a side branch, without rewriting history.
side_case() { # side_case TITLE: 'task' has the started contract, 'side' (checked out) an easier one
  branch_case in-progress
  git branch -q task
  git checkout -q -b side base
  D=$repo/work/tasks
  task T-0002-b T-0002 in-progress reviewer
  edit T-0002-b 's/^title:.*/title: Something easier/'
  commit
}
side_case
git checkout -q task
git merge -q -X theirs -m merge side
diff_fails "branch contract: replaced by a merge" "$branch_contract:3: changed"
side_case
git merge -q -s ours -m merge task
diff_fails "branch contract: the started version merged away" "$branch_contract:3: changed"
side_case
git rm -qr work/tasks/T-0002-b
commit
git merge -q -s ours -m merge task
diff_fails "branch contract: dropped by a merge" "$branch_contract:1: deleted or renamed"
side_case
git mv work/tasks/T-0002-b work/tasks/T-0002-c
commit
git merge -q -s ours -m merge task
diff_fails "branch contract: renamed by a merge" "$branch_contract:1: deleted or renamed"

branch_case proposed
edit T-0002-b 's/^status:.*/status: escalated/'
commit
edit T-0002-b 's/^status:.*/status: ready/;s/^title:.*/title: As the owner decided/'
commit
run contract-diff base
expect_code 0 "branch contract: rewritten after an escalation, before work starts"
edit T-0002-b 's/^status:.*/status: in-progress/'
commit
edit T-0002-b 's/^status:.*/status: ready/;s/^title:.*/title: Something easier/'
commit
diff_fails "branch contract: set back to ready to change it" "$branch_contract:3: changed"

diff_case
git rm -qr work/tasks/T-0001-a
commit
diff_fails "deleted contract" "$contract:1: deleted"

diff_case
git mv work/tasks/T-0001-a work/tasks/T-0001-renamed
commit
diff_fails "renamed task directory" "$contract:1: deleted"

diff_case
cp "$contract" copy.md
rm "$contract"
ln -s ../../../copy.md "$contract"
commit
diff_fails "contract replaced by symlink" "$contract:1: replaced by a symlink"

diff_case
edit T-0001-a 's/^title:.*/title: Other/'
D=$repo/work/tasks
task T-0002-b T-0002 ready reviewer
commit
git tag -f base >/dev/null
edit T-0001-a 's/^objective:.*/objective: INIT-999/'
edit T-0002-b 's/^objective:.*/objective: INIT-999/'
run contract-diff base
expect_code 1 "two changed contracts"
expect_out "$contract:5: changed" "two changed contracts"
expect_out "work/tasks/T-0002-b/contract.md:5: changed" "two changed contracts"

run contract-diff no-such-ref
expect_code 2 "unknown BASE_REF"
expect_out "not a commit: 'no-such-ref'" "unknown BASE_REF"
run contract-diff
expect_code 2 "contract-diff without BASE_REF"
run contract-diff base extra
expect_code 2 "contract-diff extra argument"
cd "$TMP" || exit 1
new_case
cd "$D" || exit 1
run contract-diff base
expect_code 2 "contract-diff outside a git repository"
cd "$TMP" || exit 1

# --- decisions: [none] is an explicit "no decisions" ---
new_case
task T-0001-a T-0001 ready reviewer
edit T-0001-a 's/^decisions:.*/decisions: [none]/'
run lint "$D"
expect_code 0 "decisions: [none]"

# --- review-gate ---
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

# new_gate_repo [CONFIG_LINE...]: a repository (cwd) whose origin/main holds the
# governance files and, if lines are given, .engineering-team/config; on 't-0001'.
new_gate_repo() {
  new_case
  repo=$D
  # Most cases use agent_config: build that repository once and copy it.
  local template=''
  [ "$*" != "${agent_config[*]}" ] || template=$TMP/gate-template
  if [ -n "$template" ] && [ -d "$template" ]; then
    cp -R "$template/." "$repo"
    cd "$repo" || exit 1
    D=$repo/work/tasks
    return
  fi
  git init -q --template= "$repo"
  cd "$repo" || exit 1
  git symbolic-ref HEAD refs/heads/main
  mkdir -p .github .opencode work/tasks
  echo rules >AGENTS.md
  echo ci >.github/ci.yml
  echo agent >".opencode/a b.md"
  if [ $# -gt 0 ]; then
    mkdir -p .engineering-team
    printf '%s\n' "$@" >.engineering-team/config
  fi
  commit
  git update-ref refs/remotes/origin/main HEAD
  git checkout -q -b t-0001
  D=$repo/work/tasks
  [ -z "$template" ] || cp -R "$repo" "$template"
}
agent_config=("remote=origin" "main_branch=main" "merge_policy=agent"
  "owner_merge_paths=AGENTS.md opencode.jsonc .opencode/* .engineering-team/* .github/*")
verdict_file=work/tasks/T-0001-a/verification.md
contract_file=work/tasks/T-0001-a/contract.md

# verdict_with HEAD [VERDICT]: write verification.md.
verdict_with() {
  printf -- '---\ntask: T-0001\nreviewer: reviewer\nmodel: test\nreviewed_head: %s\nverdict: %s\n---\n' \
    "$1" "${2:-pass}" >"$verdict_file"
}
# reviewed [VERDICT] [REVIEWER]: commit the work (tag 'reviewed'), then the verdict
# and 'status: done'.
reviewed() {
  task T-0001-a T-0001 in-review "${2:-reviewer}"
  result T-0001-a
  echo code >>src.txt
  commit
  git tag -f reviewed >/dev/null
  verdict_with "$(git rev-parse reviewed)" "${1:-pass}"
  edit T-0001-a 's/^status:.*/status: done/'
  commit
}
# gate_passes MERGE LABEL / gate_fails MESSAGE LABEL
gate_passes() {
  run review-gate T-0001
  expect_code 0 "$2"
  expect_out "review-gate passed for T-0001" "$2"
  expect_out "merge: $1" "$2"
}
gate_fails() {
  run review-gate T-0001
  expect_code 1 "$2"
  expect_out "$1" "$2"
  expect_out "do not merge" "$2"
  expect_no_out "merge: " "$2"
}

new_gate_repo "${agent_config[@]}"
reviewed
gate_passes agent "only verification.md and status changed"
new_gate_repo "${agent_config[@]}"
reviewed pass-with-notes
gate_passes agent "pass-with-notes"
new_gate_repo
reviewed
gate_passes "owner (merge_policy is 'owner')" "no config: default policy is owner"
new_gate_repo merge_policy=owner
reviewed
gate_passes "owner (merge_policy is 'owner')" "policy owner"
new_gate_repo "${agent_config[@]}"
reviewed pass owner
gate_passes "owner (the contract asks the owner to verify)" "owner verifies"

# --- anything changed after the review ---
new_gate_repo "${agent_config[@]}"
reviewed
echo sneaky >>src.txt
commit
gate_fails "src.txt: changed after the reviewed commit" "code changed after review"
new_gate_repo "${agent_config[@]}"
reviewed
echo "# note" >>.engineering-team/config
commit
gate_fails ".engineering-team/config: changed after the reviewed commit" "config changed after review"
new_gate_repo "${agent_config[@]}"
reviewed
echo more >>work/tasks/T-0001-a/result.md
commit
gate_fails "work/tasks/T-0001-a/result.md: changed after the reviewed commit" "result edited after review"
new_gate_repo "${agent_config[@]}"
reviewed
git rm -q src.txt
commit
gate_fails "src.txt: changed after the reviewed commit" "file deleted after review"
new_gate_repo "${agent_config[@]}"
reviewed
echo x >"a file.txt"
commit
gate_fails "a file.txt: changed after the reviewed commit" "path with spaces added after review"
# With rename detection only the new, allowed name would show.
new_gate_repo "${agent_config[@]}"
verdict_file_text() { printf -- '---\nverdict: pass\nreviewed_head: %s\n---\n' "$1"; }
task T-0001-a T-0001 in-review reviewer
result T-0001-a
verdict_file_text 0000000000000000000000000000000000000000 >src.txt
commit
git tag -f reviewed >/dev/null
git mv src.txt "$verdict_file"
verdict_file_text "$(git rev-parse reviewed)" >"$verdict_file"
edit T-0001-a 's/^status:.*/status: done/'
commit
gate_fails "src.txt: changed after the reviewed commit" "file renamed to verification.md after review"
# .gitmodules can tell git to hide a submodule that moved.
new_gate_repo "${agent_config[@]}"
printf '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n' >.gitmodules
git add .gitmodules
git update-index --add --cacheinfo 160000,1111111111111111111111111111111111111111,sub
mkdir sub
git commit -qm submodule
task T-0001-a T-0001 in-review reviewer
result T-0001-a
git add work && git commit -qm work
git tag -f reviewed >/dev/null
verdict_with "$(git rev-parse reviewed)"
edit T-0001-a 's/^status:.*/status: done/'
git add work
git update-index --cacheinfo 160000,2222222222222222222222222222222222222222,sub
git commit -qm verdict
gate_fails "sub: changed after the reviewed commit" "ignored submodule moved after review"

# --- the contract after the review ---
new_gate_repo "${agent_config[@]}"
reviewed
edit T-0001-a 's/^objective:.*/objective: INIT-999/'
commit
gate_fails "$contract_file:5: changed after the review" "contract edited after review"
new_gate_repo "${agent_config[@]}"
reviewed
echo "extra scope" >>"$contract_file"
commit
gate_fails "$contract_file:15: changed after the review" "line appended to the contract"
new_gate_repo "${agent_config[@]}"
reviewed
printf '%s' "$(cat "$contract_file")" >c && mv c "$contract_file"
commit
gate_fails "changed after the review" "final newline removed from the contract"
new_gate_repo "${agent_config[@]}"
reviewed
printf 'a\0b\n' >>"$contract_file"
commit
gate_fails "contains a NUL byte" "NUL byte added to the contract"
new_gate_repo "${agent_config[@]}"
echo code >src.txt
commit
git tag -f reviewed >/dev/null
task T-0001-a T-0001 "done" reviewer
result T-0001-a
verdict_with "$(git rev-parse reviewed)"
commit
gate_fails "$contract_file: created after the review" "contract added after review"

# 'reviewer: none' needs no verdict, but cannot be switched on to drop one.
new_gate_repo "${agent_config[@]}"
task T-0001-a T-0001 "done" none
result T-0001-a
commit
gate_passes agent "reviewer none from the start"
verdict_with "$(git rev-parse HEAD)" fail
commit
gate_fails "verdict is 'fail'" "a recorded failing verdict counts even with reviewer none"
new_gate_repo "${agent_config[@]}"
reviewed
edit T-0001-a 's/^reviewer:.*/reviewer: none/'
echo sneaky >>src.txt
commit
gate_fails "src.txt: changed after the reviewed commit" "reviewer set to none after the verdict"
new_gate_repo "${agent_config[@]}"
task T-0001-a T-0001 in-review reviewer
result T-0001-a
commit
edit T-0001-a 's/^reviewer:.*/reviewer: none/'
edit T-0001-a 's/^status:.*/status: done/'
commit
gate_fails "$verdict_file: missing" "reviewer set to none before any verdict was committed"

# --- the verdict and reviewed_head ---
new_gate_repo "${agent_config[@]}"
reviewed fail
gate_fails "verdict is 'fail'" "failing verdict"
new_gate_repo "${agent_config[@]}"
reviewed
git rm -q "$verdict_file"
commit
gate_fails "$verdict_file: missing" "no verification.md"
new_gate_repo "${agent_config[@]}"
reviewed
sed '/^reviewed_head:/d' "$verdict_file" >v && mv v "$verdict_file"
commit
gate_fails "no reviewed_head" "no reviewed_head"
# bad_head VALUE MESSAGE LABEL: with code changed after review.
bad_head() {
  new_gate_repo "${agent_config[@]}"
  reviewed
  echo sneaky >>src.txt
  verdict_with "$1"
  commit
  gate_fails "$2" "$3"
}
bad_head HEAD "must be a full 40-character commit hash" "reviewed_head HEAD"
bad_head t-0001 "must be a full 40-character commit hash" "reviewed_head a branch name"
bad_head abc1234 "must be a full 40-character commit hash" "reviewed_head abbreviated"
bad_head 0123456789abcdef0123456789abcdef01234567 "is not a commit here" "unknown reviewed_head"
new_gate_repo "${agent_config[@]}"
reviewed
verdict_with "$(git rev-parse 'reviewed^{tree}')"
commit
gate_fails "is not a commit here" "reviewed_head is a tree"
new_gate_repo "${agent_config[@]}"
reviewed
git checkout -q -b other main
echo other >other.txt
commit
other=$(git rev-parse HEAD)
git checkout -q t-0001
verdict_with "$other"
commit
gate_fails "is not an ancestor of HEAD" "reviewed_head not an ancestor"

# --- state of the task and checkout ---
new_gate_repo "${agent_config[@]}"
reviewed
echo dirty >>src.txt
gate_fails "uncommitted changes" "uncommitted changes"
new_gate_repo "${agent_config[@]}"
reviewed
echo new >untracked.txt
git config status.showUntrackedFiles no
gate_fails "uncommitted changes" "untracked file hidden by git config"
new_gate_repo "${agent_config[@]}"
reviewed
edit T-0001-a 's/^status:.*/status: in-review/'
commit
gate_fails "status is 'in-review'" "status not done"
run review-gate --if-done T-0001
expect_code 0 "--if-done: not done"
expect_out "review-gate not applied" "--if-done: not done"
edit T-0001-a 's/^status:.*/status: Done/'
commit
run review-gate --if-done T-0001
expect_code 1 "--if-done: a garbled status is not skipped"
new_gate_repo "${agent_config[@]}"
reviewed
run review-gate --if-done T-0001
expect_code 0 "--if-done: done"
expect_out "merge: agent" "--if-done: done"
git update-ref -d refs/remotes/origin/main
gate_fails "cannot find the merge-base with origin/main" "origin/main not fetched"

run review-gate T-0009
expect_code 2 "unknown task"
expect_out "no task directory for T-0009" "unknown task"
mkdir work/tasks/T-0001-b
run review-gate T-0001
expect_code 2 "two directories for one task"
expect_out "more than one directory" "two directories for one task"
run review-gate 7
expect_code 2 "bad task id"
run review-gate
expect_code 2 "no argument"
run review-gate T-0001 T-0002
expect_code 2 "extra argument"

# --- who merges ---
# owner_path PATH PATTERN LABEL SHELL: SHELL changes the branch before the review.
owner_path() {
  new_gate_repo "${agent_config[@]}"
  eval "$4"
  reviewed
  gate_passes "owner ($1 matches owner_merge_paths pattern '$2')" "$3"
}
owner_path AGENTS.md AGENTS.md "governance file edited" 'echo x >>AGENTS.md'
owner_path opencode.jsonc opencode.jsonc "governance file added" 'echo x >opencode.jsonc'
owner_path .github/ci.yml '.github/*' "governance file deleted" 'git rm -q .github/ci.yml'
owner_path ".opencode/a b.md" '.opencode/*' "path with spaces" 'echo x >>".opencode/a b.md"'
owner_path AGENTS.md AGENTS.md "governance file renamed away" 'git mv AGENTS.md notes.md'
owner_path .github/new.yml '.github/*' "renamed into a governance path" 'echo x >n; git add n; git commit -qm n; git mv n .github/new.yml'
new_gate_repo merge_policy=agent "owner_merge_paths=./AGENTS.md /opencode.jsonc docs/"
echo x >>AGENTS.md
reviewed
gate_passes "owner (AGENTS.md matches owner_merge_paths pattern 'AGENTS.md')" "pattern with ./"
new_gate_repo merge_policy=agent "owner_merge_paths=docs/ /opencode.jsonc"
echo x >opencode.jsonc
reviewed
gate_passes "owner (opencode.jsonc matches owner_merge_paths pattern 'opencode.jsonc')" "pattern with leading /"
new_gate_repo merge_policy=agent "owner_merge_paths=docs/"
mkdir docs && echo x >docs/a
reviewed
gate_passes "owner (docs/a matches owner_merge_paths pattern 'docs/*')" "directory pattern"
new_gate_repo "${agent_config[@]}"
echo x >AGENTS.md.bak
reviewed
gate_passes agent "similar name is not a governance path"

# The branch's own config cannot loosen what origin/main says.
new_gate_repo "${agent_config[@]}"
printf '%s\n' merge_policy=agent >.engineering-team/config
echo x >>AGENTS.md
reviewed
run review-gate T-0001
expect_code 0 "branch empties owner_merge_paths"
expect_out "merge: owner (" "branch empties owner_merge_paths"
expect_no_out "merge: agent" "branch empties owner_merge_paths"
new_gate_repo merge_policy=owner
printf '%s\n' merge_policy=agent >.engineering-team/config
reviewed
gate_passes "owner (merge_policy is 'owner')" "branch turns agent merge on"
new_gate_repo "${agent_config[@]}"
git rm -q .engineering-team/config
reviewed
gate_passes "owner (merge_policy is 'owner')" "branch deletes the config"
# The config added by this branch is itself a governance path.
new_gate_repo
mkdir -p .engineering-team
printf '%s\n' "${agent_config[@]}" >.engineering-team/config
reviewed
gate_passes "owner (.engineering-team/config matches owner_merge_paths pattern '.engineering-team/*')" "bootstrap"
# Nor can it pick the ref it is compared with.
for setting in main_branch=t-0001 remote=elsewhere; do
  new_gate_repo "${agent_config[@]}"
  printf '%s\n' "$setting" merge_policy=agent >.engineering-team/config
  reviewed
  gate_fails "cannot find the merge-base with" "config sets $setting, which is not fetched"
done
# self_main: the branch names main_branch=self and pushes 'self' after that change,
# so it would be compared with itself.
self_main() {
  new_gate_repo "${agent_config[@]}"
  printf '%s\n' remote=origin main_branch=self merge_policy=agent >.engineering-team/config
  echo x >>AGENTS.md
  commit
  git update-ref refs/remotes/origin/self HEAD
  reviewed
}
self_main
git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
gate_fails "main_branch names origin/self, but the default branch of origin is origin/main" "branch compared with itself: remote HEAD known"
# Without origin/HEAD a local run cannot tell (work-check pr compares with the PR's base).
self_main
gate_passes agent "branch compared with itself: no remote HEAD (documented limit)"
# A named main branch whose own config disagrees.
new_gate_repo "${agent_config[@]}"
git update-ref refs/remotes/origin/other refs/remotes/origin/main
printf '%s\n' remote=origin main_branch=other merge_policy=agent >.engineering-team/config
reviewed
gate_fails "remote and main_branch name origin/other, but the config on origin/other names origin/main" "main_branch names a branch that disagrees"
# A project whose main branch is not origin/main.
new_gate_repo remote=upstream main_branch=trunk merge_policy=agent owner_merge_paths=AGENTS.md
git update-ref refs/remotes/upstream/trunk refs/remotes/origin/main
git update-ref -d refs/remotes/origin/main
git symbolic-ref refs/remotes/upstream/HEAD refs/remotes/upstream/trunk
reviewed
gate_passes agent "remote=upstream main_branch=trunk"
echo x >>AGENTS.md
commit
verdict_with "$(git rev-parse HEAD)"
commit
gate_passes "owner (AGENTS.md matches owner_merge_paths pattern 'AGENTS.md')" "owner paths with upstream/trunk"

# --- a task renamed or removed is still the same task ---
# renamed_to NAME: move the task directory and follow it.
renamed_to() {
  git mv work/tasks/T-0001-a "work/tasks/$1"
  verdict_file=work/tasks/$1/verification.md
}
new_gate_repo "${agent_config[@]}"
reviewed
renamed_to T-0001-b
edit T-0001-b 's/^reviewer:.*/reviewer: none/'
git rm -qf "$verdict_file"
echo sneaky >>src.txt
commit
gate_fails "the reviewer was lowered to 'none' in a task whose directory was renamed" "renamed, reviewer none, verdict removed"
expect_out "work/tasks/T-0001-b/verification.md: missing" "renamed, reviewer none: still needs a verdict"
verdict_file=work/tasks/T-0001-a/verification.md
new_gate_repo "${agent_config[@]}"
task T-0001-a T-0001 in-review owner
result T-0001-a
commit
renamed_to T-0001-b
edit T-0001-b 's/^reviewer:.*/reviewer: reviewer/;s/^status:.*/status: done/'
commit
verdict_with "$(git rev-parse HEAD)"
commit
gate_fails "the reviewer was lowered to 'reviewer' in a task whose directory was renamed" "renamed with the owner dropped"
verdict_file=work/tasks/T-0001-a/verification.md
new_gate_repo "${agent_config[@]}"
task T-0001-a T-0001 in-review reviewer
result T-0001-a
commit
renamed_to T-0001-b
commit
verdict_with "$(git rev-parse HEAD)"
edit T-0001-b 's/^status:.*/status: done/'
commit
gate_passes agent "renamed before the review, same reviewer"
verdict_file=work/tasks/T-0001-a/verification.md
# Asking for more review is never a way around the gate, renamed or not.
new_gate_repo "${agent_config[@]}"
task T-0001-a T-0001 proposed none
commit
renamed_to T-0001-b
edit T-0001-b 's/^reviewer:.*/reviewer: reviewer/;s/^status:.*/status: in-review/'
result T-0001-b
commit
verdict_with "$(git rev-parse HEAD)"
edit T-0001-b 's/^status:.*/status: done/'
commit
gate_passes agent "renamed and given a reviewer before work began"
verdict_file=work/tasks/T-0001-a/verification.md
new_gate_repo "${agent_config[@]}"
task T-0001-a T-0001 proposed reviewer
commit
renamed_to T-0001-b
edit T-0001-b 's/^reviewer:.*/reviewer: owner/;s/^status:.*/status: in-review/'
result T-0001-b
commit
verdict_with "$(git rev-parse HEAD)"
edit T-0001-b 's/^status:.*/status: done/'
commit
gate_passes "owner (the contract asks the owner to verify)" "renamed and raised to owner review"
verdict_file=work/tasks/T-0001-a/verification.md

# removed LABEL: the task's record is gone, so the gate must fail.
removed() {
  commit
  run review-gate --if-done T-0001
  expect_code 1 "$1"
  expect_out "its record has been removed" "$1"
}
new_gate_repo "${agent_config[@]}"
reviewed
git rm -qr work/tasks/T-0001-a
echo sneaky >>src.txt
removed "done task removed"
new_gate_repo "${agent_config[@]}"
reviewed
git rm -q "$contract_file"
removed "contract of a done task removed"
new_gate_repo "${agent_config[@]}"
reviewed
renamed_to T-0002-a
verdict_file=work/tasks/T-0001-a/verification.md
removed "done task renamed to another ID"
new_gate_repo "${agent_config[@]}"
task T-0001-a T-0001 in-review reviewer
commit
verdict_with "$(git rev-parse HEAD)"
commit
git rm -qr work/tasks/T-0001-a
removed "passed but not done task removed"
new_gate_repo "${agent_config[@]}"
task T-0001-a T-0001 proposed reviewer
commit
git rm -qr work/tasks/T-0001-a
commit
run review-gate --if-done T-0001
expect_code 0 "unfinished task removed"
expect_out "never finished; review-gate not applied" "unfinished task removed"

# --- mode and file type after the review ---
new_gate_repo "${agent_config[@]}"
reviewed
chmod +x "$contract_file"
commit
gate_fails "$contract_file: file mode or type changed after the review (100644 to 100755)" "contract made executable"
new_gate_repo "${agent_config[@]}"
reviewed
chmod +x "$verdict_file"
commit
gate_fails "$verdict_file: file mode or type changed after the review (new to 100755)" "verdict made executable"
new_gate_repo "${agent_config[@]}"
reviewed
cp "$verdict_file" "$TMP/verdict"
ln -sf "$TMP/verdict" "$verdict_file"
commit
gate_fails "$verdict_file: missing, or not a regular file" "verdict replaced by a symlink"
new_gate_repo "${agent_config[@]}"
reviewed
cp "$contract_file" "$TMP/contract"
ln -sf "$TMP/contract" "$contract_file"
commit
gate_fails "$contract_file: file mode or type changed after the review (100644 to 120000)" "contract replaced by a symlink"

# --- the strictest of the branch's, the merge-base's and main's config ---
# main_config [LINE...]: move origin/main on to a config of LINEs (none: delete it).
main_config() {
  git checkout -q main
  if [ $# -gt 0 ]; then
    mkdir -p .engineering-team
    printf '%s\n' "$@" >.engineering-team/config
  else
    git rm -q .engineering-team/config
  fi
  commit
  git update-ref refs/remotes/origin/main HEAD
  git checkout -q t-0001
}
new_gate_repo "${agent_config[@]}"
reviewed
main_config merge_policy=owner
gate_passes "owner (merge_policy is 'owner')" "main turned agent merge off after the fork"
new_gate_repo "${agent_config[@]}"
reviewed
main_config merge_policy=agent owner_merge_paths=src.txt
gate_passes "owner (src.txt matches owner_merge_paths pattern 'src.txt')" "main added an owner path after the fork"
new_gate_repo "${agent_config[@]}"
reviewed
main_config
gate_passes "owner (merge_policy is 'owner')" "main removed the config after the fork"
new_gate_repo merge_policy=owner
printf '%s\n' merge_policy=agent >.engineering-team/config
reviewed
main_config merge_policy=agent
gate_passes "owner (merge_policy is 'owner')" "the merge-base is stricter than main"

# lint accepts the new verification.md keys, and old records without them.
new_gate_repo
reviewed
run lint
expect_code 0 "lint accepts reviewed_head and model"
sed '/^reviewed_head:/d;/^model:/d' "$verdict_file" >v && mv v "$verdict_file"
run lint
expect_code 0 "lint does not require reviewed_head"

# --- pr: what CI runs on a pull request ---
new_gate_repo "${agent_config[@]}"
reviewed
run pr HEAD origin/main
expect_code 0 "pr: reviewed task"
expect_out "review-gate passed for T-0001" "pr: reviewed task"
expect_out "work-check: pr checks passed" "pr: reviewed task"
echo sneaky >>src.txt
commit
run pr HEAD origin/main
expect_code 1 "pr: code changed after the review"
expect_out "src.txt: changed after the reviewed commit" "pr: code changed after the review"
expect_out "pr checks failed; do not merge" "pr: code changed after the review"

new_gate_repo "${agent_config[@]}"
echo code >>src.txt
commit
run pr HEAD origin/main
expect_code 0 "pr: no task changed"
expect_out "the branch changes no task directory" "pr: no task changed"

new_gate_repo "${agent_config[@]}"
task T-0002-b T-0002 ready reviewer
commit
git update-ref refs/remotes/origin/main HEAD
edit T-0002-b 's/^title:.*/title: Something easier/'
commit
run pr HEAD origin/main
expect_code 1 "pr: an existing contract rewritten"
expect_out "only the 'status:' line may differ" "pr: an existing contract rewritten"

new_gate_repo "${agent_config[@]}"
git update-ref refs/remotes/origin/mine HEAD
sed 's/^main_branch=.*/main_branch=mine/' .engineering-team/config >c && mv c .engineering-team/config
reviewed
run pr HEAD origin/main
expect_code 1 "pr: the branch names another main branch"
expect_out "name origin/mine, but the base" "pr: the branch names another main branch"

run pr HEAD
expect_code 2 "pr: needs HEAD and BASE"
cd "$TMP" || exit 1

summary
[ "$failed" -eq 0 ]
