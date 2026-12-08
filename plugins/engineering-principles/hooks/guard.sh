#!/usr/bin/env bash
# PreToolUse launcher for the agent guard in Claude Code (engineering-team, and every
# plugin generated from canonical definitions: the generator copies this file).
# Claude Code runs it for every matching tool call (plugin hooks are global), so it
# exits 0 at once unless the call comes from one of this plugin's agents. For those
# calls it fails closed: without node the rules cannot be checked, so it blocks.
# Usage: guard.sh --policy FILE [--agent NAME]   (JSON hook input on stdin)
set -u

here=$(cd "$(dirname "$0")" && pwd)
agent=''
policy=''
prev=''
for arg in "$@"; do
  [ "$prev" = --agent ] && agent=$arg
  [ "$prev" = --policy ] && policy=$arg
  prev=$arg
done

input=$(cat)

# The plugin prefix ("engineering-team:", "animation-studio:", ...) is in the policy file.
# Pure bash (no sed or head): this must work on the minimal PATH a hook may get.
prefix=''
if [ -n "$policy" ] && [ -r "$policy" ]; then
  text=$(<"$policy")
  rest=${text#*\"plugin_prefix\": \"}
  if [ "$rest" != "$text" ]; then
    prefix=${rest%%\"*}
    case $prefix in
      *[!a-z0-9:-]* | '' | [!a-z0-9]*) prefix='' ;;
      *:) ;;
      *) prefix='' ;;
    esac
  fi
fi
label=${prefix%:}
label=${label:-agent}

# Plugin mode (no --agent): only calls whose agent_type is plugin-scoped concern us.
# A false positive here only means node runs and decides properly. When the prefix is
# unknown (unreadable policy), every agent call goes to node, which fails closed.
if [ -z "$agent" ]; then
  case $input in
    *'"agent_type"'*) ;;
    *) exit 0 ;;
  esac
  if [ -n "$prefix" ]; then
    case $input in
      *'"agent_type"'*"\"$prefix"*) ;;
      *) exit 0 ;;
    esac
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "$label guard: node is not on PATH, so this agent's rules cannot be checked; the call is blocked. Install Node.js 18 or newer." >&2
  exit 2
fi

printf '%s' "$input" | node "$here/guard.mjs" "$@"
