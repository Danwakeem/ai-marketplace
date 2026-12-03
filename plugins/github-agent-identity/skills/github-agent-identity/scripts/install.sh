#!/usr/bin/env bash
# Install the agent-identity wrappers into a repository's scripts/ directory.
# Usage: install.sh TARGET_REPO_DIR OWNER/REPO APP_NAME [CONFIG_NAME]
#   CONFIG_NAME defaults to REPO; credentials are read from ~/.config/CONFIG_NAME/.
# Refuses to overwrite existing files. Never touches credentials.
set -euo pipefail

if [ $# -lt 3 ]; then
  sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
fi
target=$1 slug=$2 app=$3
owner=${slug%%/*} repo=${slug#*/}
config=${4:-$repo}

case $slug in */*/*|/*|*/) echo "install: OWNER/REPO must look like owner/repo" >&2; exit 2 ;; */*) ;; *) echo "install: OWNER/REPO must look like owner/repo" >&2; exit 2 ;; esac
for v in "$owner" "$repo" "$app" "$config"; do
  case $v in *[!A-Za-z0-9._-]*|'') echo "install: invalid name '$v' (letters, digits, . _ - only)" >&2; exit 2 ;; esac
done
[ -d "$target/.git" ] || [ -f "$target/.git" ] || { echo "install: $target is not a git repository" >&2; exit 2; }

here=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$target/scripts"
for f in "$here"/templates/*; do
  name=$(basename "$f")
  out="$target/scripts/$name"
  if [ -e "$out" ]; then echo "install: $out exists; not overwriting" >&2; exit 1; fi
done
for f in "$here"/templates/*; do
  name=$(basename "$f")
  out="$target/scripts/$name"
  sed -e "s#__OWNER__#$owner#g" -e "s#__REPO__#$repo#g" -e "s#__CONFIG_NAME__#$config#g" -e "s#__APP_NAME__#$app#g" "$f" >"$out"
  chmod 755 "$out"
  echo "installed scripts/$name"
done
if grep -l '__OWNER__\|__REPO__\|__CONFIG_NAME__\|__APP_NAME__' "$target"/scripts/agent-* "$target"/scripts/gh-agent-token 2>/dev/null; then
  echo "install: unreplaced placeholders remain" >&2
  exit 1
fi
echo "done: credentials expected at ~/.config/$config/github-app.{json,pem}; repo $owner/$repo; app $app"
