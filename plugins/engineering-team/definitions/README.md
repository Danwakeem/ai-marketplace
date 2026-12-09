# Canonical agent definitions

These files are the single source of truth for the engineering team. Everything under `../agents/`, `../commands/`, `../hooks/hooks.json`, `../hooks/policies.json` and `../generated/` is generated from them by `node scripts/generate-agents.ts` (run from the repository root). CI fails if the generated files are stale.

One file per agent (`<id>.md`), plus commands in `commands/`, plus `team.yaml` for plugins other than this one (`plugin`, `title` and `codex_prefix`, all required). Without that file, another plugin gets its directory name as its name and title, and the Codex prefix `team-`. Markdown body = the agent's instructions; YAML frontmatter = metadata. The frontmatter is parsed by a strict YAML subset (block mappings and lists, `[a, b]` lists, quoted strings, comments); anything else is an error.

If the plugin has its own `LICENSE`, every generated agent carries it as a comment.

## Agent fields

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Lowercase kebab-case; must match the file name. |
| `description` | yes | When to use the agent. Harnesses show it to the model choosing a subagent. |
| `role` | yes | One-line role summary. |
| `mode` | yes | `primary` (runs as the main session) or `subagent` (delegated to). |
| `delegates_to` | no | Agents this one may delegate to: team agents or the built-in `explorer`. Subagents may not delegate. |
| `ask_user` | yes | Whether the agent may ask the owner questions directly. |
| `skills` | no | Skills from this plugin the agent relies on (validated to exist). |
| `model.tier` | yes | `strong`, `balanced` or `fast`: a capability preference, not a model id. |
| `model.family` | yes | `author` or `reviewer`. Installers warn when the reviewer's configured model shares a family with an author's. |
| `budget.max_steps` | no | Step limit where the harness supports one. |
| `budget.stop_when` | yes | The stopping condition, always included in the instructions. |
| `permissions` | no | Ordered rules `{action, resource, effect, level}`; the last matching rule wins. |
| `harness.<opencode\|claude\|codex>` | no | Harness-specific overrides (below). |

Concrete model ids never appear here: they are chosen per installation (`install-agents.ts --config`) or per project (for example `agents.reviewer.model` in a project's `opencode.jsonc`).

### Permission rules

- `action`: `edit` (file edits), `shell` (command text), `read` (file reads), `outside_project` (any path outside the project root).
- `resource`: a wildcard pattern; `*` matches any characters including `/`, `?` one character. Shell patterns ending in ` *` also match the bare command. Start path patterns with `*` so they match however the harness reports the path.
- `effect`: `allow`, `deny` or `ask`.
- `level`: `guardrail` (default) or `required`.

A shell `resource` may start with `{{gh}}` or `{{git}}`: the GitHub CLI or git, however the project runs them (`gh_cmd` and `git_cmd` in `.engineering-team/config`). An `allow` expands to the configured command only (with no config: the raw command and the conventional `scripts/agent-gh` or `scripts/agent-git`), anchored at the start of the command. A `deny` or `ask` expands to the raw command and to `*<wrapper name>`, which also matches a wrapper called through any path. When a wrapper is configured, the generator appends denies for the raw commands that would act as the owner (`OWNER_COMMANDS` in `../hooks/guard.mjs`). OpenCode and Codex agents are expanded at installation, and the Claude Code guard expands them on every call. The placeholders need a team with `identity_config` (this team's default), and may not appear anywhere else.

Delegation (`delegates_to`) and `ask_user: false` are guardrails as well.

### Enforcement: fail closed

For each harness, the generator classifies every rule as **native** (the harness enforces it), **adapted** (enforced by a component this plugin ships, such as the Claude Code guard hook) or **prompt-only** (the harness cannot enforce it). Prompt-only is allowed only when:

- the rule is a `guardrail`, **and**
- the definition sets `harness.<name>.accept_prompt_only.reason`, an explicit, reviewed acceptance.

A `required` rule that a harness cannot enforce stops generation and installation for that harness. Every rule is also written into the agent's instructions (the generated "Boundaries" section), so prompt-level and enforced rules are always visible side by side. See `../generated/COMPATIBILITY.md` for the current classification.

Shell rules match command text. In every harness they are guardrails against mistakes, not a sandbox: an agent with a shell can write files without the edit tool. The real security boundaries are the repository's branch protection, a GitHub identity without admin rights, CI, `work-check contract-diff` and `work-check review-gate`.

### Harness overrides

| Field | Harnesses | Meaning |
| --- | --- | --- |
| `name` | all | The agent's name in that harness. Defaults: the id; for Codex, `team-<id>`, so the team never replaces Codex's built-in `worker`. |
| `color` | opencode, claude | Display color (hex for OpenCode; a named color for Claude Code). |
| `accept_prompt_only.reason` | all | Accepts that this harness's unenforceable guardrails become instructions only. |
| `profile_sandbox` | codex | `sandbox_mode` for the agent's Codex profile (`read-only` or `workspace-write`). |

### Placeholders

`{{agent:<id>}}` in a body becomes that agent's name in each harness (`engineering-team:worker` in the Claude Code plugin, `team-worker` in Codex, `explore`/`Explore`/`explorer` for the built-in `explorer`).

## Command fields

`id`, `description`, `agent` (the agent the command runs as), `skill` (the portable skill that holds the procedure), `context_command` (a project script whose output is injected where the harness supports it), and `names` (per-harness command names). Codex has no commands; its users invoke the skill directly.

## Changing a definition

1. Edit the file here.
2. `node scripts/generate-agents.ts`.
3. `node --test tests/` and review the diff of the generated files, especially `generated/COMPATIBILITY.md`.
4. Commit the definition and the generated files together.
