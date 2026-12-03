# ai-marketplace

A bunch of AI agent skills I want to use across computers. One repo, installable three ways:
[`npx skills`](https://github.com/vercel-labs/skills), the Claude Code plugin marketplace, and the Codex plugin marketplace.

## Skills

| Plugin / skill | What it does |
| --- | --- |
| [`github-agent-identity`](plugins/github-agent-identity/skills/github-agent-identity/SKILL.md) | Gives a repo's AI agents their own GitHub App bot identity: commits, pushes, PRs and merges are attributed to `<app>[bot]`, tokens are repo-scoped and last 1 hour, and the bot can't bypass branch protection. |

## Install

### npx skills (OpenCode, Claude Code, Codex, Cursor, ...)

```bash
# pick skills and agents interactively
npx skills add Danwakeem/ai-marketplace

# one skill, globally, for OpenCode
npx skills add Danwakeem/ai-marketplace --skill github-agent-identity -a opencode -g
```

### Claude Code

```text
/plugin marketplace add Danwakeem/ai-marketplace
/plugin install github-agent-identity@danwakeem-ai-marketplace
```

### Codex

```bash
codex plugin marketplace add Danwakeem/ai-marketplace
```

Then install `github-agent-identity` from the **Danwakeem AI Marketplace** source in the plugin directory.

## Layout

```text
.claude-plugin/marketplace.json      # Claude Code marketplace (also read by npx skills)
.agents/plugins/marketplace.json     # Codex marketplace
plugins/<plugin>/
  .claude-plugin/plugin.json         # Claude Code plugin manifest
  .codex-plugin/plugin.json          # Codex plugin manifest
  skills/<skill>/SKILL.md            # the skill (plus any scripts/, templates/, references/)
```

## Adding a skill

1. Create `plugins/<name>/skills/<name>/SKILL.md`. The frontmatter `name` must be lowercase-hyphenated and match the folder name.
2. Copy `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` from an existing plugin and update them.
3. Add an entry to both `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json`.
4. Check discovery: `npx skills add . --list`.
