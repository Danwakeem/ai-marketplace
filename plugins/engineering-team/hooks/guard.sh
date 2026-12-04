#!/usr/bin/env bash
# PreToolUse launcher for the engineering-team guard in Claude Code.
# Claude Code runs it for every matching tool call (plugin hooks are global), so it
# exits 0 at once unless the call comes from an engineering-team agent. For those
# calls it fails closed: without node the rules cannot be checked, so it blocks.
# Usage: guard.sh --policy FILE [--agent NAME]   (JSON hook input on stdin)
set -u

here=$(cd "$(dirname "$0")" && pwd)
agent=''
prev=''
for arg in "$@"; do
  [ "$prev" = --agent ] && agent=$arg
  prev=$arg
done

input=$(cat)

# Plugin mode (no --agent): only calls whose agent_type is plugin-scoped concern us.
# A false positive here only means node runs and decides properly.
if [ -z "$agent" ]; then
  case $input in
    *'"agent_type"'*'"engineering-team:'*) ;;
    *) exit 0 ;;
  esac
fi

if ! command -v node >/dev/null 2>&1; then
  echo "engineering-team guard: node is not on PATH, so this agent's rules cannot be checked; the call is blocked. Install Node.js 18 or newer." >&2
  exit 2
fi

printf '%s' "$input" | node "$here/guard.mjs" "$@"
