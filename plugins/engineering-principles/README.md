# Engineering principles

Nine skills and one reviewer agent that push agents toward less code, better designs and real evidence. They are adapted from Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) for Cursor and work in OpenCode, Claude Code and Codex. The plugin does not need the engineering team, and the team does not need the plugin.

## Skills

| Skill | Use it when |
| --- | --- |
| [`design-first`](skills/design-first/SKILL.md) | code crosses a function boundary, adds state, or fits a new requirement into an old design |
| [`subtract-first`](skills/subtract-first/SKILL.md) | adding to, refactoring or replacing existing code |
| [`fix-root-causes`](skills/fix-root-causes/SKILL.md) | fixing a bug or a failing check, or after two failed fixes |
| [`prove-it-works`](skills/prove-it-works/SKILL.md) | calling work done, writing or judging tests, reporting a number |
| [`blast-radius`](skills/blast-radius/SKILL.md) | asking what a change could break beyond its diff |
| [`no-comments`](skills/no-comments/SKILL.md) | sending a change for review, or adding a comment, suppression or workaround |
| [`sequence-work`](skills/sequence-work/SKILL.md) | planning, briefing, ordering commits, or deciding whether to ask |
| [`encode-lessons`](skills/encode-lessons/SKILL.md) | the same mistake or instruction appears twice, or auditing agent-facing text |
| [`unslop`](skills/unslop/SKILL.md) | writing or reviewing prose |

A session loads only the nine descriptions. A skill's text loads when its situation comes up. Each skill is a single `SKILL.md`, because agents that may not read outside the project can load a globally installed skill but not its extra files.

## Comment Sicko

`comment-sicko` is an independent reviewer with one obsession: comments that should have been better code. It is read-only. It marks each finding `DELETE`, `MUST KILL` (redesign this symbol) or `PROVE IT` (a claim that the implementer must substantiate), and the implementing agent makes the changes. Ask for it through the skill: *"Run no-comments on this branch."*

The rules for what dies and what lives are in the skill, so everyone who reviews comments uses the same list.

## Install

```bash
# skills only, any harness
npx skills add Danwakeem/ai-marketplace --skill no-comments --skill blast-radius

# skills and the agent: OpenCode, Codex, or Claude Code without the plugin
node scripts/install-agents.ts install --plugin engineering-principles --harness opencode
```

In Claude Code: `/plugin install engineering-principles@danwakeem-ai-marketplace`. In Codex, the plugin installs the skills, and `install-agents.ts --plugin engineering-principles --harness codex --components agents,profiles` installs the agent.

The agent uses the harness's default model. To choose one, pass `--config` a file such as `{"models": {"opencode": {"comment-sicko": "provider/model"}}}`. A model from a different family than the author's gives a more independent review.

## With the engineering team

Each agent's [definition](../engineering-team/definitions/) has a "Principle skills" section that names the skills for its role, each with the situation that calls for it. The rules an agent must always follow are in its own instructions, so the team works without this plugin.

Within the team, the reviewer does the independent comment pass. The executive may delegate only to the team's agents and the built-in explorer, so it cannot call `comment-sicko`. Widening that allowlist is the owner's decision.

## What each harness supports

| | OpenCode | Claude Code | Codex |
| --- | --- | --- | --- |
| Skills | native | native | native |
| `comment-sicko` as a subagent | native | native | native, installed by `install-agents.ts` |
| Read-only agent | enforced by permission rules | enforced by the plugin's guard hook | **instructions only** as a subagent, which inherits the session's sandbox. `codex exec --profile comment-sicko` runs it in an enforced read-only sandbox. |
| A model from another family | any provider per agent | Anthropic models only | the session's provider only |

With `npx skills` there is no agent in any harness. `no-comments` then uses a generic subagent, or reviews without independence and says so. Shell rules match command text, so they prevent mistakes and are not a sandbox. Rule by rule: [generated/COMPATIBILITY.md](generated/COMPATIBILITY.md).

pstack marks most of its skills `disable-model-invocation`, so that only a person or another skill starts them. That field is not portable. Here the model can start any of the nine, guided by the description.

## What was adopted from pstack

