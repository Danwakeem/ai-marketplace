# ai-marketplace

Agent skills and plugins shared across computers. One repo, installable through `npx skills`, the Claude Code plugin marketplace and the Codex plugin marketplace; the agents (engineering-team, engineering-principles, animation-studio) also install through `scripts/install-agents.ts --plugin <name>`. See `README.md` for install commands.

## Layout

```text
.claude-plugin/marketplace.json      # Claude Code marketplace (also read by npx skills)
.agents/plugins/marketplace.json     # Codex marketplace
.github/workflows/ci.yml             # runs scripts/check
plugins/<plugin>/
  .claude-plugin/plugin.json         # Claude Code plugin manifest
  .codex-plugin/plugin.json          # Codex plugin manifest
  skills/<skill>/SKILL.md            # the skill (plus any scripts/, templates/, references/)
plugins/engineering-team/
  definitions/                       # canonical agent and command definitions: the source of truth
  agents/ commands/ hooks/*.json generated/   # GENERATED from definitions/: never edit by hand
  hooks/guard.sh, hooks/guard.mjs    # hand-written Claude Code guard (the single source)
plugins/engineering-principles/        # same definitions format; skills adapted from pstack (MIT)
plugins/animation-studio/
  definitions/ (+ team.yaml)         # same format; team.yaml sets the plugin name and Codex prefix
  agents/ commands/ hooks/ generated/   # GENERATED, including copies of the guard
  skills/animation-studio-setup/templates/managed/   # project tooling (scripts/studio, schemas)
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
4. Add a row to the Plugins table in `README.md`.
5. Check discovery: `npx skills add . --list`.

## Changing a team

Edit `plugins/<team>/definitions/` (format: `plugins/engineering-team/definitions/README.md`), then run `node scripts/generate-agents.ts` and commit the definitions and generated files together. The generator covers every plugin with a `definitions/` directory and refuses names two plugins would both install. The engineering team's record templates in the setup skill's `templates/managed/work/templates/` are generated from `skills/work-contract/SKILL.md`; the guard in `plugins/engineering-team/hooks/` is copied into other teams.

The animation studio's project tooling (`plugins/animation-studio/skills/animation-studio-setup/templates/managed/`) is plain ESM JavaScript on Node built-ins; its tests are `tests/studio-*.test.ts`. `tests/studio-live-smoke.ts` (a paid provider) and `tests/studio-live-upload.ts` (fal storage) contact live services and are opt-in only.

`tests/opencode-decisions.ts` (opt-in; needs `opencode`) installs the engineering team into scratch projects with a throwaway HOME and asks a real OpenCode server for its permission decisions on the cases in `tests/identity-cases.ts`, on project layers, on the OpenCode policies the setup skill recommends, and on github-agent-identity's example rules. Run it after changing rules, the generator or the installer.

## Conventions

- Run `scripts/check` before opening a PR; CI runs the same script.
- Keep the name, description and version in step across both plugin manifests and `.claude-plugin/marketplace.json`; `.agents/plugins/marketplace.json` holds only the name (checked by `tests/repo.test.ts`).
- Nothing project-specific in shipped files: no stacks, model ids, repository names, identities or machine paths (checked by the leak scan).
- Scripts use only Node built-ins (TypeScript via type stripping) or bash with POSIX tools; shell tooling shipped to projects must also run on bash 3.2.
- Never commit keys, tokens or other credentials.
