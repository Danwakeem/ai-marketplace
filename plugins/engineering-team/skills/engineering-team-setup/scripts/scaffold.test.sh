#!/usr/bin/env bash
# Behavioral tests for scaffold on temporary repositories. No network.
# ok and not_ok always succeed, so "test && ok || not_ok" is a safe if-then-else here;
# ls -l is only used for the mode column of fixed file names.
# shellcheck disable=SC2015,SC2012
set -u
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

HERE=$(cd "$(dirname "$0")" && pwd)
SKILL=$(cd "$HERE/.." && pwd)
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
expect_file() { if [ -f "$1" ]; then ok; else not_ok "$2: missing $1"; fi; }
expect_no_file() { if [ ! -e "$1" ]; then ok; else not_ok "$2: $1 should not exist"; fi; }

# The script under test, from a copy of the skill so templates can be changed.
copy_skill() {
  rm -rf "$TMP/skill"
  cp -R "$SKILL" "$TMP/skill"
}
copy_skill
scaffold() {
  out=$("$BASH" "$TMP/skill/scripts/scaffold" "$@" 2>&1)
  code=$?
}
# tree_sum: a checksum of every file (contents and mode) outside .git.
tree_sum() { find . -path ./.git -prune -o -type f -print | LC_ALL=C sort | while read -r f; do printf '%s %s\n' "$(ls -l "$f" | cut -c1-10)" "$(cksum <"$f")"; done | cksum; }

n=0
new_repo() {
  n=$((n + 1))
  mkdir -p "$TMP/repo$n"
  cd "$TMP/repo$n" || exit 1
  git init -q
  git symbolic-ref HEAD refs/heads/main
}

# --- fresh repository ---
new_repo
scaffold
expect_code 0 "fresh"
for f in AGENTS.md .gitignore .engineering-team/config .engineering-team/managed.lock work/README.md work/LOG.md work/HANDOFF.md \
  work/tasks/.gitkeep work/templates/contract.md work/templates/verification.md docs/decisions/README.md docs/decisions/OPEN.md \
  scripts/work-check scripts/team-status scripts/ci-project; do
  expect_file "$f" "fresh"
done
expect_no_file scripts/work-check.test.sh "fresh: the tooling's tests stay in the plugin"
expect_no_file .github/workflows/engineering-team.yml "fresh: no workflow unless asked"
if [ -x scripts/work-check ] && [ -x scripts/ci-project ] && [ ! -x work/README.md ]; then ok; else not_ok "fresh: modes"; fi
# Executable bits come from shebangs, even if the installed skill lost its file modes.
find "$TMP/skill/templates" -type f -exec chmod a-x {} +
mkdir -p "$TMP/modes" && (cd "$TMP/modes" && git init -q && "$BASH" "$TMP/skill/scripts/scaffold" >/dev/null)
if [ -x "$TMP/modes/scripts/team-status" ] && [ -x "$TMP/modes/scripts/ci-project" ] && [ ! -x "$TMP/modes/AGENTS.md" ]; then ok; else not_ok "modes from shebangs"; fi
copy_skill
if grep -rq '@@' --exclude-dir=.git .; then not_ok "fresh: unexpanded placeholders: $(grep -rl '@@' --exclude-dir=.git .)"; else ok; fi
grep -q '^## Engineering team' AGENTS.md && ok || not_ok "fresh: AGENTS.md has the team section"
grep -q "^# repo$n: agent instructions" AGENTS.md && ok || not_ok "fresh: project name"
grep -qx 'main_branch=main' .engineering-team/config && ok || not_ok "fresh: main branch"
expect_out "integrate  scripts/ci-project is not configured" "fresh: ci-project flagged"
expect_out "integrate  no CI workflow" "fresh: workflow suggested"
out=$(scripts/work-check lint 2>&1)
code=$?
expect_code 0 "fresh: records lint clean"
[ "$(grep -c '  ' .engineering-team/managed.lock)" -eq 6 ] && ok || not_ok "fresh: 6 managed files in the lock"

# --- idempotent ---
before=$(tree_sum)
scaffold
expect_code 0 "second run"
expect_no_out "create" "second run"
expect_no_out "update" "second run"
[ "$(tree_sum)" = "$before" ] && ok || not_ok "second run changed files"

# --- status and update ---
scaffold --status
expect_code 0 "status"
expect_out "ok         scripts/work-check" "status ok"
expect_no_out "integrate" "status is quiet about integration"