Reviewed: pstack 0.15.51, [`cursor/plugins@bcb1b6a`](https://github.com/cursor/plugins/tree/bcb1b6a7e2ff21ce0adcc5810bf5fbfb5879805a/pstack) (`bcb1b6a7e2ff21ce0adcc5810bf5fbfb5879805a`), 60 skills and 2 agents.

**Consolidated or adapted.** pstack ships 24 `principle-*` skills and a router, `poteto-mode`, that indexes them. Without the router, 24 always-visible descriptions would compete for attention, so principles that apply at the same moment share a skill.

| Here | From pstack | What changed |
| --- | --- | --- |
| `no-comments`, `comment-sicko` | `no-comments`, `comment-sicko` | Adapted. Business, security and regulatory reasons may stay. The agent only reports; upstream's deletes comments. An unproven claim of that kind is `PROVE IT` instead of deleted. A constraint comment stays until its check works. No helpers extracted only to replace a comment. |
| `blast-radius` | `blast-radius` | Adapted. Multi-model `arena` step removed. |
| `unslop` | `unslop`, parts of `technical-writing` | Adapted. Numbered catalog regrouped. Added: never drop an operational requirement, and real project terms are allowed. |
| `design-first` | `architect`, `foundational-thinking`, `redesign-from-first-principles`, `exhaust-the-design-space`, `model-the-domain`, `boundary-discipline`, `type-system-discipline`, `make-operations-idempotent`, `separate-before-serializing-shared-state` | Consolidated. A design stays a proposal until the decision's owner accepts it. |
| `subtract-first` | `subtract-before-you-add`, `laziness-protocol`, `minimize-reader-load`, `migrate-callers-then-delete-legacy-apis`, `outcome-oriented-execution`, the refactoring playbook | Consolidated. Added: how to prove code is dead, and that breakage during a rewrite stays off the main branch. |
| `fix-root-causes` | `fix-root-causes`, `attack-the-premise`, `tdd`, the bug-fix playbook | Consolidated. |
| `prove-it-works` | `prove-it-works`, `test-behavior-not-implementation`, `explain-the-number`, the core of `benchmark-checklist` | Consolidated. Reports must separate what was run from what was read. |
| `sequence-work` | `sequence-verifiable-units`, `build-the-lever`, `guard-the-context-window`, `never-block-on-the-human`, `sharpen` | Consolidated. "Never block" became "proceed or ask". Spending, credentials, security, product direction and anything a project or contract reserves always stop for a person, and `poteto-mode`'s blanket permission for external actions was not adopted. |
| `encode-lessons` | `encode-lessons-in-structure`, `correct`, `reflect`, `no-prose` (inventory and enforcement) | Consolidated. Edits to skills and governance need the project's approval. |

**Deferred.** Useful, but not yet worth their cost here:

- `no-prose` blinded ablation and the eval playbook: they need a multi-run, multi-model evaluation setup that no harness here provides.
- `interrogate`, `arena`, `swarm`: multi-model fan-out depends on Cursor's `Task` fields and model slugs. In the team, `review_command` already covers cross-family review.
- `create-verification-skill`, `maintain-verification-skill`: a sound idea that needs its own design for where generated skills live in three harnesses.
- `create-formal-verification-skill`, `maintain-formal-verification-skill`, `statechart`: specialist tooling with large dependencies (TLA+, Lean).
- `typescript-best-practices`: stack-specific. Its general rules are in `design-first`.
- `reframe`: teaches vocabulary to a person, and needs live web access to check its citations.
- `experience-first`: a product stance. In the team, product direction belongs to the owner.

**Rejected.**

- `poteto-mode`, `poteto-agent`, `poteto-help`, `figure-it-out`, and the other playbooks: a second operating model that would compete with the team's contracts, reviews and merge policy.
- `setup-pstack`: hard-codes Cursor model slugs. `install-agents.ts --config` does this job.
- `show-me-your-work`, `recall`: duplicate the team's results, log, handoff and resume. `recall` also reads private chat history.
- `how`, `why`, `teach`, `bro`, `in-your-own-words`: the harnesses answer these well from a plain request.
- `ketchup`, `ketchup-video`, `make-bot-ui`, `automate-me`, the `benny` automations: personal or Cursor-only workflows.

## License

MIT, unlike the rest of this repository, because the content is adapted from MIT-licensed work: Copyright (c) 2026 Lauren Tan. The notice is in [LICENSE](LICENSE) and in every skill folder, because skill installers copy folders one at a time. Every generated `comment-sicko` file carries it as a comment, which the model does not see.
