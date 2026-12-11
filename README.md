# ai-marketplace

![Claymation robot shopping for motor-oil drinks while a clerk mops a spill under an ai-marketplace sign](assets/ai-marketplace-banner.jpg)

A bunch of AI agent skills and plugins I want to use across computers. One repo, installable three ways:
[`npx skills`](https://github.com/vercel-labs/skills), the Claude Code plugin marketplace, and the Codex plugin marketplace. OpenCode gets agents through a small installer and skills through `npx skills`.

## Plugins

| Plugin | What it does |
| --- | --- |
| [`github-agent-identity`](plugins/github-agent-identity/skills/github-agent-identity/SKILL.md) | Gives a repo's AI agents their own GitHub App bot identity: commits, pushes, PRs and merges are attributed to `<app>[bot]`, tokens are repo-scoped and last 1 hour, and the bot can't bypass branch protection. |
| [`engineering-team`](#engineering-team) | A portable AI engineering team (executive, architect, worker, reviewer) and its operating model: task contracts, one worktree and PR per task, independent verification, and handoff through repository records. Works with OpenCode, Claude Code and Codex. |
| [`engineering-principles`](plugins/engineering-principles/README.md) | Nine on-demand engineering skills (design first, subtract first, root causes, proof, blast radius, no comments and more) and Comment Sicko, a read-only comment reviewer. Adapted from Cursor's pstack. Works alone or with `engineering-team`. |
| [`animation-studio`](#animation-studio) | A portable AI animation studio (director, storyboard artist, art director, cinematographer, animator, continuity supervisor, editor) that produces animated films with you: shot contracts, owner approvals, budget-enforced generation through configurable media providers, independent continuity review, reproducible FFmpeg edits, and file-based production state. Works with OpenCode, Claude Code and Codex. |

Skills in `engineering-team`: [`work-contract`](plugins/engineering-team/skills/work-contract/SKILL.md), [`engineering-team-setup`](plugins/engineering-team/skills/engineering-team-setup/SKILL.md), [`engineering-team-resume`](plugins/engineering-team/skills/engineering-team-resume/SKILL.md).

The skills of [`engineering-principles`](plugins/engineering-principles/README.md#skills) and [`animation-studio`](plugins/animation-studio/README.md#the-skills) are listed in their READMEs.

## Install skills

### npx skills (OpenCode, Claude Code, Codex, Cursor, ...)

```bash
# pick skills interactively
npx skills add Danwakeem/ai-marketplace

# one skill, globally, for OpenCode
npx skills add Danwakeem/ai-marketplace --skill github-agent-identity -a opencode -g
```

`npx skills` distributes skills only, not agents. The agents of `engineering-team`, `engineering-principles` and `animation-studio` install as Claude Code plugins or with `scripts/install-agents.ts --plugin <name>`.

### Claude Code

```text
/plugin marketplace add Danwakeem/ai-marketplace
/plugin install github-agent-identity@danwakeem-ai-marketplace
/plugin install engineering-team@danwakeem-ai-marketplace
/plugin install engineering-principles@danwakeem-ai-marketplace
/plugin install animation-studio@danwakeem-ai-marketplace
```

### Codex

```bash
codex plugin marketplace add Danwakeem/ai-marketplace
```

Then install plugins from the **Danwakeem AI Marketplace** source in the plugin directory.

---

## Engineering team

The engineering team is defined once and runs in OpenCode, Claude Code and Codex. The owner directs; agents execute. Every change is a bounded task with a contract, its own worktree, branch and PR, and an independent review. All state lives in the repository, so you can start in OpenCode on one machine and resume in Claude Code or Codex on another.

### The agents

| Agent | Mode | Job |
| --- | --- | --- |
| `executive` | main agent | Turns the owner's objectives into small, independently verifiable tasks. Asks the owner about open decisions (with a recommendation) before planning. Writes contracts, delegates, has work verified, and keeps the log, handoff and decision records. |
| `architect` | subagent | Research, evaluation design and proposals backed by evidence. Separates verified facts from assumptions and recommendations. Does not write product code. |
| `worker` | subagent | Implements exactly one contract in its own worktree and owns the PR through review, CI and merge. Cannot edit governance files, decisions or the verification. |
| `reviewer` | subagent | Verifies the pushed work against the contract with its own evidence, and blocks only on a failed criterion, broken behavior or an open security boundary. Records the commit it reviewed and its model. Never fixes the work. Preferably a different model family from the author. |

The agents can also load skills from [`engineering-principles`](plugins/engineering-principles/README.md#with-the-engineering-team) when a situation calls for one. That plugin is optional and installed separately.

The operating model:

- The owner keeps authority over product, architecture, technology, spending and risk decisions. Agents recommend.
- Every task has a budget or stopping condition, and agents checkpoint and stop when budgets or provider quotas run out.
- A contract is immutable once work starts, except for its `status:` line. CI enforces this with `work-check contract-diff`, also for a contract that the same PR adds.
- A verdict only covers the commit it names. `work-check review-gate` refuses to merge anything that changed after the review.
- Who merges is a project setting (`merge_policy`). The default is that the owner merges.
- Recurring checks are deterministic scripts (`work-check`, `team-status`), not repeated reasoning.

### How the pieces fit

```text
plugins/engineering-team/
  definitions/*.md          canonical agents and commands: the only source of truth (see definitions/README.md)
  agents/ commands/         generated: Claude Code plugin agents and the /engineering-team:resume command
  hooks/                    guard.sh + guard.mjs (hand-written) and hooks.json + policies.json (generated):
                            enforce per-agent rules in Claude Code
  generated/opencode/       generated: OpenCode agents and /team-resume
  generated/codex/          generated: Codex agents (agents/*.toml) and profiles (*.config.toml)
  generated/COMPATIBILITY.md  generated: what each harness enforces, rule by rule
  skills/                   work-contract, engineering-team-setup (with project templates), engineering-team-resume
scripts/
  generate-agents.ts        canonical definitions → native files (deterministic; --check for CI)
  install-agents.ts         install/update/list/uninstall agents, commands, skills and guard per harness and scope
  check                     every check CI runs
```

Three layers, kept apart:

1. **Agent definitions**, generic and harness-neutral. They describe roles, delegation, budgets and boundaries.
2. **Skills**: portable procedures. These are the task-contract format, project setup, and resuming as the executive.
3. **Project policy**: each project's own `AGENTS.md`, decision records and `.engineering-team/config`. The agents read these and follow them. Where the project's rules are stricter than the agents' instructions, the project wins.

Nothing project-specific lives in the plugin. That includes stacks, model IDs, repository names, identities and budgets.

### Install the team

The installer needs Node 22.18 or newer (it runs TypeScript directly) and has no dependencies. It records every file it writes, with a hash, in a manifest:

- global installs: `~/.config/engineering-team/installed.json`;
- project installs: `<project>/.engineering-team/installed.json`.

It never overwrites or deletes a file it does not manage, and it reports files you changed instead of overwriting them.

```bash
git clone https://github.com/Danwakeem/ai-marketplace ~/src/ai-marketplace
cd ~/src/ai-marketplace
node scripts/install-agents.ts detect                         # which harnesses are installed
node scripts/install-agents.ts install --dry-run              # preview (default: detected harnesses, global)
node scripts/install-agents.ts install --harness opencode,codex --config ~/models.json
```

| Harness | Recommended install | Start the executive | Resume |
| --- | --- | --- | --- |
| OpenCode | `install-agents.ts install --harness opencode`: agents and commands go to `~/.config/opencode/`, skills to `~/.config/opencode/skills/` | pick `executive` (it is a primary agent) | `/team-resume` |
| Claude Code | the plugin: `/plugin install engineering-team@danwakeem-ai-marketplace` | `claude --agent engineering-team:executive` | `/engineering-team:resume` |
| Claude Code, without the plugin | `install-agents.ts install --harness claude`: `~/.claude/agents`, `commands`, `skills` and `engineering-team/` (the guard) | `claude --agent executive` | `/team-resume` |
| Codex | the plugin for skills, plus `install-agents.ts install --harness codex --components agents,profiles` for agents (`~/.codex/agents/team-*.toml`) and profiles (`~/.codex/team-*.config.toml`) | `codex --profile team-executive` | `$engineering-team-resume` |

More options:

- `--scope project` installs into the current repository (`.opencode/`, `.claude/`, `.codex/`, `.agents/skills/`) so a team shares it through git. Codex profiles are global only.
- `--agents worker,reviewer` and `--components agents,skills` select parts.
- `update` repeats what was installed in each harness, with the models you chose, from the current definitions. If you installed with `--config` before 0.1.2, pass it once more, because older versions did not record it.
- `list` shows each file and whether you changed it.
- `uninstall` removes only unchanged managed files, and keeps the Claude Code guard while any of its agents stays.
- On conflicts nothing is written. Use `--force` to replace managed files you changed (never unmanaged ones), or `--skip-conflicts` to apply the rest.

Use either the Claude Code plugin or the standalone Claude install, not both: you would get two sets of agents (`engineering-team:worker` and `worker`).

### Set up a project

In the project, ask the executive (or any agent with the skill) to *"set up the engineering team in this repository"*. That loads skill `engineering-team-setup`, which runs in six steps:

1. **Inspect.** Reads the existing instructions, CI, build entry points, and decision and work-tracking conventions.
2. **Ask.** Puts the real choices to you in one batch, each with a recommendation:
   - which decisions directory to reuse;
   - the project's checks;
   - CI;
   - GitHub identity (it reuses the `github-agent-identity` skill rather than duplicating it);
   - models;
   - merge policy.
3. **Scaffold.** Runs `scripts/scaffold`, which creates only missing files:
   - `work/` with the README, LOG, HANDOFF, `tasks/` and `templates/`;
   - the decision index and `OPEN.md`;
   - `.engineering-team/config`;
   - `scripts/work-check` and `team-status`;
   - `scripts/ci-project`;
   - `AGENTS.md` and `.gitignore` when they are missing;
   - optionally a CI workflow.

   It never overwrites anything, and prints `integrate` hints for existing files.
4. **Integrate.** Adds the team section to an existing `AGENTS.md`, adds `@AGENTS.md` to an existing `CLAUDE.md`, fills in `scripts/ci-project`, and sets `.engineering-team/config`.
5. **Validate.** Runs the checks and reports the real output.
6. **Deliver.** Opens a PR. It lists the branch protection settings it recommends, but never applies them.

Setup never provisions infrastructure, creates credentials, changes branch protection, enables automatic merging or changes repository permissions.

CI stays red until `scripts/ci-project` holds real checks, so it never passes without checking the project. The workflow runs on pull requests and on pushes to the main branch: `scripts/work-check lint`, `scripts/work-check pr` (contracts and the review gate) and `scripts/ci-project`. The tooling's own tests run in this repository's CI, not in every project's.

To update the project tooling later, run `bash <skill>/scripts/scaffold --status`, then `--update`. The update replaces only managed files you haven't changed.

### Models and permissions

Model choices are per installation or per project, never in the definitions. A config for the installer (`--config FILE`, which it remembers until the next `--config`, or `~/.config/engineering-team/config.json`, which it reads each time):

```json
{
  "models": {
    "opencode": { "executive": "anthropic/claude-opus-5-5", "architect": "anthropic/claude-opus-5-5", "worker": "anthropic/claude-sonnet-5-5", "reviewer": "openai/gpt-6.2-sol" },
    "claude":   { "executive": "opus", "architect": "opus", "worker": "sonnet", "reviewer": "opus" },
    "codex":    { "reviewer": "gpt-6.2-sol" }
  }
}
```

The installer warns when the reviewer shares a model family with an author. The fix depends on the harness:

- **OpenCode** runs any provider per agent, so give the reviewer a model from another family. Per project, set it in the agent's layer (see "A project's own layer").
- **Claude Code and Codex** each run a single model family. For cross-family review, set `review_command` in the project's `.engineering-team/config`. The executive then runs the reviewer in another harness, from the task worktree, as a fresh, read-only-on-git reviewer session. For example:
  - `review_command=codex exec --profile team-reviewer` when authors run in Claude Code;
  - `review_command=claude -p --agent engineering-team:reviewer` when they run in Codex;
  - `review_command=opencode run --agent reviewer` with any model.

**Permissions.** Each definition has ordered rules: edit, shell, read, outside-the-project, delegation, and whether the agent may ask the owner questions. How each harness applies them:

- **OpenCode** enforces all of them natively.
- **Claude Code** has no per-subagent path or command rules, so the plugin ships a `PreToolUse` guard hook. The guard identifies the agent by `agent_type`, applies the same rules with the same semantics, and is registered with `onFailure: "block"`. If the guard fails, or Node is missing, the call is blocked; other agents and your main session are unaffected.
- **Codex** custom agents inherit the parent session's sandbox and cannot be restricted individually. The rules become instructions, which each definition explicitly accepts (`accept_prompt_only`).

**GitHub identity.** Shell rules that start with `{{gh}}` or `{{git}}` follow `gh_cmd` and `git_cmd` in the project's `.engineering-team/config`. An allow covers only the configured command, and a deny covers the raw command and every wrapper. When either names a wrapper (`scripts/agent-gh`, `scripts/agent-git` from `github-agent-identity`), every agent is also denied the raw commands that would act as you: `gh`, and `git commit`, `push`, `pull`, `merge`, `rebase`, `cherry-pick`, `revert` and `tag`. These denies come last, so no allow can reopen them, and allows are anchored at the start of a command, so mentioning an allowed command inside another one doesn't unlock it.

- **Claude Code:** the guard reads the config on every call, for the plugin and for installed agents.
- **OpenCode:** a project-scope install builds the agents from the config. Run `update --scope project` after changing it. A global install can't read a project's config, so its reviewer may still run raw `gh` as you; the installer warns about this. In a project with wrappers, install the team at project scope: its agent files load after the global ones, so their denies win.
- **Codex:** the rules are instructions, built from the config at project scope.

Rules marked `level: required` can never become instructions only: generation and installation stop for a harness that cannot enforce them. Shell rules match command text, so they are guardrails against mistakes, not a sandbox. The security boundary is the repository:

- branch protection;
- an agent identity without admin rights (`github-agent-identity`);
- CI;
- `contract-diff` and `review-gate`.

For rules that must bind every agent in a project, use the harness's own project settings. The setup skill helps with this, with your approval:

- OpenCode: `permissions` in `opencode.jsonc`, plus `policies` for the clearest denies;
- Claude Code: `permissions.deny` in `.claude/settings.json`;
- Codex: `.codex/rules/*.rules` and the sandbox settings.

In OpenCode, an agent's own allow beats a project-wide `permissions` deny. A `tool.use` policy deny holds against it once loaded, so copy the clearest denies into `policies` too, such as `shell:gh *` or `read:{env:HOME}/.config/<app>/*`. It's an extra layer, not a guarantee:
- OpenCode can answer before policies have loaded, for a short time after it starts or reloads, so keep every rule in `permissions` as well.
- Policies don't expand `~`; `{env:HOME}` needs a correct `HOME`.
- Leave shell patterns that start with a wildcard out of policies: they also match text inside an allowed command, such as a comment's body, and nothing can lift a policy deny.

The setup skill explains all of this to the owner.

### A project's own layer

A project can add its own rules, models and instructions to each agent, without forking the team. Keep one file per agent in `.engineering-team/agents/<agent>.md`, for example `.engineering-team/agents/reviewer.md`:

```markdown
---
model:                      # optional, per harness; wins over the installer's models
  opencode: provider/model
permissions:                # optional; same format as the definitions, {{gh}} and {{git}} included
  - action: shell
    resource: "*scripts/deploy*"
    effect: deny
opencode_permissions:       # optional; OpenCode only, any permission name, such as an MCP tool
  - action: notion_*
    resource: "*"
    effect: deny
---

Text for the "This project" section: project terms, scratch folders, checks to run.
Use ### or deeper headings.
```

Then install at project scope: `node scripts/install-agents.ts install --scope project`. For each agent with a layer, the installer writes one combined agent file:

1. the shared definition's rules, then the GitHub identity denies, then the project's rules, which come last and so win;
2. the shared instructions, then a `## This project` section with the layer's text;
3. a "Boundaries" section that lists the combined rules, the project's marked as such.

One file per agent matters in OpenCode. An agent file's rules load after `opencode.jsonc`, so rules put there would lose to the shared ones. An agent file without instructions would erase them.

The installer only reads the layer. `install`, `update` and `uninstall` never write or delete it, and a file name that isn't an agent of the team is an error. After changing a layer, `list --scope project` marks the affected agent files `stale`, and `update --scope project` rebuilds them. A generated file you edited by hand stays a conflict, as before. Agents can't change their own layers: the worker may not edit `.engineering-team/`, and `.engineering-team/*` is in the default `owner_merge_paths`.

| Harness | What the layer does | What it can't enforce |
| --- | --- | --- |
| OpenCode | Everything: rules, OpenCode-only rules, model, text | Shell rules match command text, as everywhere |
| Claude Code, project install (`--harness claude --scope project`) | Rules (the guard applies them last), model, text | `opencode_permissions` (MCP tool names differ), and the plugin's agents (`engineering-team:reviewer`): the plugin is shared by every project and can't take a layer. In a project with a layer, install the agents instead of using the plugin. |
| Codex, project install | Model and text; the rules become instructions | Any per-agent rule: Codex can't restrict one agent. A `level: required` rule stops the Codex install. The executive runs from a global profile, so it gets no layer. For enforced project-wide command rules, use `.codex/rules` |

### Resume across machines and harnesses

The executive keeps `work/HANDOFF.md` current and delivers it as a records PR before a session ends. A fresh executive session in any harness:

1. Runs `scripts/team-status`. This is read-only. It shows the repository, the task board, the in-flight task branches read from the remote with their PRs and CI, the local worktrees, and a list of things that look stalled.
2. Reads `AGENTS.md`, the config, the decisions and `OPEN.md`, the handoff and the log.
3. Trusts the repository over the handoff, and reports any gap.
4. Reports to you in about 15 lines, then continues with the next action that doesn't need a decision.

It never needs another harness's history. A machine with none of the worktrees still sees in-flight tasks from their pushed `t-NNNN-*` branches.

### Example: a small feature from request to merged PR

> **You** (in Claude Code, `claude --agent engineering-team:executive`): "Add a `--json` flag to the `report` command."

1. The executive reads the records and runs `scripts/team-status`. Then it asks one question: *"Should `--json` output be a stable, documented schema? (Recommended: yes, versioned with `schema: 1`. Decide later = undocumented for now.)"* You answer, and it records `D-NNNN json-report-schema`.
2. It writes `work/tasks/T-0007-report-json/contract.md`, quoting D-NNNN. The contract has acceptance criteria (for example "`report --json` emits valid JSON matching `docs/report.schema.json`; existing output unchanged"), non-goals and a 60-step budget. It creates `.worktrees/T-0007` on branch `t-0007-report-json`, then commits and pushes the contract.
3. It delegates to `engineering-team:worker` with the task ID and the worktree. The worker:
   - implements the flag and adds tests;
   - writes `result.md` and sets `status: in-review`;
   - pushes and opens the PR;
   - reports the PR URL and its head commit.
4. Because `review_command=codex exec --profile team-reviewer`, the executive runs the review in Codex from the worktree, on another model family. The reviewer:
   - reads the contract before the result;
   - runs the tests and tries malformed input;
   - checks that the schema file exists;
   - writes `verification.md` with `reviewed_head: <sha>` and `verdict: pass-with-notes`;
   - comments on the PR.
5. The worker:
   - commits `verification.md` unchanged and sets `status: done`;
   - runs `scripts/work-check review-gate T-0007`;
   - sees `merge: owner (merge_policy is 'owner')`, and reports the PR as ready.

   You merge. (With `merge_policy=agent` and green CI, the worker would merge it itself.)
6. The executive removes the worktree, updates `work/LOG.md`, and before ending the session writes `work/HANDOFF.md`. Tomorrow, `/team-resume` in OpenCode on another machine picks up from there.

### Change the team

1. Edit `plugins/engineering-team/definitions/<agent>.md`. The format is described in [definitions/README.md](plugins/engineering-team/definitions/README.md).
2. `node scripts/generate-agents.ts`. This regenerates every native file and the compatibility report.
3. `scripts/check`. This is the same as CI: the generated files are up to date, the Node tests, the shell suites, an end-to-end lifecycle on an example repository, and shellcheck.
4. Commit the definition and the generated files together, and bump the plugin version in both plugin manifests and in `.claude-plugin/marketplace.json`.
5. Machines that use the installer run `node scripts/install-agents.ts update`. Plugin users run `claude plugin update engineering-team@danwakeem-ai-marketplace` or `codex plugin marketplace upgrade`.

### What each harness supports

| Capability | OpenCode | Claude Code | Codex |
| --- | --- | --- | --- |
| Agent definitions | native Markdown agents | native: plugin or `~/.claude/agents` | native TOML agents (`team-*` names, so the built-in `worker` is not replaced) |
| Distribution | installer (no plugin marketplace for agents) | plugin marketplace (native) or installer | plugin for skills; installer for agents (Codex plugins cannot ship agents) |
| Executive as the main agent | native (`mode: primary`) | native (`claude --agent`) | adapted: profile with `developer_instructions` (`codex --profile team-executive`) |
| Delegation allowlist | native | adapted (guard) | instructions only |
| Per-agent file, command and question rules | native | adapted (guard hook, fails closed) | instructions only (agents inherit the session sandbox) |
| Step budgets | native (`steps`) | native (`maxTurns`) | instructions only |
| Per-agent model | native, any provider | native, Anthropic models only | native, the session's provider |
| Cross-family review | native | via `review_command` | via `review_command` |
| Resume command | native (`/team-resume`, with injected `team-status` output) | native (`/engineering-team:resume`) | skill (`$engineering-team-resume`); custom prompts are deprecated |
| Skills | native, also from `~/.claude/skills` and `~/.agents/skills` | native | native (`~/.agents/skills`) |

Rule-by-rule detail: [generated/COMPATIBILITY.md](plugins/engineering-team/generated/COMPATIBILITY.md).

### Known limitations and what was tested

Tested here:

- **Unit and integration tests** (`scripts/check`), offline. They cover:
  - the parser, validation, translation and fail-closed generation;
  - the guard's decisions, and its process-level fail-closed behavior when Node is missing;
  - installer idempotency, conflicts, `--force`, dry run, update and uninstall;
  - project scope, models config validation and path handling;
  - manifests and the leak scan;
  - the project tooling (work-check, team-status, scaffold);
  - an end-to-end task lifecycle with a second clone resuming from the remote.
- **Real discovery**, no model calls, in isolated temporary homes and projects:
  - OpenCode 2.4 loads all four agents with their permissions, the `team-resume` command and the skills;
  - `claude plugin validate` passes, and an isolated `CLAUDE_CONFIG_DIR` installs the plugin from this marketplace with 4 agents, 4 skills and the hook;
  - Codex 0.174 (`codex debug prompt-input`) shows the `team-executive` profile instructions, the `team-*` agents as spawnable roles, and the skills;
  - `npx skills add . --list` finds every skill in `plugins/*/skills/`.
- **Live guard checks** with a model. With the plugin loaded through a symlink, `engineering-team:reviewer` was asked to run `git commit`: the guard denied it. (Up to 0.1.1 the guard did not run through a symlink, and the commit succeeded.) Earlier: Claude Code loaded the plugin with `--plugin-dir`, ran `engineering-team:reviewer` as the main agent with edits auto-accepted, and was asked to write `notes.txt`. The guard blocked the call (`engineering-team (reviewer): edit …/notes.txt is denied by this agent's rules`) and no file was created.

Not tested, or limited:

- No end-to-end run of the agents doing real work with a model, in any harness. Discovery, the deterministic tooling and the single guard check above are tested; agent behavior is not. OpenCode's and Codex's enforcement were not exercised with a model.
- The Claude Code guard relies on documented hook behavior: `agent_type` in the hook input, and `onFailure: "block"` (Claude Code 2.1.295 or later; older versions ignore it, and a failing guard would then let the call through).
- The guard, like OpenCode's rules, matches shell text. The guard also checks `git -C dir push` as `git push`; OpenCode does not. Substitutions, `eval`, nested shells and `xargs` are blocked for agents with shell rules rather than analyzed.
- For the standalone Claude install, it is unverified whether Claude Code applies agent-frontmatter hooks to an agent started with `claude --agent` as the main session. If not, the executive's delegation allowlist is enforced only through the plugin's hook.
- Codex: there are no per-agent permissions. Delegation is model-driven: Codex spawns agents when instructions ask it to. Profiles are global only. The local Homebrew Codex on the development machine was broken, so Codex was checked with the npm release.
- Windows is not supported by the shell tooling or the guard launcher (they need bash).

---

## Animation studio

The animation studio is a director-led team that makes animated films with you, defined once
and generated for OpenCode, Claude Code and Codex by the same generator and installer as the
engineering team. You decide the story, the look, the money and every approval; the agents plan,
design, shoot keyframes, generate takes within approved limits, review continuity independently
and edit. Everything lives in `production/` in your repository, so a production resumes from
the files on any machine and in any harness.

```bash
node scripts/install-agents.ts install --plugin animation-studio --harness opencode
# then, in an empty git repository, start OpenCode with the `director` agent and say:
#   "Set up an animation production in this repository."
```

- **Agents:** `director` (main agent), `storyboard-artist`, `art-director`, `cinematographer`,
  `animator`, `continuity-supervisor` (reviewer family), `editor`.
- **Tooling** shipped into each production (`scripts/studio`, Node built-ins only): `status`,
  `check`, `cost`, `render`, generation with estimates, reservations and attempt limits,
  approvals, reviews, animatics. The setup skill's `studio-scaffold.mjs` initializes a production.
- **Controls the tooling enforces:** no paid job without an approved budget and an approved
  shot spec; per-shot spend and attempt caps; no duplicate submissions after an interruption;
  owner approvals confirmed on the owner's terminal; immutable, hash-pinned takes, assets and
  approvals; renders that never substitute unapproved footage.
- **Providers:** a per-production capability registry (`production/providers.yaml`) with thin
  adapters for a free offline mock, fal and OpenRouter. Model ids live only there.

Full documentation, the walkthrough for a first production in OpenCode, provider configuration,
media sharing across machines, harness support and limitations:
[plugins/animation-studio/README.md](plugins/animation-studio/README.md).

---

## Contributing

The repository layout, how to add a skill or change a team, and the conventions are in [AGENTS.md](AGENTS.md).

## License

[The Unlicense](LICENSE): public domain. Except `plugins/engineering-principles`, which is adapted from pstack and [MIT-licensed](plugins/engineering-principles/LICENSE).
