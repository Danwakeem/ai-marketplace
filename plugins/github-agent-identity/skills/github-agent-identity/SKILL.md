---
name: github-agent-identity
description: Give a project's AI agents their own GitHub bot identity (a private, repo-scoped GitHub App) so agent commits, pushes, PRs and merges are attributed to the bot, use short-lived tokens, and can't bypass branch protection. Use when setting up agents for a new repository, or when asked to "set up an agent GitHub identity / bot / app".
---

# GitHub agent identity

Creates a private GitHub App for one repository and installs wrapper scripts so agents act on GitHub as `<app>[bot]` instead of the human's account.

## Why

Without this, agents use the human's `gh` login and SSH key. GitHub can't tell human from agent actions, and any admin bypass on branch protection is available to agents. With it:
- commits and PRs are authored and merged by `<app>[bot]`;
- tokens last 1 hour and work only on this repository;
- the App has no administration permission, so GitHub itself rejects bypasses and ruleset changes.

## Requirements

`node`, `git`, `gh`, `openssl`, `curl`, `jq`. The repo exists on GitHub. The human is logged in to GitHub in a browser.

## Workflow

Names: `APP_NAME` = `<project>-agents` (globally unique; editable on GitHub's form), `CONFIG_NAME` = `<project>` (credentials folder `~/.config/<CONFIG_NAME>/`). Use **one App per project**, not one shared App.

1. **Create the App (human: 2 clicks).** Run in the background:
   `node <skill>/scripts/create-app.mjs --repo OWNER/REPO --app APP_NAME --config CONFIG_NAME`
   The human opens `http://127.0.0.1:18700/`, presses **Continue → Create GitHub App**, then **Install → Only select repositories → REPO**. For a remote or phone browser, expose port 18700 through a tunnel and set `PUBLIC_URL=<tunnel url>` before starting, so GitHub's redirect reaches the helper. Remove the tunnel afterwards. The helper saves `github-app.json` and `github-app.pem` (0600), refuses to overwrite an existing key, and exits after one success.
2. **Install the wrappers:** `bash <skill>/scripts/install.sh TARGET_REPO_DIR OWNER/REPO APP_NAME CONFIG_NAME` copies `agent-git`, `agent-gh`, `gh-agent-token`, `agent-identity.test.sh` and `agent-identity.live-check` into `TARGET/scripts/`. It refuses to overwrite.
3. **Test offline:** `bash scripts/agent-identity.test.sh` (no network, test keys only).
4. **Restrict the harness:** add the rules in `references/opencode-permissions.jsonc` (replace `CONFIG_NAME`) to the project's `opencode.jsonc`. An agent's own allow rules load after these and win, so check that no agent allows raw `gh` or `git push`. In OpenCode, also copy the denies that start with a program name (`gh *`, `git push*` and the like) into `policies` as `tool.use` statements (`"resource": "shell:gh *"`); for the key folder use `read:{env:HOME}/.config/CONFIG_NAME/*`, because policies don't expand `~`. That is an extra lock, not a guarantee: OpenCode can answer before policies have loaded. Leave out patterns that start with `*`: as a policy they also block harmless text, such as a comment that mentions them.
5. **Prove it live:** push a branch with `scripts/agent-git push -u origin BRANCH`, open a PR with `scripts/agent-gh pr create`, and check the commit author and PR author are `<app>[bot]`. Optionally `scripts/agent-identity.live-check OWNER/OTHER-REPO` confirms the token can't reach another repo. If the repo has branch protection, confirm a bot attempt to change it is rejected (`scripts/agent-gh api --method PUT repos/OWNER/REPO/rulesets/<id> ...` fails), and make sure the App is **not** a bypass actor.
6. **Document** in the project's contributor or agent docs: agents use `scripts/agent-git` (commit, push, fetch) and `scripts/agent-gh` (all gh calls); raw `git commit/push` and `gh` are denied.

## Usage after setup

- `scripts/agent-git commit -m ...`, `scripts/agent-git push -u origin BRANCH`, `scripts/agent-git fetch origin`. `pull`/`clone` are disabled through the wrapper (fetch, then merge).
- `scripts/agent-gh pr create|view|checks|merge N --squash --delete-branch --repo OWNER/REPO` (never `--admin`).
- Network git runs with an isolated configuration against a hard-coded HTTPS URL: no stored credentials, headers, `pushurl` or URL rewrites apply. Force and delete pushes are refused.

## Safety rules

- Never print, `cat`, copy or commit `github-app.pem` or any token. Never run `gh-agent-token` directly in an agent session (its output is a live token).
- Keep App permissions minimal: contents, pull_requests, workflows (write); checks, actions, metadata (read). Never grant administration.
- The key lives on the human's machine. Anything running as that user could read it; that's inherent and out of scope.
- To revoke: delete the App, or the key, in GitHub → Settings → Developer settings → GitHub Apps → APP_NAME.