echo "# local change" >>scripts/team-status
scaffold --status
expect_out "modified   scripts/team-status" "status modified"
# A newer template: unmodified files update, modified ones are left alone.
echo "# newer template" >>"$TMP/skill/templates/managed/scripts/work-check"
echo "# newer template" >>"$TMP/skill/templates/managed/scripts/team-status"
scaffold
expect_code 1 "outdated + modified, install mode"
expect_out "outdated   scripts/work-check" "install reports outdated"
expect_out "conflict   scripts/team-status  (changed since it was installed; left alone)" "install reports modified"
tail -n 1 scripts/work-check | grep -q 'newer template' && not_ok "install must not update" || ok
scaffold --dry-run --update
expect_out "update     scripts/work-check" "dry-run update plans"
tail -n 1 scripts/work-check | grep -q 'newer template' && not_ok "dry run must not write" || ok
scaffold --update
expect_code 1 "update with a modified file"
expect_out "update     scripts/work-check" "update"
tail -n 1 scripts/work-check | grep -q 'newer template' && ok || not_ok "update wrote the new template"
tail -n 1 scripts/team-status | grep -q 'local change' && ok || not_ok "modified file kept"
scaffold --update
expect_out "unchanged  scripts/work-check" "lock records the update"
copy_skill

# --- existing files are never touched ---
new_repo
printf '# Mine\n\nKeep this rule.\n' >AGENTS.md
printf 'node_modules/\n' >.gitignore
printf 'Project memory\n' >CLAUDE.md
mkdir -p docs/adr scripts
printf 'my own\n' >scripts/work-check
before_agents=$(cksum <AGENTS.md)
scaffold
expect_code 1 "existing repo: unmanaged scripts/work-check differs"
expect_out "decisions in 'docs/adr', detected" "adr detected"
expect_file docs/adr/OPEN.md "decision files go to the detected directory"
expect_no_file docs/decisions "no second decisions directory"
grep -qx 'decisions_dir=docs/adr' .engineering-team/config && ok || not_ok "config records docs/adr"
[ "$(cksum <AGENTS.md)" = "$before_agents" ] && ok || not_ok "AGENTS.md untouched"
[ "$(cat .gitignore)" = "node_modules/" ] && ok || not_ok ".gitignore untouched"
[ "$(cat scripts/work-check)" = "my own" ] && ok || not_ok "unmanaged script untouched"
expect_out "conflict   scripts/work-check  (exists, not managed by scaffold" "unmanaged conflict"
expect_out "integrate  AGENTS.md exists without the team section" "AGENTS.md hint"
expect_out "integrate  CLAUDE.md exists, so Claude Code does not read AGENTS.md" "CLAUDE.md hint"
expect_out "integrate  .gitignore lacks '.worktrees/'" ".gitignore hint"
grep -q '  scripts/work-check$' .engineering-team/managed.lock && not_ok "conflicting file must not be locked" || ok
# An identical pre-existing file is adopted.
cp "$TMP/skill/templates/managed/scripts/work-check" scripts/work-check
scaffold
expect_code 0 "adopt"
expect_out "adopt      scripts/work-check" "adopt"

# --- options ---
new_repo
scaffold --dry-run --with-workflow
expect_code 0 "dry run"
expect_out "create     .github/workflows/engineering-team.yml" "dry run plans the workflow"
[ -z "$(ls -A)" ] || [ "$(ls -A)" = ".git" ] && ok || not_ok "dry run wrote files: $(ls -A)"
scaffold --with-workflow --decisions-dir records/decisions
expect_code 0 "workflow and decisions dir"
expect_file .github/workflows/engineering-team.yml "workflow"
expect_file records/decisions/README.md "custom decisions dir"
grep -q 'records/decisions/\*' .engineering-team/config && ok || not_ok "owner_merge_paths follows the decisions dir"
for bad in /abs ../up .git; do
  scaffold --decisions-dir "$bad"
  expect_code 2 "bad decisions dir $bad"
done
scaffold --update --status
expect_code 2 "exclusive modes"
scaffold --bogus
expect_code 2 "unknown argument"
cd "$TMP" || exit 1
mkdir plain
scaffold --target plain
expect_code 2 "not a git repository"
expect_out "not a git repository" "not a git repository"

# --- a scaffolded repo runs its own CI, failing until project checks are configured ---
new_repo
scaffold --with-workflow
git add -A && git commit -qm setup
# What the workflow runs: red until the project's checks exist, then green.
grep -q 'branches: \[main\]' .github/workflows/engineering-team.yml && ok || not_ok "workflow: runs on pushes to the main branch"
out=$(scripts/ci-project 2>&1)
code=$?
expect_code 1 "ci-project before configuration"
printf '#!/usr/bin/env bash\nexit 0\n' >scripts/ci-project
git update-ref refs/remotes/origin/main HEAD
git add -A && git commit -qm "no project code yet"
out=$(scripts/work-check lint 2>&1 && scripts/work-check pr HEAD origin/main 2>&1 && scripts/ci-project 2>&1)
code=$?
expect_code 0 "the workflow's steps pass once configured"
expect_out "pr checks passed" "the workflow's steps pass once configured"

echo "scaffold tests (bash $BASH_VERSION): $passed checks passed, $failed failed"
[ "$failed" -eq 0 ]
