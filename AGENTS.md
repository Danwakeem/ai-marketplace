# ai-marketplace

Agent skills and plugins shared across computers. One repo, installable through `npx skills`, the Claude Code plugin marketplace and the Codex plugin marketplace; the engineering team's agents also install through `scripts/install-agents.ts`. See `README.md` for install commands.

## Layout

```text
.claude-plugin/marketplace.json      # Claude Code marketplace (also read by npx skills)
.agents/plugins/marketplace.json     # Codex marketplace
.github/workflows/ci.yml             # runs scripts/check
opencode.jsonc                       # loads the skills below when working in this repo
plugins/<plugin>/
  .claude-plugin/plugin.json         # Claude Code plugin manifest
  .codex-plugin/plugin.json          # Codex plugin manifest
  skills/<skill>/SKILL.md            # the skill (plus any scripts/, templates/, references/)
plugins/engineering-team/
  definitions/                       # canonical agent and command definitions: the source of truth
  agents/ commands/ hooks/*.json generated/   # GENERATED from definitions/: never edit by hand
  hooks/guard.sh, hooks/guard.mjs    # hand-written Claude Code guard
scripts/
  generate-agents.ts                 # definitions -> native files; --check in CI
  install-agents.ts                  # install/update/list/uninstall per harness and scope
  check                              # every CI check
tests/                               # node --test suites and the end-to-end lifecycle test
```

## Adding a skill

1. Create `plugins/<name>/skills/<name>/SKILL.md`. The frontmatter `name` must be lowercase-hyphenated and match the folder name.
2. Copy `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` from an existing plugin and update them.
3. Add an entry to both `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json`.
4. Add `./plugins/<name>/skills` to the `skills` array in `opencode.jsonc`.
5. Add a row to the Plugins table in `README.md`.
6. Check discovery: `npx skills add . --list`.

## Changing the engineering team

Edit `plugins/engineering-team/definitions/` (format: `definitions/README.md`), then run `node scripts/generate-agents.ts` and commit the definitions and generated files together. The record templates in the setup skill's `templates/managed/work/templates/` are generated from `skills/work-contract/SKILL.md`.

## Conventions

- Run `scripts/check` before opening a PR; CI runs the same script.
- Keep the name, description and version in step across both plugin manifests and the marketplace entries (checked by `tests/repo.test.ts`).
- Nothing project-specific in shipped files: no stacks, model ids, repository names, identities or machine paths (checked by the leak scan).
- Scripts use only Node built-ins (TypeScript via type stripping) or bash with POSIX tools; shell tooling shipped to projects must also run on bash 3.2.
- Never commit keys, tokens or other credentials.
